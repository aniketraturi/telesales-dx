import type { CalendarDayDto, UserRef } from '@telesales/shared';
import { isWeekend } from '@telesales/shared';
import { cn } from '@/components/ui/cn';
import { Avatar } from './calendar/Avatar';
import { PersonJump } from './calendar/PersonJump';
import type { PeekBinder } from './calendar/EventPeek';
import { freeMinutes, hoursLabel } from './calendar/layout';
import { personColor } from './calendar/people';
import { TimeGrid } from './calendar/TimeGrid';
import { type CalendarEvent, eventsOn, isDayOff } from './events';

interface DayViewProps {
  date: string;
  /** Fixed hours (9–18 mode, 11/18); otherwise 5–24 or wider for early or late events. */
  dayStart?: number;
  dayEnd?: number;
  fit?: boolean;
  /** 9–18, widened only for plans outside it (see TimeGrid). */
  officeSpan?: boolean;
  /** Type an all-day plan into the 終日 row (11/18). */
  onQuickAddAllDay?: (personId: string, title: string) => Promise<unknown>;
  onAllDayDetail?: (personId: string, title: string) => void;
  people: UserRef[];
  events: CalendarEvent[];
  holidays: CalendarDayDto[];
  onEvent: (event: CalendarEvent) => void;
  /** Clicking an empty slot (snapped to 15 minutes). */
  onSlot?: (personId: string, time: string) => void;
  /** Dragging over empty time: start and end (and, from the type-in box, what was typed). */
  onRange?: (personId: string, start: string, end: string, title?: string) => void;
  /** Type a plan straight into the grid (11/17). */
  onQuickAdd?: (personId: string, start: string, end: string, title: string) => Promise<unknown>;
  /** Highlight the slot being booked. */
  selection?: { personId: string; start: string; end: string } | null;
  peek?: PeekBinder;
  showFree?: boolean;
  bufferMinutes?: number;
  pxPerMin?: number;
  colorOrder?: string[];
  maxHeight?: string;
  /** Click/drag step and the length one click makes (booking: 30 and 30). */
  step?: number;
  clickMinutes?: number;
  /** Phones (12/9): narrower columns and a shorter heading, so two people fit side by side. */
  compact?: boolean;
  /** Pressing a name shows only that person (12/9). */
  onPerson?: (personId: string) => void;
}

/** One day, one column per person: who is free when, side by side (spec §6). */
export function DayView({
  date,
  people,
  events,
  holidays,
  onEvent,
  onSlot,
  onRange,
  onQuickAdd,
  selection,
  peek,
  showFree,
  bufferMinutes,
  pxPerMin = 1,
  colorOrder,
  maxHeight,
  step,
  clickMinutes,
  onQuickAddAllDay,
  onAllDayDetail,
  dayStart,
  dayEnd,
  fit,
  officeSpan,
  compact = false,
  onPerson,
}: DayViewProps) {
  const holiday = holidays.find((day) => day.date === date);
  const off = isWeekend(date) || Boolean(holiday);
  const order = colorOrder ?? people.map((person) => person.id);

  return (
    <div className="flex flex-col">
      {holiday && (
        <div className="border border-b-0 border-line bg-danger-soft px-3 py-1.5 text-xs font-bold text-danger">
          {holiday.name}（アポは入れられません）
        </div>
      )}
      <TimeGrid
        pxPerMin={pxPerMin}
        dayStart={dayStart}
        dayEnd={dayEnd}
        fit={fit}
        officeSpan={officeSpan}
        maxHeight={maxHeight}
        step={step}
        clickMinutes={clickMinutes}
        // 全員 is shown as columns too (11/12): narrower columns so a page of people fits.
        minColumnWidth={compact || people.length > 5 ? 136 : undefined}
        onEvent={onEvent}
        peek={peek}
        showFree={showFree}
        bufferMinutes={bufferMinutes}
        selection={selection ? { ...selection, date } : null}
        columnLabel={(column) =>
          `${people.find((person) => person.id === column.personId)?.name ?? ''}の空き時間を選ぶ`
        }
        onRange={
          onRange || onSlot
            ? (column, start, end, title) => {
                if (onRange) onRange(column.personId, start, end, title);
                else onSlot?.(column.personId, start);
              }
            : undefined
        }
        onQuickAdd={
          onQuickAdd
            ? (column, start, end, title) => onQuickAdd(column.personId, start, end, title)
            : undefined
        }
        onQuickAddAllDay={
          onQuickAddAllDay ? (column, title) => onQuickAddAllDay(column.personId, title) : undefined
        }
        onAllDayDetail={
          onAllDayDetail ? (column, title) => onAllDayDetail(column.personId, title) : undefined
        }
        columns={people.map((person) => {
          const personEvents = eventsOn(events, date, person.id);
          const appointments = personEvents.filter(
            (event) => event.kind === 'appointment' || event.kind === 'salesAppointment',
          ).length;
          const dayOff = isDayOff(personEvents);
          const closed = off || dayOff;
          const free = closed ? 0 : freeMinutes(personEvents, date);
          return {
            key: person.id,
            date,
            personId: person.id,
            off,
            dayOff: dayOff && !off,
            events: personEvents,
            header: (
              <div className={cn('flex items-center', compact ? 'gap-1.5' : 'gap-2')}>
                <Avatar
                  name={person.name}
                  color={personColor(person.id, order)}
                  size={compact ? 'sm' : 'md'}
                />
                <PersonJump
                  name={person.name}
                  onJump={onPerson ? () => onPerson(person.id) : undefined}
                >
                  <span
                    className={cn(
                      'block truncate font-bold',
                      compact ? 'text-[13px] leading-4' : 'text-sm leading-5',
                    )}
                    title={compact ? person.name : undefined}
                  >
                    {person.name}
                  </span>
                  <span
                    className={cn(
                      'block truncate text-ink-sub',
                      compact ? 'text-[10px] leading-4' : 'text-[11px] leading-4',
                    )}
                  >
                    {appointments > 0 && <span>アポ {appointments}件</span>}
                    {appointments > 0 && !closed && <span> · </span>}
                    {dayOff && !off && <span>休み（終日）</span>}
                    {!closed && (
                      <span className={cn(free >= 60 ? 'text-free-ink' : 'text-ink-sub')}>
                        空き {hoursLabel(free)}
                      </span>
                    )}
                  </span>
                </PersonJump>
              </div>
            ),
          };
        })}
      />
    </div>
  );
}
