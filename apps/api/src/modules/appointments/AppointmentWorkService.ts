import type { meetingResultRequestSchema } from '@telesales/shared';
import {
  type AppointmentDetail,
  AppointmentStatus,
  type ChangeRequestDto,
  type DayBeforeCheckRequest,
  formatJstDateTime,
  isTelemaSource,
  NoticeCode,
} from '@telesales/shared';
import type { z } from 'zod';
import { AuditAction, type AuditLogger } from '../../domain/audit/AuditLogger.js';
import type { AccessPolicy, Actor } from '../../domain/access/AccessPolicy.js';
import type { Clock } from '../../domain/Clock.js';
import type { Prisma, PrismaClient } from '../../generated/prisma/client.js';
import { ForbiddenError, InvalidStateError, NotFoundError } from '../../http/errors/AppError.js';
import { iso, toDbDate, userRefSelect } from '../../http/mappers.js';
import type { FileService, UploadedFile } from '../files/FileService.js';
import type { NotificationService } from '../notifications/NotificationService.js';
import { toChangeRequestDto } from './appointmentMapping.js';
import { type AppointmentQueryService, factsOf } from './AppointmentQueryService.js';

/** The date and 変更の対応 before a change, for the appointment's 経過 (12/9). */
function followUpSnapshot(row: {
  startsAt: Date;
  endsAt: Date;
  followUpState: string | null;
  followUpReason: string | null;
}) {
  return {
    startsAt: iso(row.startsAt),
    endsAt: iso(row.endsAt),
    followUpState: row.followUpState,
    followUpReason: row.followUpReason,
  };
}

type MeetingResultCommand = z.output<typeof meetingResultRequestSchema>;

/**
 * Work on one appointment after it is booked: the rep's confirmation, meeting link,
 * preparation, meeting result and next action, change requests and day-before checks.
 * Everything hangs off the same appointment in time order (spec §2-2).
 */
