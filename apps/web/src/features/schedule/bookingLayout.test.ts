import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DAY_UNDER_PAGE_TOP, STICK_UNDER_PAGE_TOP } from './bookingLayout';

// 12/10: scrolling the booking page, the fixed top (戻る・title) covered the upper half of
// 「〇〇さんの予定」. The panels beside the form stick under it instead.
describe('booking page panels stay under the fixed top', () => {
  it('stick at --page-top, not at the top of the window', () => {
    expect(STICK_UNDER_PAGE_TOP).toContain('lg:sticky');
    expect(STICK_UNDER_PAGE_TOP).toContain('var(--page-top');
    expect(DAY_UNDER_PAGE_TOP).toContain('var(--page-top');
  });

  it('the booking page uses them (no panel sticks at top-4 under the header)', () => {
    const page = readFileSync('src/features/schedule/BookingPage.tsx', 'utf8');
    expect(page).not.toMatch(/lg:sticky lg:top-4/);
    // The import and the two panels (the rep's day, the summary).
    expect(page.match(/\bSTICK_UNDER_PAGE_TOP\b/g)?.length).toBe(3);
    expect(page).toContain('maxHeight={DAY_UNDER_PAGE_TOP}');
  });
});
