import type { MouseEvent } from 'react';

/**
 * The website, map and transit links open in one window beside the app (12/8), so the page can
 * be seen next to the company or the appointment. Every later link loads into the same window.
 */
const SIDE_WINDOW_NAME = 'telesales-side';
let side: Window | null = null;

/** The right half of the screen; once open, the window stays where the person moved it. */
function sideWindowFeatures(): string {
  const screen = window.screen as Screen & { availLeft?: number; availTop?: number };
  const width = Math.round(screen.availWidth / 2);
  const left = (screen.availLeft ?? 0) + screen.availWidth - width;
  return `popup,width=${width},height=${screen.availHeight},left=${left},top=${screen.availTop ?? 0}`;
}

/**
 * Click handler for a link with `href` and `target="_blank"`. A plain click opens it in the side
 * window; Ctrl/Shift/⌘-click, a touch screen or a blocked pop-up keep the browser's own new tab.
 */
export function openInSideWindow(event: MouseEvent<HTMLAnchorElement>): void {
  if (
    event.defaultPrevented ||
    event.button !== 0 ||
    event.ctrlKey ||
    event.metaKey ||
    event.shiftKey ||
    event.altKey
  ) {
    return;
  }
  // Phones and tablets cannot put windows side by side.
  if (typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches) {
    return;
  }
  const url = event.currentTarget.href;
  if (!side || side.closed) {
    const opened = window.open('', SIDE_WINDOW_NAME, sideWindowFeatures());
    if (!opened) return;
    try {
      // The page shown there must not reach back into the app (as noopener on a link).
      opened.opener = null;
    } catch {
      // The window from before a reload, already showing another site: cut off when first opened.
    }
    side = opened;
  }
  side.location.href = url;
  side.focus();
  event.preventDefault();
}
