import { randomUUID } from 'node:crypto';
import type { internalMeetingRequestSchema, planRequestSchema } from '@telesales/shared';
import {
  addDays,
  APP_KEY,
  fromJst,
  isTelemaSource,
  jstDate,
  NoticeCode,
  OptionCategory,
  Permission,
  PLAN_TYPES_WITH_COMPANY,
  type PlanDto,
  planLabel,
  PlanStatus,
  Role,
  startOfJstDay,
  type ScheduleResponse,
  type SlotCheckResult,
  type TimeOffDto,
  type TimeOffRequest,
  formatJstDateTime,
} from '@telesales/shared';
import type { z } from 'zod';
import { AuditAction, type AuditLogger } from '../../domain/audit/AuditLogger.js';
import type { AccessPolicy, Actor } from '../../domain/access/AccessPolicy.js';
import type { Prisma, PrismaClient } from '../../generated/prisma/client.js';
import {
  ForbiddenError,
  InvalidStateError,
  NotFoundError,
  SlotUnavailableError,
  ValidationError,
} from '../../http/errors/AppError.js';
import { dateOnly, iso, toDbDate, userRef, userRefSelect } from '../../http/mappers.js';
import type { NotificationService } from '../notifications/NotificationService.js';
import type { SettingsService } from '../settings/SettingsService.js';
import type { SlotGuard } from './SlotGuard.js';

/** A repeated time band (e.g. テレマアポ停止) covers at most about three months. */
const MAX_TIME_OFF_DAYS = 92;
/** JST has no daylight saving, so a day is always 24 hours. */
const DAY_MS = 24 * 60 * 60 * 1000;

type PlanCommand = z.output<typeof planRequestSchema>;

const WEEK_MS = 7 * 24 * 60 * 60_000;
/** 社内の予定 are 社内 plans (plan type option INTERNAL). */
const MEETING_TYPE = 'INTERNAL';
type InternalMeetingCommand = z.output<typeof internalMeetingRequestSchema>;

const planInclude = {
  owner: userRefSelect,
  createdBy: userRefSelect,
  attendees: { include: { user: userRefSelect } },
  appointment: {
    select: {
      id: true,
      format: true,
      status: true,
      source: true,
      meetingUrl: true,
      visitAddress: true,
      contactName: true,
      contactDepartment: true,
      followUpState: true,
      followUpReason: true,
      company: { select: { name: true, address: true, nearestStation: true, department: true } },
    },
  },
} satisfies Prisma.SchedulePlanInclude;

type PlanRow = Prisma.SchedulePlanGetPayload<{ include: typeof planInclude }>;

/** Only visits and online meetings name another company. */
function companyOf(input: { type: string; companyName?: string | null }): string | null {
  return PLAN_TYPES_WITH_COMPANY.includes(input.type) ? (input.companyName ?? null) : null;
}

function planAudit(row: {
  title: string;
  type: string;
  startsAt: Date;
  endsAt: Date;
  ownerId: string;
  status: string;
}) {
  return {
    title: row.title,
    type: row.type,
    ownerId: row.ownerId,
    status: row.status,
    startsAt: iso(row.startsAt),
    endsAt: iso(row.endsAt),
  };
}

/**
 * ② The single sales schedule (spec §2-10): plans, attendees, time off and candidate dates.
 * Appointments appear here as plans but are only moved through the appointment itself.
 */
