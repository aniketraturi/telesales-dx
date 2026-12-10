import { DayBeforeResult, jstMinutesOfDay, Permission } from '@telesales/shared';
import { CalendarClock, CircleCheck, PhoneOff } from 'lucide-react';
import { useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { paths } from '@/app/paths';
import { StickyExtra } from '@/components/ui/StickyTop';
import { DatePicker } from '@/components/ui/DatePicker';
import { Alert } from '@/components/ui/Alert';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { EmptyState } from '@/components/ui/EmptyState';
import { QueryState } from '@/components/ui/QueryState';
import { Checkbox } from '@/components/ui/Checkbox';
import { Dialog } from '@/components/ui/Dialog';
import { Textarea } from '@/components/ui/Textarea';
import { cn } from '@/components/ui/cn';
import { isSalesOnly } from '@/components/layout/navItems';
import { useCurrentUser } from '@/features/auth/hooks/useSession';
import { usePermission } from '@/features/auth/hooks/usePermission';
import { errorMessageOf } from '@/lib/api/errorMessage';
import { formatDate, formatRange, todayJst } from '@/lib/format';
import { ja } from '@/i18n/ja';
import { useDayBeforeCheck, useDayBeforeList } from './api';
import { DayBeforeBadge, FormatBadge } from './AppointmentBadges';
import { useViewState } from '@/lib/viewState';

/**
 * Day-before checks (spec §7): telemarketing appointments of the next business day.
 * Checks done after 12:00 are sent to the rep one by one (N14).
 */
export function DayBeforePage() {
  const [params] = useSearchParams();
  const fresh = params.get('mine') === '1';
  const [date, setDate] = useViewState('dayBefore.date', todayJst, { fresh });
  // Confirmed allocation (priority 2); the home tile links here with ?mine=1.
  const [onlyMine, setOnlyMine] = useViewState('dayBefore.onlyMine', fresh, { fresh });
  const { id: userId, roles } = useCurrentUser();
  // Sales (12/10): their own appointments (担当営業) first; everyone's is one untick away.
  const salesOnly = isSalesOnly(roles);
  const [ownAsRep, setOwnAsRep] = useViewState('dayBefore.ownAsRep', true);
  const repOnly = salesOnly && ownAsRep;
  const list = useDayBeforeList(date);
  const check = useDayBeforeCheck();
  const canCheck = usePermission(Permission.WriteDayBeforeChecks);
  const afterNoon = date === todayJst() && jstMinutesOfDay(new Date()) >= 12 * 60;

  return (
    <div className="flex flex-col gap-4">
      {/* Stays in the section's fixed top while the list scrolls (11/17). */}
      <StickyExtra>
        <div className="flex flex-wrap items-end gap-3">
          <label className="flex flex-col gap-1 text-sm font-bold">
            確認する日
            <DatePicker
              value={date}
              onChange={(e) => e.target.value && setDate(e.target.value)}
              className="w-48"
            />
          </label>
          {list.data && (
            <p className="pb-2 text-sm text-ink-sub">
              {`対象：${list.data.dates.map(formatDate).join('・')} のアポ（${
                repOnly
                  ? 'テレマが取ったアポのうち、自分が担当営業のもの'
                  : 'テレマが取ったアポのみ'
              }）`}
            </p>
          )}
          {salesOnly && (
            <Checkbox
              className="pb-2 sm:ml-auto"
              label="自分が担当営業のアポだけ"
              checked={ownAsRep}
              onChange={(e) => setOwnAsRep(e.target.checked)}
            />
          )}
          {/* 確認する人 is a telemarketer, so this one is not for sales. */}
          {!salesOnly && list.data?.allocated && (
            <Checkbox
              className="pb-2 sm:ml-auto"
              label="自分の担当だけ"
              checked={onlyMine}
              onChange={(e) => setOnlyMine(e.target.checked)}
            />
          )}
        </div>
      </StickyExtra>
      {afterNoon && (
        <Alert tone="info">
          12時を過ぎました。翌日のアポのメール（N4）は送信済みです。これから確認したアポは「営業へ送る」で1件ずつ送ってください。
        </Alert>
      )}
      {check.isError && <Alert tone="error">{errorMessageOf(check.error)}</Alert>}
      <QueryState query={list}>
        {(data) => {
          const items = shownDayBefore(data, {
            userId,
            repOnly,
            onlyMine: !salesOnly && onlyMine,
          });
          return items.length === 0 ? (
            <Card>
              <EmptyState mood="booked">
                {repOnly ? (
                  <>
                    確認する自分のアポはありません。
                    <span className="mt-1 block text-sm text-ink-sub">
                      ほかの営業のアポは「自分が担当営業のアポだけ」を外すと見られます。
                    </span>
                  </>
                ) : (
                  '確認するアポはありません。'
                )}
              </EmptyState>
            </Card>
          ) : (
            <ul className="flex flex-col gap-3">
              {items.map((item) => (
                <li key={item.id}>
                  <Card>
                    <div className="flex flex-wrap items-center gap-3">
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <Link
                            to={paths.appointment(item.id)}
                            className="font-bold text-link hover:underline"
                          >
                            {item.company.name}
                          </Link>
                          <FormatBadge format={item.format} />
                          <DayBeforeBadge result={item.dayBeforeResult} />
                        </div>
                        <p className="mt-1 text-sm text-ink-sub">
                          {formatRange(item.startsAt, item.endsAt)}・担当 {item.salesRep.name}・取得{' '}
                          {item.bookedBy.name}
                          {item.assignee && `・確認する人 ${item.assignee.name}`}
                        </p>
                        {item.dayBeforeNote && (
                          <p className="mt-1 text-sm whitespace-pre-wrap">
                            <span className="font-bold">コメント：</span>
                            {item.dayBeforeNote}
                          </p>
                        )}
                      </div>
                      {canCheck && (
                        <div className="flex flex-wrap items-center gap-2">
                          <DayBeforeChoice
                            result={item.dayBeforeResult}
                            note={item.dayBeforeNote}
                            companyName={item.company.name}
                            savingResult={
                              check.isPending && check.variables.id === item.id
                                ? check.variables.request.result
                                : null
                            }
                            onPick={(result, note) =>
                              check.mutateAsync({ id: item.id, request: { result, note } })
                            }
                          />
                          {item.dayBeforeResult && afterNoon && (
                            <Link
                              to={paths.appointmentMail(item.id, 'dayBefore')}
                              className="inline-flex h-10 items-center rounded-(--radius-control) border border-line-strong bg-surface px-4 text-sm font-medium text-ink hover:bg-hover"
                            >
                              営業へ送る
                            </Link>
                          )}
                        </div>
                      )}
                    </div>
                  </Card>
                </li>
              ))}
            </ul>
          );
        }}
      </QueryState>
    </div>
  );
}

/**
 * Which appointments the list shows: a sales rep's own (担当営業) when `repOnly`; a
 * telemarketer's own (確認する人) when `onlyMine` and the day is allocated; else all of them.
 */
export function shownDayBefore<
  T extends { salesRep: { id: string }; assignee?: { id: string } | null },
>(
  data: { items: readonly T[]; allocated: boolean },
  options: { userId: string; repOnly: boolean; onlyMine: boolean },
): T[] {
  return data.items.filter((item) => {
    if (options.repOnly) return item.salesRep.id === options.userId;
    if (options.onlyMine && data.allocated) return item.assignee?.id === options.userId;
    return true;
  });
}

const DONE: Record<DayBeforeResult, { icon: typeof CircleCheck; tone: string }> = {
  [DayBeforeResult.Confirmed]: {
    icon: CircleCheck,
    tone: 'border-success/40 bg-success-soft text-success',
  },
  [DayBeforeResult.NotReached]: {
    icon: PhoneOff,
    tone: 'border-warning/50 bg-warning-soft text-warning-ink',
  },
  [DayBeforeResult.Changed]: {
    icon: CalendarClock,
    tone: 'border-schedule/40 bg-schedule-soft text-schedule',
  },
};

/**
 * The day-before result (11/17: a highlighted button after 確認済み looked as if it still had to
 * be pressed). Before a result: the three choices as buttons. After: the result as a clear
 * status (icon, colour, 記録済み), with a small 「結果を変える」 to show the choices again.
 */
export function DayBeforeChoice({
  result,
  note = null,
  companyName = '',
  savingResult,
  onPick,
}: {
  result: DayBeforeResult | null;
  /** The memo written with the current result (12/9). */
  note?: string | null;
  companyName?: string;
  savingResult: DayBeforeResult | null;
  /** The memo is passed for 確認済み only; the other results clear it. */
  onPick: (result: DayBeforeResult, note?: string | null) => unknown;
}) {
  const [changing, setChanging] = useState(false);
  // 12/9: 確認済み first asks for a memo of the call; the check is recorded from the dialog.
  const [writing, setWriting] = useState(false);
  const memoDialog = (
    <DayBeforeMemoDialog
      open={writing}
      companyName={companyName}
      initialNote={result === DayBeforeResult.Confirmed ? note : null}
      saving={savingResult === DayBeforeResult.Confirmed}
      onClose={() => setWriting(false)}
      onSave={async (memo) => {
        await onPick(DayBeforeResult.Confirmed, memo);
        setWriting(false);
        setChanging(false);
      }}
    />
  );
  if (result && !changing && !savingResult && !writing) {
    const done = DONE[result];
    const Icon = done.icon;
    return (
      <>
        <span
          role="status"
          className={cn(
            'inline-flex h-10 items-center gap-2 border px-4 text-sm font-bold',
            done.tone,
          )}
        >
          <Icon aria-hidden="true" className="size-4.5" />
          {ja.dayBefore[result]}
          <span className="text-xs font-normal opacity-80">記録済み</span>
        </span>
        <Button variant="text" size="sm" onClick={() => setChanging(true)}>
          結果を変える
        </Button>
      </>
    );
  }
  return (
    <>
      {Object.values(DayBeforeResult).map((choice) => (
        <Button
          key={choice}
          variant="secondary"
          loading={savingResult === choice}
          aria-pressed={result === choice}
          className={cn(result === choice && 'border-main text-main')}
          onClick={() => {
            if (choice === DayBeforeResult.Confirmed) {
              setWriting(true);
              return;
            }
            void Promise.resolve(onPick(choice, null)).catch(() => undefined);
            setChanging(false);
          }}
        >
          {ja.dayBefore[choice]}
        </Button>
      ))}
      {changing && (
        <Button variant="text" size="sm" onClick={() => setChanging(false)}>
          やめる
        </Button>
      )}
      {memoDialog}
    </>
  );
}

/**
 * 「前日確認のコメント」 (12/9): what the customer said on the day-before call. Saving it
 * records 確認済み; the memo goes under the appointment in the 12:00 mail (N4) and in N14.
 * The dialog stays open if saving fails, so nothing typed is lost.
 */
export function DayBeforeMemoDialog({
  open,
  companyName,
  initialNote,
  saving,
  onClose,
  onSave,
}: {
  open: boolean;
  companyName: string;
  initialNote: string | null;
  saving: boolean;
  onClose: () => void;
  onSave: (note: string) => Promise<void>;
}) {
  const [note, setNote] = useState(initialNote ?? '');
  const [error, setError] = useState<unknown>(null);
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setNote(initialNote ?? '');
      setError(null);
    }
  }
  const save = async () => {
    setError(null);
    try {
      await onSave(note);
    } catch (caught) {
      setError(caught);
    }
  };
  return (
    <Dialog
      open={open}
      title="前日確認のコメント"
      onClose={onClose}
      footer={
        <>
          <Button variant="primary" loading={saving} onClick={() => void save()}>
            確認済み
          </Button>
          <Button variant="secondary" disabled={saving} onClick={onClose}>
            キャンセル
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <p className="text-sm text-ink-sub">
          {companyName && <span className="mr-2 font-bold text-ink">{companyName}</span>}
          電話で聞いた先方の様子を書いてください。12時の翌日のアポのメール（N4）で、このアポの
          [前日確認] の欄に入ります。
        </p>
        {error != null && <Alert tone="error">{errorMessageOf(error)}</Alert>}
        <Textarea
          aria-label="前日確認のコメント"
          rows={6}
          maxLength={1000}
          value={note}
          autoFocus
          placeholder="例：予定どおりで問題なし。駐車場は正面入口の左側。"
          onChange={(event) => setNote(event.target.value)}
        />
      </div>
    </Dialog>
  );
}
