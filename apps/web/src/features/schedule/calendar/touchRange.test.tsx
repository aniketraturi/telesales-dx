import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { LONG_PRESS_MS, tapRange, TimeGrid } from './TimeGrid';

// 12/10: on a phone, a tap moves the chosen slot; hold, then move, drags out any length.
const DATE = '2026-12-10';
const column = {
  key: 'rep1',
  date: DATE,
  personId: 'rep1',
  header: '営業',
  off: false,
  events: [],
};

beforeAll(() => {
  Element.prototype.scrollTo ??= vi.fn();
  Element.prototype.setPointerCapture ??= vi.fn();
});
beforeEach(() => vi.useFakeTimers({ shouldAdvanceTime: true }));
afterEach(() => vi.useRealTimers());

/** 9:00–18:00 at 1px a minute: clientY 300 is 14:00 (jsdom puts the column at the top). */
function grid(selection: { start: string; end: string } | null = null) {
  const onRange = vi.fn();
  render(
    <TimeGrid
      columns={[column]}
      dayStart={9 * 60}
      dayEnd={18 * 60}
      onEvent={vi.fn()}
      onRange={onRange}
      selection={selection ? { personId: 'rep1', date: DATE, ...selection } : null}
      step={30}
      clickMinutes={30}
      columnLabel={() => '空き時間を選ぶ'}
    />,
  );
  return { onRange, area: screen.getByRole('button', { name: '空き時間を選ぶ' }) };
}

const finger = (clientY: number, clientX = 50) => ({
  pointerType: 'touch',
  pointerId: 1,
  button: 0,
  clientX,
  clientY,
});

describe('tapRange', () => {
  it('keeps the length of the slot chosen so far, or makes the click length', () => {
    expect(tapRange(14 * 60 + 10, 30, 30, { start: '10:00', end: '11:30' })).toEqual([
      14 * 60,
      15 * 60 + 30,
    ]);
    expect(tapRange(14 * 60 + 10, 30, 30, null)).toEqual([14 * 60, 14 * 60 + 30]);
  });
});

describe('TimeGrid on a phone', () => {
  it('a tap moves the slot there, keeping its length', () => {
    const { onRange, area } = grid({ start: '10:00', end: '11:30' });
    fireEvent.pointerDown(area, finger(300));
    fireEvent.pointerUp(area, finger(300));
    expect(onRange).toHaveBeenCalledWith(expect.anything(), '14:00', '15:30');
  });

  it('a tap with nothing chosen yet makes a 30-minute slot', () => {
    const { onRange, area } = grid();
    fireEvent.pointerDown(area, finger(300));
    fireEvent.pointerUp(area, finger(300));
    expect(onRange).toHaveBeenCalledWith(expect.anything(), '14:00', '14:30');
  });

  it('a finger that moves at once scrolls: nothing is chosen', () => {
    const { onRange, area } = grid({ start: '10:00', end: '11:00' });
    fireEvent.pointerDown(area, finger(300));
    fireEvent.pointerMove(area, finger(340));
    fireEvent.pointerUp(area, finger(340));
    act(() => vi.advanceTimersByTime(LONG_PRESS_MS * 2));
    expect(onRange).not.toHaveBeenCalled();
  });

  it('hold, then move: drags out the length', () => {
    const { onRange, area } = grid({ start: '10:00', end: '10:30' });
    fireEvent.pointerDown(area, finger(300));
    act(() => vi.advanceTimersByTime(LONG_PRESS_MS));
    fireEvent.pointerMove(area, finger(360));
    fireEvent.pointerMove(area, finger(420));
    fireEvent.pointerUp(area, finger(420));
    expect(onRange).toHaveBeenCalledTimes(1);
    expect(onRange).toHaveBeenCalledWith(expect.anything(), '14:00', '16:00');
  });

  it('the page does not scroll while a range is dragged out', () => {
    const { area } = grid();
    fireEvent.pointerDown(area, finger(300));
    act(() => vi.advanceTimersByTime(LONG_PRESS_MS));
    const move = new Event('touchmove', { bubbles: true, cancelable: true });
    area.dispatchEvent(move);
    expect(move.defaultPrevented).toBe(true);
  });

  it('before the long press, the page scrolls as usual', () => {
    const { area } = grid();
    fireEvent.pointerDown(area, finger(300));
    const move = new Event('touchmove', { bubbles: true, cancelable: true });
    area.dispatchEvent(move);
    expect(move.defaultPrevented).toBe(false);
  });

  it('a mouse still clicks a 30-minute slot and drags any length (unchanged)', () => {
    const { onRange, area } = grid({ start: '10:00', end: '11:30' });
    const mouse = (clientY: number) => ({ pointerType: 'mouse', pointerId: 2, button: 0, clientY });
    fireEvent.pointerDown(area, mouse(300));
    fireEvent.pointerUp(area, mouse(300));
    expect(onRange).toHaveBeenLastCalledWith(expect.anything(), '14:00', '14:30');
    fireEvent.pointerDown(area, mouse(300));
    fireEvent.pointerMove(area, mouse(390));
    fireEvent.pointerUp(area, mouse(390));
    expect(onRange).toHaveBeenLastCalledWith(expect.anything(), '14:00', '15:30');
  });
});
