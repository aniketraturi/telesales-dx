import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clampSpot,
  EDGE,
  PHONE_BOTTOM,
  readSpot,
  spotFromCorner,
  useDraggableLauncher,
} from './launcherDrag';

const BOX = { width: 60, height: 60 };
const SCREEN = { width: 1200, height: 800 };
const KEY = 'telesales.assistant.launcher';

describe('where the dragged MoraBot launcher sits (12/10)', () => {
  it('measures from the nearer side so the label opens towards the middle', () => {
    expect(spotFromCorner(100, 500, BOX, SCREEN, EDGE)).toEqual({ side: 'left', x: 100, y: 240 });
    expect(spotFromCorner(1000, 500, BOX, SCREEN, EDGE)).toEqual({
      side: 'right',
      x: 140,
      y: 240,
    });
  });

  it('never leaves the screen', () => {
    expect(spotFromCorner(-300, -300, BOX, SCREEN, EDGE)).toEqual({
      side: 'left',
      x: EDGE,
      y: SCREEN.height - EDGE - BOX.height,
    });
    expect(spotFromCorner(5000, 5000, BOX, SCREEN, EDGE)).toEqual({
      side: 'right',
      x: EDGE,
      y: EDGE,
    });
  });

  it('keeps clear of the bottom menu on phones', () => {
    const phone = { width: 390, height: 800 };
    expect(spotFromCorner(100, 5000, BOX, phone, PHONE_BOTTOM).y).toBe(PHONE_BOTTOM);
  });

  it('is pulled back on screen when the window gets smaller', () => {
    const spot = { side: 'left' as const, x: 900, y: 700 };
    expect(clampSpot(spot, BOX, { width: 600, height: 400 }, EDGE)).toEqual({
      side: 'right',
      x: EDGE,
      y: 400 - EDGE - BOX.height,
    });
  });

  it('ignores a broken saved value', () => {
    window.localStorage.setItem(KEY, '{"side":"up","x":1}');
    expect(readSpot()).toBeNull();
    window.localStorage.setItem(KEY, 'not json');
    expect(readSpot()).toBeNull();
  });
});

function Launcher({ onOpen }: { onOpen: () => void }) {
  const launcher = useDraggableLauncher();
  return (
    <button
      type="button"
      onClick={() => {
        if (launcher.endedDrag()) return;
        onOpen();
      }}
      {...launcher.handlers}
      style={launcher.style}
      data-dragging={launcher.dragging || undefined}
    >
      MoraBot
    </button>
  );
}

describe('dragging the MoraBot launcher', () => {
  beforeEach(() => {
    window.localStorage.removeItem(KEY);
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: SCREEN.width });
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: SCREEN.height });
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
      left: 1120,
      top: 716,
      right: 1180,
      bottom: 776,
      width: 60,
      height: 60,
      x: 1120,
      y: 716,
      toJSON: () => ({}),
    });
  });
  afterEach(() => vi.restoreAllMocks());

  it('a tap still opens MoraBot', () => {
    const onOpen = vi.fn();
    render(<Launcher onOpen={onOpen} />);
    const button = screen.getByRole('button', { name: 'MoraBot' });
    fireEvent.pointerDown(button, { pointerId: 1, button: 0, clientX: 1150, clientY: 746 });
    fireEvent.pointerMove(button, { pointerId: 1, clientX: 1152, clientY: 747 });
    fireEvent.pointerUp(button, { pointerId: 1, clientX: 1152, clientY: 747 });
    fireEvent.click(button);
    expect(onOpen).toHaveBeenCalledOnce();
    expect(button.style.left).toBe('');
  });

  it('moves with the pointer, does not open when let go, and remembers the spot', () => {
    const onOpen = vi.fn();
    const { unmount } = render(<Launcher onOpen={onOpen} />);
    const button = screen.getByRole('button', { name: 'MoraBot' });
    fireEvent.pointerDown(button, { pointerId: 1, button: 0, clientX: 1150, clientY: 746 });
    fireEvent.pointerMove(button, { pointerId: 1, clientX: 230, clientY: 330 });
    expect(button).toHaveAttribute('data-dragging');
    fireEvent.pointerUp(button, { pointerId: 1, clientX: 230, clientY: 330 });
    fireEvent.click(button);

    expect(onOpen).not.toHaveBeenCalled();
    expect(button).not.toHaveAttribute('data-dragging');
    // Grabbed 30 px into the head, so its corner is at (200, 300): 440 px up from the bottom.
    expect(button.style.left).toBe('200px');
    expect(button.style.bottom).toBe('440px');
    expect(readSpot()).toEqual({ side: 'left', x: 200, y: 440 });

    // The next tap opens MoraBot as usual.
    fireEvent.click(button);
    expect(onOpen).toHaveBeenCalledOnce();

    // After a reload it is still where it was left.
    unmount();
    render(<Launcher onOpen={onOpen} />);
    expect(screen.getByRole('button', { name: 'MoraBot' }).style.left).toBe('200px');
  });

  it('stays on screen when the window shrinks', () => {
    window.localStorage.setItem(KEY, JSON.stringify({ side: 'right', x: 20, y: 700 }));
    render(<Launcher onOpen={() => undefined} />);
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 400 });
    act(() => {
      window.dispatchEvent(new Event('resize'));
    });
    expect(screen.getByRole('button', { name: 'MoraBot' }).style.bottom).toBe(
      `${400 - EDGE - 60}px`,
    );
  });
});
