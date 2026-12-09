import { type FollowUpListItem, FollowUpState } from '@telesales/shared';
import { Link } from 'react-router';
import { paths } from '@/app/paths';
import { LinkButton } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { EmptyState } from '@/components/ui/EmptyState';
import { QueryState } from '@/components/ui/QueryState';
import { Segmented } from '@/components/ui/Segmented';
import { formatDateTime, formatRange } from '@/lib/format';
import { useViewState } from '@/lib/viewState';
import { useFollowUps } from './api';
import { FollowUpBadge } from './AppointmentBadges';

type Filter = 'all' | typeof FollowUpState.Pending | typeof FollowUpState.OnHold;

const FILTERS: { value: Filter; label: string }[] = [
  { value: 'all', label: 'すべて' },
  { value: FollowUpState.Pending, label: '予定（日程あり）' },
  { value: FollowUpState.OnHold, label: '調整待ち（日程なし）' },
];

/**
 * 変更の対応 (12/9): every モ変・先変 not finished yet, for all telemarketers — the person who
 * booked it and the person who changes it are often not the same. Oldest first.
 */
export function FollowUpsPage() {
  const [filter, setFilter] = useViewState<Filter>('followUps.filter', 'all');
  const list = useFollowUps();

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-3">
        <Segmented
          aria-label="表示する状態"
          value={filter}
          onChange={setFilter}
          options={FILTERS}
        />
        <p className="text-xs text-ink-sub">
          調整待ちは、3・5・10日たってもそのままのとき、テレマ全員にお知らせが届きます。
        </p>
      </div>
      <QueryState query={list}>
        {(items) => {
          const shown = items.filter((item) => filter === 'all' || item.followUp.state === filter);
          return shown.length === 0 ? (
            <Card>
              <EmptyState mood="done">対応待ちのモ変・先変はありません。</EmptyState>
            </Card>
          ) : (
            <ul className="flex flex-col gap-3">
              {shown.map((item) => (
                <li key={item.id}>
                  <FollowUpCard item={item} />
                </li>
              ))}
            </ul>
          );
        }}
      </QueryState>
    </div>
  );
}

function FollowUpCard({ item }: { item: FollowUpListItem }) {
  const onHold = item.followUp.state === FollowUpState.OnHold;
  return (
    <Card>
      <div className="flex flex-wrap items-start gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <FollowUpBadge followUp={item.followUp} />
            <Link to={paths.appointment(item.id)} className="font-bold text-link hover:underline">
              {item.company.name}
            </Link>
            <span className="text-sm text-ink-sub">
              {onHold ? '元の日程 ' : ''}
              {formatRange(item.startsAt, item.endsAt)}・{item.salesRep.name}
            </span>
          </div>
          {item.followUp.note && (
            <p className="mt-2 text-sm whitespace-pre-wrap">{item.followUp.note}</p>
          )}
          <p className="mt-1 text-xs text-ink-sub">
            {item.followUp.by ? `${item.followUp.by.name}さん・` : ''}
            {item.followUp.since && formatDateTime(item.followUp.since)}
            <span className={item.days >= 3 ? 'ml-2 font-bold text-danger' : 'ml-2'}>
              {item.days === 0 ? '今日' : `${item.days}日経過`}
            </span>
            ・アポ取得：{item.bookedBy.name}さん
          </p>
        </div>
        <LinkButton
          size="sm"
          variant={onHold ? 'primary' : 'secondary'}
          to={paths.appointment(item.id)}
        >
          {onHold ? '日程を入れる' : '対応する'}
        </LinkButton>
      </div>
    </Card>
  );
}
