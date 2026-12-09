import { createHash, randomUUID } from 'node:crypto';
import type { updateAppointmentDetailsRequestSchema } from '@telesales/shared';
import {
  APP_KEY,
  APPOINTMENT_PLAN_TYPE,
  type AppointmentDetail,
  AppointmentSource,
  AppointmentStatus,
  type CancelAppointmentRequest,
  type CreateAppointmentCommand,
  type FollowUpCommand,
  followUpLabel,
  FollowUpState,
  formatJstDateTime,
  isTelemaSource,
  MeetingFormat,
  NoticeCode,
  phoneDigitsOf,
  PlanStatus,
  type RescheduleRequest,
  Role,
  SourceFileType,
} from '@telesales/shared';
import type { z } from 'zod';
import { AuditAction, type AuditLogger } from '../../domain/audit/AuditLogger.js';
import type { AccessPolicy, Actor } from '../../domain/access/AccessPolicy.js';
import { normalizeCompanyName } from '../../domain/companies/duplicates.js';
import { Prisma, type PrismaClient } from '../../generated/prisma/client.js';
import {
  DuplicateFileError,
  ForbiddenError,
  InvalidStateError,
  NotFoundError,
  SlotUnavailableError,
  ValidationError,
  VersionConflictError,
} from '../../http/errors/AppError.js';
import { iso } from '../../http/mappers.js';
import { companyWriteData } from '../companies/CompanyService.js';
import type { NotificationService } from '../notifications/NotificationService.js';
import type { SlotGuard } from '../schedule/SlotGuard.js';
import type { AppointmentQueryService } from './AppointmentQueryService.js';
import { factsOf } from './AppointmentQueryService.js';

type UpdateDetailsCommand = z.output<typeof updateAppointmentDetailsRequestSchema>;

function isExclusionViolation(error: unknown): boolean {
  const text = String(error instanceof Error ? error.message : error);
  return text.includes('schedule_plans_no_overlapping_appointments') || text.includes('23P01');
}

/**
 * Fingerprint of an imported record: the content hashes of its file(s) plus the CSV row.
 * The same record never registers twice (spec §9-2), while other rows of the same CSV still can.
 */
export function sourceHashOf(fileHashes: string[], rowKey: string | null): string | null {
  if (fileHashes.length === 0) {
    return null;
  }
  return createHash('sha256')
    .update([...fileHashes].sort().join(':'))
    .update(rowKey ?? '')
    .digest('hex');
}

/** "row:3" (0-based data row) → 5 (row number in the file, header = 1). */
export function csvRowNumberOf(rowKey: string | null | undefined): number | null {
  const match = rowKey ? /^row:(\d+)$/.exec(rowKey) : null;
  return match?.[1] ? Number(match[1]) + 2 : null;
}

function sourceTypeOf(file: { contentType: string; originalName: string }): SourceFileType {
  if (file.contentType === 'application/pdf' || file.originalName.toLowerCase().endsWith('.pdf')) {
    return SourceFileType.HandoverPdf;
  }
  return /\.(csv|txt|tsv|xlsx?)$/i.test(file.originalName)
    ? SourceFileType.ExistingListCsv
    : SourceFileType.Other;
}

/** Plain JSON for the change history (before/after). */
function snapshot(row: { startsAt: Date; endsAt: Date; salesRep: { id: string; name: string } }) {
  return {
    startsAt: iso(row.startsAt),
    endsAt: iso(row.endsAt),
    salesRep: { id: row.salesRep.id, name: row.salesRep.name },
  };
}

interface StationChange {
  companyId: string;
  before: string | null;
  after: string | null;
}

/**
 * 最寄駅 is the company's own (12/8): changed from the appointment form, it is saved to the
 * company, so the company page, the appointment and the mail all show the same station.
 * `undefined` (not changed in the form) leaves it as it is.
 */
