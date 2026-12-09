import { fireEvent, render, screen } from '@testing-library/react';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { todayJst } from '@/lib/format';
import { DayTimeline } from './calendar/DayTimeline';
import { DayView } from './DayView';
import { WeekView } from './WeekView';

// 12/9: in the team calendar, pressing a person's name shows only that person.
const people = [
  { id: '00000000-0000-0000-0000-00000000000a', name: '営業 一郎' },
  { id: '00000000-0000-0000-0000-00000000000b', name: '営業 二郎' },
];
const [first, second] = people as [(typeof people)[0], (typeof people)[0]];
const date = todayJst();
const noop = vi.fn();

// jsdom has no scrolling; the grids scroll to the morning when they open.
beforeAll(() => {
  Element.prototype.scrollTo ??= noop;
});

describe('pressing a name shows only that person', () => {
  it('in the team week', () => {
    const onPerson = vi.fn();
    render(
      <WeekView
        start={date}
        people={people}
        events={[]}
        holidays={[]}
        onEvent={noop}
        onDay={noop}
        onPerson={onPerson}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: '営業 二郎の予定だけを表示' }));
    expect(onPerson).toHaveBeenCalledWith(second.id);
  });

  it('in the day columns', () => {
    const onPerson = vi.fn();
    render(
      <DayView
        date={date}
        people={people}
        events={[]}
        holidays={[]}
        onEvent={noop}
        onPerson={onPerson}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: '営業 一郎の予定だけを表示' }));
    expect(onPerson).toHaveBeenCalledWith(first.id);
  });

  it('in the day timeline (many people)', () => {
    const onPerson = vi.fn();
    render(
      <DayTimeline
        date={date}
        people={people}
        events={[]}
        off={false}
        onEvent={noop}
        colorOrder={people.map((person) => person.id)}
        onPerson={onPerson}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: '営業 二郎の予定だけを表示' }));
    expect(onPerson).toHaveBeenCalledWith(second.id);
  });

  it('is a plain name where there is nowhere to jump (booking, one person)', () => {
    render(
      <WeekView
        start={date}
        people={people}
        events={[]}
        holidays={[]}
        onEvent={noop}
        onDay={noop}
      />,
    );
    expect(screen.getByText('営業 一郎')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /の予定だけを表示/ })).toBeNull();
  });
});
