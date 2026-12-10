import {
  addDays,
  isWeekend,
  jstMinutesOfDay,
  Permission,
  PlanStatus,
  repIdsOfArea,
  Role,
  weekdayJa,
} from '@telesales/shared';
import {
  CalendarDays,
  CalendarOff,
  Check,
  ChevronLeft,
  ChevronRight,
  Clock,
  FileUp,
  Keyboard,
  Maximize2,
  Printer,
  Minimize2,
  Minus,
  PanelLeft,
  Plus,
  Search,
  SlidersHorizontal,
  Sparkles,
  UserPlus,
  Video,
  X,
} from 'lucide-react';
import {
  type ReactNode,
  type RefObject,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Link, useHref, useSearchParams } from 'react-router';
import { paths } from '@/app/paths';
import { Button } from '@/components/ui/Button';
import { cn } from '@/components/ui/cn';
import { Dialog } from '@/components/ui/Dialog';
import { MenuButton, menuItemClass } from '@/components/ui/MenuButton';
import { QueryState } from '@/components/ui/QueryState';
import { Segmented } from '@/components/ui/Segmented';
import { StickyTop } from '@/components/ui/StickyTop';
import { Select } from '@/components/ui/Select';
import { usePermission } from '@/features/auth/hooks/usePermission';
import { useCurrentUser } from '@/features/auth/hooks/useSession';
import { formatTime, monthRange, startOfWeek, todayJst, toInstant } from '@/lib/format';
import { ja } from '@/i18n/ja';
import { AgendaView } from './AgendaView';
import { AreaPicker, useSalesAreas } from '@/features/calls/AreaPicker';
import { useSalesPanel } from '@/features/calls/SalesPanel';
import { useSavePlan, useSchedule } from './api';
import { existingListBookingHref } from './bookingLinks';
import { useEventPeek } from './calendar/EventPeek';
import { DayTimeline } from './calendar/DayTimeline';
import { busyRanges, freeMinutes, hoursLabel, WORK_END, WORK_START } from './calendar/layout';
import { MemberMenu, PAGE_SIZE } from './calendar/MemberMenu';
import type { SavedGroup } from './calendar/MemberPicker';
import { MiniMonth } from './calendar/MiniMonth';
import { TimeGrid, useNow } from './calendar/TimeGrid';
import { useTelemaHours } from './telemaHours';
import { DayView } from './DayView';
import { EventDetailDialog } from './EventDetailDialog';
import {
  buildEvents,
  type CalendarEvent,
  EVENT_STYLE,
  type EventKind,
  eventsOn,
  isDayOff,
  minutesWithin,
} from './events';
import { MonthView } from './MonthView';
import { PlanDialog } from './PlanDialog';
import { TimeOffDialog } from './TimeOffDialog';
import { PersonSummary, WeekView, weekTotals } from './WeekView';
import { personColor } from './calendar/people';
import { useViewState } from '@/lib/viewState';
import { PHONE_QUERY, useIsPhone } from '@/lib/useMediaQuery';
import { useLanguage } from '@/i18n/english/language';

type View = 'day' | 'workweek' | 'week' | 'month' | 'list';

const VIEWS: { value: View; label: string; hint: string }[] = [
  { value: 'day', label: '日', hint: '日（D）' },
  // 稼働日 (11/17, as in Teams): the week without Saturday and Sunday.
  { value: 'workweek', label: '稼働日', hint: '稼働日・月〜金（R）' },
  { value: 'week', label: '週', hint: '週（W）' },
  { value: 'month', label: '月', hint: '月（M）' },
  { value: 'list', label: 'リスト', hint: 'リスト（L）' },
];

/**
 * The switch in English mode (12/9): a lone 日・月 is translated as a weekday (Sun, Mon) on the
 * calendars, so the switch gives its own words. Japanese is unchanged.
 */
const VIEWS_ENGLISH: Record<View, { label: string; hint: string }> = {
  day: { label: 'Day', hint: 'Day (D)' },
  workweek: { label: 'Workweek', hint: 'Workweek, Mon–Fri (R)' },
  week: { label: 'Week', hint: 'Week (W)' },
  month: { label: 'Month', hint: 'Month (M)' },
  list: { label: 'List', hint: 'List (L)' },
};

/** Phones (12/9): seven columns don't fit, so no 週 or 稼働日 there. */
const PHONE_VIEWS = VIEWS.filter(
  (option) => option.value !== 'week' && option.value !== 'workweek',
);

type Sort = 'name' | 'free' | 'busy';
const SORT_OPTIONS: { value: Sort; label: string }[] = [
  { value: 'name', label: '並び：名前順' },
  { value: 'free', label: '並び：空きが多い順' },
  { value: 'busy', label: '並び：アポが多い順' },
];

/** One of the add buttons (休みを入力, アポの登録, 予定を追加): a link or an action. */
interface AddAction {
  key: string;
  label: string;
  icon: ReactNode;
  to?: string;
  run?: () => void;
}

const KINDS: EventKind[] = [
  'appointment',
  'salesAppointment',
  'plan',
  'tentative',
  'attending',
  'timeoff',
  'lock',
];

const ZOOMS = [0.75, 1, 1.4, 1.9];
const LIST_DAYS = 14;
/**
 * More people than this and the day is drawn as rows (timeline) instead of columns. A page
 * shows at most PAGE_SIZE people, so 全員 is columns too: names on top, time on the left,
 * as when people are picked (feedback 11/12).
 */
const DAY_COLUMNS_MAX = PAGE_SIZE;

function rangeFor(view: View, date: string): { from: string; to: string } {
  if (view === 'day') return { from: date, to: date };
  if (view === 'week' || view === 'workweek') {
    const start = startOfWeek(date);
    return { from: start, to: addDays(start, view === 'workweek' ? 4 : 6) };
  }
  if (view === 'list') return { from: date, to: addDays(date, LIST_DAYS - 1) };
  const month = monthRange(date);
  return { from: startOfWeek(month.from), to: addDays(startOfWeek(month.to), 6) };
}

/** Per-viewer display preferences (zoom, free time, hidden kinds); never required. */
function usePref<T>(key: string, initial: T): [T, (value: T) => void] {
  const [value, setValue] = useState<T>(() => {
    try {
      const raw = localStorage.getItem(`telesales.schedule.${key}`);
      return raw ? (JSON.parse(raw) as T) : initial;
    } catch {
      return initial;
    }
  });
  const set = (next: T) => {
    setValue(next);
    try {
      localStorage.setItem(`telesales.schedule.${key}`, JSON.stringify(next));
    } catch {
      // Private mode or blocked storage: the preference just isn't remembered.
    }
  };
  return [value, set];
}

