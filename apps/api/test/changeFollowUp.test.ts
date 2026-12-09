import { followUpLabel, followUpRequestSchema, Permission } from '@telesales/shared';
import { describe, expect, it } from 'vitest';
import { reasonOfMark, withoutMark } from '../src/cli/cleanFollowUpMarks.js';
import { AccessPolicy, type Actor } from '../src/domain/access/AccessPolicy.js';
import type { AuditLogger } from '../src/domain/audit/AuditLogger.js';
import type { PrismaClient } from '../src/generated/prisma/client.js';
import { AppointmentBookingService } from '../src/modules/appointments/AppointmentBookingService.js';
import { AppointmentWorkService } from '../src/modules/appointments/AppointmentWorkService.js';
import type { AppointmentQueryService } from '../src/modules/appointments/AppointmentQueryService.js';
import { ScheduledJobs } from '../src/modules/jobs/ScheduledJobs.js';
import type {
  NoticeEvent,
  NotificationService,
} from '../src/modules/notifications/NotificationService.js';
import type { SlotGuard } from '../src/modules/schedule/SlotGuard.js';

const TELEMA = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const REP = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const SALES = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

function actor(id: string, ...permissions: string[]): Actor {
  return {
    id,
    can: (permission: string) => permissions.includes(permission),
    hasRole: () => false,
  } as unknown as Actor;
}

const telema = actor(TELEMA, Permission.ManageTelemaAppointments);

function appointmentRow(fields: Record<string, unknown> = {}) {
  return {
    id: 'appt-1',
    companyId: 'co-1',
    source: 'CALL_STATUS',
    status: 'SCHEDULED',
    salesRepId: REP,
    bookedById: TELEMA,
    startsAt: new Date('2026-12-21T01:00:00.000Z'),
    endsAt: new Date('2026-12-21T01:30:00.000Z'),
    version: 3,
    followUpState: null,
    followUpReason: null,
    salesRep: { id: REP, name: '営業 一郎' },
    company: { name: '試験工業株式会社' },
    plan: { attendees: [] },
    changeRequests: [] as { id: string; status: string; requestedById: string }[],
    ...fields,
  };
}

/** A booking service over a fake database that records every write. */
function setup(row: ReturnType<typeof appointmentRow>) {
  const writes: { model: string; op: string; args: Record<string, unknown> }[] = [];
  const notices: NoticeEvent[] = [];
  const record =
    (model: string, op: string, result: unknown = { count: 1 }) =>
    async (args: Record<string, unknown>) => {
      writes.push({ model, op, args });
      return result;
    };
  const tx = {
    appointment: { updateMany: record('appointment', 'updateMany') },
    schedulePlan: {
      updateMany: record('schedulePlan', 'updateMany'),
      findUnique: async () => null,
    },
    changeRequest: { updateMany: record('changeRequest', 'updateMany') },
    appointmentChange: { create: record('appointmentChange', 'create', {}) },
    user: { findUniqueOrThrow: async () => ({ id: REP, name: '営業 一郎' }) },
  };
  const prisma = {
    user: { findFirst: async () => ({ id: REP }) },
    $transaction: async (fn: (t: typeof tx) => Promise<unknown>) => fn(tx),
  } as unknown as PrismaClient;
  const detail = {
    id: row.id,
    company: { name: row.company.name },
    salesRep: { id: REP, name: '営業 一郎' },
    startsAt: '2026-12-24T05:00:00.000Z',
    endsAt: '2026-12-24T05:30:00.000Z',
  };
  const queries = {
    loadRow: async () => row,
    detail: async () => detail,
  } as unknown as AppointmentQueryService;
  const guard = {
    lockRep: async () => undefined,
    check: async () => ({ ok: true, problems: [], warnings: [] }),
    releaseFor: async () => undefined,
  } as unknown as SlotGuard;
  const notifications = {
    notify: async (event: NoticeEvent) => void notices.push(event),
    notifyUsers: async (_ids: string[], event: NoticeEvent) => void notices.push(event),
  } as unknown as NotificationService;
  const service = new AppointmentBookingService(
    prisma,
    guard,
    new AccessPolicy(),
    queries,
    notifications,
    { record: async () => undefined } as unknown as AuditLogger,
  );
  return { service, writes, notices };
}

