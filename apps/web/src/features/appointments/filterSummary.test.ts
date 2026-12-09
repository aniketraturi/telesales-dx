import { describe, expect, it } from 'vitest';
import { ja } from '@/i18n/ja';
import { summarize } from './filterSummary';

const names = {
  rep: (id: string) => (id === 'r1' ? '佐藤 健' : undefined),
  booker: (id: string) => (id === 't1' ? '田中 美咲' : undefined),
};

describe('アポ一覧 filter summary on phones (12/9)', () => {
  it('is empty when nothing is filtered', () => {
    expect(summarize({}, names)).toEqual([]);
  });

  it('shows one piece per filter in use, the dates as one', () => {
    expect(
      summarize(
        {
          from: '2026-12-10',
          to: '2026-12-31',
          salesRepId: 'r1',
          bookedById: 't1',
          status: 'SCHEDULED',
          q: 'サンプル',
        },
        names,
      ),
    ).toEqual([
      '12/10〜12/31',
      '担当営業：佐藤 健',
      'アポ取得者：田中 美咲',
      ja.appointmentStatus.SCHEDULED,
      '「サンプル」',
    ]);
  });

  it('keeps an open end and waits for names still loading', () => {
    expect(summarize({ from: '2026-12-10', salesRepId: 'x' }, names)).toEqual([
      '12/10〜',
      '担当営業：…',
    ]);
  });
});
