import {
  resolvePermissions,
  Role,
  type ScheduleResponse,
  type SessionUser,
} from '@telesales/shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { sessionQueryKey } from '../auth/hooks/useSession';
import { SchedulePage } from './SchedulePage';

// 12/9: テレマ open 予定 on every rep; pressing a rep's name shows that rep alone, and
// 全員 in the member menu still brings everyone back.
const ME = '00000000-0000-0000-0000-000000000001';
const REP_A = '00000000-0000-0000-0000-00000000000a';
const REP_B = '00000000-0000-0000-0000-00000000000b';

const schedule: ScheduleResponse = {
  people: [
    { id: REP_A, name: '営業 一郎', isSales: true, prefectures: [] },
    { id: REP_B, name: '営業 二郎', isSales: true, prefectures: [] },
  ],
  plans: [],
  timeOff: [],
  holidays: [],
  locks: [],
  travelBufferMinutes: 0,
};

beforeAll(() => {
  Element.prototype.scrollTo ??= vi.fn();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function openSchedule(search: string) {
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string) => {
      const body = String(url).includes('/schedule') ? schedule : [];
      return Promise.resolve(new Response(JSON.stringify(body), { status: 200 }));
    }),
  );
  const user: SessionUser = {
    id: ME,
    employeeNo: null,
    email: 'telema@example.co.jp',
    name: 'テレマ',
    roles: [Role.Telema],
    permissions: resolvePermissions([Role.Telema]),
    mustChangePassword: false,
  };
  const queryClient = new QueryClient({
    defaultOptions: { queries: { staleTime: Infinity, retry: false, refetchInterval: false } },
  });
  queryClient.setQueryData(sessionQueryKey, user);
  const router = createMemoryRouter([{ path: '/schedule', element: <SchedulePage /> }], {
    initialEntries: [`/schedule${search}`],
  });
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return router;
}

describe('予定: pressing a name opens that one person', () => {
  it.each(['week', 'day'])('in the %s view', async (view) => {
    const router = openSchedule(`?view=${view}&date=2026-12-09`);
    fireEvent.click(await screen.findByRole('button', { name: '営業 二郎の予定だけを表示' }));
    await waitFor(() =>
      expect(new URLSearchParams(router.state.location.search).get('people')).toBe(REP_B),
    );
    // The view and date stay; only the people change.
    const params = new URLSearchParams(router.state.location.search);
    expect(params.get('view')).toBe(view);
    expect(params.get('date')).toBe('2026-12-09');
    // One person shown: the name is no longer a jump.
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: /の予定だけを表示/ })).toBeNull(),
    );
  });
});
