/**
 * The panels that stay in view beside the booking form (the rep's day, the summary) stick just
 * under the screen's fixed top — 戻る and the title, its height is --page-top — not at the very
 * top of the window, where that top covered their upper half (12/10).
 */
export const STICK_UNDER_PAGE_TOP = 'lg:sticky lg:top-[calc(var(--page-top,0px)+1rem)]';

/**
 * The rep's day is only as tall as fits under the fixed top with the panel's heading, legend and
 * hint (about 13rem, the legend wraps on narrow screens) and the row under the form (そのほかの項目, about 5rem): a taller panel is
 * pushed up under the fixed top when the page reaches its end. Where nothing sticks (phones,
 * --page-top unset) it stays as before, 100dvh − 20rem.
 */
export const DAY_UNDER_PAGE_TOP = 'calc(100dvh - max(var(--page-top, 0px) + 19rem, 20rem))';
