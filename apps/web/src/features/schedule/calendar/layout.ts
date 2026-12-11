import type { CalendarEvent } from '../events';
import { minutesWithin } from '../events';
import { jstMinutesOfDay } from '@telesales/shared';

/** Office hours drawn white on the grid and used for 空き (free time). */
export const WORK_START = 9 * 60;
export const WORK_END = 18 * 60;
/** Lunch break: drawn in its own grey and not offered as 空き (11/2). */
export const LUNCH_START = 12 * 60;
export const LUNCH_END = 13 * 60;
/** Free stretches shorter than this are not worth offering. */
export const MIN_FREE_MINUTES = 60;

export interface PlacedEvent {
  event: CalendarEvent;
  start: number;
  end: number;
  /**
   * Where the block is drawn down to: `end`, or lower when the entry has a minimum height
   * (company entries in the calls panel, 12/9). Lanes follow it, so nothing is covered.
   */
  drawnEnd: number;
  /** Side-by-side lanes for overlapping events. */
  lane: number;
  lanes: number;
}

/**
 * Lays out one column's timed events like a desk calendar: events that overlap share the
 * width in lanes; a group of overlaps keeps the same lane count so the edges line up.
 */
export function placeEvents(
  events: CalendarEvent[],
  date: string,
  /** Minutes an entry is drawn at least (12/9); its real time is unchanged. */
  minDrawnMinutes?: (event: CalendarEvent) => number,
): PlacedEvent[] {
  const items = events
    .filter((event) => !event.allDay)
    .map((event) => {
      const start = minutesWithin(event.startsAt, date, 'start');
      const end = Math.max(start + 15, minutesWithin(event.endsAt, date, 'end'));
      return {
        event,
        start,
        end,
        drawnEnd: Math.max(end, start + (minDrawnMinutes?.(event) ?? 0)),
      };
    })
    .sort((a, b) => a.start - b.start || b.drawnEnd - a.drawnEnd);

  const placed: PlacedEvent[] = [];
  let group: PlacedEvent[] = [];
  let groupEnd = -1;
  const flush = () => {
    const lanes = Math.max(1, ...group.map((item) => item.lane + 1));
    for (const item of group) item.lanes = lanes;
    placed.push(...group);
    group = [];
  };
  for (const item of items) {
    if (item.start >= groupEnd && group.length > 0) flush();
    const laneEnds: number[] = [];
    for (const other of group)
      laneEnds[other.lane] = Math.max(laneEnds[other.lane] ?? 0, other.drawnEnd);
    let lane = 0;
    while ((laneEnds[lane] ?? -1) > item.start) lane += 1;
    group.push({ ...item, lane, lanes: 1 });
    groupEnd = Math.max(groupEnd, item.drawnEnd);
  }
  if (group.length > 0) flush();
  return placed;
}

/**
 * Busy minutes of a day, merged. All-day time off fills the day; an all-day plan (「台帳作成」
 * etc.) has no time, so it takes none: appointments can still go in that day (12/10, was 10/30).
 */
export function busyRanges(events: CalendarEvent[], date: string): [number, number][] {
  const ranges = events
    .filter((event) => !(event.allDay && event.kind !== 'timeoff'))
    .map((event): [number, number] =>
      event.allDay
        ? [0, 24 * 60]
        : [minutesWithin(event.startsAt, date, 'start'), minutesWithin(event.endsAt, date, 'end')],
    )
    .filter(([start, end]) => end > start)
    .sort((a, b) => a[0] - b[0]);
  const merged: [number, number][] = [];
  for (const range of ranges) {
    const last = merged[merged.length - 1];
    if (last && range[0] <= last[1]) last[1] = Math.max(last[1], range[1]);
    else merged.push([...range]);
  }
  return merged;
}

/** Free stretches inside office hours outside lunch, at least MIN_FREE_MINUTES long. */
export function freeRanges(
  events: CalendarEvent[],
  date: string,
  { from = WORK_START, to = WORK_END, min = MIN_FREE_MINUTES } = {},
): [number, number][] {
  const free: [number, number][] = [];
  let cursor = from;
  const busy = [...busyRanges(events, date), [LUNCH_START, LUNCH_END] as [number, number]].sort(
    (a, b) => a[0] - b[0],
  );
  for (const [start, end] of busy) {
    if (end <= cursor) continue;
    if (start >= to) break;
    if (start - cursor >= min) free.push([cursor, Math.min(start, to)]);
    cursor = Math.max(cursor, end);
  }
  if (to - cursor >= min) free.push([cursor, to]);
  return free;
}

export function freeMinutes(events: CalendarEvent[], date: string): number {
  return freeRanges(events, date, { min: 15 }).reduce((sum, [start, end]) => sum + end - start, 0);
}

export function hhmm(minutes: number): string {
  const clamped = Math.max(0, Math.min(minutes, 24 * 60));
  return `${String(Math.floor(clamped / 60)).padStart(2, '0')}:${String(clamped % 60).padStart(2, '0')}`;
}

export function toMinutes(time: string): number {
  const [hours = 0, mins = 0] = time.split(':').map(Number);
  return hours * 60 + mins;
}

/** 4時間 / 1.5時間 / 45分 */
export function hoursLabel(minutes: number): string {
  if (minutes < 60) return `${minutes}分`;
  const hours = minutes / 60;
  return `${Number.isInteger(hours) ? hours : hours.toFixed(1)}時間`;
}

/**
 * The hours a calendar shows (request 11/11: 5:00–24:00 on every schedule). Office hours stay
 * 9:00–18:00 (white, free time); the views open scrolled to the morning.
 */
export const VIEW_START = 5 * 60;
export const VIEW_END = 24 * 60;

/**
 * 5:00–24:00, widened to whole hours when something starts before 5:00. `base` gives other
 * hours to start from (9–18 in the booking dialog, 11/30), widened the same way.
 */
export function visibleSpan(
  events: readonly CalendarEvent[],
  base: { start: number; end: number } = { start: VIEW_START, end: VIEW_END },
): { start: number; end: number } {
  let start = base.start;
  let end = base.end;
  for (const event of events) {
    if (event.allDay) continue;
    const from = jstMinutesOfDay(new Date(event.startsAt));
    const to = jstMinutesOfDay(new Date(event.endsAt)) || 24 * 60;
    start = Math.min(start, Math.floor(from / 60) * 60);
    end = Math.max(end, Math.min(24 * 60, Math.ceil(Math.max(to, from) / 60) * 60));
  }
  return { start, end };
}
