import type { AppointmentListQuery } from '@telesales/shared';
import { ja } from '@/i18n/ja';

/** 12/10 */
function monthDay(date: string): string {
  const [, month, day] = date.split('-');
  return `${Number(month)}/${Number(day)}`;
}

/**
 * What the アポ一覧 is filtered by, one short piece per filter in use, shown beside 「絞り込み」
 * on phones (12/9). The number of pieces is the number of filters in use (the dates count once).
 */
export function summarize(
  query: AppointmentListQuery,
  names: { rep: (id: string) => string | undefined; booker: (id: string) => string | undefined },
): string[] {
  const parts: string[] = [];
  if (query.from || query.to) {
    parts.push(`${query.from ? monthDay(query.from) : ''}〜${query.to ? monthDay(query.to) : ''}`);
  }
  if (query.salesRepId) parts.push(`担当営業：${names.rep(query.salesRepId) ?? '…'}`);
  if (query.bookedById) parts.push(`アポ取得者：${names.booker(query.bookedById) ?? '…'}`);
  if (query.status) parts.push(ja.appointmentStatus[query.status]);
  if (query.q) parts.push(`「${query.q}」`);
  return parts;
}
