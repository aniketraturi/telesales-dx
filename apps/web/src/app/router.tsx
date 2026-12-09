import { Permission } from '@telesales/shared';
import type { ReactNode } from 'react';
import { createBrowserRouter, Navigate, type RouteObject } from 'react-router';
import { AppLayout } from '@/components/layout/AppLayout';
import { AdminLayout } from '@/features/admin/AdminLayout';
import { AppsPage } from '@/features/admin/AppsPage';
import { AuditPage } from '@/features/admin/AuditPage';
import { AreaTablePage } from '@/features/admin/AreaTablePage';
import { CalendarAdminPage } from '@/features/admin/CalendarAdminPage';
import { LocksPage } from '@/features/admin/LocksPage';
import { NoticesPage } from '@/features/admin/NoticesPage';
import { OptionsPage } from '@/features/admin/OptionsPage';
import { SettingsPage } from '@/features/admin/SettingsPage';
import { UsersPage } from '@/features/admin/UsersPage';
import { FeedbackAdminPage } from '@/features/feedback/FeedbackAdminPage';
import { AppointmentListPage } from '@/features/appointments/AppointmentListPage';
import { AppointmentPage } from '@/features/appointments/AppointmentPage';
import { AppointmentsLayout } from '@/features/appointments/AppointmentsLayout';
import { ChangeRequestsPage } from '@/features/appointments/ChangeRequestsPage';
import { FollowUpsPage } from '@/features/appointments/FollowUpsPage';
import { DayBeforePage } from '@/features/appointments/DayBeforePage';
import { MailPage } from '@/features/appointments/MailPage';
import { NextActionsPage } from '@/features/appointments/NextActionsPage';
import { RequirePermission } from '@/features/auth/guards/RequirePermission';
import { RequireSession } from '@/features/auth/guards/RequireSession';
import { ChangePasswordPage } from '@/features/auth/pages/ChangePasswordPage';
import { LoginPage } from '@/features/auth/pages/LoginPage';
import { CallsLayout } from '@/features/calls/CallsLayout';
import { CallTargetsPage } from '@/features/calls/CallTargetsPage';
import { CompanyPage } from '@/features/calls/CompanyPage';
import { AvoidListPage } from '@/features/calls/AvoidListPage';
import { DuplicatesPage } from '@/features/calls/DuplicatesPage';
import { ImportHistoryPage } from '@/features/calls/ImportHistoryPage';
import { ListAnalyticsPage } from '@/features/calls/ListAnalyticsPage';
import { ListImportPage } from '@/features/calls/ListImportPage';
import { HomePage } from '@/features/home/HomePage';
import { ActivityPage } from '@/features/notifications/ActivityPage';
import { adminMenu, visibleItems } from '@/features/home/menus';
import { BookingPage } from '@/features/schedule/BookingPage';
import { SchedulePage } from '@/features/schedule/SchedulePage';
import { SchedulePrintPage } from '@/features/schedule/SchedulePrintPage';
import { NotFoundPage } from '@/features/system/NotFoundPage';
import { AllocationPage } from '@/features/telema/AllocationPage';
import { CallResultsPage } from '@/features/telema/CallResultsPage';
import { MeetingsPage } from '@/features/telema/MeetingsPage';
import { PeoplePage } from '@/features/telema/PeoplePage';
import { ShiftsPage } from '@/features/telema/ShiftsPage';
import { TelemaLayout } from '@/features/telema/TelemaLayout';
import { TodayPage } from '@/features/telema/TodayPage';
import { useCurrentUser } from '@/features/auth/hooks/useSession';
import { paths } from './paths';

/** The same permissions decide whether a menu is shown and whether its route opens. */
function guard(anyOf: readonly Permission[], element: ReactNode): ReactNode {
  return <RequirePermission anyOf={anyOf}>{element}</RequirePermission>;
}

const view = [Permission.ViewData] as const;
const adminOnly = [Permission.Administer] as const;

/** /admin opens the first admin screen this user can use. */
function AdminIndex() {
  const { permissions } = useCurrentUser();
  const [first] = visibleItems(adminMenu, permissions);
  return <Navigate to={first?.path ?? paths.home} replace />;
}

