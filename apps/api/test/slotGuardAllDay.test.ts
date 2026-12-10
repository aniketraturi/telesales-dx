import { describe, expect, it } from 'vitest';
import type { CalendarRepository } from '../src/domain/calendar/CalendarRepository.js';
import type { Clock } from '../src/domain/Clock.js';
import type { PrismaClient } from '../src/generated/prisma/client.js';
import type { SettingsService } from '../src/modules/settings/SettingsService.js';
import { SlotGuard } from '../src/modules/schedule/SlotGuard.js';

const REP = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

interface FakePlan {
  title: string;
  startsAt: Date;
  endsAt: Date;
  allDay: boolean;
}
interface FakeStop {
  kind: string;
  startsAt: Date;
  endsAt: Date;
}

interface Where {
  startsAt: { lt: Date };
  endsAt: { gt: Date };
}

/** A SlotGuard over fixed plans and テレマアポ停止 (the queries filter by time like the database). */
function guard(plans: FakePlan[], stops: FakeStop[] = []) {
  const overlaps = (row: { startsAt: Date; endsAt: Date }, where: Where) =>
    row.startsAt < where.startsAt.lt && row.endsAt > where.endsAt.gt;
  const prisma = {
    timeOff: {
      findMany: async ({ where }: { where: Where }) => stops.filter((row) => overlaps(row, where)),
    },
    schedulePlan: {
      findMany: async ({ where }: { where: Where }) => plans.filter((row) => overlaps(row, where)),
    },
    slotLock: { findFirst: async () => null },
  } as unknown as PrismaClient;
  const calendar = {
    load: async () => ({ isBusinessDay: () => true, holidayName: () => null }),
  } as unknown as CalendarRepository;
  const settings = {
    get: async () => ({ travelBufferMinutes: 0, travelBufferMode: 'WARN' }),
  } as unknown as SettingsService;
  const clock = { now: () => new Date('2026-12-10T00:00:00Z') } as Clock;
  return new SlotGuard(prisma, calendar, settings, clock, 60_000);
}

// 12/10（木）JST
const at = (time: string) => new Date(`2026-12-10T${time}:00+09:00`);
const ledger: FakePlan = {
  title: '台帳作成',
  startsAt: new Date('2026-12-09T15:00:00Z'),
  endsAt: new Date('2026-12-10T15:00:00Z'),
  allDay: true,
};
const morningStop: FakeStop = { kind: 'TELEMA_STOP', startsAt: at('09:00'), endsAt: at('12:00') };

const appointment = (start: string, end: string) => ({
  salesRepId: REP,
  startsAt: at(start),
  endsAt: at(end),
  actorId: 'telema',
  kind: 'APPOINTMENT' as const,
});

describe('SlotGuard: an all-day plan does not block the day (12/10)', () => {
  it('lets an appointment go in at 14:15 beside an all-day 「台帳作成」, with a warning', async () => {
    const result = await guard([ledger], [morningStop]).check(appointment('14:15', '14:45'));
    expect(result.ok).toBe(true);
    expect(result.problems).toEqual([]);
    expect(result.warnings).toContain('終日の予定「台帳作成」があります。');
  });

  it('still blocks the テレマアポ停止 time (morning only)', async () => {
    const result = await guard([ledger], [morningStop]).check(appointment('10:00', '10:30'));
    expect(result.ok).toBe(false);
    expect(result.problems.map((problem) => problem.kind)).toEqual(['SALES_BLOCK']);
  });

  it('a timed plan blocks only its own time', async () => {
    const meeting: FakePlan = {
      title: '会議',
      startsAt: at('13:00'),
      endsAt: at('14:00'),
      allDay: false,
    };
    const inside = await guard([meeting]).check(appointment('13:30', '14:00'));
    expect(inside.ok).toBe(false);
    expect(inside.problems[0]).toMatchObject({ kind: 'OVERLAP', title: '会議' });
    const after = await guard([meeting]).check(appointment('14:00', '14:30'));
    expect(after.ok).toBe(true);
  });
});
