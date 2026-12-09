import { describe, expect, it } from 'vitest';
import type { CalendarEvent } from '../events';
import { placeEvents } from './layout';

const DATE = '2026-12-09';
const event = (key: string, startsAt: string, endsAt: string): CalendarEvent => ({
  key,
  kind: 'plan',
  personId: 'p1',
  startsAt,
  endsAt,
  allDay: false,
  title: key,
});
// 10:00–10:15 JST, and 10:15–11:00 JST right after it.
const short = event('short', '2026-12-09T01:00:00Z', '2026-12-09T01:15:00Z');
const next = event('next', '2026-12-09T01:15:00Z', '2026-12-09T02:00:00Z');

describe('minimum drawn length (calls panel 12/9)', () => {
  it('draws as long as it lasts when no minimum is given', () => {
    const placed = placeEvents([short, next], DATE);
    expect(
      placed.map(({ end, drawnEnd, lane, lanes }) => ({ end, drawnEnd, lane, lanes })),
    ).toEqual([
      { end: 615, drawnEnd: 615, lane: 0, lanes: 1 },
      { end: 660, drawnEnd: 660, lane: 0, lanes: 1 },
    ]);
  });

  it('draws a short entry taller, keeps its real end, and puts the next one beside it', () => {
    const placed = placeEvents([short, next], DATE, (item) => (item.key === 'short' ? 30 : 0));
    expect(
      placed.map(({ end, drawnEnd, lane, lanes }) => ({ end, drawnEnd, lane, lanes })),
    ).toEqual([
      { end: 615, drawnEnd: 630, lane: 0, lanes: 2 },
      { end: 660, drawnEnd: 660, lane: 1, lanes: 2 },
    ]);
  });
});