export const routes: RouteObject[] = [
  { path: paths.login, element: <LoginPage /> },
  {
    path: paths.changePassword,
    element: (
      <RequireSession allowPendingPasswordChange>
        <ChangePasswordPage />
      </RequireSession>
    ),
  },
  // The weekly print (11/2): the page alone, without the app's menu.
  {
    path: paths.schedulePrint,
    element: <RequireSession>{guard(view, <SchedulePrintPage />)}</RequireSession>,
  },
  {
    path: paths.root,
    element: (
      <RequireSession>
        <AppLayout />
      </RequireSession>
    ),
    children: [
      { index: true, element: <Navigate to={paths.home} replace /> },
      { path: paths.home, element: <HomePage /> },
      {
        path: paths.calls,
        element: guard(view, <CallsLayout />),
        children: [
          { index: true, element: <CallTargetsPage /> },
          { path: 'import', element: guard([Permission.ImportLists], <ListImportPage />) },
          { path: 'imports', element: <ImportHistoryPage /> },
          {
            path: 'duplicates',
            element: guard([Permission.ResolveDuplicates], <DuplicatesPage />),
          },
          { path: 'avoid', element: <AvoidListPage /> },
          {
            path: 'analytics',
            element: guard(
              [Permission.ConfirmAllocation, Permission.Administer],
              <ListAnalyticsPage />,
            ),
          },
        ],
      },
      { path: '/calls/companies/:id', element: guard(view, <CompanyPage />) },
      { path: paths.notifications, element: <ActivityPage /> },
      { path: paths.schedule, element: guard(view, <SchedulePage />) },
      {
        path: paths.book,
        element: guard(
          [
            Permission.ManageTelemaAppointments,
            Permission.ManageSalesAppointments,
            Permission.Administer,
          ],
          <BookingPage />,
        ),
      },
      {
        path: paths.appointments,
        element: guard(view, <AppointmentsLayout />),
        children: [
          { index: true, element: <AppointmentListPage /> },
          { path: 'day-before', element: <DayBeforePage /> },
          { path: 'change-requests', element: <ChangeRequestsPage /> },
          { path: 'follow-ups', element: <FollowUpsPage /> },
          {
            path: 'next-actions',
            element: guard(
              [Permission.WorkOnAppointments, Permission.Administer],
              <NextActionsPage />,
            ),
          },
        ],
      },
      { path: '/appointments/:id', element: guard(view, <AppointmentPage />) },
      { path: '/appointments/:id/mail/:kind', element: guard(view, <MailPage />) },
      {
        path: paths.telema,
        element: guard(view, <TelemaLayout />),
        children: [
          { index: true, element: <TodayPage /> },
          { path: 'shifts', element: <ShiftsPage /> },
          { path: 'allocation', element: <AllocationPage /> },
          { path: 'results', element: <CallResultsPage /> },
          { path: 'meetings', element: <MeetingsPage /> },
          { path: 'people', element: <PeoplePage /> },
        ],
      },
      {
        path: paths.admin.root,
        element: guard([Permission.Administer, Permission.EditAreaTable], <AdminLayout />),
        children: [
          { index: true, element: <AdminIndex /> },
          { path: 'users', element: guard(adminOnly, <UsersPage />) },
          { path: 'feedback', element: guard(adminOnly, <FeedbackAdminPage />) },
          { path: 'area-table', element: <AreaTablePage /> },
          { path: 'calendar', element: guard(adminOnly, <CalendarAdminPage />) },
          { path: 'options', element: guard(adminOnly, <OptionsPage />) },
          { path: 'notices', element: guard(adminOnly, <NoticesPage />) },
          { path: 'locks', element: guard(adminOnly, <LocksPage />) },
          { path: 'settings', element: guard(adminOnly, <SettingsPage />) },
          { path: 'apps', element: guard(adminOnly, <AppsPage />) },
          { path: 'audit', element: guard(adminOnly, <AuditPage />) },
        ],
      },
      { path: '*', element: <NotFoundPage /> },
    ],
  },
];

export function createRouter() {
  // Under a path such as /telesales-dx/ the routes live below it (see VITE_BASE_PATH).
  const basename = import.meta.env.BASE_URL.replace(/\/$/, '') || '/';
  return createBrowserRouter(routes, { basename });
}
