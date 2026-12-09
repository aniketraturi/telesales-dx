export const paths = {
  root: '/',
  login: '/login',
  changePassword: '/password',
  home: '/home',
  notifications: '/notifications',
  calls: '/calls',
  callsImport: '/calls/import',
  callsImports: '/calls/imports',
  callsDuplicates: '/calls/duplicates',
  callsAvoid: '/calls/avoid',
  callsAnalytics: '/calls/analytics',
  company: (id: string) => `/calls/companies/${id}`,
  schedule: '/schedule',
  book: '/schedule/book',
  schedulePrint: '/schedule/print',
  appointments: '/appointments',
  appointment: (id: string) => `/appointments/${id}`,
  appointmentMail: (id: string, kind: 'booking' | 'cancellation' | 'dayBefore') =>
    `/appointments/${id}/mail/${kind}`,
  dayBefore: '/appointments/day-before',
  changeRequests: '/appointments/change-requests',
  followUps: '/appointments/follow-ups',
  nextActions: '/appointments/next-actions',
  telema: '/telema',
  telemaShifts: '/telema/shifts',
  telemaAllocation: '/telema/allocation',
  telemaPeople: '/telema/people',
  telemaResults: '/telema/results',
  telemaMeetings: '/telema/meetings',
  admin: {
    root: '/admin',
    users: '/admin/users',
    calendar: '/admin/calendar',
    areaTable: '/admin/area-table',
    options: '/admin/options',
    notices: '/admin/notices',
    locks: '/admin/locks',
    settings: '/admin/settings',
    apps: '/admin/apps',
    audit: '/admin/audit',
    feedback: '/admin/feedback',
  },
} as const;

/** Only allow same-app relative paths as post-login redirect targets (no open redirect). */
export function safeRedirectTarget(value: string | null): string | null {
  if (
    !value ||
    !value.startsWith('/') ||
    value.startsWith('//') ||
    // Browsers read "/\evil.com" as "//evil.com"; control characters are never part of a path
    // here (11/18 audit).
    value.includes('\\') ||
    [...value].some((ch) => ch.charCodeAt(0) < 0x20 || ch.charCodeAt(0) === 0x7f) ||
    value.startsWith(paths.login)
  ) {
    return null;
  }
  return value;
}