const SHORTCUTS: [string, string][] = [
  ['T', '今日へ'],
  ['← / →', '前へ・次へ'],
  ['D・R・W・M・L', '日・稼働日・週・月・リスト'],
  ['/', '予定を検索'],
  ['F', '空き時間の表示を切り替え'],
  ['+ / −', '時間の幅を広げる・狭める'],
  ['N', '予定を追加'],
  ['?', 'このショートカット一覧'],
];

/** `?people=all`: everyone, for those who otherwise open on their own schedule. */
const ALL_PEOPLE = 'all';

/** ② The single sales schedule: day / week / month / list, other reps too (spec §6). */
export function SchedulePage() {
  const user = useCurrentUser();
  const pageRef = useRef<HTMLDivElement>(null);
  // One scroll only (11/17): the calendar's own scroll area gets exactly the room left on the
  // screen under the fixed top, so the page itself does not scroll as well.
  const viewBox = useRef<HTMLDivElement>(null);
  const [room, setRoom] = useState(600);
  useLayoutEffect(() => {
    const measure = () => {
      // Phones (12/9): the top scrolls away, so the calendar gets the screen between the top
      // bar (52 px) and the bottom menu (56 px), less the member menu row and a margin.
      if (window.matchMedia?.(PHONE_QUERY).matches) {
        setRoom(Math.max(320, Math.floor(window.innerHeight - 52 - 56 - 96)));
        return;
      }
      const top = (viewBox.current?.getBoundingClientRect().top ?? 0) + window.scrollY;
      // Under it: the member menu row, the hint line and the page's bottom padding.
      setRoom(Math.max(320, Math.floor(window.innerHeight - top - 96)));
    };
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  });
  const fill = `${room}px`;
  const railHeight = `${room + 72}px`;
  const fullScreen = useFullScreen(pageRef);
  const [params, setParams] = useSearchParams();
  const date = params.get('date') ?? todayJst();
  const phone = useIsPhone();
  const language = useLanguage();
  // Phones (12/9) open on the day (today, or the date asked for); wider screens on the week.
  const asked = (params.get('view') as View | null) ?? (phone ? 'day' : 'week');
  // Phones (12/9): a link to 週 or 稼働日 shows that date's day, as 週 is not offered there.
  const phoneWeek = phone && (asked === 'week' || asked === 'workweek');
  const requested: View = phoneWeek ? 'day' : asked;
  // 稼働日 is the week view with Monday–Friday only; everything else treats it as a week.
  const workWeek = requested === 'workweek';
  const view: Exclude<View, 'workweek'> = workWeek ? 'week' : requested;
  const weekDays = workWeek ? 5 : 7;
  const canPlans = usePermission(Permission.WriteSalesPlans);
  const isAdmin = usePermission(Permission.Administer);
  // A sales rep opens on their own schedule (request 11/11); 全員 is kept as ?people=all.
  const ownByDefault = user.roles.includes(Role.Sales) && !isAdmin;
  // ?person= (one) is still read so old links keep working.
  const peopleParam = params.get('people') ?? params.get('person') ?? '';
  const chosen =
    peopleParam === ALL_PEOPLE
      ? []
      : peopleParam
        ? peopleParam.split(',').filter(Boolean)
        : ownByDefault
          ? [user.id]
          : [];
  const canShifts = usePermission(Permission.WriteShifts);
  const canWritePlans = canPlans || isAdmin;
  const canTimeOff = canWritePlans || canShifts;
  const canSalesBook = usePermission(Permission.ManageSalesAppointments);
  const canTelemaBook = usePermission(Permission.ManageTelemaAppointments);

  const { from, to } = rangeFor(requested, date);
  // useHref adds the path the app is served under (e.g. /telesales-dx/); a bare path 404s there.
  // Every sales rep is printed (request 11/2), whoever is shown on screen.
  const printHref = useHref(`${paths.schedulePrint}?${new URLSearchParams({ date }).toString()}`);
  const schedule = useSchedule(from, to, []);
  const [selected, setSelected] = useState<CalendarEvent | null>(null);
  const [planDialog, setPlanDialog] = useState<{
    event?: CalendarEvent;
    defaults?: {
      ownerId: string;
      date: string;
      time?: string;
      endTime?: string;
      title?: string;
      attendeeIds?: string[];
      allDay?: boolean;
    };
  } | null>(null);
  const [timeOffDialog, setTimeOffDialog] = useState<{ userId: string; date: string } | null>(null);
  const [query, setQuery] = useViewState('schedule.query', '');
  const [zoom, setZoom] = usePref('zoom', 1);
  const [showFree, setShowFree] = usePref('free', false);
  // 9:00〜18:00 only, with taller hours filling the view (テレマ 11/18).
  // Telemarketing starts in 9–18 (request 11/27); anyone can switch it.
  const telemaHours = useTelemaHours();
  // Telemarketing always sees 9–18 (11/30: never the extended hours); others can switch it.
  const [workHoursPref, setWorkHours] = usePref('workHours', telemaHours);
  const workHours = telemaHours || workHoursPref;
  const gridHours = workHours ? { dayStart: WORK_START, dayEnd: WORK_END, fit: true } : {};
  const [hidden, setHidden] = usePref<EventKind[]>('hiddenKinds', []);
  const [railOpen, setRailOpen] = usePref('rail', true);
  const [sort, setSort] = usePref<Sort>('sort', 'name');
  // The side panel as a sheet, on phones and tablets where it has no room beside the calendar.
  const [calendarSheet, setCalendarSheet] = useState(false);
  const [groups, setGroups] = usePref<SavedGroup[]>('groups', []);
  const [page, setPage] = useState(0);
  const [help, setHelp] = useState(false);
  const search = useRef<HTMLInputElement>(null);
  const peek = useEventPeek();
  const now = useNow();

  const update = (next: Partial<{ date: string; view: View; people: string }>) => {
    const merged = new URLSearchParams(params);
    merged.delete('person');
    for (const [key, value] of Object.entries(next)) {
      if (value) merged.set(key, value);
      else merged.delete(key);
    }
    setParams(merged, { replace: true });
  };
  const step = (direction: 1 | -1) => {
    if (view === 'day') update({ date: addDays(date, direction) });
    else if (view === 'week') update({ date: addDays(date, 7 * direction) });
    else if (view === 'list') update({ date: addDays(date, LIST_DAYS * direction) });
    else {
      const [year, month] = date.split('-').map(Number) as [number, number];
      const target = new Date(Date.UTC(year, month - 1 + direction, 1));
      update({ date: target.toISOString().slice(0, 10) });
    }
  };
  const zoomBy = (by: 1 | -1) => {
    const index = ZOOMS.indexOf(zoom);
    setZoom(ZOOMS[Math.max(0, Math.min(ZOOMS.length - 1, (index < 0 ? 1 : index) + by))] ?? 1);
  };

  const allEvents = useMemo(
    () => (schedule.data ? buildEvents(schedule.data) : []),
    [schedule.data],
  );
  const needle = query.trim().toLowerCase();
  const events = allEvents.filter(
    (event) =>
      !hidden.includes(event.kind) &&
      (!needle ||
        [
          event.title,
          event.plan?.note,
          event.plan?.appointment?.companyName,
          event.plan?.owner.name,
        ]
          .filter(Boolean)
          .some((text) => (text ?? '').toLowerCase().includes(needle))),
  );
  const allPeople = schedule.data?.people ?? [];
  const order = allPeople.map((person) => person.id);
  // テレマ narrow the reps to one area (a prefecture or city of the 営業担当表, 11/17), shared with the call list.
  const areaPanel = useSalesPanel();
  const salesArea = canTelemaBook ? (areaPanel?.area ?? null) : null;
  const salesAreas = useSalesAreas();
  const inArea = repIdsOfArea(salesAreas.data ?? [], salesArea);
  const chosenPeople = chosen.length ? allPeople.filter((p) => chosen.includes(p.id)) : allPeople;
  const picked = inArea ? chosenPeople.filter((p) => inArea.has(p.id)) : chosenPeople;
  // Sort by free time or appointments in the shown range, so a big team still reads well.
  const rangeDays = Array.from(
    { length: Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000) + 1 },
    (_, index) => addDays(from, index),
  ).filter((day) => !isWeekend(day));
  const scoreOf = (id: string) =>
    sort === 'free'
      ? -rangeDays.reduce((sum, day) => sum + freeMinutes(eventsOn(allEvents, day, id), day), 0)
      : -allEvents.filter(
          (event) =>
            event.personId === id &&
            (event.kind === 'appointment' || event.kind === 'salesAppointment') &&
            event.startsAt.slice(0, 10) >= from &&
            event.startsAt.slice(0, 10) <= addDays(to, 1),
        ).length;
  const people =
    sort === 'name' ? picked : [...picked].sort((a, b) => scoreOf(a.id) - scoreOf(b.id));
  const shownIds = new Set(people.map((person) => person.id));
  // Ten people per page in the day and week views, so the grid fits on screen.
  const pages = Math.max(1, Math.ceil(people.length / PAGE_SIZE));
  const currentPage = Math.min(page, pages - 1);
  const visible = people.slice(currentPage * PAGE_SIZE, (currentPage + 1) * PAGE_SIZE);
  const memberMenu = (paging: boolean) => (
    <MemberMenu
      people={allPeople}
      chosen={chosen}
      meId={user.id}
      onChange={setChosen}
      groups={groups}
      onGroups={setGroups}
      shown={people.length}
      page={currentPage}
      onPage={setPage}
      paging={paging}
    />
  );
  const setChosen = (ids: string[]) => {
    const everyone = ids.length === 0 || ids.length === allPeople.length;
    const own = ids.length === 1 && ids[0] === user.id;
    update({
      people: everyone
        ? ownByDefault
          ? ALL_PEOPLE
          : ''
        : own && ownByDefault
          ? ''
          : ids.join(','),
    });
  };
  // Pressing a name in the team view shows that one person (12/9); 全員 in the menu brings
  // everyone back. With one person shown there is nowhere to jump.
  const jumpTo = people.length > 1 ? (personId: string) => setChosen([personId]) : undefined;
  const holidays = schedule.data?.holidays ?? [];

  // Keyboard shortcuts, as in Google Calendar (not while typing or with a dialog open).
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement;
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (
        target.closest('input, textarea, [contenteditable="true"], dialog[open], [role="dialog"]')
      )
        return;
      if (document.querySelector('dialog[open]')) return;
      const key = event.key.toLowerCase();
      const actions: Record<string, () => void> = {
        t: () => update({ date: todayJst() }),
        arrowleft: () => step(-1),
        arrowright: () => step(1),
        j: () => step(1),
        k: () => step(-1),
        d: () => update({ view: 'day' }),
        w: () => update({ view: 'week' }),
        r: () => update({ view: 'workweek' }),
        m: () => update({ view: 'month' }),
        l: () => update({ view: 'list' }),
        f: () => setShowFree(!showFree),
        '/': () => search.current?.focus(),
        '+': () => zoomBy(1),
        '=': () => zoomBy(1),
        '-': () => zoomBy(-1),
        '?': () => setHelp(true),
        n: () =>
          canWritePlans && setPlanDialog({ defaults: { ownerId: chosen[0] ?? user.id, date } }),
      };
      const action = actions[key];
      if (action) {
        event.preventDefault();
        action();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const title =
    view === 'day'
      ? `${Number(date.slice(5, 7))}月${Number(date.slice(8))}日（${weekdayJa(date)}）`
      : view === 'month'
        ? `${Number(date.slice(5, 7))}月`
        : `${Number(from.slice(5, 7))}月${Number(from.slice(8))}日 – ${from.slice(5, 7) === to.slice(5, 7) ? '' : `${Number(to.slice(5, 7))}月`}${Number(to.slice(8))}日`;
  const year = date.slice(0, 4);

  // Busy share of office hours per day for the mini month's little bars.
  const load = (day: string) => {
    if (isWeekend(day) || people.length === 0) return 0;
    const span = (WORK_END - WORK_START) * people.length;
    const busy = people.reduce(
      (sum, person) =>
        sum +
        busyRanges(eventsOn(allEvents, day, person.id), day).reduce(
          (acc, [a, b]) => acc + Math.max(0, Math.min(b, WORK_END) - Math.max(a, WORK_START)),
          0,
        ),
      0,
    );
    return busy / span;
  };

  const counts = (kind: EventKind) =>
    allEvents.filter(
      (event) =>
        event.kind === kind &&
        shownIds.has(event.personId) &&
        event.startsAt.slice(0, 10) <= addDays(to, 1) &&
        event.endsAt.slice(0, 10) >= from,
    ).length;

  const nowMinutes = now.minutes;
  const upNext = eventsOn(allEvents, now.date, user.id)
    .filter((event) => !event.allDay && minutesWithin(event.endsAt, now.date, 'end') > nowMinutes)
    .slice(0, 3);

  // A rep's plans go on their own calendar (11/18): a time picked in another rep's row becomes
  // the rep's own plan with that person as 同席者. Admins put plans on anyone's calendar.
  const placeFor = (rowOwnerId: string) =>
    isAdmin || rowOwnerId === user.id
      ? { ownerId: rowOwnerId, attendeeIds: [] as string[] }
      : { ownerId: user.id, attendeeIds: [rowOwnerId] };
  const openRange = (rowOwnerId: string, day: string, start: string, end: string, title?: string) =>
    setPlanDialog({
      defaults: { ...placeFor(rowOwnerId), date: day, time: start, endTime: end, title },
    });

  // Typed straight into the calendar (11/17): a 社内 plan with just a 件名; 「詳細」 opens the form.
  const savePlan = useSavePlan();
  const quickAdd = (rowOwnerId: string, day: string, start: string, end: string, title: string) =>
    savePlan.mutateAsync({
      request: {
        ...placeFor(rowOwnerId),
        type: 'INTERNAL',
        title,
        companyName: null,
        startsAt: toInstant(day, start),
        endsAt: toInstant(day, end),
        allDay: false,
        status: PlanStatus.Fixed,
        holidayWork: false,
        note: '',
        candidateGroupId: null,
        repeat: null,
        candidates: null,
      },
    });

  // Typed straight into the 終日 row (11/18): an all-day 社内 plan with just a 件名.
  const quickAddAllDay = (rowOwnerId: string, day: string, title: string) =>
    savePlan.mutateAsync({
      request: {
        ...placeFor(rowOwnerId),
        type: 'INTERNAL',
        title,
        companyName: null,
        startsAt: toInstant(day, '00:00'),
        endsAt: toInstant(addDays(day, 1), '00:00'),
        allDay: true,
        status: PlanStatus.Fixed,
        holidayWork: false,
        note: '',
        candidateGroupId: null,
        repeat: null,
        candidates: null,
      },
    });
  const openAllDay = (rowOwnerId: string, day: string, title: string) =>
    setPlanDialog({ defaults: { ...placeFor(rowOwnerId), date: day, title, allDay: true } });

  const bookingLink =
    'inline-flex h-10 items-center gap-2 border border-line-strong bg-surface px-3.5 text-sm font-bold text-ink transition-colors hover:border-main-line hover:bg-main-soft';

  // The add buttons, each for those who may use it: a row on wider screens, one 「追加」 menu on
  // phones (12/9), or the button itself there when only one applies.
  const addCandidates: (AddAction | false)[] = [
    canWritePlans && {
      key: 'plan',
      label: '予定を追加',
      icon: <Plus className="size-4" aria-hidden="true" />,
      run: () => setPlanDialog({ defaults: { ownerId: chosen[0] ?? user.id, date } }),
    },
    canSalesBook && {
      key: 'sales',
      label: '自分で取ったアポを登録',
      icon: <UserPlus className="size-4" aria-hidden="true" />,
      to: `${paths.book}?source=SALES_BOOKED&repId=${user.id}&date=${date}`,
    },
    canTelemaBook && {
      key: 'telema',
      label: '既存リストのアポを登録',
      icon: <FileUp className="size-4" aria-hidden="true" />,
      to: existingListBookingHref(date, chosen[0]),
    },
    canTimeOff && {
      key: 'timeoff',
      label: '休みを入力',
      icon: <CalendarOff className="size-4" aria-hidden="true" />,
      run: () => setTimeOffDialog({ userId: chosen[0] ?? user.id, date }),
    },
  ];
  const addActions = addCandidates.filter((action): action is AddAction => action !== false);
  const [onlyAction] = addActions;

  // The side panel's contents: beside the calendar on wide screens, in the カレンダー sheet on
  // phones and tablets (12/9). `picked` closes the sheet after a day or an entry is chosen.
  const railContent = (picked?: () => void) => (
    <>
      <div className="border border-line bg-surface p-3">
        <MiniMonth
          date={date}
          range={{
            from: view === 'month' ? monthRange(date).from : from,
            to: view === 'month' ? monthRange(date).to : to,
          }}
          holidays={holidays}
          load={load}
          onPick={(day) => {
            update({ date: day });
            picked?.();
          }}
        />
      </div>

      {upNext.length > 0 && (
        <section className="border border-line bg-surface">
          <h2 className="border-b border-line px-3 py-2 text-xs font-bold text-ink-sub">
            このあと（自分）
          </h2>
          <ul>
            {upNext.map((event) => {
              const start = jstMinutesOfDay(new Date(event.startsAt));
              const inProgress = start <= nowMinutes;
              return (
                <li key={event.key}>
                  <button
                    type="button"
                    onClick={() => {
                      setSelected(event);
                      picked?.();
                    }}
                    className="flex w-full cursor-pointer gap-2 px-3 py-2 text-left hover:bg-hover"
                  >
                    <span className={cn('w-[3px] shrink-0', EVENT_STYLE[event.kind].bar)} />
                    <span className="min-w-0">
                      <span className="block truncate text-sm font-bold">{event.title}</span>
                      <span className="text-[11px] text-ink-sub tabular-nums">
                        {formatTime(event.startsAt)}–{formatTime(event.endsAt)}
                        <span
                          className={cn('ml-1.5 font-bold', inProgress ? 'text-now' : 'text-calls')}
                        >
                          {inProgress ? '進行中' : `あと${hoursLabel(start - nowMinutes)}`}
                        </span>
                      </span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        </section>
      )}

      <section>
        <h2 className="mb-1.5 px-1 text-xs font-bold text-ink-sub">表示する種類</h2>
        <ul className="flex flex-col">
          {KINDS.map((kind) => {
            const on = !hidden.includes(kind);
            const count = counts(kind);
            return (
              <li key={kind}>
                <button
                  type="button"
                  aria-pressed={on}
                  onClick={() =>
                    setHidden(on ? [...hidden, kind] : hidden.filter((k) => k !== kind))
                  }
                  className={cn(
                    'flex min-h-8 w-full cursor-pointer items-center gap-2 px-1 text-left text-sm hover:bg-column',
                    !on && 'text-ink-disabled line-through',
                  )}
                >
                  <span
                    aria-hidden="true"
                    className={cn('size-3 shrink-0', EVENT_STYLE[kind].dot, !on && 'opacity-30')}
                  />
                  <span className="flex-1">{EVENT_STYLE[kind].label}</span>
                  {count > 0 && (
                    <span className="text-[11px] text-ink-sub tabular-nums">{count}</span>
                  )}
                </button>
              </li>
            );
          })}
        </ul>
        <p className="mt-2 flex items-center gap-2 px-1 text-[11px] text-ink-sub">
          <span className="inline-block size-3 bg-off ring-1 ring-line" aria-hidden="true" />
          土日祝・会社の休日
        </p>
        <p className="mt-1 flex items-center gap-2 px-1 text-[11px] text-ink-sub">
          <span className="inline-block size-3 bg-dayoff ring-1 ring-line" aria-hidden="true" />
          休み（終日）
        </p>
        <p className="mt-1 flex items-center gap-2 px-1 text-[11px] text-ink-sub">
          <span
            aria-hidden="true"
            className="inline-block size-3 ring-1 ring-line [background-image:repeating-linear-gradient(135deg,rgb(46_111_102/0.3)_0_2px,transparent_2px_5px)]"
          />
          移動時間（アポの前後{schedule.data?.travelBufferMinutes ?? 0}分）
        </p>
      </section>
    </>
  );

  return (
    // 今日の架電リスト is no longer shown here (11/18): opening a company from the call list
    // opens its rep's schedule beside it, so a second list on 予定 only confused.
    <div>
      <div ref={pageRef} className="schedule-page min-w-0">
        {/* The title, its buttons and the toolbar stay at the top while the page scrolls (11/17). */}
        <StickyTop className="mb-3">
          {/* Page head: the place and the actions people come here for. */}
          <div className="mb-4 flex flex-wrap items-end gap-3">
            <div className="min-w-0">
              <p className="text-xs font-medium text-ink-sub">{ja.module.schedule}</p>
              <h1 className="text-2xl font-bold tracking-tight tabular-nums">
                {title}
                <span className="ml-2 text-base font-medium text-ink-sub">{year}年</span>
              </h1>
            </div>
            {canTelemaBook && areaPanel && (
              <AreaPicker
                area={areaPanel.area}
                onArea={(next) => {
                  areaPanel.setArea(next);
                  setPage(0);
                }}
              />
            )}
            {/* Phones (12/9): the same actions in one menu. */}
            {addActions.length > 1 && (
              <MenuButton
                primary
                label="追加"
                icon={<Plus className="size-4" aria-hidden="true" />}
                className="ml-auto md:hidden"
              >
                {(close) =>
                  addActions.map((action) =>
                    action.to ? (
                      <Link
                        key={action.key}
                        to={action.to}
                        onClick={close}
                        className={menuItemClass}
                      >
                        {action.icon}
                        {action.label}
                      </Link>
                    ) : (
                      <button
                        key={action.key}
                        type="button"
                        onClick={() => {
                          close();
                          action.run?.();
                        }}
                        className={menuItemClass}
                      >
                        {action.icon}
                        {action.label}
                      </button>
                    ),
                  )
                }
              </MenuButton>
            )}
            {addActions.length === 1 && onlyAction && (
              <div className="ml-auto md:hidden">
                {onlyAction.to ? (
                  <Link to={onlyAction.to} className={bookingLink}>
                    {onlyAction.icon}
                    {onlyAction.label}
                  </Link>
                ) : (
                  <Button
                    variant={onlyAction.key === 'plan' ? 'primary' : 'secondary'}
                    icon={onlyAction.icon}
                    onClick={onlyAction.run}
                  >
                    {onlyAction.label}
                  </Button>
                )}
              </div>
            )}
            <div className="ml-auto flex flex-wrap items-center gap-2 max-md:hidden">
              {canTimeOff && (
                <Button
                  variant="secondary"
                  icon={<CalendarOff className="size-4" aria-hidden="true" />}
                  onClick={() => setTimeOffDialog({ userId: chosen[0] ?? user.id, date })}
                >
                  休みを入力
                </Button>
              )}
              {canTelemaBook && (
                <Link to={existingListBookingHref(date, chosen[0])} className={bookingLink}>
                  <FileUp className="size-4" aria-hidden="true" />
                  既存リストのアポを登録
                </Link>
              )}
              {canSalesBook && (
                <Link
                  to={`${paths.book}?source=SALES_BOOKED&repId=${user.id}&date=${date}`}
                  className={bookingLink}
                >
                  <UserPlus className="size-4" aria-hidden="true" />
                  自分で取ったアポを登録
                </Link>
              )}
              {canWritePlans && (
                <Button
                  icon={<Plus className="size-4" aria-hidden="true" />}
                  onClick={() =>
                    setPlanDialog({ defaults: { ownerId: chosen[0] ?? user.id, date } })
                  }
                >
                  予定を追加
                </Button>
              )}
            </div>
          </div>

          {/* Toolbar */}
          <div className="-mx-1 flex flex-wrap items-center gap-2 px-1 py-1.5">
            <button
              type="button"
              aria-label={railOpen ? 'サイドを閉じる' : 'サイドを開く'}
              aria-pressed={railOpen}
              onClick={() => setRailOpen(!railOpen)}
              className="hidden size-10 cursor-pointer items-center justify-center border border-line-strong bg-surface text-ink-sub hover:text-ink lg:flex"
            >
              <PanelLeft aria-hidden="true" className="size-4" />
            </button>
            <div className="flex items-center border border-line-strong bg-surface">
              <button
                type="button"
                aria-label="前へ"
                onClick={() => step(-1)}
                className="flex size-10 cursor-pointer items-center justify-center text-ink-sub hover:bg-column hover:text-ink"
              >
                <ChevronLeft aria-hidden="true" className="size-4" />
              </button>
              <button
                type="button"
                onClick={() => update({ date: todayJst() })}
                className="h-10 cursor-pointer border-x border-line px-4 text-sm font-bold hover:bg-column"
              >
                今日
              </button>
              <button
                type="button"
                aria-label="次へ"
                onClick={() => step(1)}
                className="flex size-10 cursor-pointer items-center justify-center text-ink-sub hover:bg-column hover:text-ink"
              >
                <ChevronRight aria-hidden="true" className="size-4" />
              </button>
            </div>
            <Segmented
              aria-label="表示"
              value={requested}
              onChange={(value) => update({ view: value })}
              options={(phone ? PHONE_VIEWS : VIEWS).map((option) =>
                language === 'en'
                  ? { value: option.value, ...VIEWS_ENGLISH[option.value] }
                  : option,
              )}
            />
            {/* Phones and tablets (12/9): the side panel, which only fits beside the calendar
                from 1024 px, opens as a sheet. An icon alone on phones, to keep one row. */}
            <button
              type="button"
              onClick={() => setCalendarSheet(true)}
              title="カレンダー"
              className="inline-flex h-10 shrink-0 cursor-pointer items-center justify-center gap-1.5 border border-line-strong bg-surface px-3 text-sm font-bold text-ink-sub hover:text-ink max-md:w-10 max-md:px-0 lg:hidden"
            >
              <CalendarDays aria-hidden="true" className="size-4" />
              <span className="max-md:sr-only">カレンダー</span>
            </button>
            {fullScreen.supported && (
              <Button
                variant="secondary"
                className="max-md:hidden"
                icon={
                  fullScreen.on ? (
                    <Minimize2 className="size-4" aria-hidden="true" />
                  ) : (
                    <Maximize2 className="size-4" aria-hidden="true" />
                  )
                }
                onClick={fullScreen.toggle}
              >
                {fullScreen.on ? '全画面を終了' : '全画面'}
              </Button>
            )}
            <Button
              variant="secondary"
              className="max-md:hidden"
              icon={<Printer className="size-4" aria-hidden="true" />}
              onClick={() => window.open(printHref, '_blank')}
            >
              週間予定を印刷
            </Button>
            <div className="relative min-w-44 flex-1 sm:max-w-72">
              <Search
                aria-hidden="true"
                className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-ink-sub"
              />
              <input
                ref={search}
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Escape') {
                    setQuery('');
                    event.currentTarget.blur();
                  }
                }}
                placeholder="会社名・予定を検索"
                aria-label="会社名・予定を検索"
                className="h-10 w-full border border-line-strong bg-surface pr-8 pl-9 text-sm placeholder:text-ink-disabled focus:border-main-focus focus:ring-3 focus:ring-main-focus/20 focus:outline-none"
              />
              {query ? (
                <button
                  type="button"
                  aria-label="検索を消す"
                  onClick={() => setQuery('')}
                  className="absolute top-1/2 right-1.5 flex size-7 -translate-y-1/2 cursor-pointer items-center justify-center text-ink-sub hover:text-ink"
                >
                  <X aria-hidden="true" className="size-3.5" />
                </button>
              ) : (
                <kbd className="absolute top-1/2 right-2 -translate-y-1/2 border border-line px-1.5 text-[10px] text-ink-sub max-sm:hidden">
                  /
                </kbd>
              )}
            </div>
            {/* Phones (12/9): the display settings, 全画面 and 印刷 in one 「表示」 menu, each
                shown where it is shown on wider screens. */}
            <MenuButton
              label="表示"
              icon={<SlidersHorizontal className="size-4" aria-hidden="true" />}
              width={264}
              className="md:hidden"
            >
              {(close) => (
                <>
                  <button
                    type="button"
                    aria-pressed={showFree}
                    onClick={() => setShowFree(!showFree)}
                    className={menuItemClass}
                  >
                    <Sparkles aria-hidden="true" className="size-4 text-ink-sub" />
                    <span className="flex-1">空き時間</span>
                    {showFree && <Check aria-hidden="true" className="size-4 text-main" />}
                  </button>
                  {!telemaHours && (view === 'day' || (view === 'week' && people.length === 1)) && (
                    <button
                      type="button"
                      aria-pressed={workHours}
                      onClick={() => setWorkHours(!workHours)}
                      className={menuItemClass}
                    >
                      <Clock aria-hidden="true" className="size-4 text-ink-sub" />
                      <span className="flex-1">9〜18時</span>
                      {workHours && <Check aria-hidden="true" className="size-4 text-main" />}
                    </button>
                  )}
                  {(view === 'week' || view === 'day') && people.length > 1 && (
                    <div className="border-t border-line pt-1">
                      <p className="px-4 pt-1 text-[11px] font-bold text-ink-sub">並び順</p>
                      {SORT_OPTIONS.map((option) => (
                        <button
                          key={option.value}
                          type="button"
                          aria-pressed={sort === option.value}
                          onClick={() => setSort(option.value)}
                          className={menuItemClass}
                        >
                          <span className="flex-1">{option.label}</span>
                          {sort === option.value && (
                            <Check aria-hidden="true" className="size-4 text-main" />
                          )}
                        </button>
                      ))}
                    </div>
                  )}
                  {(view === 'day' || (view === 'week' && people.length === 1)) && (
                    <div className="flex items-center gap-2 border-t border-line px-4 py-1.5 text-sm">
                      <span className="flex-1">時間の幅</span>
                      <div className="flex items-center border border-line-strong bg-surface">
                        <button
                          type="button"
                          aria-label="時間の幅を狭める"
                          onClick={() => zoomBy(-1)}
                          disabled={zoom <= (ZOOMS[0] ?? 0)}
                          className="flex size-10 cursor-pointer items-center justify-center text-ink-sub hover:text-ink disabled:opacity-30"
                        >
                          <Minus aria-hidden="true" className="size-4" />
                        </button>
                        <button
                          type="button"
                          aria-label="時間の幅を広げる"
                          onClick={() => zoomBy(1)}
                          disabled={zoom >= (ZOOMS[ZOOMS.length - 1] ?? 9)}
                          className="flex size-10 cursor-pointer items-center justify-center border-l border-line text-ink-sub hover:text-ink disabled:opacity-30"
                        >
                          <Plus aria-hidden="true" className="size-4" />
                        </button>
                      </div>
                    </div>
                  )}
                  <div className="mt-1 border-t border-line pt-1">
                    {fullScreen.supported && (
                      <button
                        type="button"
                        onClick={() => {
                          close();
                          fullScreen.toggle();
                        }}
                        className={menuItemClass}
                      >
                        {fullScreen.on ? (
                          <Minimize2 aria-hidden="true" className="size-4 text-ink-sub" />
                        ) : (
                          <Maximize2 aria-hidden="true" className="size-4 text-ink-sub" />
                        )}
                        {fullScreen.on ? '全画面を終了' : '全画面'}
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        close();
                        window.open(printHref, '_blank');
                      }}
                      className={menuItemClass}
                    >
                      <Printer aria-hidden="true" className="size-4 text-ink-sub" />
                      週間予定を印刷
                    </button>
                  </div>
                </>
              )}
            </MenuButton>
            <div className="ml-auto flex items-center gap-2 max-md:hidden">
              {(view === 'week' || view === 'day') && people.length > 1 && (
                <Select
                  aria-label="並び順"
                  size="sm"
                  className="w-36"
                  value={sort}
                  options={SORT_OPTIONS}
                  onChange={(e) => setSort(e.target.value as Sort)}
                />
              )}
              <button
                type="button"
                aria-pressed={showFree}
                onClick={() => setShowFree(!showFree)}
                title="空き時間を表示（F）"
                className={cn(
                  'inline-flex h-10 cursor-pointer items-center gap-1.5 border px-3 text-sm font-bold transition-colors',
                  showFree
                    ? 'border-free-ink/40 bg-free text-free-ink'
                    : 'border-line-strong bg-surface text-ink-sub hover:text-ink',
                )}
              >
                <Sparkles aria-hidden="true" className="size-4" />
                空き時間
              </button>
              {!telemaHours && (view === 'day' || (view === 'week' && people.length === 1)) && (
                <button
                  type="button"
                  aria-pressed={workHours}
                  onClick={() => setWorkHours(!workHours)}
                  title="9:00〜18:00だけを大きく表示"
                  className={cn(
                    'inline-flex h-10 cursor-pointer items-center gap-1.5 border px-3 text-sm font-bold transition-colors',
                    workHours
                      ? 'border-main-line bg-main-soft text-main'
                      : 'border-line-strong bg-surface text-ink-sub hover:text-ink',
                  )}
                >
                  <Clock aria-hidden="true" className="size-4" />
                  9〜18時
                </button>
              )}
              {(view === 'day' || (view === 'week' && people.length === 1)) && (
                <div
                  className="flex items-center border border-line-strong bg-surface"
                  title="時間の幅（+ / −）"
                >
                  <button
                    type="button"
                    aria-label="時間の幅を狭める"
                    onClick={() => zoomBy(-1)}
                    disabled={zoom <= (ZOOMS[0] ?? 0)}
                    className="flex size-10 cursor-pointer items-center justify-center text-ink-sub hover:text-ink disabled:opacity-30"
                  >
                    <Minus aria-hidden="true" className="size-4" />
                  </button>
                  <button
                    type="button"
                    aria-label="時間の幅を広げる"
                    onClick={() => zoomBy(1)}
                    disabled={zoom >= (ZOOMS[ZOOMS.length - 1] ?? 9)}
                    className="flex size-10 cursor-pointer items-center justify-center border-l border-line text-ink-sub hover:text-ink disabled:opacity-30"
                  >
                    <Plus aria-hidden="true" className="size-4" />
                  </button>
                </div>
              )}
              <button
                type="button"
                aria-label="ショートカット一覧"
                onClick={() => setHelp(true)}
                className="hidden size-10 cursor-pointer items-center justify-center border border-line-strong bg-surface text-ink-sub hover:text-ink md:flex"
              >
                <Keyboard aria-hidden="true" className="size-4" />
              </button>
            </div>
          </div>
        </StickyTop>

        {/* いま／次 (11/17, as Teams shows the next meeting): your plan in progress and the next
            one today, with 参加 for an online meeting. Only while today is on screen. */}
        {upNext.length > 0 && (
          <div className="mb-3 flex flex-wrap items-stretch gap-2">
            {upNext.slice(0, 2).map((event) => {
              const start = jstMinutesOfDay(new Date(event.startsAt));
              const live = start <= nowMinutes;
              const meetingUrl = event.plan?.appointment?.meetingUrl;
              return (
                <div
                  key={event.key}
                  className={cn(
                    'flex min-w-0 flex-1 basis-72 items-center gap-3 border border-line border-l-4 bg-surface px-3 py-2 shadow-(--shadow-card)',
                    live ? 'border-l-success' : 'border-l-main',
                  )}
                >
                  <span
                    className={cn(
                      'shrink-0 px-1.5 text-[11px] leading-5 font-bold',
                      live ? 'bg-success-soft text-success' : 'bg-main-soft text-main',
                    )}
                  >
                    {live ? 'いま' : `あと${hoursLabel(start - nowMinutes)}`}
                  </span>
                  <button
                    type="button"
                    onClick={() => setSelected(event)}
                    className="min-w-0 flex-1 cursor-pointer text-left"
                  >
                    <span className="block truncate text-sm font-bold">{event.title}</span>
                    <span className="block text-xs text-ink-sub tabular-nums">
                      {formatTime(event.startsAt)}–{formatTime(event.endsAt)}
                    </span>
                  </button>
                  {meetingUrl && (
                    <a
                      href={meetingUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex h-8 shrink-0 items-center gap-1.5 bg-success px-3 text-xs font-bold text-white hover:brightness-110"
                    >
                      <Video aria-hidden="true" className="size-3.5" />
                      参加
                    </a>
                  )}
                </div>
              );
            })}
          </div>
        )}

        <div className={cn('grid gap-4', railOpen && 'lg:grid-cols-[15.5rem_minmax(0,1fr)]')}>
          {/* Side rail */}
          <aside
            // Its own scroll only when it is taller than the screen's room (11/17).
            style={{ maxHeight: railHeight }}
            className={cn('hidden flex-col gap-5 overflow-y-auto', railOpen && 'lg:flex')}
            aria-label="カレンダーの絞り込み"
          >
            {railContent()}
          </aside>

          <div ref={viewBox} className="min-w-0">
            {/* The week shows who is in its top-left corner, for one person too (12/9). */}
            {!(view === 'week' && visible.length > 0) &&
              !(view === 'day' && visible.length > DAY_COLUMNS_MAX) && (
                <div className="mb-2 w-64">{memberMenu(view === 'day' || view === 'week')}</div>
              )}

            <QueryState query={schedule}>
              {(data) => {
                if (people.length === 0) {
                  return (
                    <p className="border border-line bg-surface py-16 text-center text-sm text-ink-sub">
                      メンバーを1人以上選んでください。
                    </p>
                  );
                }
                if (view === 'day' && visible.length > DAY_COLUMNS_MAX) {
                  const holiday = data.holidays.find((h) => h.date === date);
                  return (
                    <DayTimeline
                      maxHeight={fill}
                      corner={memberMenu(true)}
                      date={date}
                      people={visible}
                      events={events}
                      off={isWeekend(date) || Boolean(holiday)}
                      onEvent={setSelected}
                      peek={peek.bind}
                      showFree={showFree}
                      pxPerMin={zoom}
                      colorOrder={order}
                      onRange={
                        canWritePlans
                          ? (ownerId, start, end) => openRange(ownerId, date, start, end)
                          : undefined
                      }
                      fixedHours={workHours ? { start: WORK_START, end: WORK_END } : undefined}
                      onPerson={jumpTo}
                    />
                  );
                }
                if (view === 'day') {
                  return (
                    <DayView
                      date={date}
                      people={visible}
                      compact={phone}
                      onPerson={jumpTo}
                      events={events}
                      holidays={data.holidays}
                      onEvent={setSelected}
                      peek={peek.bind}
                      showFree={showFree}
                      bufferMinutes={data.travelBufferMinutes}
                      pxPerMin={zoom}
                      {...gridHours}
                      // 5:00–24:00 scrolls inside the view instead of making the page very tall.
                      maxHeight={fill}
                      colorOrder={order}
                      onRange={
                        canWritePlans
                          ? (ownerId, start, end, title) =>
                              openRange(ownerId, date, start, end, title)
                          : undefined
                      }
                      onQuickAdd={
                        canWritePlans
                          ? (ownerId, start, end, title) =>
                              quickAdd(ownerId, date, start, end, title)
                          : undefined
                      }
                      onQuickAddAllDay={
                        canWritePlans
                          ? (ownerId, title) => quickAddAllDay(ownerId, date, title)
                          : undefined
                      }
                      onAllDayDetail={
                        canWritePlans
                          ? (ownerId, title) => openAllDay(ownerId, date, title)
                          : undefined
                      }
                    />
                  );
                }
                if (view === 'week' && people.length === 1) {
                  const person = people[0] ?? allPeople[0];
                  if (!person) return null;
                  const days = Array.from({ length: weekDays }, (_, index) => addDays(from, index));
                  const totals = weekTotals(
                    person.id,
                    days,
                    events,
                    (day) => isWeekend(day) || data.holidays.some((h) => h.date === day),
                  );
                  return (
                    <TimeGrid
                      // As in the team week (12/9): who is shown, and the person with their week.
                      lead={{
                        corner: memberMenu(true),
                        person: (
                          <PersonSummary
                            name={person.name}
                            color={personColor(person.id, order)}
                            {...totals}
                          />
                        ),
                      }}
                      maxHeight={fill}
                      pxPerMin={zoom}
                      {...gridHours}
                      onEvent={setSelected}
                      peek={peek.bind}
                      showFree={showFree}
                      bufferMinutes={data.travelBufferMinutes}
                      minColumnWidth={120}
                      columnLabel={(column) => `${column.date}の空き時間を選ぶ`}
                      onRange={
                        canWritePlans
                          ? (column, start, end, title) =>
                              openRange(person.id, column.date, start, end, title)
                          : undefined
                      }
                      onQuickAdd={
                        canWritePlans
                          ? (column, start, end, title) =>
                              quickAdd(person.id, column.date, start, end, title)
                          : undefined
                      }
                      onQuickAddAllDay={
                        canWritePlans
                          ? (column, title) => quickAddAllDay(person.id, column.date, title)
                          : undefined
                      }
                      onAllDayDetail={
                        canWritePlans
                          ? (column, title) => openAllDay(person.id, column.date, title)
                          : undefined
                      }
                      columns={days.map((day) => {
                        const holiday = data.holidays.find((h) => h.date === day);
                        const dayEvents = eventsOn(events, day, person.id);
                        const off = isWeekend(day) || Boolean(holiday);
                        return {
                          key: day,
                          date: day,
                          personId: person.id,
                          off,
                          // A whole day of 休み shades the whole column (11/17).
                          dayOff: !off && isDayOff(dayEvents),
                          events: dayEvents,
                          header: (
                            <button
                              type="button"
                              onClick={() => update({ view: 'day', date: day })}
                              className="flex w-full cursor-pointer items-end gap-1.5 text-left"
                            >
                              <span
                                className={cn(
                                  'flex h-8 min-w-8 items-center justify-center px-1 text-xl leading-none font-bold tabular-nums shrink-0 whitespace-nowrap',
                                  day === todayJst() ? 'bg-main text-white' : 'hover:bg-column',
                                )}
                              >
                                {Number(day.slice(8))}
                              </span>
                              <span
                                className="min-w-0 truncate pb-0.5 text-[11px] text-ink-sub"
                                title={holiday?.name}
                              >
                                {weekdayJa(day)}
                                {holiday && (
                                  <span className="ml-1 truncate text-sunday">{holiday.name}</span>
                                )}
                              </span>
                            </button>
                          ),
                        };
                      })}
                    />
                  );
                }
                if (view === 'week') {
                  return (
                    <WeekView
                      corner={memberMenu(true)}
                      start={from}
                      dayCount={weekDays}
                      people={visible}
                      events={events}
                      holidays={data.holidays}
                      onEvent={setSelected}
                      peek={peek.bind}
                      showFree={showFree}
                      colorOrder={order}
                      onPerson={jumpTo}
                      onDay={(_personId, day) => update({ view: 'day', date: day })}
                      onAdd={
                        canWritePlans
                          ? (ownerId, day) => setPlanDialog({ defaults: { ownerId, date: day } })
                          : undefined
                      }
                    />
                  );
                }
                if (view === 'list') {
                  return (
                    <AgendaView
                      from={from}
                      days={LIST_DAYS}
                      people={people}
                      events={events}
                      holidays={data.holidays}
                      onEvent={setSelected}
                      peek={peek.bind}
                      colorOrder={order}
                    />
                  );
                }
                return (
                  <MonthView
                    month={date}
                    people={people}
                    events={events}
                    holidays={data.holidays}
                    onEvent={setSelected}
                    peek={peek.bind}
                    colorOrder={order}
                    onDay={(day) => update({ view: 'day', date: day })}
                  />
                );
              }}
            </QueryState>
            {view !== 'list' && view !== 'month' && canWritePlans && (
              <p className="mt-2 text-xs text-ink-sub">
                {view === 'week' && people.length > 1
                  ? 'マスにカーソルを合わせると「＋」で予定を追加できます。1人だけ選ぶと時間の表示になります。'
                  : '空いている時間をドラッグすると、その時間で予定を追加できます。'}
              </p>
            )}
          </div>
        </div>

        {peek.layer}
        <EventDetailDialog
          event={selected}
          onClose={() => setSelected(null)}
          onEdit={(event) => {
            setSelected(null);
            setPlanDialog({ event });
          }}
        />
        {planDialog && (
          <PlanDialog
            open
            plan={planDialog.event?.plan}
            defaults={planDialog.defaults}
            onClose={() => setPlanDialog(null)}
          />
        )}
        {timeOffDialog && (
          <TimeOffDialog open defaults={timeOffDialog} onClose={() => setTimeOffDialog(null)} />
        )}
        {/* Phones and tablets (12/9): the side panel, from the left edge. */}
        <Dialog
          open={calendarSheet}
          onClose={() => setCalendarSheet(false)}
          title="カレンダー"
          placement="left"
        >
          <div className="flex flex-col gap-5">{railContent(() => setCalendarSheet(false))}</div>
        </Dialog>
        <Dialog open={help} onClose={() => setHelp(false)} title="キーボードショートカット">
          <dl className="grid grid-cols-[7rem_1fr] gap-y-2 text-sm">
            {SHORTCUTS.map(([key, label]) => (
              <div key={key} className="contents">
                <dt>
                  <kbd className="border border-line-strong bg-column px-2 py-0.5 text-xs font-bold">
                    {key}
                  </kbd>
                </dt>
                <dd>{label}</dd>
              </div>
            ))}
          </dl>
        </Dialog>
      </div>
    </div>
  );
}

/** 「全画面」 (request 10/29): the calendar alone on the whole screen; Esc returns. */
function useFullScreen(target: RefObject<HTMLDivElement | null>) {
  const [on, setOn] = useState(false);
  useEffect(() => {
    const sync = () => setOn(document.fullscreenElement === target.current);
    document.addEventListener('fullscreenchange', sync);
    return () => document.removeEventListener('fullscreenchange', sync);
  }, [target]);
  return {
    supported: typeof document !== 'undefined' && Boolean(document.fullscreenEnabled),
    on,
    toggle: () => {
      if (document.fullscreenElement) void document.exitFullscreen();
      else void target.current?.requestFullscreen?.();
    },
  };
}
