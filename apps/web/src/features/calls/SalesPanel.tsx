import {
  addDays,
  AppointmentSource,
  dayOfWeek,
  isWeekend,
  Permission,
  areaLabel,
  areasOfRep,
  areasSummary,
  repIdsOfArea,
  Role,
  type SalesAreaPick,
  weekdayJa,
} from '@telesales/shared';
import {
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  Columns2,
  Maximize2,
  Minimize2,
  Minus,
  PictureInPicture2,
  Sparkles,
  X,
} from 'lucide-react';
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { useLocation, useNavigate } from 'react-router';
import { paths } from '@/app/paths';
import { cn } from '@/components/ui/cn';
import { Select } from '@/components/ui/Select';
import { usePermission } from '@/features/auth/hooks/usePermission';
import { useCurrentUser } from '@/features/auth/hooks/useSession';
import { WORK_END, WORK_START } from '@/features/schedule/calendar/layout';
import { useTelemaHours, WORK_HOURS_GRID } from '@/features/schedule/telemaHours';
import { useFindRep } from '@/features/calls/api';
import { usePeople } from '@/features/reference/useReference';
import { useSchedule } from '@/features/schedule/api';
import { DayTimeline } from '@/features/schedule/calendar/DayTimeline';
import { useEventPeek } from '@/features/schedule/calendar/EventPeek';
import { TimeGrid } from '@/features/schedule/calendar/TimeGrid';
import { EventDetailDialog } from '@/features/schedule/EventDetailDialog';
import { type CalendarEvent, buildEvents, eventsOn, isDayOff } from '@/features/schedule/events';
import { PlanDialog } from '@/features/schedule/PlanDialog';
import { formatShortDate, todayJst } from '@/lib/format';
import { isSalesOnly } from '@/components/layout/navItems';
import { useCompanySearch } from '@/features/calls/api';
import { AreaPicker, useSalesAreas } from './AreaPicker';

/**
 * 営業の予定 beside the call list (request 11/17): テレマ call while looking at the sales reps'
 * calendars and the company on one screen. Opened for a company, it suggests the 担当営業 from the
 * area table and shows that rep's week; dragging over a free stretch holds it and opens the booking.
 * It can sit as a small bar, float in the corner, share the screen (split) or fill it.
 */
export type PanelMode = 'closed' | 'min' | 'float' | 'split' | 'max';

interface PanelCompany {
  id: string;
  name: string;
  /** The latest A call record, so the booking is tied to it. */
  callRecordId?: string | null;
}

interface PanelContext {
  mode: PanelMode;
  setMode: (mode: PanelMode) => void;
  company: PanelCompany | null;
  /** Show the panel for this company (suggests its rep). */
  openFor: (company: PanelCompany) => void;
  /** The chosen sales area: narrows the reps here and the companies in the call list (11/17). */
  area: SalesAreaPick | null;
  setArea: (area: SalesAreaPick | null) => void;
  /** The sales rep being looked at (営業 A in the sketch): their calendar and their area's companies. */
  repId: string;
  setRepId: (repId: string) => void;
}

const Ctx = createContext<PanelContext | null>(null);
const STORE = 'sales-panel-mode';
const AREA_STORE = 'sales-panel-area';

function storedArea(): SalesAreaPick | null {
  try {
    const value = JSON.parse(window.localStorage.getItem(AREA_STORE) ?? 'null') as unknown;
    if (value && typeof value === 'object' && 'prefecture' in value) {
      const pick = value as SalesAreaPick;
      return typeof pick.prefecture === 'string'
        ? { prefecture: pick.prefecture, city: typeof pick.city === 'string' ? pick.city : null }
        : null;
    }
    return null;
  } catch {
    return null;
  }
}

function storedMode(): PanelMode | null {
  try {
    const value = window.localStorage.getItem(STORE);
    return value === 'min' || value === 'float' || value === 'split' || value === 'max'
      ? value
      : value === 'closed'
        ? 'closed'
        : null;
  } catch {
    return null;
  }
}

export function useSalesPanel() {
  return useContext(Ctx);
}

/** Where the panel is offered: the call list and the company pages. */
export function onCallsScreen(pathname: string) {
  return pathname === paths.calls || pathname.startsWith('/calls/companies/');
}

