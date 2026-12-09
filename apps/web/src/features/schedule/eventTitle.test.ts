import type { PlanDto } from '@telesales/shared';
import { describe, expect, it } from 'vitest';
import { eventTitle } from './events';

const plan = (followUp: NonNullable<PlanDto['appointment']>['followUp']) =>
  ({
    title: '試験工業株式会社',
    companyName: null,
    appointment: { followUp },
  }) as unknown as PlanDto;

describe('calendar name with 変更の対応 (12/9)', () => {
  it('shows the mark the app keeps, not one typed into the name', () => {
    expect(eventTitle(plan({ state: 'PENDING', reason: 'OUR_SIDE' }))).toBe(
      '試験工業株式会社 ＊モ変予定',
    );
    expect(eventTitle(plan({ state: 'DONE', reason: 'OUR_SIDE' }))).toBe(
      '試験工業株式会社 ＊モ変済み',
    );
  });

  it('is the plain name without one', () => {
    expect(eventTitle(plan(null))).toBe('試験工業株式会社');
  });
});
