import { AppointmentSource, Permission, Role } from '@telesales/shared';
import {
  type LucideIcon,
  CalendarCheck,
  CalendarClock,
  CalendarPlus,
  CheckCheck,
  ListTodo,
  PhoneOutgoing,
  ClipboardCheck,
  CopyCheck,
  FileWarning,
  ListPlus,
  MessageSquareWarning,
  PhoneCall,
  UserCheck,
} from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { paths } from '@/app/paths';
import { MoraBot } from '@/components/brand/MoraBot';
import { DailyOmikuji } from '@/components/fun/DailyOmikuji';
import { Scene, type SceneName } from '@/components/illustrations/Scenes';
import { cn } from '@/components/ui/cn';
import { useCurrentUser } from '@/features/auth/hooks/useSession';
import { useHomeSummary } from '@/features/dashboard/api';
import { formatShortDate, todayJst } from '@/lib/format';
import { useIsPhone } from '@/lib/useMediaQuery';
import { ja } from '@/i18n/ja';
import { isSalesOnly } from '@/components/layout/navItems';
import { MenuCard } from './MenuCard';
import { adminMenu, mainMenu, type MenuItem, visibleItems } from './menus';
import { greetingAt, jstHour } from './greeting';
import { Hearts, lunchPhase, LunchQuestion, Onigiri } from './LunchMoment';

function MenuGrid({ items }: { items: MenuItem[] }) {
  return (
    <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
      {items.map((item) => (
        <li key={item.key}>
          <MenuCard item={item} />
        </li>
      ))}
    </ul>
  );
}

interface Task {
  key: string;
  label: string;
  count: number;
  to: string;
  icon: LucideIcon;
  urgent?: boolean;
}

function TaskTile({ task }: { task: Task }) {
  return (
    <Link
      to={task.to}
      className={cn(
        'lift flex items-center gap-3 border bg-surface p-4 shadow-(--shadow-card) hover:border-main-line hover:bg-main-soft/40 hover:shadow-(--shadow-raised)',
        task.urgent && task.count > 0 ? 'border-danger/40' : 'border-line',
      )}
    >
      <task.icon
        aria-hidden="true"
        className={cn(
          'size-6 shrink-0',
          task.urgent && task.count > 0 ? 'text-danger' : 'text-ink-sub',
        )}
      />
      <span className="min-w-0 flex-1 text-sm font-medium">{task.label}</span>
      <span
        className={cn('text-2xl font-bold tabular-nums', task.count === 0 && 'text-ink-disabled')}
      >
        {task.count}
      </span>
    </Link>
  );
}

/** The home picture shows the person's own part of the work. */
function sceneFor(roles: readonly string[]): SceneName {
  if (roles.includes(Role.Admin)) return 'flow';
  if (roles.includes(Role.TelemaLead) || roles.includes(Role.Telema)) return 'calling';
  if (roles.includes(Role.Sales)) return 'schedule';
  return 'report';
}

