import type { MouseEvent } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as SideWindow from './sideWindow';

type Handler = typeof SideWindow.openInSideWindow;

function click(
  href: string,
  keys: Partial<Record<'ctrlKey' | 'shiftKey' | 'metaKey', boolean>> = {},
) {
  return {
    defaultPrevented: false,
    button: 0,
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    altKey: false,
    ...keys,
    currentTarget: { href },
    preventDefault: vi.fn(),
  } as unknown as MouseEvent<HTMLAnchorElement> & { preventDefault: ReturnType<typeof vi.fn> };
}

function fakeWindow() {
  return { closed: false, opener: {}, location: { href: 'about:blank' }, focus: vi.fn() };
}

describe('openInSideWindow', () => {
  let openInSideWindow: Handler;
  let open: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    // The side window is remembered by the module: start each test without one.
    vi.resetModules();
    ({ openInSideWindow } = await import('./sideWindow'));
    open = vi.fn(fakeWindow);
    vi.stubGlobal('open', open);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('opens the link in a window beside the app, cut off from the app', () => {
    const event = click('https://example.co.jp/');
    openInSideWindow(event);
    expect(open).toHaveBeenCalledTimes(1);
    expect(open.mock.calls[0]?.[2]).toContain('popup');
    const side = open.mock.results[0]?.value as ReturnType<typeof fakeWindow>;
    expect(side.opener).toBeNull();
    expect(side.location.href).toBe('https://example.co.jp/');
    expect(event.preventDefault).toHaveBeenCalled();
  });

  it('loads every later link into the same window', () => {
    openInSideWindow(click('https://example.co.jp/'));
    openInSideWindow(click('https://map.yahoo.co.jp/'));
    expect(open).toHaveBeenCalledTimes(1);
    const side = open.mock.results[0]?.value as ReturnType<typeof fakeWindow>;
    expect(side.location.href).toBe('https://map.yahoo.co.jp/');
    expect(side.focus).toHaveBeenCalledTimes(2);
  });

  it('opens a new one after the window was closed', () => {
    openInSideWindow(click('https://example.co.jp/'));
    (open.mock.results[0]?.value as ReturnType<typeof fakeWindow>).closed = true;
    openInSideWindow(click('https://map.yahoo.co.jp/'));
    expect(open).toHaveBeenCalledTimes(2);
  });

  it('leaves Ctrl- and Shift-click to the browser (a new tab or window)', () => {
    const ctrl = click('https://example.co.jp/', { ctrlKey: true });
    const shift = click('https://example.co.jp/', { shiftKey: true });
    openInSideWindow(ctrl);
    openInSideWindow(shift);
    expect(open).not.toHaveBeenCalled();
    expect(ctrl.preventDefault).not.toHaveBeenCalled();
    expect(shift.preventDefault).not.toHaveBeenCalled();
  });

  it('keeps a new tab on a phone or tablet', () => {
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(pointer: coarse)' }));
    const event = click('https://example.co.jp/');
    openInSideWindow(event);
    expect(open).not.toHaveBeenCalled();
    expect(event.preventDefault).not.toHaveBeenCalled();
  });

  it('lets the link open its tab when pop-ups are blocked', () => {
    open.mockReturnValueOnce(null);
    const event = click('https://example.co.jp/');
    openInSideWindow(event);
    expect(event.preventDefault).not.toHaveBeenCalled();
  });
});