export class AppointmentWorkService {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly policy: AccessPolicy,
    private readonly queries: AppointmentQueryService,
    private readonly files: FileService,
    private readonly notifications: NotificationService,
    private readonly audit: AuditLogger,
    private readonly clock: Clock,
  ) {}

  async confirm(actor: Actor, id: string): Promise<AppointmentDetail> {
    const row = await this.queries.loadRow(id);
    if (!this.policy.abilitiesFor(actor, factsOf(row)).confirm) {
      throw new ForbiddenError();
    }
    if (!row.salesConfirmedAt) {
      await this.prisma.appointment.update({
        where: { id },
        data: { salesConfirmedAt: this.clock.now() },
      });
      await this.audit.record({
        action: AuditAction.AppointmentConfirmed,
        actorUserId: actor.id,
        targetType: 'appointment',
        targetId: id,
      });
    }
    return this.queries.detail(actor, id);
  }

  async setMeetingUrl(
    actor: Actor,
    id: string,
    meetingUrl: string | null,
  ): Promise<AppointmentDetail> {
    const row = await this.queries.loadRow(id);
    if (!this.policy.abilitiesFor(actor, factsOf(row)).editMeetingUrl) {
      throw new ForbiddenError();
    }
    await this.prisma.appointment.update({ where: { id }, data: { meetingUrl } });
    await this.audit.record({
      action: AuditAction.AppointmentUpdated,
      actorUserId: actor.id,
      targetType: 'appointment',
      targetId: id,
      before: { meetingUrl: row.meetingUrl },
      after: { meetingUrl },
    });
    return this.queries.detail(actor, id);
  }

  /** Notes and files; later the place for AI-generated materials (spec §2-6). */
  async addPreparation(
    actor: Actor,
    id: string,
    note: string | null,
    uploads: UploadedFile[],
  ): Promise<AppointmentDetail> {
    const row = await this.queries.loadRow(id);
    if (!this.policy.abilitiesFor(actor, factsOf(row)).addPreparation) {
      throw new ForbiddenError();
    }
    if (!note && uploads.length === 0) {
      throw new InvalidStateError({ reason: 'empty' });
    }
    const stored = [];
    for (const upload of uploads) {
      stored.push(await this.files.store(upload, actor.id));
    }
    const preparation = await this.prisma.appointmentPreparation.create({
      data: {
        appointmentId: id,
        authorId: actor.id,
        note,
        attachments: { create: stored.map((file) => ({ fileId: file.id })) },
      },
    });
    await this.audit.record({
      action: AuditAction.PreparationAdded,
      actorUserId: actor.id,
      targetType: 'appointment',
      targetId: id,
      after: {
        preparationId: preparation.id,
        note,
        files: stored.map((file) => file.originalName),
      },
    });
    return this.queries.detail(actor, id);
  }

  /** Can this user download a file attached to the appointment? Everyone involved can view. */
  async preparationFile(id: string, fileId: string) {
    const attachment = await this.prisma.preparationAttachment.findFirst({
      where: { fileId, preparation: { appointmentId: id } },
    });
    const sourceFile = await this.prisma.appointmentSourceFile.findFirst({
      where: { appointmentId: id, fileId },
      select: { id: true },
    });
    if (!attachment && !sourceFile) {
      throw new NotFoundError();
    }
    return this.files.read(fileId);
  }

  /** Sales enter the meeting result and the next action (spec §2-4); the booker and viewers are told (N16). */
  async addResult(
    actor: Actor,
    id: string,
    command: MeetingResultCommand,
  ): Promise<AppointmentDetail> {
    const row = await this.queries.loadRow(id);
    if (!this.policy.abilitiesFor(actor, factsOf(row)).addResult) {
      throw new ForbiddenError();
    }
    const result = await this.prisma.$transaction(async (tx) => {
      const created = await tx.meetingResult.create({
        data: {
          appointmentId: id,
          authorId: actor.id,
          visitedOn: toDbDate(command.visitedOn),
          attendee: command.attendee,
          discussion: command.discussion,
          response: command.response,
          dealStatus: command.dealStatus,
          nextAction: command.nextAction,
          nextActionDate: command.nextActionDate ? toDbDate(command.nextActionDate) : null,
        },
      });
      if (row.status === AppointmentStatus.Scheduled) {
        await tx.appointment.update({
          where: { id },
          data: { status: AppointmentStatus.Completed, version: { increment: 1 } },
        });
      }
      return created;
    });
    await this.audit.record({
      action: AuditAction.MeetingResultAdded,
      actorUserId: actor.id,
      targetType: 'appointment',
      targetId: id,
      after: { resultId: result.id, ...command },
    });
    await this.notifications.notify({
      code: NoticeCode.MeetingResultPosted,
      title: `打ち合わせ結果が入りました：${row.company.name}`,
      body: command.nextAction ? `次回アクション：${command.nextAction}` : undefined,
      linkPath: `/appointments/${id}`,
      actorId: actor.id,
      context: { BOOKER: [row.bookedById] },
    });
    return this.queries.detail(actor, id);
  }

  /** Sales cannot change a telemarketing appointment; they ask, and all telemarketers are told (N7). */
  async requestChange(actor: Actor, id: string, message: string): Promise<AppointmentDetail> {
    const row = await this.queries.loadRow(id);
    if (!this.policy.abilitiesFor(actor, factsOf(row)).requestChange) {
      throw new ForbiddenError();
    }
    const request = await this.prisma.$transaction(async (tx) => {
      const created = await tx.changeRequest.create({
        data: { appointmentId: id, requestedById: actor.id, message },
      });
      // A request from sales makes it モ変予定 (12/9), also after an earlier change was done.
      await tx.appointment.update({
        where: { id },
        data: {
          followUpState: 'PENDING',
          followUpReason: 'OUR_SIDE',
          followUpSince: this.clock.now(),
          followUpById: actor.id,
          followUpNote: message.slice(0, 1000),
        },
      });
      await tx.appointmentChange.create({
        data: {
          appointmentId: id,
          changedById: actor.id,
          reason: 'OUR_SIDE',
          before: followUpSnapshot(row),
          after: {
            followUpState: 'PENDING',
            followUpReason: 'OUR_SIDE',
            note: `営業からの変更依頼：${message}`.slice(0, 1000),
          },
        },
      });
      return created;
    });
    await this.audit.record({
      action: AuditAction.ChangeRequestUpdated,
      actorUserId: actor.id,
      targetType: 'change_request',
      targetId: request.id,
      after: { appointmentId: id, status: request.status, message },
    });
    await this.notifications.notify({
      code: NoticeCode.ChangeRequested,
      title: `変更依頼：${row.company.name}（${formatJstDateTime(row.startsAt)}）`,
      body: message,
      linkPath: `/appointments/change-requests`,
      actorId: actor.id,
    });
    return this.queries.detail(actor, id);
  }

  /** 「対応する」: one telemarketer takes the request; the status is visible to sales. */
  async takeChangeRequest(actor: Actor, requestId: string): Promise<ChangeRequestDto> {
    const request = await this.prisma.changeRequest.findUnique({
      where: { id: requestId },
      include: { appointment: { select: { source: true } } },
    });
    if (!request || !isTelemaSource(request.appointment.source)) {
      throw new NotFoundError();
    }
    const result = await this.prisma.changeRequest.updateMany({
      where: { id: requestId, status: 'REQUESTED' },
      data: { status: 'IN_PROGRESS', handlerId: actor.id, takenAt: this.clock.now() },
    });
    if (result.count === 0) {
      throw new InvalidStateError({ reason: 'already_taken' });
    }
    return this.changeRequestAudit(actor, requestId, request.status);
  }

  /** Done without a time change (e.g. only the details changed). */
  async completeChangeRequest(actor: Actor, requestId: string): Promise<ChangeRequestDto> {
    const request = await this.prisma.changeRequest.findUnique({ where: { id: requestId } });
    if (!request) {
      throw new NotFoundError();
    }
    const result = await this.prisma.changeRequest.updateMany({
      where: { id: requestId, status: { in: ['REQUESTED', 'IN_PROGRESS'] } },
      data: { status: 'DONE', handlerId: request.handlerId ?? actor.id, doneAt: this.clock.now() },
    });
    if (result.count === 0) {
      throw new InvalidStateError({ reason: 'already_done' });
    }
    // Done without moving the date: the モ変予定 stays on its date (12/9: 元の日程で確定).
    await this.recordFollowUpChange(actor, request.appointmentId, {
      where: { followUpState: 'PENDING', status: 'SCHEDULED' },
      state: 'KEPT',
      note: '変更依頼に「変更なしで完了」',
    });
    await this.notifications.notifyUsers([request.requestedById], {
      code: NoticeCode.ChangeRequested,
      title: '変更依頼に対応しました',
      linkPath: `/appointments/${request.appointmentId}`,
      actorId: actor.id,
    });
    return this.changeRequestAudit(actor, requestId, request.status);
  }

  async withdrawChangeRequest(actor: Actor, requestId: string): Promise<ChangeRequestDto> {
    const request = await this.prisma.changeRequest.findUnique({ where: { id: requestId } });
    if (!request) {
      throw new NotFoundError();
    }
    if (request.requestedById !== actor.id && !this.policy.isAdmin(actor)) {
      throw new ForbiddenError();
    }
    const result = await this.prisma.changeRequest.updateMany({
      where: { id: requestId, status: 'REQUESTED' },
      data: { status: 'WITHDRAWN' },
    });
    if (result.count === 0) {
      throw new InvalidStateError({ reason: 'already_taken' });
    }
    // The モ変予定 the request made is taken back with it (12/9). Once a telemarketer has set
    // 変更の対応 themselves, it is theirs and stays.
    await this.recordFollowUpChange(actor, request.appointmentId, {
      where: { followUpState: 'PENDING', followUpById: request.requestedById },
      state: null,
      note: '変更依頼を取り下げ',
    });
    return this.changeRequestAudit(actor, requestId, request.status);
  }

  /** Confirmed / not reached / changed, and who checked (spec §7). */
  async recordDayBefore(
    actor: Actor,
    id: string,
    command: DayBeforeCheckRequest,
  ): Promise<AppointmentDetail> {
    const row = await this.queries.loadRow(id);
    if (!this.policy.abilitiesFor(actor, factsOf(row)).dayBeforeCheck) {
      throw new ForbiddenError();
    }
    // Each check replaces the memo: a result chosen without one clears the old memo, so a
    // memo never shows next to a result it was not written for.
    const note = command.note?.trim() || null;
    await this.prisma.appointment.update({
      where: { id },
      data: {
        dayBeforeResult: command.result,
        dayBeforeNote: note,
        dayBeforeCheckedById: actor.id,
        dayBeforeCheckedAt: this.clock.now(),
      },
    });
    await this.audit.record({
      action: AuditAction.DayBeforeChecked,
      actorUserId: actor.id,
      targetType: 'appointment',
      targetId: id,
      before: { dayBeforeResult: row.dayBeforeResult, dayBeforeNote: row.dayBeforeNote },
      after: { dayBeforeResult: command.result, dayBeforeNote: note },
    });
    return this.queries.detail(actor, id);
  }

  /**
   * Changes 変更の対応 when the appointment is still as expected, and writes it to the
   * appointment's 経過 (12/9: who changed it, when, and what it became).
   */
  private async recordFollowUpChange(
    actor: Actor,
    appointmentId: string,
    change: {
      where: Prisma.AppointmentWhereInput;
      state: 'KEPT' | null;
      note: string;
    },
  ): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const row = await tx.appointment.findFirst({
        where: { id: appointmentId, ...change.where },
        select: {
          startsAt: true,
          endsAt: true,
          followUpState: true,
          followUpReason: true,
        },
      });
      if (!row) return;
      const now = this.clock.now();
      await tx.appointment.update({
        where: { id: appointmentId },
        data:
          change.state === null
            ? {
                followUpState: null,
                followUpReason: null,
                followUpSince: null,
                followUpById: null,
                followUpNote: null,
              }
            : { followUpState: change.state, followUpSince: now, followUpById: actor.id },
      });
      await tx.appointmentChange.create({
        data: {
          appointmentId,
          changedById: actor.id,
          reason: row.followUpReason,
          before: followUpSnapshot(row),
          after: {
            followUpState: change.state,
            followUpReason: change.state ? row.followUpReason : null,
            note: change.note,
          },
        },
      });
    });
  }

  private async changeRequestAudit(
    actor: Actor,
    requestId: string,
    beforeStatus: string,
  ): Promise<ChangeRequestDto> {
    const row = await this.prisma.changeRequest.findUniqueOrThrow({
      where: { id: requestId },
      include: { requestedBy: userRefSelect, handler: userRefSelect },
    });
    await this.audit.record({
      action: AuditAction.ChangeRequestUpdated,
      actorUserId: actor.id,
      targetType: 'change_request',
      targetId: requestId,
      before: { status: beforeStatus },
      after: { status: row.status },
    });
    return toChangeRequestDto(row);
  }
}