describe('変更の対応 labels (12/9)', () => {
  it('names each state with モ変 / 先変', () => {
    expect(followUpLabel({ state: 'PENDING', reason: 'OUR_SIDE' })).toBe('モ変予定');
    expect(followUpLabel({ state: 'ON_HOLD', reason: 'CUSTOMER_SIDE' })).toBe('先変調整待ち');
    expect(followUpLabel({ state: 'DONE', reason: 'OUR_SIDE' })).toBe('モ変済み');
    expect(followUpLabel({ state: 'KEPT', reason: 'CUSTOMER_SIDE' })).toBe(
      '元の日程で確定（先変）',
    );
  });

  it('does not accept 済み from the request: that is the date change', () => {
    const base = { expectedVersion: 1, reason: 'OUR_SIDE' };
    expect(followUpRequestSchema.safeParse({ ...base, state: 'PENDING' }).success).toBe(true);
    expect(followUpRequestSchema.safeParse({ ...base, state: 'DONE' }).success).toBe(false);
  });
});

describe('who may do what while 調整待ち (12/9)', () => {
  const policy = new AccessPolicy();
  const facts = (status: string) => ({
    source: 'CALL_STATUS' as const,
    status: status as 'SCHEDULED',
    salesRepId: REP,
    bookedById: TELEMA,
    attendeeIds: [],
    hasOpenChangeRequest: false,
  });

  it('lets telemarketers set a new date or cancel, but not mark it again or check the day before', () => {
    const abilities = policy.abilitiesFor(
      actor(TELEMA, Permission.ManageTelemaAppointments, Permission.WriteDayBeforeChecks),
      facts('ON_HOLD'),
    );
    expect(abilities.reschedule).toBe(true);
    expect(abilities.cancel).toBe(true);
    expect(abilities.followUp).toBe(false);
    expect(abilities.dayBeforeCheck).toBe(false);
    expect(abilities.sendBookingMail).toBe(false);
  });

  it('offers 変更の対応 on a booked appointment to the people who manage it only', () => {
    expect(policy.abilitiesFor(telema, facts('SCHEDULED')).followUp).toBe(true);
    expect(
      policy.abilitiesFor(actor(SALES, Permission.SendChangeRequests), facts('SCHEDULED')).followUp,
    ).toBe(false);
    expect(policy.abilitiesFor(telema, facts('CANCELLED')).followUp).toBe(false);
  });
});

