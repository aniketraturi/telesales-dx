import type { AppointmentChangeDto } from '@telesales/shared';
import { describe, expect, it } from 'vitest';
import { changeEntry } from './changeHistory';

const person = { id: 'u1', name: 'テレマ 花子' };
const original = { startsAt: '2026-12-17T06:00:00.000Z', endsAt: '2026-12-17T07:00:00.000Z' };

function change(fields: Partial<AppointmentChangeDto>): AppointmentChangeDto {
  return {
    id: 'c1',
    changedBy: person,
    reason: null,
    before: {},
    after: {},
    createdAt: '2026-12-09T01:00:00.000Z',
    ...fields,
  };
}

describe('経過 of 変更の対応 (12/9): who changed what, and what it became', () => {
  it('予定 keeps the date, with the memo', () => {
    const entry = changeEntry(
      change({
        reason: 'CUSTOMER_SIDE',
        before: { ...original, followUpState: null },
        after: { followUpState: 'PENDING', followUpReason: 'CUSTOMER_SIDE', note: '先方から相談' },
      }),
    );
    expect(entry.text).toMatch(/^【先変予定】12\/17（木） 15:00〜16:00 は残したまま、あとで変更$/);
    expect(entry.note).toBe('先方から相談');
  });

  it('調整待ち says the date was given up, and what it was before', () => {
    const entry = changeEntry(
      change({
        reason: 'CUSTOMER_SIDE',
        before: { ...original, followUpState: 'PENDING', followUpReason: 'CUSTOMER_SIDE' },
        after: { followUpState: 'ON_HOLD', followUpReason: 'CUSTOMER_SIDE' },
      }),
    );
    expect(entry.text).toContain('【先変調整待ち】');
    expect(entry.text).toContain('の予定を取り消し、日程を調整中');
    expect(entry.text).toContain('（先変予定から）');
  });

  it('a date change is 済み with before → after', () => {
    const entry = changeEntry(
      change({
        reason: 'OUR_SIDE',
        before: { ...original, salesRep: { id: 'r1', name: '営業 一郎' } },
        after: {
          startsAt: '2026-12-24T05:00:00.000Z',
          endsAt: '2026-12-24T06:00:00.000Z',
          salesRep: { id: 'r1', name: '営業 一郎' },
        },
      }),
    );
    expect(entry.text).toMatch(/^【モ変済み】12\/17.* → 12\/24/);
  });

  it('a rep-only change is モ変済み with the reps', () => {
    const entry = changeEntry(
      change({
        reason: 'OUR_SIDE',
        before: { ...original, salesRep: { id: 'r1', name: '営業 一郎' } },
        after: { ...original, salesRep: { id: 'r2', name: '営業 二郎' } },
      }),
    );
    expect(entry.text).toBe('【モ変済み】担当営業 営業 一郎 → 営業 二郎');
  });

  it('元の日程で確定 and a withdrawn request', () => {
    expect(
      changeEntry(
        change({
          reason: 'OUR_SIDE',
          before: { ...original, followUpState: 'PENDING' },
          after: { followUpState: 'KEPT', followUpReason: 'OUR_SIDE' },
        }),
      ).text,
    ).toContain('【元の日程で確定（モ変）】');
    expect(
      changeEntry(
        change({
          before: { ...original, followUpState: 'PENDING' },
          after: { followUpState: null, note: '変更依頼を取り下げ' },
        }),
      ),
    ).toEqual({ text: '変更の対応を取り下げ（モ変予定を解除）', note: '変更依頼を取り下げ' });
  });

  it('a cancellation keeps its memo', () => {
    expect(changeEntry(change({ after: { status: 'CANCELLED', note: '先方都合' } }))).toEqual({
      text: '取り消し',
      note: '先方都合',
    });
  });
});