export async function saveCompanyStation(
  tx: Prisma.TransactionClient,
  companyId: string,
  station: string | null | undefined,
): Promise<StationChange | null> {
  if (station === undefined) {
    return null;
  }
  const company = await tx.company.findUniqueOrThrow({
    where: { id: companyId },
    select: { nearestStation: true },
  });
  if (company.nearestStation === station) {
    return null;
  }
  await tx.company.update({ where: { id: companyId }, data: { nearestStation: station } });
  return { companyId, before: company.nearestStation, after: station };
}

/**
 * Booking and changing appointments. An appointment and its schedule plan are written
 * together inside a per-rep lock; a change moves the same appointment and never creates
 * a new one (spec §5). Only a re-booking after cancellation is a new, linked appointment.
 */
export class AppointmentBookingService {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly guard: SlotGuard,
    private readonly policy: AccessPolicy,
    private readonly queries: AppointmentQueryService,
    private readonly notifications: NotificationService,
    private readonly audit: AuditLogger,
  ) {}

  async create(actor: Actor, command: CreateAppointmentCommand): Promise<AppointmentDetail> {
    if (!this.policy.canBook(actor, command.source)) {
      throw new ForbiddenError();
    }
    const startsAt = new Date(command.startsAt);
    const endsAt = new Date(command.endsAt);
    await this.assertSalesRep(command.salesRepId);

    const salesBooked = command.source === AppointmentSource.SalesBooked;
    const bookedById = salesBooked ? actor.id : (command.bookedById ?? actor.id);

    let original: { id: string; status: AppointmentStatus } | null = null;
    if (command.originalAppointmentId) {
      original = await this.prisma.appointment.findUnique({
        where: { id: command.originalAppointmentId },
        select: { id: true, status: true },
      });
      if (!original || original.status !== AppointmentStatus.Cancelled) {
        throw new InvalidStateError({ reason: 'original_not_cancelled' });
      }
    }

    const files = command.sourceFileIds.length
      ? await this.prisma.storedFile.findMany({ where: { id: { in: command.sourceFileIds } } })
      : [];
    if (files.length !== command.sourceFileIds.length) {
      throw new NotFoundError();
    }
    const sourceFingerprint = sourceHashOf(
      files.map((file) => file.sha256),
      command.sourceRowKey ?? null,
    );
    const csvRowNumber = csvRowNumberOf(command.sourceRowKey);
    if (sourceFingerprint) {
      const existing = await this.prisma.appointment.findUnique({
        where: { sourceFingerprint },
        select: { id: true },
      });
      if (existing) {
        throw new DuplicateFileError({ appointmentId: existing.id });
      }
    }

    const attendeeIds = [...new Set(command.attendeeIds)].filter(
      (userId) => userId !== command.salesRepId,
    );
    // 候補日 (11/16): a 仮予定 can offer more times; they are one group with the appointment's plan.
    const candidates = command.tentative
      ? command.candidates.map((slot) => ({
          startsAt: new Date(slot.startsAt),
          endsAt: new Date(slot.endsAt),
        }))
      : [];
    if (candidates.some((slot) => slot.endsAt <= slot.startsAt)) {
      throw new SlotUnavailableError([{ kind: 'INVALID_TIME' }]);
    }
    const candidateGroupId = candidates.length > 0 ? randomUUID() : null;
    let appointmentId: string;
    let stationChange: StationChange | null = null;
    try {
      appointmentId = await this.prisma.$transaction(async (tx) => {
        await this.guard.lockRep(tx, command.salesRepId);
        const check = await this.guard.check(
          {
            salesRepId: command.salesRepId,
            startsAt,
            endsAt,
            actorId: actor.id,
            kind: 'APPOINTMENT',
            salesBooked: command.source === AppointmentSource.SalesBooked,
          },
          tx,
        );
        if (!check.ok) {
          throw new SlotUnavailableError(check.problems);
        }
        for (const slot of candidates) {
          const free = await this.guard.check(
            {
              salesRepId: command.salesRepId,
              startsAt: slot.startsAt,
              endsAt: slot.endsAt,
              actorId: actor.id,
              kind: 'APPOINTMENT',
              salesBooked: command.source === AppointmentSource.SalesBooked,
            },
            tx,
          );
          if (!free.ok) {
            throw new SlotUnavailableError(free.problems);
          }
        }
        const companyId = await this.resolveCompany(tx, actor, command);
        // A company typed in on this page brings its own 最寄駅; only a registered one is changed.
        if (command.companyId) {
          stationChange = await saveCompanyStation(tx, companyId, command.nearestStation);
        }
        const company = await tx.company.findUniqueOrThrow({ where: { id: companyId } });

        const appointment = await tx.appointment.create({
          data: {
            companyId,
            sourceCallRecordId: command.sourceCallRecordId ?? null,
            salesRepId: command.salesRepId,
            startsAt,
            endsAt,
            format: command.format,
            visitAddress:
              command.visitAddress ??
              (command.format === MeetingFormat.Visit ? company.address : null),
            onlineTool: command.format === MeetingFormat.Online ? command.onlineTool : null,
            formatNote: command.format === MeetingFormat.Other ? command.formatNote : null,
            contactName: command.contactName,
            meetingPersonName: command.meetingPersonName,
            contactDepartment: command.contactDepartment ?? company.department,
            contactPhone: command.contactPhone,
            contactEmail: command.contactEmail,
            handoverNotes: command.handoverNotes,
            customerType: command.customerType ?? company.customerType,
            isNewAppointment: command.isNewAppointment,
            listName: command.listName ?? company.listName,
            bookedById,
            bookedAt: command.bookedOn
              ? new Date(`${command.bookedOn}T00:00:00+09:00`)
              : new Date(),
            source: command.source,
            originalAppointmentId: original?.id ?? null,
            sourceFingerprint,
            sourceFiles: {
              create: files.map((file) => {
                const sourceType = sourceTypeOf(file);
                return {
                  fileId: file.id,
                  sourceType,
                  rowNumber: sourceType === SourceFileType.ExistingListCsv ? csvRowNumber : null,
                };
              }),
            },
          },
        });
        await tx.schedulePlan.create({
          data: {
            ownerId: command.salesRepId,
            createdById: actor.id,
            type: APPOINTMENT_PLAN_TYPE[command.format],
            title: company.name,
            startsAt,
            endsAt,
            appointmentId: appointment.id,
            status: command.tentative ? PlanStatus.Tentative : PlanStatus.Fixed,
            candidateGroupId,
            attendees: { create: attendeeIds.map((userId) => ({ userId })) },
          },
        });
        for (const slot of candidates) {
          await tx.schedulePlan.create({
            data: {
              ownerId: command.salesRepId,
              createdById: actor.id,
              type: APPOINTMENT_PLAN_TYPE[command.format],
              title: company.name,
              startsAt: slot.startsAt,
              endsAt: slot.endsAt,
              status: PlanStatus.Tentative,
              candidateGroupId,
              attendees: { create: attendeeIds.map((userId) => ({ userId })) },
            },
          });
        }
        await this.guard.releaseFor(tx, actor.id, command.salesRepId);
        return appointment.id;
      });
    } catch (error) {
      throw this.mapOverlap(error);
    }

    const detail = await this.queries.detail(actor, appointmentId);
    await this.recordStationChange(actor, stationChange);
    await this.audit.record({
      action: AuditAction.AppointmentCreated,
      actorUserId: actor.id,
      targetType: 'appointment',
      targetId: appointmentId,
      after: {
        companyId: detail.company.id,
        salesRepId: detail.salesRep.id,
        startsAt: detail.startsAt,
        endsAt: detail.endsAt,
        format: detail.format,
        source: detail.source,
        originalAppointmentId: detail.originalAppointmentId,
        tentative: command.tentative,
        candidates: candidates.map((slot) => ({
          startsAt: slot.startsAt.toISOString(),
          endsAt: slot.endsAt.toISOString(),
        })),
        attendeeIds,
      },
    });
    await this.notifyBooked(actor, detail);
    if (attendeeIds.length > 0) {
      await this.notifications.notify({
        code: NoticeCode.AddedAsAttendee,
        title: `同席者に入りました：${detail.company.name}（${formatJstDateTime(new Date(detail.startsAt))}）`,
        linkPath: `/appointments/${detail.id}`,
        actorId: actor.id,
        context: { ATTENDEES: attendeeIds },
      });
    }
    return detail;
  }

  /** 候補日 (11/16): a moved or cancelled appointment no longer offers its other candidate times. */
  private async dropCandidates(tx: Prisma.TransactionClient, appointmentId: string) {
    const plan = await tx.schedulePlan.findUnique({
      where: { appointmentId },
      select: { id: true, candidateGroupId: true },
    });
    if (!plan?.candidateGroupId) return;
    await tx.schedulePlan.updateMany({
      where: { candidateGroupId: plan.candidateGroupId, id: { not: plan.id }, deletedAt: null },
      data: { deletedAt: new Date() },
    });
    await tx.schedulePlan.update({ where: { id: plan.id }, data: { candidateGroupId: null } });
  }

  async updateDetails(
    actor: Actor,
    id: string,
    command: UpdateDetailsCommand,
  ): Promise<AppointmentDetail> {
    const row = await this.queries.loadRow(id);
    if (!this.policy.abilitiesFor(actor, factsOf(row)).editDetails) {
      throw new ForbiddenError();
    }
    const data = {
      format: command.format,
      visitAddress: command.visitAddress,
      onlineTool: command.format === MeetingFormat.Online ? command.onlineTool : null,
      formatNote: command.format === MeetingFormat.Other ? command.formatNote : null,
      contactName: command.contactName,
      meetingPersonName: command.meetingPersonName,
      contactDepartment: command.contactDepartment,
      contactPhone: command.contactPhone,
      contactEmail: command.contactEmail,
      handoverNotes: command.handoverNotes,
      customerType: command.customerType,
      listName: command.listName,
      isNewAppointment: command.isNewAppointment,
      ...(command.bookedById ? { bookedById: command.bookedById } : {}),
    };
    const stationChange = await this.prisma.$transaction(async (tx) => {
      const result = await tx.appointment.updateMany({
        where: { id, version: command.expectedVersion },
        data: { ...data, version: { increment: 1 } },
      });
      if (result.count === 0) {
        throw new VersionConflictError();
      }
      // The plan type follows the format (spec §7).
      await tx.schedulePlan.updateMany({
        where: { appointmentId: id },
        data: { type: APPOINTMENT_PLAN_TYPE[command.format] },
      });
      return saveCompanyStation(tx, row.companyId, command.nearestStation);
    });
    await this.recordStationChange(actor, stationChange);
    const before = Object.fromEntries(
      Object.keys(data).map((key) => [key, row[key as keyof typeof row] ?? null]),
    );
    await this.audit.record({
      action: AuditAction.AppointmentUpdated,
      actorUserId: actor.id,
      targetType: 'appointment',
      targetId: id,
      before,
      after: data,
    });
    return this.queries.detail(actor, id);
  }

  /**
   * Moves the same appointment (time and/or rep). Reason: our side / customer side (spec §7).
   * It also gives a 調整待ち appointment its new date (12/9), puts it back on the calendar, and
   * marks 変更の対応 as モ変済み / 先変済み. Any open change request of the appointment is done.
   */
  async reschedule(
    actor: Actor,
    id: string,
    command: RescheduleRequest,
  ): Promise<AppointmentDetail> {
    const row = await this.queries.loadRow(id);
    if (!this.policy.canReschedule(actor, factsOf(row))) {
      throw new ForbiddenError();
    }
    if (row.version !== command.expectedVersion) {
      throw new VersionConflictError();
    }
    const startsAt = new Date(command.startsAt);
    const endsAt = new Date(command.endsAt);
    const onHold = row.status === AppointmentStatus.OnHold;
    // 調整待ち may come back to the very date it had (12/9: 当初の日程で調整できた).
    if (
      !onHold &&
      startsAt.getTime() === row.startsAt.getTime() &&
      endsAt.getTime() === row.endsAt.getTime() &&
      command.salesRepId === row.salesRepId
    ) {
      throw new ValidationError({ startsAt: ['unchanged'] });
    }
    await this.assertSalesRep(command.salesRepId);
    const repChanged = command.salesRepId !== row.salesRepId;
    const before = snapshot(row);
    const openRequests = row.changeRequests.filter(
      (request) => request.status === 'REQUESTED' || request.status === 'IN_PROGRESS',
    );

    try {
      await this.prisma.$transaction(async (tx) => {
        await this.guard.lockRep(tx, command.salesRepId);
        const check = await this.guard.check(
          {
            salesRepId: command.salesRepId,
            startsAt,
            endsAt,
            actorId: actor.id,
            kind: 'APPOINTMENT',
            appointmentId: id,
            salesBooked: row.source === AppointmentSource.SalesBooked,
          },
          tx,
        );
        if (!check.ok) {
          throw new SlotUnavailableError(check.problems);
        }
        const result = await tx.appointment.updateMany({
          where: {
            id,
            version: command.expectedVersion,
            status: { in: [AppointmentStatus.Scheduled, AppointmentStatus.OnHold] },
          },
          data: {
            startsAt,
            endsAt,
            salesRepId: command.salesRepId,
            status: AppointmentStatus.Scheduled,
            followUpState: FollowUpState.Done,
            followUpReason: command.reason,
            followUpSince: new Date(),
            followUpById: actor.id,
            version: { increment: 1 },
            // A new time needs a new day-before check; a new rep needs to confirm again.
            dayBeforeResult: null,
            dayBeforeNote: null,
            dayBeforeCheckedById: null,
            dayBeforeCheckedAt: null,
            ...(repChanged ? { salesConfirmedAt: null } : {}),
          },
        });
        if (result.count === 0) {
          throw new VersionConflictError();
        }
        await this.dropCandidates(tx, id);
        // A 調整待ち plan was taken off the calendar; it comes back with the new date.
        await tx.schedulePlan.updateMany({
          where: { appointmentId: id },
          data: { startsAt, endsAt, ownerId: command.salesRepId, deletedAt: null },
        });
        const newRep = await tx.user.findUniqueOrThrow({
          where: { id: command.salesRepId },
          select: { id: true, name: true },
        });
        await tx.appointmentChange.create({
          data: {
            appointmentId: id,
            changedById: actor.id,
            reason: command.reason,
            before,
            after: snapshot({ startsAt, endsAt, salesRep: newRep }),
          },
        });
        // Whichever screen it was moved from (12/9: the calendar did not close the request).
        await tx.changeRequest.updateMany({
          where: { appointmentId: id, status: { in: ['REQUESTED', 'IN_PROGRESS'] } },
          data: { status: 'DONE', doneAt: new Date(), handlerId: actor.id },
        });
        await this.guard.releaseFor(tx, actor.id, command.salesRepId);
      });
    } catch (error) {
      throw this.mapOverlap(error);
    }

    const detail = await this.queries.detail(actor, id);
    await this.audit.record({
      action: AuditAction.AppointmentRescheduled,
      actorUserId: actor.id,
      targetType: 'appointment',
      targetId: id,
      before,
      after: { startsAt: detail.startsAt, endsAt: detail.endsAt, salesRep: detail.salesRep },
      metadata: { reason: command.reason, changeRequestId: command.changeRequestId ?? null },
    });
    const reasonLabel = command.reason === 'OUR_SIDE' ? 'モ変' : '先変';
    await this.notifications.notify({
      code: NoticeCode.Rescheduled,
      title: `【${reasonLabel}】${detail.company.name}：${formatJstDateTime(row.startsAt)} → ${formatJstDateTime(new Date(detail.startsAt))}`,
      body: repChanged ? `担当営業：${row.salesRep.name} → ${detail.salesRep.name}` : undefined,
      linkPath: `/appointments/${id}`,
      actorId: actor.id,
      context: {
        ASSIGNED_REP: [detail.salesRep.id],
        ASSIGNED_REP_BEFORE: [row.salesRepId],
        BOOKER: [row.bookedById],
      },
    });
    for (const requesterId of new Set(openRequests.map((request) => request.requestedById))) {
      await this.notifyRequesterDone(actor, detail, requesterId);
    }
    // All telemarketers share where every change of their appointments stands (12/9); the rep
    // already has N6. A rep moving their own appointment is not news for telemarketing.
    if (isTelemaSource(row.source)) {
      await this.notifyFollowUp(actor, detail, {
        title: `【${reasonLabel}済み】${detail.company.name}：${formatJstDateTime(new Date(detail.startsAt))} に変更しました`,
        toRep: false,
      });
    }
    return detail;
  }

  /**
   * 変更の対応 (12/9) when the change is not made on the spot:
   * - PENDING (モ変予定 / 先変予定): the date stays on the calendar, with a mark.
   * - ON_HOLD (調整待ち): the original date is given up. The plan leaves the calendar so the rep
   *   does not go, the slot is free for others, and it is not counted until a new date is set.
   * - KEPT (元の日程で確定): it stays on the original date after all.
   * A new date is set with the reschedule, which marks it 済み.
   */
  async setFollowUp(
    actor: Actor,
    id: string,
    command: FollowUpCommand,
  ): Promise<AppointmentDetail> {
    const row = await this.queries.loadRow(id);
    if (!this.policy.abilitiesFor(actor, factsOf(row)).followUp) {
      throw new ForbiddenError();
    }
    if (row.version !== command.expectedVersion) {
      throw new VersionConflictError();
    }
    const reason = command.reason ?? row.followUpReason;
    if (!reason) {
      throw new ValidationError({ reason: ['required'] });
    }
    if (command.state === FollowUpState.Kept && row.followUpState !== FollowUpState.Pending) {
      throw new InvalidStateError({ reason: 'not_pending' });
    }
    const hold = command.state === FollowUpState.OnHold;
    const now = new Date();
    const before = {
      status: row.status,
      followUpState: row.followUpState,
      followUpReason: row.followUpReason,
      ...snapshot(row),
    };
    const after = {
      status: hold ? AppointmentStatus.OnHold : row.status,
      followUpState: command.state,
      followUpReason: reason,
      note: command.note ?? null,
    };
    await this.prisma.$transaction(async (tx) => {
      const result = await tx.appointment.updateMany({
        where: { id, version: command.expectedVersion, status: AppointmentStatus.Scheduled },
        data: {
          followUpState: command.state,
          followUpReason: reason,
          followUpSince: now,
          followUpById: actor.id,
          followUpNote: command.note ?? null,
          version: { increment: 1 },
          ...(hold
            ? {
                status: AppointmentStatus.OnHold,
                // The new date needs its own day-before check, and the memo of the old call
                // goes with it (as when the date is changed).
                dayBeforeResult: null,
                dayBeforeNote: null,
                dayBeforeCheckedById: null,
                dayBeforeCheckedAt: null,
              }
            : {}),
        },
      });
      if (result.count === 0) {
        throw new VersionConflictError();
      }
      if (hold) {
        await this.dropCandidates(tx, id);
        await tx.schedulePlan.updateMany({
          where: { appointmentId: id },
          data: { deletedAt: now },
        });
      }
      if (command.state === FollowUpState.Kept) {
        // Nothing to move: a request from sales is answered by keeping the date.
        await tx.changeRequest.updateMany({
          where: { appointmentId: id, status: { in: ['REQUESTED', 'IN_PROGRESS'] } },
          data: { status: 'DONE', doneAt: now, handlerId: actor.id },
        });
      }
      await tx.appointmentChange.create({
        data: { appointmentId: id, changedById: actor.id, reason, before, after },
      });
    });
    await this.audit.record({
      action: AuditAction.AppointmentFollowUp,
      actorUserId: actor.id,
      targetType: 'appointment',
      targetId: id,
      before,
      after,
    });
    const detail = await this.queries.detail(actor, id);
    if (command.state === FollowUpState.Kept) {
      const requesters = row.changeRequests
        .filter((request) => request.status === 'REQUESTED' || request.status === 'IN_PROGRESS')
        .map((request) => request.requestedById);
      for (const requesterId of new Set(requesters)) {
        await this.notifyRequesterDone(actor, detail, requesterId);
      }
    }
    const label = followUpLabel({ state: command.state, reason });
    const when = formatJstDateTime(row.startsAt);
    const title = hold
      ? `【${label}】${detail.company.name}：${when} の予定はなくなりました（日程は調整中）`
      : command.state === FollowUpState.Kept
        ? `【${label}】${detail.company.name}：${when} のままです`
        : `【${label}】${detail.company.name}：${when}（あとで日程を変更します）`;
    // The rep is told on screen and by e-mail (N23), so nobody visits by mistake.
    await this.notifyFollowUp(actor, detail, {
      title,
      body: command.note ?? undefined,
      toRep: true,
    });
    return detail;
  }

  /**
   * N21: every change of 変更の対応 goes to all telemarketers on screen (12/9). N23: the rep,
   * if asked, on screen and by e-mail — a notice of its own so the rep's mail is switched
   * separately from the telemarketers' in 管理 → 通知の宛先.
   */
  private async notifyFollowUp(
    actor: Actor,
    detail: AppointmentDetail,
    notice: { title: string; body?: string; toRep: boolean },
  ): Promise<void> {
    const event = {
      title: notice.title,
      body: notice.body,
      linkPath: `/appointments/${detail.id}`,
      actorId: actor.id,
    };
    await this.notifications.notify({ code: NoticeCode.FollowUpChanged, ...event });
    if (notice.toRep) {
      await this.notifications.notify({
        code: NoticeCode.FollowUpToRep,
        ...event,
        context: { ASSIGNED_REP: [detail.salesRep.id] },
      });
    }
  }

  /**
   * Manual, confirmed cancellation (spec §7). The slot becomes free; the N8 e-mail is
   * prepared as a draft and sent manually from the preview.
   */
  async cancel(
    actor: Actor,
    id: string,
    command: CancelAppointmentRequest,
  ): Promise<AppointmentDetail> {
    const row = await this.queries.loadRow(id);
    if (!this.policy.abilitiesFor(actor, factsOf(row)).cancel) {
      throw new ForbiddenError();
    }
    await this.prisma.$transaction(async (tx) => {
      const result = await tx.appointment.updateMany({
        where: {
          id,
          version: command.expectedVersion,
          // 調整待ち that could not be set again is cancelled too (12/9).
          status: { in: [AppointmentStatus.Scheduled, AppointmentStatus.OnHold] },
        },
        data: {
          status: AppointmentStatus.Cancelled,
          cancelledAt: new Date(),
          cancelledById: actor.id,
          version: { increment: 1 },
        },
      });
      if (result.count === 0) {
        throw new VersionConflictError();
      }
      await this.dropCandidates(tx, id);
      await tx.schedulePlan.updateMany({
        where: { appointmentId: id },
        data: { deletedAt: new Date() },
      });
      await tx.changeRequest.updateMany({
        where: { appointmentId: id, status: { in: ['REQUESTED', 'IN_PROGRESS'] } },
        data: { status: 'DONE', doneAt: new Date(), handlerId: actor.id },
      });
      await tx.appointmentChange.create({
        data: {
          appointmentId: id,
          changedById: actor.id,
          before: { status: row.status, ...snapshot(row) },
          after: { status: AppointmentStatus.Cancelled, note: command.note ?? null },
        },
      });
    });
    await this.audit.record({
      action: AuditAction.AppointmentCancelled,
      actorUserId: actor.id,
      targetType: 'appointment',
      targetId: id,
      before: { status: row.status, ...snapshot(row) },
      after: { status: AppointmentStatus.Cancelled, note: command.note ?? null },
    });
    return this.queries.detail(actor, id);
  }

  private async notifyBooked(actor: Actor, detail: AppointmentDetail): Promise<void> {
    const when = formatJstDateTime(new Date(detail.startsAt));
    // Shared on screen with the rep the moment it is registered (spec §2-1). The N1 e-mail
    // is sent from the preview screen.
    await this.notifications.notifyUsers([detail.salesRep.id], {
      code: NoticeCode.Booking,
      title: `新しいアポ：${detail.company.name}（${when}）`,
      linkPath: `/appointments/${detail.id}`,
      actorId: actor.id,
    });
    if (detail.format === MeetingFormat.Online) {
      await this.notifications.notify({
        code: NoticeCode.MeetingLinkRequest,
        title: `会議リンクの発行をお願いします：${detail.company.name}（${when}）`,
        linkPath: `/appointments/${detail.id}`,
        actorId: actor.id,
        context: { ASSIGNED_REP: [detail.salesRep.id] },
      });
    }
  }

  private async notifyRequesterDone(actor: Actor, detail: AppointmentDetail, requesterId: string) {
    await this.notifications.notifyUsers([requesterId], {
      code: NoticeCode.ChangeRequested,
      title: `変更依頼に対応しました：${detail.company.name}`,
      linkPath: `/appointments/${detail.id}`,
      actorId: actor.id,
    });
  }

  /** A 最寄駅 changed from the appointment form shows in the company's change history. */
  private async recordStationChange(actor: Actor, change: StationChange | null): Promise<void> {
    if (!change) return;
    await this.audit.record({
      action: AuditAction.CompanyUpdated,
      actorUserId: actor.id,
      targetType: 'company',
      targetId: change.companyId,
      before: { nearestStation: change.before },
      after: { nearestStation: change.after },
    });
  }

  /** Existing-list and sales-booked appointments add the company to the register or link to it (spec §7). */
  private async resolveCompany(
    tx: Prisma.TransactionClient,
    actor: Actor,
    command: CreateAppointmentCommand,
  ): Promise<string> {
    if (command.companyId) {
      const exists = await tx.company.findUnique({
        where: { id: command.companyId },
        select: { id: true },
      });
      if (!exists) {
        throw new NotFoundError();
      }
      return exists.id;
    }
    const fields = command.company;
    if (!fields) {
      throw new ValidationError({ company: ['required'] });
    }
    const phoneDigits = phoneDigitsOf(fields.phone);
    const nameKey = normalizeCompanyName(fields.name);
    const match = await tx.company.findFirst({
      where: phoneDigits ? { nameKey, phoneDigits } : { nameKey },
      select: { id: true },
      orderBy: { createdAt: 'asc' },
    });
    if (match) {
      return match.id;
    }
    const created = await tx.company.create({
      data: {
        ...companyWriteData(fields),
        listName: command.listName ?? null,
        createdById: actor.id,
        isCallTarget: false,
      },
    });
    await this.audit.record({
      action: AuditAction.CompanyCreated,
      actorUserId: actor.id,
      targetType: 'company',
      targetId: created.id,
      after: { name: created.name, phone: created.phone, source: command.source },
    });
    return created.id;
  }

  private async assertSalesRep(userId: string): Promise<void> {
    const rep = await this.prisma.user.findFirst({
      where: {
        id: userId,
        status: 'ACTIVE',
        roles: { some: { appKey: APP_KEY, role: Role.Sales } },
      },
      select: { id: true },
    });
    if (!rep) {
      throw new ValidationError({ salesRepId: ['not_sales_rep'] });
    }
  }

  private mapOverlap(error: unknown): unknown {
    if (
      isExclusionViolation(error) ||
      (error instanceof Prisma.PrismaClientUnknownRequestError &&
        isExclusionViolation(error.message))
    ) {
      return new SlotUnavailableError([{ kind: 'OVERLAP', title: '', startsAt: '', endsAt: '' }]);
    }
    return error;
  }
}
