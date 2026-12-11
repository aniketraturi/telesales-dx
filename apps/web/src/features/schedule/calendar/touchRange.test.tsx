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

/** A touch event at clientY, as a phone sends it (jsdom has no Touch to build one with). */
function touchEvent(type: string, clientY?: number) {
  const event = new Event(type, { bubbles: true, cancelable: true });
  const touches = clientY === undefined ? [] : [{ clientX: 50, clientY }];
  Object.defineProperty(event, 'touches', { value: touches });
  return event;
}

/** The grip under the chosen slot. */
function gripOf(area: HTMLElement): HTMLElement {
  const grip = area.querySelector<HTMLElement>('[data-resize]');
  if (!grip) throw new Error('no grip under the slot');
  return grip;
}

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
    area.dispatchEvent(touchEvent('touchmove', 340));
    fireEvent.pointerCancel(area, finger(340));
    area.dispatchEvent(touchEvent('touchend'));
    act(() => vi.advanceTimersByTime(LONG_PRESS_MS * 2));
    expect(onRange).not.toHaveBeenCalled();
  });

  it('hold, then move: drags out the length', () => {
    const { onRange, area } = grid({ start: '10:00', end: '10:30' });
    fireEvent.pointerDown(area, finger(300));
    act(() => vi.advanceTimersByTime(LONG_PRESS_MS));
    area.dispatchEvent(touchEvent('touchmove', 360));
    area.dispatchEvent(touchEvent('touchmove', 420));
    fireEvent.pointerUp(area, finger(420));
    area.dispatchEvent(touchEvent('touchend'));
    expect(onRange).toHaveBeenCalledTimes(1);
    expect(onRange).toHaveBeenCalledWith(expect.anything(), '14:00', '16:00');
  });

  it('a long-press drag survives the phone cancelling the pointer (12/11)', () => {
    const { onRange, area } = grid({ start: '10:00', end: '10:30' });
    fireEvent.pointerDown(area, finger(300));
    act(() => vi.advanceTimersByTime(LONG_PRESS_MS));
    fireEvent.pointerCancel(area, finger(310));
    area.dispatchEvent(touchEvent('touchmove', 390));
    area.dispatchEvent(touchEvent('touchend'));
    expect(onRange).toHaveBeenCalledWith(expect.anything(), '14:00', '15:30');
  });

  it('the page does not scroll while a range is dragged out', () => {
    const { area } = grid();
    fireEvent.pointerDown(area, finger(300));
    act(() => vi.advanceTimersByTime(LONG_PRESS_MS));
    const move = touchEvent('touchmove', 330);
    area.dispatchEvent(move);
    expect(move.defaultPrevented).toBe(true);
  });

  it('before the long press, the page scrolls as usual', () => {
    const { area } = grid();
    fireEvent.pointerDown(area, finger(300));
    const move = touchEvent('touchmove', 302);
    area.dispatchEvent(move);
    expect(move.defaultPrevented).toBe(false);
  });

  it('pulling the grip under the slot sets its length, with a finger (12/11)', () => {
    const { onRange, area } = grid({ start: '14:00', end: '14:30' });
    const grip = gripOf(area);
    // The grip never scrolls the page, so the phone cannot take the drag over.
    expect(grip.className).toContain('touch-none');
    fireEvent.pointerDown(grip, finger(330));
    fireEvent.pointerMove(area, finger(360));
    fireEvent.pointerMove(area, finger(450));
    fireEvent.pointerUp(area, finger(450));
    expect(onRange).toHaveBeenCalledTimes(1);
    expect(onRange).toHaveBeenCalledWith(expect.anything(), '14:00', '16:30');
  });

  it('the grip works with a mouse too, and a press without moving keeps the slot', () => {
    const { onRange, area } = grid({ start: '14:00', end: '15:00' });
    const grip = gripOf(area);
    const mouse = (clientY: number) => ({ pointerType: 'mouse', pointerId: 3, button: 0, clientY });
    fireEvent.pointerDown(grip, mouse(360));
    fireEvent.pointerUp(area, mouse(360));
    expect(onRange).toHaveBeenLastCalledWith(expect.anything(), '14:00', '15:00');
    fireEvent.pointerDown(grip, mouse(360));
    fireEvent.pointerMove(area, mouse(420));
    fireEvent.pointerUp(area, mouse(420));
    expect(onRange).toHaveBeenLastCalledWith(expect.anything(), '14:00', '16:00');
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
