import {
  type AppointmentChangeDto,
  type ChangeReason,
  followUpLabel,
  type FollowUpState,
} from '@telesales/shared';
import { formatRange } from '@/lib/format';
import { ja } from '@/i18n/ja';

const FOLLOW_UP_STATES: readonly string[] = ['PENDING', 'ON_HOLD', 'DONE', 'KEPT'];

function stateOf(value: unknown): FollowUpState | null {
  return typeof value === 'string' && FOLLOW_UP_STATES.includes(value)
    ? (value as FollowUpState)
    : null;
}

function reasonOf(value: unknown): ChangeReason | null {
  return value === 'OUR_SIDE' || value === 'CUSTOMER_SIDE' ? value : null;
}

/**
 * One line of the 経過 for a change of the appointment (12/9: who changed what, and what it
 * became), plus the memo written with it.
 */
export function changeEntry(change: AppointmentChangeDto): { text: string; note: string | null } {
  const { before, after } = change;
  const note = typeof after.note === 'string' && after.note ? after.note : null;
  const range =
    before.startsAt && before.endsAt ? formatRange(before.startsAt, before.endsAt) : null;

  if (after.status === 'CANCELLED') {
    return { text: '取り消し', note };
  }

  // 変更の対応: 予定 / 調整待ち / 元の日程で確定, or taken back with the request.
  if ('followUpState' in after) {
    const state = stateOf(after.followUpState);
    if (!state) {
      return { text: '変更の対応を取り下げ（モ変予定を解除）', note };
    }
    const reason = reasonOf(after.followUpReason) ?? change.reason;
    const label = followUpLabel({ state, reason });
    const previous = stateOf(before.followUpState);
    const from =
      previous && previous !== state
        ? `（${followUpLabel({ state: previous, reason: reasonOf(before.followUpReason) ?? reason })}から）`
        : '';
    const what =
      state === 'ON_HOLD'
        ? `${range ?? '元の日程'} の予定を取り消し、日程を調整中`
        : state === 'KEPT'
          ? `${range ?? '元の日程'} のまま確定`
          : `${range ?? '元の日程'} は残したまま、あとで変更`;
    return { text: `【${label}】${what}${from}`, note };
  }

  const moved = before.startsAt && after.startsAt && before.endsAt && after.endsAt;
  const repChanged =
    before.salesRep && after.salesRep && before.salesRep.id !== after.salesRep.id
      ? `担当営業 ${before.salesRep.name} → ${after.salesRep.name}`
      : '';
  if (moved && change.reason) {
    // A date or rep change is always モ変 or 先変, and leaves it 済み (12/9).
    const label = followUpLabel({ state: 'DONE', reason: change.reason });
    const times =
      before.startsAt === after.startsAt && before.endsAt === after.endsAt
        ? ''
        : `${formatRange(before.startsAt ?? '', before.endsAt ?? '')} → ${formatRange(after.startsAt ?? '', after.endsAt ?? '')}`;
    return { text: `【${label}】${[times, repChanged].filter(Boolean).join('／')}`, note };
  }
  const reason = change.reason ? `【${ja.changeReason[change.reason]}】` : '';
  return {
    text: `${reason}${moved ? `${formatRange(before.startsAt ?? '', before.endsAt ?? '')} → ${formatRange(after.startsAt ?? '', after.endsAt ?? '')}` : '変更'}${repChanged ? `／${repChanged}` : ''}`,
    note,
  };
}