describe('setFollowUp', () => {
  const command = (state: 'PENDING' | 'ON_HOLD' | 'KEPT', reason?: 'OUR_SIDE' | 'CUSTOMER_SIDE') =>
    followUpRequestSchema.parse({ expectedVersion: 3, state, reason, note: '来週以降で再調整' });

  it('予定 keeps the date on the calendar and tells all telemarketers and the rep', async () => {
    const { service, writes, notices } = setup(appointmentRow());
    await service.setFollowUp(telema, 'appt-1', command('PENDING', 'OUR_SIDE'));
    const update = writes.find((w) => w.model === 'appointment')?.args.data as Record<
      string,
      unknown
    >;
    expect(update).toMatchObject({ followUpState: 'PENDING', followUpReason: 'OUR_SIDE' });
    expect(update.status).toBeUndefined();
    expect(writes.some((w) => w.model === 'schedulePlan')).toBe(false);
    expect(notices).toHaveLength(2);
    // Telemarketers on screen (N21); the rep on screen and by e-mail, as its own notice (N23).
    expect(notices[0]).toMatchObject({ code: 'N21' });
    expect(notices[0]?.context).toBeUndefined();
    expect(notices[1]).toMatchObject({ code: 'N23', context: { ASSIGNED_REP: [REP] } });
    expect(notices[1]?.title).toBe(notices[0]?.title);
    expect(notices[0]?.title).toContain('【モ変予定】');
  });

  it('調整待ち takes the plan off the calendar, frees the slot and resets the day-before check', async () => {
    const { service, writes, notices } = setup(appointmentRow());
    await service.setFollowUp(telema, 'appt-1', command('ON_HOLD', 'CUSTOMER_SIDE'));
    const update = writes.find((w) => w.model === 'appointment')?.args.data as Record<
      string,
      unknown
    >;
    expect(update).toMatchObject({
      status: 'ON_HOLD',
      followUpState: 'ON_HOLD',
      followUpReason: 'CUSTOMER_SIDE',
      dayBeforeResult: null,
      // The memo of the old day-before call must not stay with the next date (#11).
      dayBeforeNote: null,
    });
    const plan = writes.find((w) => w.model === 'schedulePlan');
    expect((plan?.args.data as { deletedAt: unknown }).deletedAt).toBeInstanceOf(Date);
    expect(notices[0]?.title).toContain('【先変調整待ち】');
    expect(notices[0]?.title).toContain('予定はなくなりました');
    expect(notices.find((n) => n.code === 'N23')).toMatchObject({
      context: { ASSIGNED_REP: [REP] },
      title: notices[0]?.title,
    });
  });

  it('keeps the reason chosen before when it is not sent again', async () => {
    const { service, writes } = setup(
      appointmentRow({ followUpState: 'PENDING', followUpReason: 'CUSTOMER_SIDE' }),
    );
    await service.setFollowUp(telema, 'appt-1', command('ON_HOLD'));
    const update = writes.find((w) => w.model === 'appointment')?.args.data;
    expect(update).toMatchObject({ followUpReason: 'CUSTOMER_SIDE' });
  });

  it('needs a reason to start', async () => {
    const { service } = setup(appointmentRow());
    await expect(service.setFollowUp(telema, 'appt-1', command('PENDING'))).rejects.toThrow();
  });

  it('元の日程で確定 only from 予定, and it answers the open request from sales', async () => {
    const fresh = setup(appointmentRow());
    await expect(
      fresh.service.setFollowUp(telema, 'appt-1', command('KEPT', 'OUR_SIDE')),
    ).rejects.toThrow();

    const { service, writes, notices } = setup(
      appointmentRow({
        followUpState: 'PENDING',
        followUpReason: 'OUR_SIDE',
        changeRequests: [{ id: 'req-1', status: 'IN_PROGRESS', requestedById: SALES }],
      }),
    );
    await service.setFollowUp(telema, 'appt-1', command('KEPT'));
    expect(writes.find((w) => w.model === 'changeRequest')?.args.data).toMatchObject({
      status: 'DONE',
    });
    expect(notices.some((n) => n.title.startsWith('変更依頼に対応しました'))).toBe(true);
    expect(notices.some((n) => n.title.includes('【元の日程で確定（モ変）】'))).toBe(true);
  });
});

describe('reschedule and 変更の対応', () => {
  const move = (fields: Record<string, unknown> = {}) => ({
    expectedVersion: 3,
    salesRepId: REP,
    startsAt: '2026-12-24T05:00:00.000Z',
    endsAt: '2026-12-24T05:30:00.000Z',
    reason: 'CUSTOMER_SIDE' as const,
    ...fields,
  });

  it('marks it 済み and closes every open request, whichever screen it was moved from', async () => {
    const { service, writes, notices } = setup(
      appointmentRow({
        followUpState: 'PENDING',
        followUpReason: 'OUR_SIDE',
        changeRequests: [{ id: 'req-1', status: 'REQUESTED', requestedById: SALES }],
      }),
    );
    // No changeRequestId: moved from the calendar (the request used to stay open).
    await service.reschedule(telema, 'appt-1', move());
    const update = writes.find((w) => w.model === 'appointment')?.args.data;
    expect(update).toMatchObject({
      status: 'SCHEDULED',
      followUpState: 'DONE',
      followUpReason: 'CUSTOMER_SIDE',
    });
    const closed = writes.find((w) => w.model === 'changeRequest')?.args;
    expect(closed?.where).toMatchObject({ appointmentId: 'appt-1' });
    expect(closed?.data).toMatchObject({ status: 'DONE' });
    expect(notices.some((n) => n.title.startsWith('変更依頼に対応しました'))).toBe(true);
    expect(notices.some((n) => n.code === 'N21' && n.title.includes('【先変済み】'))).toBe(true);
    // The rep already has N6 for the new date, so no N23 on top of it.
    expect(notices.some((n) => n.code === 'N23')).toBe(false);
  });

  it('puts a 調整待ち appointment back on the calendar, also on its original date', async () => {
    const row = appointmentRow({ status: 'ON_HOLD', followUpState: 'ON_HOLD' });
    const { service, writes } = setup(row);
    await service.reschedule(
      telema,
      'appt-1',
      move({ startsAt: row.startsAt.toISOString(), endsAt: row.endsAt.toISOString() }),
    );
    const plan = writes.find((w) => w.model === 'schedulePlan' && w.op === 'updateMany');
    expect(plan?.args.data).toMatchObject({ deletedAt: null });
    expect(writes.find((w) => w.model === 'appointment')?.args.data).toMatchObject({
      status: 'SCHEDULED',
      followUpState: 'DONE',
    });
  });

  it('still refuses a booked appointment moved to the same time', async () => {
    const row = appointmentRow();
    const { service } = setup(row);
    await expect(
      service.reschedule(
        telema,
        'appt-1',
        move({ startsAt: row.startsAt.toISOString(), endsAt: row.endsAt.toISOString() }),
      ),
    ).rejects.toThrow();
  });
});