export function SalesPanelProvider({ children }: { children: ReactNode }) {
  const user = useCurrentUser();
  const canBook = usePermission(Permission.ManageTelemaAppointments);
  // A plain テレマ gets the call list and the sales schedule as one screen by default (item 14).
  const plainTelema = user.roles.length > 0 && user.roles.every((role) => role === Role.Telema);
  const [mode, setModeState] = useState<PanelMode>(
    () => storedMode() ?? (plainTelema ? 'split' : 'min'),
  );
  const [company, setCompany] = useState<PanelCompany | null>(null);
  const [area, setAreaState] = useState<SalesAreaPick | null>(storedArea);
  const setArea = useCallback((next: SalesAreaPick | null) => {
    setAreaState(next);
    try {
      if (next) window.localStorage.setItem(AREA_STORE, JSON.stringify(next));
      else window.localStorage.removeItem(AREA_STORE);
    } catch {
      // Not remembered in private windows.
    }
  }, []);
  const setMode = useCallback((next: PanelMode) => {
    setModeState(next);
    try {
      window.localStorage.setItem(STORE, next);
    } catch {
      // Private windows: the choice just isn't remembered.
    }
  }, []);
  const [repId, setRepId] = useState('');
  const openFor = useCallback((next: PanelCompany) => {
    setCompany(next);
    setModeState((current) => (current === 'split' || current === 'max' ? current : 'float'));
  }, []);
  const value = useMemo(
    () => ({
      mode: canBook && !isSalesOnly(user.roles) ? mode : 'closed',
      setMode,
      company,
      openFor,
      area,
      setArea,
      repId,
      setRepId,
    }),
    [canBook, user.roles, mode, setMode, company, openFor, area, setArea, repId],
  );
  return <Ctx.Provider value={value as PanelContext}>{children}</Ctx.Provider>;
}

/** Room the docked panel takes from the page on wide screens. */
export const SPLIT_WIDTH = 'min(46vw, 760px)';

function mondayOf(date: string) {
  return addDays(date, -((dayOfWeek(date) + 6) % 7));
}

/**
 * Hour height in the panel (12/9): a 30-minute appointment has room for the company, the time,
 * the address and the nearest station, and no more (144 px an hour; the panel scrolls).
 */
const PANEL_PX_PER_MIN = 2.4;
/** A company entry shorter than this is drawn this tall, so those four lines always show (12/9). */
const PANEL_MIN_COMPANY_MINUTES = 30;

export function SalesPanel() {
  const panel = useSalesPanel();
  const { pathname } = useLocation();
  if (!panel || panel.mode === 'closed' || !onCallsScreen(pathname)) return null;
  return <PanelBody panel={panel} />;
}

