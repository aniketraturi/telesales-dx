import { describe, expect, it } from 'vitest';
import { shownDayBefore } from './DayBeforePage';

const items = [
  { id: 'a1', salesRep: { id: 'rep1' }, assignee: { id: 'tel1' } },
  { id: 'a2', salesRep: { id: 'rep2' }, assignee: { id: 'tel2' } },
  { id: 'a3', salesRep: { id: 'rep1' }, assignee: null },
];
const ids = (list: { id: string }[]) => list.map((item) => item.id);

describe('shownDayBefore', () => {
  it('shows a sales rep only the appointments where they are 担当営業', () => {
    const shown = shownDayBefore(
      { items, allocated: true },
      { userId: 'rep1', repOnly: true, onlyMine: false },
    );
    expect(ids(shown)).toEqual(['a1', 'a3']);
  });

  it("shows everyone's appointments when the sales rep unticks the box", () => {
    const shown = shownDayBefore(
      { items, allocated: true },
      { userId: 'rep1', repOnly: false, onlyMine: false },
    );
    expect(ids(shown)).toEqual(['a1', 'a2', 'a3']);
  });

  it('keeps 自分の担当だけ for telemarketers once the day is allocated', () => {
    expect(
      ids(
        shownDayBefore(
          { items, allocated: true },
          { userId: 'tel2', repOnly: false, onlyMine: true },
        ),
      ),
    ).toEqual(['a2']);
    // Before the lead confirms the day, nobody is assigned: everything shows.
    expect(
      ids(
        shownDayBefore(
          { items, allocated: false },
          { userId: 'tel2', repOnly: false, onlyMine: true },
        ),
      ),
    ).toEqual(['a1', 'a2', 'a3']);
  });
});