export class ScheduleService {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly guard: SlotGuard,
    private readonly policy: AccessPolicy,
    private readonly settings: SettingsService,
    private readonly notifications: NotificationService,
    private readonly audit: AuditLogger,
  ) {}

  async getSchedule(
    actor: Actor,
    from: string,
    to: string,
    userIds: string[],
  ): Promise<ScheduleResponse> {
    if (to < from || addDays(from, 62) < to) {
      throw new ValidationError({ to: ['invalid_range'] });
    }
    const rangeStart = fromJst(from);
    const rangeEnd = fromJst(addDays(to, 1));

    const day = toDbDate(from);
    const salesUsers = await this.prisma.user.findMany({
      where: { status: 'ACTIVE', roles: { some: { appKey: APP_KEY, role: Role.Sales } } },
      select: {
        id: true,
        name: true,
        // The rep's area in the 営業担当表, so the print can pick reps by region (11/11).
        areaRulesAsRep: {
          where: { validFrom: { lte: day }, OR: [{ validTo: null }, { validTo: { gte: day } }] },
          select: { prefecture: true },
        },
      },
      orderBy: [{ employeeNo: 'asc' }, { name: 'asc' }],
    });
    const salesIds = new Set(salesUsers.map((user) => user.id));
    const extra = userIds.filter((id) => !salesIds.has(id));
    const extraUsers = extra.length
      ? await this.prisma.user.findMany({
          where: { id: { in: extra } },
          select: { id: true, name: true },
        })
      : [];
    const people = [
      ...salesUsers.map(({ areaRulesAsRep, ...user }) => ({
        ...user,
        isSales: true,
        prefectures: [...new Set(areaRulesAsRep.map((rule) => rule.prefecture))],
      })),
      ...extraUsers.map((user) => ({ ...user, isSales: false, prefectures: [] })),
    ];
    const targetIds = userIds.length > 0 ? userIds : salesUsers.map((user) => user.id);

    const [plans, timeOff, holidays, locks, settings] = await Promise.all([
      this.prisma.schedulePlan.findMany({
        where: {
          deletedAt: null,
          startsAt: { lt: rangeEnd },
          endsAt: { gt: rangeStart },
          OR: [
            { ownerId: { in: targetIds } },
            { attendees: { some: { userId: { in: targetIds } } } },
          ],
        },
        include: planInclude,
        orderBy: { startsAt: 'asc' },
      }),
      this.prisma.timeOff.findMany({
        where: {
          deletedAt: null,
          userId: { in: targetIds },
          startsAt: { lt: rangeEnd },
          endsAt: { gt: rangeStart },
        },
        include: { user: userRefSelect, enteredBy: userRefSelect },
        orderBy: { startsAt: 'asc' },
      }),
      this.prisma.calendarDay.findMany({
        where: { date: { gte: toDbDate(from), lte: toDbDate(to) } },
        orderBy: { date: 'asc' },
      }),
      this.guard.activeLocks(actor.id, { salesRepIds: targetIds, from: rangeStart, to: rangeEnd }),
      this.settings.get(),
    ]);

    return {
      people,
      plans: plans.map((plan) => this.toPlanDto(actor, plan)),
      timeOff: timeOff.map((row) => this.toTimeOffDto(row)),
      holidays: holidays.map((day) => ({
        date: dateOnly(day.date),
        name: day.name,
        kind: day.kind,
      })),
      locks,
      travelBufferMinutes: settings.travelBufferMinutes,
    };
  }

  async getPlan(actor: Actor, id: string): Promise<PlanDto> {
    const row = await this.prisma.schedulePlan.findFirst({
      where: { id, deletedAt: null },
      include: planInclude,
    });
    if (!row) {
      throw new NotFoundError();
    }
    return this.toPlanDto(actor, row);
  }

  checkSlot(
    actor: Actor,
    input: {
      salesRepId: string;
      startsAt: Date;
      endsAt: Date;
      appointmentId?: string | null;
      kind: 'APPOINTMENT' | 'PLAN';
      planId?: string | null;
      holidayWork?: boolean;
      salesBooked?: boolean;
    },
  ): Promise<SlotCheckResult> {
    return this.guard.check({ ...input, actorId: actor.id });
  }

  async createPlan(actor: Actor, input: PlanCommand): Promise<PlanDto[]> {
    this.assertCanWritePlans(actor);
    // Only on one's own calendar; other reps join as 同席者 (11/18).
    if (!this.policy.canPlacePlan(actor, input.ownerId)) {
      throw new ForbiddenError();
    }
    await this.assertPlanType(input.type);
    const occurrences = this.occurrences(input);
    for (const occurrence of occurrences) {
      await this.assertPlanSlot(actor, input, occurrence.startsAt, occurrence.endsAt, null);
    }
    const seriesId = input.repeat && occurrences.length > 1 ? randomUUID() : null;
    // Several candidate dates are one group: confirming one of them removes the rest.
    const sharedGroup =
      input.status === PlanStatus.Tentative && (input.candidates?.length ?? 0) > 0
        ? (input.candidateGroupId ?? randomUUID())
        : null;
    const attendeeIds = [...new Set(input.attendeeIds)].filter((id) => id !== input.ownerId);

    const created = await this.prisma.$transaction(async (tx) => {
      const rows: PlanRow[] = [];
      for (const occurrence of occurrences) {
        rows.push(
          await tx.schedulePlan.create({
            data: {
              ownerId: input.ownerId,
              createdById: actor.id,
              type: input.type,
              title: input.title,
              companyName: companyOf(input),
              startsAt: occurrence.startsAt,
              endsAt: occurrence.endsAt,
              allDay: input.allDay,
              status: input.status,
              holidayWork: input.holidayWork,
              note: input.note ?? null,
              candidateGroupId:
                input.status === PlanStatus.Tentative
                  ? (sharedGroup ?? input.candidateGroupId ?? randomUUID())
                  : null,
              seriesId,
              recurrenceRule: input.repeat ? `WEEKLY;COUNT=${input.repeat.weeklyCount}` : null,
              attendees: { create: attendeeIds.map((userId) => ({ userId })) },
            },
            include: planInclude,
          }),
        );
      }
      return rows;
    });

    const [first] = created;
    if (!first) {
      return [];
    }
    await this.audit.record({
      action: AuditAction.PlanCreated,
      actorUserId: actor.id,
      targetType: 'plan',
      targetId: first.id,
      after: { ...planAudit(first), count: created.length, attendeeIds },
    });
    await this.notifyPlanChange(actor, first, 'added', attendeeIds);
    return created.map((row) => this.toPlanDto(actor, row));
  }

  async updatePlan(actor: Actor, id: string, input: PlanCommand): Promise<PlanDto> {
    const before = await this.prisma.schedulePlan.findFirst({
      where: { id, deletedAt: null },
      include: planInclude,
    });
    if (!before) {
      throw new NotFoundError();
    }
    if (!this.policy.canEditPlan(actor, before)) {
      throw new ForbiddenError();
    }
    // Cannot be handed over to another rep's calendar either (11/18).
    if (!this.policy.canPlacePlan(actor, input.ownerId)) {
      throw new ForbiddenError();
    }
    await this.assertPlanType(input.type);
    const startsAt = new Date(input.startsAt);
    const endsAt = new Date(input.endsAt);
    await this.assertPlanSlot(actor, input, startsAt, endsAt, id);
    const attendeeIds = [...new Set(input.attendeeIds)].filter(
      (userId) => userId !== input.ownerId,
    );
    const previousAttendees = new Set(before.attendees.map((attendee) => attendee.userId));

    const row = await this.prisma.$transaction(async (tx) => {
      await tx.planAttendee.deleteMany({ where: { planId: id } });
      return tx.schedulePlan.update({
        where: { id },
        data: {
          ownerId: input.ownerId,
          type: input.type,
          title: input.title,
          companyName: companyOf(input),
          startsAt,
          endsAt,
          allDay: input.allDay,
          status: input.status,
          holidayWork: input.holidayWork,
          note: input.note ?? null,
          candidateGroupId:
            input.status === PlanStatus.Tentative
              ? (before.candidateGroupId ?? input.candidateGroupId ?? randomUUID())
              : null,
          attendees: { create: attendeeIds.map((userId) => ({ userId })) },
        },
        include: planInclude,
      });
    });
    await this.audit.record({
      action: AuditAction.PlanUpdated,
      actorUserId: actor.id,
      targetType: 'plan',
      targetId: id,
      before: planAudit(before),
      after: planAudit(row),
    });
    await this.notifyPlanChange(
      actor,
      row,
      'changed',
      attendeeIds.filter((userId) => !previousAttendees.has(userId)),
    );
    return this.toPlanDto(actor, row);
  }

  async deletePlan(actor: Actor, id: string, wholeSeries: boolean): Promise<void> {
    const plan = await this.prisma.schedulePlan.findFirst({
      where: { id, deletedAt: null },
      include: planInclude,
    });
    if (!plan) {
      throw new NotFoundError();
    }
    if (!this.policy.canEditPlan(actor, plan)) {
      throw new ForbiddenError();
    }
    const now = new Date();
    await this.prisma.schedulePlan.updateMany({
      where:
        wholeSeries && plan.seriesId
          ? { seriesId: plan.seriesId, deletedAt: null, startsAt: { gte: plan.startsAt } }
          : { id },
      data: { deletedAt: now },
    });
    await this.audit.record({
      action: AuditAction.PlanDeleted,
      actorUserId: actor.id,
      targetType: 'plan',
      targetId: id,
      before: planAudit(plan),
      metadata: { wholeSeries },
    });
    await this.notifyPlanChange(actor, plan, 'deleted', []);
  }

  // ---- 社内の予定 (request 11/27): telemarketing puts one meeting on sales reps' calendars ----

  private assertCanArrangeMeetings(actor: Actor): void {
    if (!actor.can(Permission.ManageTelemaAppointments) && !this.policy.isAdmin(actor)) {
      throw new ForbiddenError();
    }
  }

  private async meetingRow(actor: Actor, id: string): Promise<PlanRow> {
    this.assertCanArrangeMeetings(actor);
    const plan = await this.prisma.schedulePlan.findFirst({
      where: { id, deletedAt: null, type: MEETING_TYPE, appointmentId: null },
      include: planInclude,
    });
    if (!plan) {
      throw new NotFoundError();
    }
    return plan;
  }

  /** Meetings from today on, soonest first. */
  async listMeetings(actor: Actor): Promise<PlanDto[]> {
    this.assertCanArrangeMeetings(actor);
    const rows = await this.prisma.schedulePlan.findMany({
      where: {
        deletedAt: null,
        type: MEETING_TYPE,
        appointmentId: null,
        endsAt: { gte: startOfJstDay(new Date()) },
        attendees: { some: {} },
      },
      include: planInclude,
      orderBy: { startsAt: 'asc' },
      take: 200,
    });
    return rows.map((row) => this.toPlanDto(actor, row));
  }

  async createMeeting(actor: Actor, input: InternalMeetingCommand): Promise<PlanDto> {
    this.assertCanArrangeMeetings(actor);
    await this.assertPlanType(MEETING_TYPE);
    const salesIds = [...new Set(input.salesIds)].filter((id) => id !== actor.id);
    const row = await this.prisma.schedulePlan.create({
      data: {
        ownerId: actor.id,
        createdById: actor.id,
        type: MEETING_TYPE,
        title: input.title,
        startsAt: new Date(input.startsAt),
        endsAt: new Date(input.endsAt),
        allDay: input.allDay,
        status: PlanStatus.Fixed,
        note: input.note ?? null,
        attendees: { create: salesIds.map((userId) => ({ userId })) },
      },
      include: planInclude,
    });
    await this.audit.record({
      action: AuditAction.PlanCreated,
      actorUserId: actor.id,
      targetType: 'plan',
      targetId: row.id,
      after: { ...planAudit(row), attendeeIds: salesIds, meeting: true },
    });
    await this.notifyPlanChange(actor, row, 'added', salesIds);
    return this.toPlanDto(actor, row);
  }

  async updateMeeting(actor: Actor, id: string, input: InternalMeetingCommand): Promise<PlanDto> {
    const before = await this.meetingRow(actor, id);
    const salesIds = [...new Set(input.salesIds)].filter((userId) => userId !== before.ownerId);
    const had = new Set(before.attendees.map((attendee) => attendee.userId));
    const row = await this.prisma.schedulePlan.update({
      where: { id },
      data: {
        title: input.title,
        startsAt: new Date(input.startsAt),
        endsAt: new Date(input.endsAt),
        allDay: input.allDay,
        note: input.note ?? null,
        attendees: { deleteMany: {}, create: salesIds.map((userId) => ({ userId })) },
      },
      include: planInclude,
    });
    await this.audit.record({
      action: AuditAction.PlanUpdated,
      actorUserId: actor.id,
      targetType: 'plan',
      targetId: id,
      before: { ...planAudit(before), attendeeIds: [...had] },
      after: { ...planAudit(row), attendeeIds: salesIds },
    });
    await this.notifyPlanChange(
      actor,
      row,
      'changed',
      salesIds.filter((userId) => !had.has(userId)),
    );
    await this.notifyMeetingPeople(
      actor,
      row,
      '変更',
      salesIds.filter((userId) => had.has(userId)),
    );
    return this.toPlanDto(actor, row);
  }

  /** The reps already on a meeting hear when it moves or is called off. */
  private async notifyMeetingPeople(
    actor: Actor,
    plan: PlanRow,
    label: '変更' | '削除',
    userIds: string[],
  ) {
    if (userIds.length === 0) return;
    await this.notifications.notifyUsers(userIds, {
      code: NoticeCode.PlanChangedByOther,
      title: `社内の予定が${label}されました：${planLabel(plan)}（${formatJstDateTime(plan.startsAt)}）`,
      linkPath: `/schedule?date=${jstDate(plan.startsAt)}`,
      actorId: actor.id,
    });
  }

  async deleteMeeting(actor: Actor, id: string): Promise<void> {
    const plan = await this.meetingRow(actor, id);
    await this.prisma.schedulePlan.update({ where: { id }, data: { deletedAt: new Date() } });
    await this.audit.record({
      action: AuditAction.PlanDeleted,
      actorUserId: actor.id,
      targetType: 'plan',
      targetId: id,
      before: planAudit(plan),
      metadata: { meeting: true },
    });
    await this.notifyMeetingPeople(
      actor,
      plan,
      '削除',
      plan.attendees.map((attendee) => attendee.userId),
    );
  }

  /** Confirm one tentative candidate; the other candidates of the group are removed. */
  async confirmCandidate(actor: Actor, planId: string): Promise<PlanDto> {
    const plan = await this.prisma.schedulePlan.findFirst({
      where: { id: planId, deletedAt: null },
      include: planInclude,
    });
    if (!plan) {
      throw new NotFoundError();
    }
    if (plan.status !== PlanStatus.Tentative) {
      throw new InvalidStateError({ reason: 'not_tentative' });
    }
    // 候補日 of a self-booked 仮予定アポ (11/16): the appointment's own plan anchors the group.
    // Confirming another candidate moves the appointment (and its plan) to that time.
    const anchor =
      !plan.appointmentId && plan.candidateGroupId
        ? await this.prisma.schedulePlan.findFirst({
            where: {
              candidateGroupId: plan.candidateGroupId,
              appointmentId: { not: null },
              deletedAt: null,
            },
            include: planInclude,
          })
        : null;
    if (!this.policy.canConfirmPlan(actor, anchor ?? plan)) {
      throw new ForbiddenError();
    }
    if (anchor?.appointmentId) {
      const appointmentId = anchor.appointmentId;
      const moved = await this.prisma.$transaction(async (tx) => {
        await tx.schedulePlan.updateMany({
          where: {
            candidateGroupId: plan.candidateGroupId,
            id: { not: anchor.id },
            deletedAt: null,
          },
          data: { deletedAt: new Date() },
        });
        await tx.appointment.update({
          where: { id: appointmentId },
          data: { startsAt: plan.startsAt, endsAt: plan.endsAt, version: { increment: 1 } },
        });
        return tx.schedulePlan.update({
          where: { id: anchor.id },
          data: {
            status: PlanStatus.Fixed,
            candidateGroupId: null,
            startsAt: plan.startsAt,
            endsAt: plan.endsAt,
          },
          include: planInclude,
        });
      });
      await this.audit.record({
        action: AuditAction.PlanUpdated,
        actorUserId: actor.id,
        targetType: 'plan',
        targetId: anchor.id,
        before: planAudit(anchor),
        after: planAudit(moved),
        metadata: { confirmedCandidate: true, candidatePlanId: plan.id, appointmentId },
      });
      return this.toPlanDto(actor, moved);
    }
    const row = await this.prisma.$transaction(async (tx) => {
      if (plan.candidateGroupId) {
        await tx.schedulePlan.updateMany({
          where: { candidateGroupId: plan.candidateGroupId, id: { not: planId }, deletedAt: null },
          data: { deletedAt: new Date() },
        });
      }
      return tx.schedulePlan.update({
        where: { id: planId },
        data: { status: PlanStatus.Fixed, candidateGroupId: null },
        include: planInclude,
      });
    });
    await this.audit.record({
      action: AuditAction.PlanUpdated,
      actorUserId: actor.id,
      targetType: 'plan',
      targetId: planId,
      before: planAudit(plan),
      after: planAudit(row),
      metadata: { confirmedCandidate: true },
    });
    return this.toPlanDto(actor, row);
  }

  async createTimeOff(actor: Actor, input: TimeOffRequest): Promise<TimeOffDto> {
    if (!this.policy.canEditTimeOff(actor)) {
      throw new ForbiddenError();
    }
    const startsAt = new Date(input.startsAt);
    const endsAt = new Date(input.endsAt);
    if (endsAt <= startsAt) {
      throw new SlotUnavailableError([{ kind: 'INVALID_TIME' }]);
    }
    // 「この日まで毎日」: the same time band on every day up to repeatUntil, one row per day.
    const firstDay = jstDate(startsAt);
    const days: number[] = [0];
    if (input.repeatUntil && !input.allDay) {
      if (
        input.repeatUntil < firstDay ||
        addDays(firstDay, MAX_TIME_OFF_DAYS) < input.repeatUntil
      ) {
        throw new ValidationError({ repeatUntil: ['invalid_range'] });
      }
      for (
        let day = addDays(firstDay, 1), n = 1;
        day <= input.repeatUntil;
        day = addDays(day, 1), n++
      ) {
        days.push(n);
      }
    }
    const rows = await this.prisma.$transaction(
      days.map((offset) =>
        this.prisma.timeOff.create({
          data: {
            userId: input.userId,
            enteredById: actor.id,
            kind: input.kind,
            startsAt: new Date(startsAt.getTime() + offset * DAY_MS),
            endsAt: new Date(endsAt.getTime() + offset * DAY_MS),
            allDay: input.allDay ?? false,
            note: input.note ?? null,
          },
          include: { user: userRefSelect, enteredBy: userRefSelect },
        }),
      ),
    );
    const [row] = rows;
    if (!row) {
      throw new ValidationError({ startsAt: ['required'] });
    }
    await this.audit.record({
      action: AuditAction.TimeOffCreated,
      actorUserId: actor.id,
      targetType: 'time_off',
      targetId: row.id,
      after: {
        userId: row.userId,
        kind: row.kind,
        startsAt: iso(row.startsAt),
        endsAt: iso(row.endsAt),
        ...(rows.length > 1 ? { repeatUntil: input.repeatUntil, days: rows.length } : {}),
      },
    });
    if (row.userId !== actor.id) {
      await this.notifications.notify({
        code: NoticeCode.PlanChangedByOther,
        title: `${row.enteredBy.name}さんがお休みを入力しました：${formatJstDateTime(row.startsAt)}`,
        linkPath: `/schedule?date=${jstDate(row.startsAt)}`,
        actorId: actor.id,
        context: { PLAN_OWNER: [row.userId] },
      });
    }
    return this.toTimeOffDto(row);
  }

  async deleteTimeOff(actor: Actor, id: string): Promise<void> {
    if (!this.policy.canEditTimeOff(actor)) {
      throw new ForbiddenError();
    }
    const row = await this.prisma.timeOff.findFirst({ where: { id, deletedAt: null } });
    if (!row) {
      throw new NotFoundError();
    }
    await this.prisma.timeOff.update({ where: { id }, data: { deletedAt: new Date() } });
    await this.audit.record({
      action: AuditAction.TimeOffDeleted,
      actorUserId: actor.id,
      targetType: 'time_off',
      targetId: id,
      before: {
        userId: row.userId,
        kind: row.kind,
        startsAt: iso(row.startsAt),
        endsAt: iso(row.endsAt),
      },
    });
  }

  toPlanDto(actor: Actor, row: PlanRow): PlanDto {
    return {
      id: row.id,
      owner: userRef(row.owner),
      createdBy: userRef(row.createdBy),
      type: row.type,
      title: row.title,
      companyName: row.companyName,
      startsAt: iso(row.startsAt),
      endsAt: iso(row.endsAt),
      allDay: row.allDay,
      status: row.status,
      holidayWork: row.holidayWork,
      note: row.note,
      candidateGroupId: row.candidateGroupId,
      seriesId: row.seriesId,
      attendees: row.attendees.map((attendee) => userRef(attendee.user)),
      appointment: row.appointment
        ? {
            id: row.appointment.id,
            companyName: row.appointment.company.name,
            format: row.appointment.format,
            status: row.appointment.status,
            isTelema: isTelemaSource(row.appointment.source),
            meetingUrl: row.appointment.meetingUrl,
            // The visit's own details first, then what the company register holds.
            address: row.appointment.visitAddress ?? row.appointment.company.address,
            nearestStation: row.appointment.company.nearestStation,
            department: row.appointment.contactDepartment ?? row.appointment.company.department,
            contactName: row.appointment.contactName,
            followUp: row.appointment.followUpState
              ? { state: row.appointment.followUpState, reason: row.appointment.followUpReason }
              : null,
          }
        : null,
      canEdit: this.policy.canEditPlan(actor, row),
      canConfirm: row.status === PlanStatus.Tentative && this.policy.canConfirmPlan(actor, row),
    };
  }

  private toTimeOffDto(
    row: Prisma.TimeOffGetPayload<{
      include: { user: typeof userRefSelect; enteredBy: typeof userRefSelect };
    }>,
  ): TimeOffDto {
    return {
      id: row.id,
      user: userRef(row.user),
      enteredBy: userRef(row.enteredBy),
      kind: row.kind,
      startsAt: iso(row.startsAt),
      endsAt: iso(row.endsAt),
      allDay: row.allDay,
      note: row.note,
    };
  }

  private assertCanWritePlans(actor: Actor): void {
    if (!this.policy.canWritePlans(actor)) {
      throw new ForbiddenError();
    }
  }

  private async assertPlanType(type: string): Promise<void> {
    const option = await this.prisma.optionItem.findUnique({
      where: { category_code: { category: OptionCategory.PlanType, code: type } },
    });
    if (!option?.isActive) {
      throw new ValidationError({ type: ['invalid_option'] });
    }
  }

  private async assertPlanSlot(
    actor: Actor,
    input: PlanCommand,
    startsAt: Date,
    endsAt: Date,
    planId: string | null,
  ) {
    const result = await this.guard.check({
      salesRepId: input.ownerId,
      startsAt,
      endsAt,
      actorId: actor.id,
      kind: 'PLAN',
      planId,
      holidayWork: input.holidayWork,
    });
    if (!result.ok) {
      throw new SlotUnavailableError(result.problems);
    }
  }

  private occurrences(input: PlanCommand): { startsAt: Date; endsAt: Date }[] {
    const startsAt = new Date(input.startsAt);
    const endsAt = new Date(input.endsAt);
    if (input.status === PlanStatus.Tentative && input.candidates?.length) {
      return [
        { startsAt, endsAt },
        ...input.candidates.map((slot) => ({
          startsAt: new Date(slot.startsAt),
          endsAt: new Date(slot.endsAt),
        })),
      ];
    }
    const count = input.repeat?.weeklyCount ?? 1;
    return Array.from({ length: count }, (_, index) => ({
      startsAt: new Date(startsAt.getTime() + index * WEEK_MS),
      endsAt: new Date(endsAt.getTime() + index * WEEK_MS),
    }));
  }

  /** N9 for new attendees; N10 when someone other than the owner changes the plan. */
  private async notifyPlanChange(
    actor: Actor,
    plan: PlanRow,
    verb: 'added' | 'changed' | 'deleted',
    newAttendeeIds: string[],
  ) {
    const when = formatJstDateTime(plan.startsAt);
    const link = `/schedule?date=${jstDate(plan.startsAt)}`;
    if (newAttendeeIds.length > 0 && verb !== 'deleted') {
      await this.notifications.notify({
        code: NoticeCode.AddedAsAttendee,
        title: `同席者に入りました：${planLabel(plan)}（${when}）`,
        linkPath: link,
        actorId: actor.id,
        context: { ATTENDEES: newAttendeeIds },
      });
    }
    if (plan.ownerId !== actor.id) {
      const label = { added: '追加', changed: '変更', deleted: '削除' }[verb];
      await this.notifications.notify({
        code: NoticeCode.PlanChangedByOther,
        title: `予定が${label}されました：${planLabel(plan)}（${when}）`,
        linkPath: link,
        actorId: actor.id,
        context: { PLAN_OWNER: [plan.ownerId] },
      });
    }
  }
}