describe('N22: 調整待ち reminders after 3, 5 and 10 days', () => {
  function jobs(now: string, since: string) {
    const notices: NoticeEvent[] = [];
    const prisma = {
      appointment: {
        findMany: async () => [
          {
            id: 'appt-1',
            startsAt: new Date('2026-12-21T01:00:00.000Z'),
            followUpReason: 'CUSTOMER_SIDE',
            followUpSince: new Date(since),
            company: { name: '試験工業株式会社' },
          },
        ],
      },
    } as unknown as PrismaClient;
    const unused = {} as never;
    const service = new ScheduledJobs(
      prisma,
      unused, // calendar
      unused, // emails
      unused, // recipients
      { notify: async (event: NoticeEvent) => void notices.push(event) } as never,
      unused, // reports
      unused, // files
      unused, // options
      unused, // settings
      unused, // allocations
      { now: () => new Date(now) } as never,
      '',
      { info: () => undefined } as never,
    );
    return { service, notices };
  }

  it('says nothing before 3 days', async () => {
    const { service, notices } = jobs('2026-12-11T00:00:00.000Z', '2026-12-09T02:00:00.000Z');
    await service.remindOnHold();
    expect(notices).toHaveLength(0);
  });

  it('counts calendar days in JST and keys each step once per 調整待ち', async () => {
    const three = jobs('2026-12-12T00:00:00.000Z', '2026-12-09T02:00:00.000Z');
    await three.service.remindOnHold();
    expect(three.notices[0]).toMatchObject({
      code: 'N22',
      dedupeKey: 'N22:appt-1:2026-12-09T02:00:00.000Z:3',
    });
    expect(three.notices[0]?.title).toContain('【先変調整待ち】');
    expect(three.notices[0]?.title).toContain('3日');

    const ten = jobs('2026-12-21T00:00:00.000Z', '2026-12-09T02:00:00.000Z');
    await ten.service.remindOnHold();
    expect(ten.notices[0]?.dedupeKey).toMatch(/:10$/);
  });
});

describe('cleaning the hand-typed 「＊モ変予定」', () => {
  it('removes the mark with the spaces around it', () => {
    expect(withoutMark('試験工業株式会社　＊モ変予定')).toBe('試験工業株式会社');
    expect(withoutMark('試験工業株式会社 *モ変予定')).toBe('試験工業株式会社');
    expect(withoutMark('試験工業株式会社（先変予定）')).toBe('試験工業株式会社');
    expect(withoutMark('試験工業株式会社')).toBe('試験工業株式会社');
  });

  it('tells モ変 and 先変 apart', () => {
    expect(reasonOfMark('試験工業　＊モ変予定')).toBe('OUR_SIDE');
    expect(reasonOfMark('試験工業 ※先変予定')).toBe('CUSTOMER_SIDE');
    expect(reasonOfMark('試験工業')).toBeNull();
  });
});