function PanelBody({ panel }: { panel: PanelContext }) {
  const telemaHours = useTelemaHours();
  const { mode, setMode, company, area, setArea } = panel;
  const navigate = useNavigate();
  const reps = usePeople(Role.Sales);
  const find = useFindRep();
  const { repId, setRepId } = panel;
  const [date, setDate] = useState(todayJst);
  // As in the スケジュール tab (12/9): details on hover, the detail dialog on click.
  const peek = useEventPeek();
  const [selected, setSelected] = useState<CalendarEvent | null>(null);
  const [editing, setEditing] = useState<CalendarEvent | null>(null);
  const { box: panelBox, pos: panelPos, start: startDrag } = useDragPosition();
  // The calendar scrolls inside the room the panel really has (11/17: "100%" had nothing to be a
  // percentage of, so it grew to full height and was cut off at about 16:00 with no scrollbar).
  const calendarBox = useRef<HTMLDivElement>(null);
  const [calendarHeight, setCalendarHeight] = useState('400px');
  useEffect(() => {
    const box = calendarBox.current;
    if (!box) return;
    const measure = () => setCalendarHeight(`${Math.max(200, box.clientHeight - 16)}px`);
    measure();
    // Not every environment has it (the test runner's jsdom doesn't).
    if (typeof ResizeObserver !== 'function') return;
    const observer = new ResizeObserver(measure);
    observer.observe(box);
    return () => observer.disconnect();
  }, [mode]);
  // Docked, it takes the right side and the page gets narrower (11/17). Set here, while the
  // panel is really on screen, so the room is never left behind on another screen.
  useEffect(() => {
    if (mode !== 'split') return;
    const root = document.documentElement;
    root.style.setProperty('--split-room', SPLIT_WIDTH);
    return () => {
      root.style.removeProperty('--split-room');
    };
  }, [mode]);

  // A new company: ask the area table who its rep is, and show that person.
  const { mutate } = find;
  useEffect(() => {
    if (!company) return;
    mutate(
      { companyId: company.id },
      { onSuccess: (suggestion) => suggestion.rep && setRepId(suggestion.rep.id) },
    );
  }, [company, mutate, setRepId]);

  const monday = mondayOf(date);
  const days = Array.from({ length: 5 }, (_, i) => addDays(monday, i));
  const from = repId ? monday : date;
  const to = repId ? addDays(monday, 4) : date;
  const schedule = useSchedule(from, to, []);
  const events = useMemo(() => (schedule.data ? buildEvents(schedule.data) : []), [schedule.data]);
  // Reps the 営業担当表 puts in the chosen area (11/17).
  const areas = useSalesAreas();
  const inArea = repIdsOfArea(areas.data ?? [], area);
  const allReps = reps.data ?? [];
  const focus = useCompanyFocus(panel);
  const people = inArea ? allReps.filter((person) => inArea.has(person.id)) : allReps;
  const order = allReps.map((person) => person.id);
  const rep = allReps.find((person) => person.id === repId);
  const suggestion = find.data;

  const book = (day: string, start: string, end: string) => {
    if (!repId) return;
    const params = new URLSearchParams({
      repId,
      date: day,
      start,
      end,
      hold: '1',
      ...(company
        ? {
            source: AppointmentSource.CallStatus,
            companyId: company.id,
            ...(company.callRecordId ? { callRecordId: company.callRecordId } : {}),
          }
        : { source: AppointmentSource.File }),
      ...(suggestion?.webOnly ? { format: 'ONLINE' } : {}),
    });
    navigate(`${paths.book}?${params.toString()}`);
  };

  if (mode === 'min') {
    return (
      <button
        type="button"
        onClick={() => setMode('float')}
        className="fixed right-24 bottom-6 z-40 flex cursor-pointer items-center gap-2 border border-main-line bg-surface px-3 py-2 text-sm font-bold text-ink shadow-(--shadow-raised) hover:bg-main-soft max-md:hidden"
      >
        <CalendarDays aria-hidden="true" className="size-4 text-main" />
        営業の予定
        {company && (
          <span className="max-w-40 truncate font-normal text-ink-sub">{company.name}</span>
        )}
      </button>
    );
  }

  const shell = {
    // Moved by its title bar and resized from the corner (11/17), so what is under it can be seen.
    float: cn(
      'h-[min(560px,calc(100dvh-6rem))] w-[min(620px,calc(100vw-8rem))] min-h-80 min-w-96 resize overflow-hidden border border-line',
      !panelPos && 'bottom-6 left-[calc(var(--sidebar-w)+1.5rem)]',
    ),
    // On the left (Sano 11/18): the rep's schedule, the company and the call on the right.
    split: 'top-11 bottom-0 left-(--sidebar-w) border-r border-line',
    max: 'top-11 right-0 bottom-0 left-(--sidebar-w)',
  }[mode as 'float' | 'split' | 'max'];
  const stepDays = repId ? 7 : 1;

  return (
    <section
      aria-label="営業の予定"
      ref={panelBox}
      style={
        mode === 'split'
          ? { width: SPLIT_WIDTH }
          : mode === 'float' && panelPos
            ? { left: panelPos.x, top: panelPos.y }
            : undefined
      }
      className={cn(
        'sales-panel fixed z-30 flex flex-col bg-surface shadow-(--shadow-raised) max-md:hidden',
        shell,
      )}
    >
      <header
        onPointerDown={mode === 'float' ? startDrag : undefined}
        title={mode === 'float' ? 'ドラッグして動かせます' : undefined}
        className={cn(
          'flex h-10 shrink-0 items-center gap-2 border-b border-line bg-column px-3',
          mode === 'float' && 'cursor-move touch-none select-none',
        )}
      >
        <CalendarDays aria-hidden="true" className="size-4 text-main" />
        <h2 className="text-sm font-bold">営業の予定</h2>
        {company && (
          <span className="min-w-0 truncate text-xs text-ink-sub" title={company.name}>
            ・{company.name}
          </span>
        )}
        <div className="ml-auto flex items-center">
          <ModeButton label="小さくする" onClick={() => setMode('min')} icon={Minus} />
          <ModeButton
            label="小窓で表示"
            active={mode === 'float'}
            onClick={() => setMode('float')}
            icon={PictureInPicture2}
          />
          <ModeButton
            label="画面を分けて表示"
            active={mode === 'split'}
            onClick={() => setMode('split')}
            icon={Columns2}
          />
          <ModeButton
            label={mode === 'max' ? '元に戻す' : '大きく表示'}
            active={mode === 'max'}
            onClick={() => setMode(mode === 'max' ? 'split' : 'max')}
            icon={mode === 'max' ? Minimize2 : Maximize2}
          />
          <ModeButton label="閉じる" onClick={() => setMode('min')} icon={X} />
        </div>
      </header>

      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-line px-3 py-2">
        <AreaPicker area={area} onArea={setArea} />
        {/* The app's own dropdown, as everywhere else (11/17): search box for long lists. */}
        <Select
          size="sm"
          aria-label="表示する営業"
          className="w-64 max-w-full"
          value={repId}
          onChange={(event) => setRepId(event.target.value)}
          options={[
            { value: '', label: area ? 'エリアの営業全員（1日）' : '営業全員（1日）' },
            ...(rep && !people.includes(rep) ? [rep, ...people] : people).map((person) => {
              const where = areasSummary(areasOfRep(areas.data ?? [], person.id));
              return {
                value: person.id,
                label: `${person.name}${where ? `｜${where}` : ''}${
                  suggestion?.rep?.id === person.id ? '（担当表）' : ''
                }`,
              };
            }),
          ]}
        />
        <div className="flex items-center">
          <ModeButton
            label={repId ? '前の週' : '前の日'}
            onClick={() => setDate(addDays(date, -stepDays))}
            icon={ChevronLeft}
          />
          <button
            type="button"
            onClick={() => setDate(todayJst())}
            className="h-8 cursor-pointer border border-line px-2 text-xs font-bold hover:bg-hover"
          >
            今日
          </button>
          <ModeButton
            label={repId ? '次の週' : '次の日'}
            onClick={() => setDate(addDays(date, stepDays))}
            icon={ChevronRight}
          />
        </div>
        <span className="text-sm font-bold tabular-nums">
          {repId
            ? `${formatShortDate(monday)} – ${formatShortDate(addDays(monday, 4))}`
            : formatShortDate(date)}
        </span>
      </div>

      {company && suggestion && (
        <p className="flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b border-line bg-main-soft/60 px-3 py-1.5 text-xs">
          <Sparkles aria-hidden="true" className="size-3.5 text-main" />
          {suggestion.rep ? (
            <>
              営業担当表では <b>{suggestion.rep.name}</b> さん（{suggestion.matchedBy}）
              {suggestion.backup && (
                <button
                  type="button"
                  onClick={() => suggestion.backup && setRepId(suggestion.backup.id)}
                  className="cursor-pointer text-link hover:underline"
                >
                  代わり：{suggestion.backup.name}
                </button>
              )}
              {suggestion.webOnly && <span className="font-bold">Webのみ</span>}
            </>
          ) : (
            '営業担当表に合う行がありません。営業を選んでください。'
          )}
        </p>
      )}

      <div ref={calendarBox} className="relative min-h-0 flex-1 overflow-hidden p-2">
        {mode === 'max' && (
          <AreaCompanies focus={focus} onPick={panel.openFor} current={company?.id} />
        )}
        {repId && rep ? (
          <TimeGrid
            // Telemarketing sees office hours only (11/30), never the extended day; the hours
            // keep their height instead of being squeezed into the panel (12/9).
            {...(telemaHours ? { ...WORK_HOURS_GRID, fit: false } : {})}
            pxPerMin={PANEL_PX_PER_MIN}
            minCompanyMinutes={PANEL_MIN_COMPANY_MINUTES}
            maxHeight={calendarHeight}
            minColumnWidth={mode === 'float' ? 90 : 110}
            onEvent={setSelected}
            peek={peek.bind}
            columnLabel={(column) => `${column.date}の空き時間を選ぶ`}
            onRange={(column, start, end) => book(column.date, start, end)}
            bufferMinutes={schedule.data?.travelBufferMinutes}
            showFree
            columns={days.map((day) => {
              const holiday = schedule.data?.holidays.find((h) => h.date === day);
              const dayEvents = eventsOn(events, day, rep.id);
              const off = isWeekend(day) || Boolean(holiday);
              return {
                key: day,
                date: day,
                personId: rep.id,
                off,
                dayOff: !off && isDayOff(dayEvents),
                events: dayEvents,
                header: (
                  <span className="flex w-full min-w-0 items-end gap-1.5">
                    <span
                      className={cn(
                        'flex h-7 min-w-7 items-center justify-center px-1 text-lg leading-none font-bold tabular-nums shrink-0 whitespace-nowrap',
                        day === todayJst() && 'bg-main text-white',
                      )}
                    >
                      {Number(day.slice(8))}
                    </span>
                    <span
                      className="min-w-0 truncate pb-0.5 text-[11px] text-ink-sub"
                      title={holiday?.name}
                    >
                      {weekdayJa(day)}
                      {holiday && <span className="ml-1 text-sunday">{holiday.name}</span>}
                    </span>
                  </span>
                ),
              };
            })}
          />
        ) : (
          <DayTimeline
            // Telemarketing: office hours only (11/30).
            fixedHours={telemaHours ? { start: WORK_START, end: WORK_END } : undefined}
            maxHeight={calendarHeight}
            date={date}
            people={people}
            events={events}
            off={isWeekend(date)}
            onEvent={setSelected}
            peek={peek.bind}
            showFree
            colorOrder={order}
            onRange={(personId, start, end) => {
              setRepId(personId);
              const params = new URLSearchParams({ repId: personId, date, start, end, hold: '1' });
              if (company) {
                params.set('source', AppointmentSource.CallStatus);
                params.set('companyId', company.id);
                if (company.callRecordId) params.set('callRecordId', company.callRecordId);
              } else params.set('source', AppointmentSource.File);
              navigate(`${paths.book}?${params.toString()}`);
            }}
            corner={<span className="text-[11px] font-bold text-ink-sub">営業</span>}
          />
        )}
      </div>
      <p className="shrink-0 border-t border-line px-3 py-1.5 text-[11px] text-ink-sub">
        空いている時間をなぞると、その枠を押さえてアポ登録へ進みます。
      </p>
      {peek.layer}
      <EventDetailDialog
        event={selected}
        onClose={() => setSelected(null)}
        onEdit={(event) => {
          setSelected(null);
          setEditing(event);
        }}
      />
      {editing && <PlanDialog open plan={editing.plan} onClose={() => setEditing(null)} />}
    </section>
  );
}

