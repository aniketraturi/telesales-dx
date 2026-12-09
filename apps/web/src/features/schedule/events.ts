import {
  followUpLabel,
  jstDate,
  planLabel,
  jstMinutesOfDay,
  type PlanDto,
  type ScheduleResponse,
  type SlotLockDto,
  type TimeOffDto,
  TimeOffKind,
} from '@telesales/shared';

export type EventKind =
  'appointment' | 'salesAppointment' | 'plan' | 'tentative' | 'attending' | 'timeoff' | 'lock';

export interface CalendarEvent {
  key: string;
  kind: EventKind;
  personId: string;
  startsAt: string;
  endsAt: string;
  allDay: boolean;
  title: string;
  plan?: PlanDto;
  timeOff?: TimeOffDto;
  lock?: SlotLockDto;
}

/**
 * Colour per kind (spec §6: appointments, attendance and time off are colour-coded).
 * Each kind has its own hue, never a lighter shade of another (feedback 10/30); tentative
 * plans are also dashed, time off is plain grey.
 */
export const EVENT_STYLE: Record<
  EventKind,
  { label: string; chip: string; dot: string; bar: string }
> = {
  appointment: {
    label: 'アポ（テレマ）',
    chip: 'border-l-[3px] border-ev-telema bg-ev-telema-soft text-ink',
    dot: 'bg-ev-telema',
    bar: 'bg-ev-telema',
  },
  salesAppointment: {
    label: 'アポ（営業）',
    chip: 'border-l-[3px] border-ev-sales bg-ev-sales-soft text-ink',
    dot: 'bg-ev-sales',
    bar: 'bg-ev-sales',
  },
  plan: {
    label: '予定',
    chip: 'border-l-[3px] border-ev-plan bg-ev-plan-soft text-ink',
    dot: 'bg-ev-plan',
    bar: 'bg-ev-plan',
  },
  tentative: {
    label: '仮予定',
    chip: 'border-[1.5px] border-dashed border-ev-tentative bg-ev-tentative-soft text-ink',
    dot: 'border-[1.5px] border-dashed border-ev-tentative bg-ev-tentative-soft',
    bar: 'bg-ev-tentative',
  },
  attending: {
    label: '同席',
    chip: 'border-l-[3px] border-ev-attend bg-ev-attend-soft text-ink',
    dot: 'bg-ev-attend',
    bar: 'bg-ev-attend',
  },
  timeoff: {
    label: '休み',
    // Its own olive green (11/18), as the 休み days in the calendar.
    chip: 'border-l-[3px] border-dayoff-ink bg-dayoff-soft text-dayoff-ink',
    dot: 'bg-dayoff-ink',
    bar: 'bg-dayoff-ink/60',
  },
  lock: {
    label: '編集中',
    chip: 'border border-warning bg-warning-soft text-ink',
    dot: 'bg-warning',
    bar: 'bg-warning',
  },
};

/**
 * The calendar name of a plan. An appointment with 変更の対応 carries its mark (12/9), e.g.
 * 「○○株式会社 ＊モ変予定」, set and cleared by the app instead of typed into the name.
 */
export function eventTitle(plan: PlanDto): string {
  const followUp = plan.appointment?.followUp;
  return followUp ? `${planLabel(plan)} ＊${followUpLabel(followUp)}` : planLabel(plan);
}

export function buildEvents(data: ScheduleResponse): CalendarEvent[] {
  const events: CalendarEvent[] = [];
  for (const plan of data.plans) {
    // A tentative appointment (11/13) is drawn like any 仮予定: dashed, until it is confirmed.
    const kind: EventKind =
      plan.status === 'TENTATIVE'
        ? 'tentative'
        : plan.appointment
          ? plan.appointment.isTelema
            ? 'appointment'
            : 'salesAppointment'
          : 'plan';
    events.push({
      key: plan.id,
      kind,
      personId: plan.owner.id,
      startsAt: plan.startsAt,
      endsAt: plan.endsAt,
      allDay: plan.allDay,
      title: eventTitle(plan),
      plan,
    });
    for (const attendee of plan.attendees) {
      events.push({
        key: `${plan.id}:${attendee.id}`,
        // Joining a tentative plan is tentative too: same colour for everyone on it.
        kind: kind === 'tentative' ? 'tentative' : 'attending',
        personId: attendee.id,
        startsAt: plan.startsAt,
        endsAt: plan.endsAt,
        allDay: plan.allDay,
        title: `${eventTitle(plan)}（${plan.owner.name}）`,
        plan,
      });
    }
  }
  for (const timeOff of data.timeOff) {
    events.push({
      key: timeOff.id,
      kind: 'timeoff',
      personId: timeOff.user.id,
      startsAt: timeOff.startsAt,
      endsAt: timeOff.endsAt,
      allDay: timeOff.allDay,
      // テレマアポ停止 reads as taken for the rep's own work (営業枠).
      title:
        timeOff.kind === TimeOffKind.TelemaStop
          ? `営業予定あり${timeOff.note ? `：${timeOff.note}` : ''}`
          : timeOff.note
            ? `休み：${timeOff.note}`
            : '休み',
      timeOff,
    });
  }
  for (const lock of data.locks) {
    if (!lock.isMine) {
      events.push({
        key: lock.id,
        kind: 'lock',
        personId: lock.salesRep.id,
        startsAt: lock.startsAt,
        endsAt: lock.endsAt,
        allDay: false,
        title: `${lock.lockedBy.name}さんが編集中`,
        lock,
      });
    }
  }
  return events.sort((a, b) => a.startsAt.localeCompare(b.startsAt));
}

/** Events that touch a JST date. */
export function eventsOn(
  events: CalendarEvent[],
  date: string,
  personId?: string,
): CalendarEvent[] {
  return events.filter((event) => {
    if (personId && event.personId !== personId) return false;
    const first = jstDate(new Date(event.startsAt));
    const last = jstDate(new Date(new Date(event.endsAt).getTime() - 1));
    return first <= date && date <= last;
  });
}

/**
 * A whole day of 休み (not テレマアポ停止, which is the rep's own work): the person's day is
 * treated like a holiday, tinted and closed to new plans (request 11/11).
 */
export function isDayOff(personEvents: CalendarEvent[]): boolean {
  return personEvents.some(
    (event) =>
      event.kind === 'timeoff' && event.allDay && event.timeOff?.kind !== TimeOffKind.TelemaStop,
  );
}

/** Minutes from the start of the day grid, clamped to the day. */
export function minutesWithin(iso: string, date: string, edge: 'start' | 'end'): number {
  const instant = new Date(iso);
  const day = jstDate(instant);
  if (day < date) return 0;
  if (day > date) return 24 * 60;
  const minutes = jstMinutesOfDay(instant);
  return edge === 'end' && minutes === 0 ? 24 * 60 : minutes;
}