describe('change requests from sales and 変更の対応', () => {
  const request = {
    id: 'req-1',
    appointmentId: 'appt-1',
    requestedById: SALES,
    handlerId: TELEMA,
    status: 'IN_PROGRESS',
    message: '先方都合で来週に',
    createdAt: new Date('2026-12-09T01:00:00.000Z'),
    takenAt: null,
    doneAt: null,
    requestedBy: { id: SALES, name: '営業 二郎' },
    handler: null,
  };

  function work(row = appointmentRow()) {
    const writes: { model: string; op: string; args: Record<string, unknown> }[] = [];
    const record =
      (model: string, op: string, result: unknown = { count: 1 }) =>
      async (args: Record<string, unknown>) => {
        writes.push({ model, op, args });
        return result;
      };
    const tx = {
      changeRequest: {
        create: record('changeRequest', 'create', { ...request, status: 'REQUESTED' }),
      },
      appointment: {
        update: record('appointment', 'update', {}),
        findFirst: async (args: Record<string, unknown>) => {
          writes.push({ model: 'appointment', op: 'findFirst', args });
          return {
            startsAt: row.startsAt,
            endsAt: row.endsAt,
            followUpState: 'PENDING',
            followUpReason: 'OUR_SIDE',
          };
        },
      },
      appointmentChange: { create: record('appointmentChange', 'create', {}) },
    };
    const prisma = {
      $transaction: async (fn: (t: typeof tx) => Promise<unknown>) => fn(tx),
      changeRequest: {
        findUnique: async () => request,
        findUniqueOrThrow: async () => request,
        updateMany: record('changeRequest', 'updateMany'),
      },
      appointment: { updateMany: record('appointment', 'updateMany') },
    } as unknown as PrismaClient;
    const service = new AppointmentWorkService(
      prisma,
      new AccessPolicy(),
      { loadRow: async () => row, detail: async () => ({}) } as unknown as AppointmentQueryService,
      {} as never,
      { notify: async () => undefined, notifyUsers: async () => undefined } as never,
      { record: async () => undefined } as unknown as AuditLogger,
      { now: () => new Date('2026-12-09T02:00:00.000Z') } as never,
    );
    return { service, writes };
  }

  const history = (writes: { model: string; args: Record<string, unknown> }[]) =>
    writes.find((w) => w.model === 'appointmentChange')?.args.data as Record<string, unknown>;

  it('a request from sales makes the appointment モ変予定, and says so in the 経過', async () => {
    const { service, writes } = work();
    await service.requestChange(actor(SALES, Permission.SendChangeRequests), 'appt-1', '来週に');
    expect(writes.find((w) => w.op === 'update')?.args.data).toMatchObject({
      followUpState: 'PENDING',
      followUpReason: 'OUR_SIDE',
    });
    expect(history(writes)).toMatchObject({
      changedById: SALES,
      after: { followUpState: 'PENDING', note: '営業からの変更依頼：来週に' },
    });
  });

  it('「変更なしで完了」 keeps the original date and records it', async () => {
    const { service, writes } = work();
    await service.completeChangeRequest(telema, 'req-1');
    expect(writes.find((w) => w.op === 'findFirst')?.args.where).toMatchObject({
      followUpState: 'PENDING',
    });
    expect(writes.find((w) => w.op === 'update')?.args.data).toMatchObject({
      followUpState: 'KEPT',
    });
    expect(history(writes)).toMatchObject({
      changedById: TELEMA,
      before: { followUpState: 'PENDING' },
      after: { followUpState: 'KEPT' },
    });
  });

  it('withdrawing the request takes back the モ変予定 it made, and records it', async () => {
    const { service, writes } = work();
    await service.withdrawChangeRequest(actor(SALES), 'req-1');
    expect(writes.find((w) => w.op === 'findFirst')?.args.where).toMatchObject({
      followUpById: SALES,
      followUpState: 'PENDING',
    });
    expect(writes.find((w) => w.op === 'update')?.args.data).toMatchObject({
      followUpState: null,
    });
    expect(history(writes)).toMatchObject({ after: { followUpState: null } });
  });
});