function ModeButton({
  label,
  onClick,
  icon: Icon,
  active = false,
}: {
  label: string;
  onClick: () => void;
  icon: typeof X;
  active?: boolean;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      className={cn(
        'flex size-8 cursor-pointer items-center justify-center text-ink-sub hover:bg-hover hover:text-ink',
        active && 'bg-main-soft text-main',
      )}
    >
      <Icon aria-hidden="true" className="size-4" />
    </button>
  );
}

/**
 * The area's companies floating over the full-screen calendar (sketch 11/17): pick one and its
 * 担当営業 and their week come up; its name opens the company page.
 */
function AreaCompanies({
  focus,
  onPick,
  current,
}: {
  focus: CompanyFocus;
  onPick: (company: PanelCompany) => void;
  current?: string;
}) {
  const [folded, setFolded] = useState(false);
  const query = useCompanySearch({
    areas: focus.areas,
    callTargetsOnly: true,
    page: 1,
    pageSize: 50,
  });
  const items = query.data?.items ?? [];
  const label = focus.label;
  return (
    <aside
      aria-label="エリアの企業"
      className="absolute top-3 right-5 z-40 flex max-h-[calc(100%-1.5rem)] w-72 flex-col border border-line bg-surface shadow-(--shadow-raised)"
    >
      <button
        type="button"
        onClick={() => setFolded(!folded)}
        className="flex shrink-0 cursor-pointer items-start gap-2 border-b border-line bg-column px-3 py-2 text-left"
      >
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-2 text-sm font-bold whitespace-nowrap">
            企業名
            <span className="text-xs font-normal text-ink-sub tabular-nums">
              {query.data?.total ?? 0}件
            </span>
          </span>
          <span className="mt-0.5 block text-[11px] leading-snug text-ink-sub">{label}</span>
        </span>
        <ChevronRight
          aria-hidden="true"
          className={cn('mt-0.5 size-4 shrink-0 transition-transform', !folded && 'rotate-90')}
        />
      </button>
      {!folded && (
        <ul className="min-h-0 flex-1 overflow-y-auto">
          {items.length === 0 && (
            <li className="px-3 py-4 text-xs text-ink-sub">
              {query.isPending ? '読み込み中…' : 'このエリアの架電対象はありません。'}
            </li>
          )}
          {items.map((item) => (
            <li key={item.id} className="border-b border-line last:border-b-0">
              <button
                type="button"
                onClick={() => onPick({ id: item.id, name: item.name })}
                className={cn(
                  'flex w-full cursor-pointer flex-col px-3 py-2 text-left hover:bg-hover',
                  current === item.id && 'bg-main-soft',
                )}
              >
                <span className="truncate text-sm font-bold">{item.name}</span>
                <span className="truncate text-[11px] text-ink-sub">
                  {item.prefecture}
                  {item.city ?? ''}
                  {item.phone && <span className="ml-2 tabular-nums">{item.phone}</span>}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </aside>
  );
}

export interface CompanyFocus {
  /** The places whose companies are shown (empty: every company). */
  areas: SalesAreaPick[];
  /** What is shown, in words: 「山口 碧紘さんの担当エリア」, 「兵庫県 神戸市北区」… */
  label: string;
  /** Set when a sales rep decides the companies (and can be cleared). */
  repName: string | null;
}

/**
 * Which companies go with what テレマ are looking at (sketch 11/17): a chosen 営業 brings their
 * area's companies (営業 A → 大阪); otherwise the chosen area; otherwise every company.
 */
export function useCompanyFocus(panel: PanelContext | null): CompanyFocus {
  const areas = useSalesAreas();
  const reps = usePeople(Role.Sales);
  const on = panel !== null && panel.mode !== 'closed';
  const rep = on && panel.repId ? reps.data?.find((person) => person.id === panel.repId) : null;
  if (rep) {
    const picks = areasOfRep(areas.data ?? [], rep.id);
    return {
      areas: picks,
      label:
        picks.length > 0
          ? `${rep.name}さんの担当エリア（${areasSummary(picks)}）`
          : `${rep.name}さん（営業担当表にエリアがないため、すべての企業）`,
      repName: rep.name,
    };
  }
  const area = on ? panel.area : null;
  return { areas: area ? [area] : [], label: areaLabel(area), repName: null };
}

const POSITION_STORE = 'sales-panel-position';

/** Where the floating panel was left (kept between visits), moved by dragging its title bar. */
function useDragPosition() {
  const box = useRef<HTMLElement>(null);
  const [pos, setPos] = useState<{ x: number; y: number } | null>(() => {
    try {
      const value = JSON.parse(window.localStorage.getItem(POSITION_STORE) ?? 'null') as {
        x?: unknown;
        y?: unknown;
      } | null;
      return value && typeof value.x === 'number' && typeof value.y === 'number'
        ? { x: value.x, y: value.y }
        : null;
    } catch {
      return null;
    }
  });
  const keepOnScreen = (x: number, y: number) => {
    const rect = box.current?.getBoundingClientRect();
    const width = rect?.width ?? 400;
    return {
      x: Math.min(Math.max(x, 8 - width + 120), window.innerWidth - 120),
      y: Math.min(Math.max(y, 8), window.innerHeight - 48),
    };
  };
  const start = (event: ReactPointerEvent<HTMLElement>) => {
    if ((event.target as HTMLElement).closest('button,select,input,a')) return;
    const rect = box.current?.getBoundingClientRect();
    if (!rect) return;
    event.preventDefault();
    const dx = event.clientX - rect.left;
    const dy = event.clientY - rect.top;
    let last = { x: rect.left, y: rect.top };
    const move = (e: PointerEvent) => {
      last = keepOnScreen(e.clientX - dx, e.clientY - dy);
      setPos(last);
    };
    const end = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', end);
      try {
        window.localStorage.setItem(POSITION_STORE, JSON.stringify(last));
      } catch {
        // Not remembered in private windows.
      }
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', end);
  };
  return { box, pos, start };
}