/** Home: what needs this person's attention, then the modules (decided by permissions). */
export function HomePage() {
  const { id: userId, permissions, name, roles } = useCurrentUser();
  // Lunch answer: replays MoraBot's hop (key) and shows hearts when it was good.
  const [reaction, setReaction] = useState<{ n: number; happy: boolean }>({ n: 0, happy: false });
  const summary = useHomeSummary();
  const main = visibleItems(mainMenu, permissions).filter(
    (item) => !(item.key === 'calls' && isSalesOnly(roles)),
  );
  const admin = visibleItems(adminMenu, permissions);
  const can = (permission: Permission) => permissions.includes(permission);
  const canBookOwn = can(Permission.ManageSalesAppointments);
  const phone = useIsPhone();
  const data = summary.data;

  const tasks: Task[] = data
    ? [
        ...(can(Permission.WorkOnAppointments)
          ? [
              {
                key: 'today',
                label: '今日の予定',
                count: data.todayPlans,
                to: `${paths.schedule}?view=day&date=${todayJst()}`,
                icon: CalendarCheck,
              },
              {
                key: 'confirm',
                label: '確認していないアポ',
                count: data.unconfirmedAppointments,
                to: paths.appointments,
                icon: UserCheck,
                urgent: true,
              },
              {
                key: 'results',
                label: '結果を入れていないアポ',
                count: data.missingResults,
                to: paths.appointments,
                icon: FileWarning,
                urgent: true,
              },
              {
                key: 'nextActions',
                label: '期限が来た次回アクション',
                count: data.nextActionsDue,
                to: paths.nextActions,
                icon: ListTodo,
                urgent: true,
              },
            ]
          : []),
        ...(can(Permission.ConfirmAllocation) && data.allocationToConfirm
          ? [
              {
                key: 'allocation',
                label: '今日の割り振りの確定',
                count: 1,
                to: paths.telemaAllocation,
                icon: CheckCheck,
                urgent: true,
              },
            ]
          : []),
        ...(can(Permission.WriteShifts) && data.myCalls + data.myDayBefore > 0
          ? [
              {
                key: 'myCalls',
                label: '今日の担当（架電）',
                count: data.myCalls,
                to: `${paths.calls}?mine=1`,
                icon: PhoneOutgoing,
              },
              {
                key: 'myDayBefore',
                label: '今日の担当（前日確認）',
                count: data.myDayBefore,
                to: `${paths.dayBefore}?mine=1`,
                icon: ClipboardCheck,
              },
            ]
          : []),
        ...(can(Permission.WriteDayBeforeChecks)
          ? [
              {
                key: 'dayBefore',
                label: `前日確認（${formatShortDate(data.dayBeforeDate)}〜）`,
                count: data.dayBeforePending,
                to: paths.dayBefore,
                icon: ClipboardCheck,
                urgent: true,
              },
            ]
          : []),
        ...(can(Permission.HandleChangeRequests)
          ? [
              {
                key: 'requests',
                label: '未対応の変更依頼',
                count: data.openChangeRequests,
                to: paths.changeRequests,
                icon: MessageSquareWarning,
                urgent: true,
              },
              {
                key: 'followUps',
                label: 'モ変・先変の対応待ち',
                count: data.openFollowUps,
                to: paths.followUps,
                icon: CalendarClock,
              },
            ]
          : []),
        ...(can(Permission.WriteCallRecords)
          ? [
              {
                key: 'lists',
                label: '新しい架電リスト（7日間）',
                count: data.newCallLists,
                to: paths.callsImports,
                icon: ListPlus,
              },
            ]
          : []),
        ...(can(Permission.ResolveDuplicates)
          ? [
              {
                key: 'dups',
                label: '重複・要確認',
                count: data.duplicatesToResolve,
                to: paths.callsDuplicates,
                icon: CopyCheck,
              },
            ]
          : []),
      ]
    : [];

  const open = tasks.reduce((sum, task) => sum + task.count, 0);
  const hour = jstHour();
  const greeting = greetingAt(hour);
  const lunch = lunchPhase(hour);

  return (
    // Phones (12/10): closer together, so 今日やること shows down to its 4th tile.
    <div className="flex flex-col gap-5 md:gap-10">
      <div className="flex items-center gap-4 overflow-hidden border border-line bg-surface px-6 py-5 shadow-(--shadow-card) max-md:py-3.5 max-sm:px-4">
        <div key={reaction.n} className="morabot-cheer relative shrink-0">
          <span aria-hidden="true" className="morabot-sparkles">
            <i />
            <i />
            <i />
          </span>
          <MoraBot
            mood={reaction.happy || (data && open === 0) ? 'done' : lunch ? 'callHappy' : 'report'}
            size={phone ? 80 : 104}
            title=""
          />
          {lunch === 'eating' && <Onigiri />}
          {reaction.happy && <Hearts />}
        </div>
        <div className="min-w-0 flex-1">
          {lunch === 'asking' ? (
            <LunchQuestion
              userId={userId}
              onAnswer={(key) => setReaction((r) => ({ n: r.n + 1, happy: key !== 'notyet' }))}
            />
          ) : (
            <p className="morabot-cheer-bubble mb-1.5 inline-block bg-main-soft px-2.5 py-1 text-xs font-bold text-main">
              {greeting.cheer}
            </p>
          )}
          <p className="text-lg font-bold">
            {name}
            {greeting.suffix}
          </p>
          <p className="text-sm text-ink-sub">
            {!data
              ? ja.common.loading
              : open === 0
                ? '今日やることは、いまはありません。'
                : `今日やることが ${open} 件あります。`}
          </p>
        </div>
        <Scene name={sceneFor(roles)} className="-my-3 w-60 shrink-0 max-sm:hidden" />
      </div>
      {canBookOwn ? (
        // 自分で取ったアポを登録 beside the omikuji (12/10), so no row is added above 今日やること.
        <div className="flex items-stretch gap-3 md:gap-4">
          <DailyOmikuji userId={userId} compactOnPhone className="min-w-0 flex-1" />
          <Link
            to={`${paths.book}?${new URLSearchParams({
              source: AppointmentSource.SalesBooked,
              repId: userId,
              date: todayJst(),
            }).toString()}`}
            className="flex min-w-0 flex-1 items-center gap-3 border border-line bg-surface px-4 py-3 shadow-(--shadow-card) transition-colors hover:border-main-line hover:bg-main-soft md:w-80 md:flex-none"
          >
            <span className="flex size-10 shrink-0 items-center justify-center bg-main-soft text-main">
              <CalendarPlus aria-hidden="true" className="size-5" />
            </span>
            <span className="min-w-0">
              <span className="block text-sm font-bold text-ink">自分で取ったアポを登録</span>
              <span className="block truncate text-xs text-ink-sub">
                日時・会社を入れてアポを登録
              </span>
            </span>
          </Link>
        </div>
      ) : (
        <DailyOmikuji userId={userId} />
      )}
      {tasks.length > 0 && (
        <section aria-labelledby="tasks-title">
          <h1 id="tasks-title" className="mb-3 text-lg font-bold">
            今日やること
          </h1>
          <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {tasks.map((task) => (
              <li key={task.key}>
                <TaskTile task={task} />
              </li>
            ))}
          </ul>
        </section>
      )}
      <section aria-labelledby="home-title">
        <h2 id="home-title" className="mb-4 text-lg font-bold">
          {ja.home.title}
        </h2>
        <MenuGrid items={main} />
        {can(Permission.WriteCallRecords) && (
          <p className="mt-3 flex items-center gap-1.5 text-sm text-ink-sub">
            <PhoneCall className="size-4" aria-hidden="true" />
            架電は「{ja.module.calls}」から企業を開いて始めます。
          </p>
        )}
      </section>
      {admin.length > 0 && (
        <section aria-labelledby="admin-title">
          <h2 id="admin-title" className="mb-4 text-lg font-bold">
            {ja.admin.title}
          </h2>
          <MenuGrid items={admin} />
        </section>
      )}
    </div>
  );
}
