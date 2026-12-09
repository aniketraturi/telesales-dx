import { z } from 'zod';
import type {
  AppointmentStatus,
  HolidayKind,
  MeetingFormat,
  PlanStatus,
  TimeOffKind,
} from '../enums.js';
import type { FollowUpDto } from './appointments.js';
import { dateString, instantString, optionalText, requiredText, type UserRef } from './common.js';

export const scheduleQuerySchema = z.object({
  from: dateString,
  to: dateString,
  /** Comma-separated user ids; empty = all sales reps. */
  userIds: z
    .string()
    .optional()
    .transform((value) => (value ? value.split(',').filter(Boolean) : []))
    .pipe(z.array(z.uuid()).max(50)),
});
export type ScheduleQuery = z.input<typeof scheduleQuerySchema>;

export const repeatSchema = z.object({
  /** Repeat weekly on the same weekday, this many times in total (including the first). */
  weeklyCount: z.number().int().min(2).max(52),
});

export const planRequestSchema = z.object({
  ownerId: z.uuid(),
  type: requiredText(48),
  /** 件名 (社内会議, 資料作成 …); for a visit it may repeat the company name. */
  title: requiredText(200),
  /** The other company, for a visit or online meeting (PLAN_TYPES_WITH_COMPANY). */
  companyName: optionalText(200),
  startsAt: instantString,
  endsAt: instantString,
  allDay: z.boolean().default(false),
  status: z.enum(['FIXED', 'TENTATIVE']).default('FIXED'),
  holidayWork: z.boolean().default(false),
  note: optionalText(2000),
  attendeeIds: z.array(z.uuid()).max(20).default([]),
  /** Tentative candidate dates share a group so one can be confirmed later. */
  candidateGroupId: z.uuid().nullish(),
  /**
   * More candidate dates for a new tentative plan (request 11/12): saved together with the
   * first one as one group; confirming one removes the others.
   */
  candidates: z
    .array(z.object({ startsAt: instantString, endsAt: instantString }))
    .max(9)
    .nullish(),
  repeat: repeatSchema.nullish(),
});
export type PlanRequest = z.input<typeof planRequestSchema>;

/**
 * 社内の予定 (request 11/27): a company meeting telemarketing puts on sales reps' calendars
 * at once. One 社内 plan; the chosen reps are on it (all of them by default).
 */
export const internalMeetingRequestSchema = z.object({
  title: requiredText(200),
  startsAt: instantString,
  endsAt: instantString,
  allDay: z.boolean().default(false),
  note: optionalText(2000),
  salesIds: z.array(z.uuid()).min(1).max(200),
});
export type InternalMeetingRequest = z.input<typeof internalMeetingRequestSchema>;

export const timeOffRequestSchema = z.object({
  userId: z.uuid(),
  kind: z.enum(['DAY_OFF', 'LATE_START', 'EARLY_LEAVE', 'PARTIAL', 'TELEMA_STOP']),
  startsAt: instantString,
  endsAt: instantString,
  allDay: z.boolean().default(false),
  note: optionalText(200),
  /** Repeat the same time band every day up to this date (e.g. テレマアポ停止 for a week). */
  repeatUntil: dateString.nullish(),
});
export type TimeOffRequest = z.input<typeof timeOffRequestSchema>;

export const slotLockRequestSchema = z.object({
  salesRepId: z.uuid(),
  startsAt: instantString,
  endsAt: instantString,
});
export type SlotLockRequest = z.infer<typeof slotLockRequestSchema>;

export interface PlanDto {
  id: string;
  owner: UserRef;
  createdBy: UserRef;
  type: string;
  title: string;
  companyName: string | null;
  startsAt: string;
  endsAt: string;
  allDay: boolean;
  status: PlanStatus;
  holidayWork: boolean;
  note: string | null;
  candidateGroupId: string | null;
  seriesId: string | null;
  attendees: UserRef[];
  appointment: {
    id: string;
    companyName: string;
    format: MeetingFormat;
    status: AppointmentStatus;
    isTelema: boolean;
    /** The online meeting's URL, for the calendar's 「参加」 button (11/17). */
    meetingUrl: string | null;
    /** Shown on the calendar (request 11/27): where to go and whom to ask for. */
    address: string | null;
    nearestStation: string | null;
    department: string | null;
    contactName: string | null;
    /** 変更の対応 (12/9): shown next to the company, e.g. 「モ変予定」. */
    followUp: Pick<FollowUpDto, 'state' | 'reason'> | null;
  } | null;
  canEdit: boolean;
  /** A tentative plan (or tentative appointment) this user may confirm. */
  canConfirm: boolean;
}

export interface TimeOffDto {
  id: string;
  user: UserRef;
  enteredBy: UserRef;
  kind: TimeOffKind;
  startsAt: string;
  endsAt: string;
  allDay: boolean;
  note: string | null;
}

export interface CalendarDayDto {
  date: string;
  name: string;
  kind: HolidayKind;
}

export interface SlotLockDto {
  id: string;
  salesRep: UserRef;
  lockedBy: UserRef;
  startsAt: string;
  endsAt: string;
  expiresAt: string;
  isMine: boolean;
}

export interface ScheduleResponse {
  /** `prefectures`: where a sales rep is the 担当 in the area table on `from` (print filter, 11/11). */
  people: (UserRef & { isSales: boolean; prefectures: string[] })[];
  plans: PlanDto[];
  timeOff: TimeOffDto[];
  holidays: CalendarDayDto[];
  locks: SlotLockDto[];
  /** Minutes to keep free before and after a plan (spec §7, value being confirmed). */
  travelBufferMinutes: number;
}

/** Result of checking one slot before booking. */
export interface SlotCheckResult {
  ok: boolean;
  problems: SlotProblem[];
  warnings: string[];
}

export type SlotProblem =
  | { kind: 'NOT_BUSINESS_DAY'; date: string; name: string | null }
  | { kind: 'TIME_OFF'; startsAt: string; endsAt: string }
  /** テレマアポ停止: the rep keeps this time for their own work (営業枠). */
  | { kind: 'SALES_BLOCK'; startsAt: string; endsAt: string }
  | { kind: 'OVERLAP'; title: string; startsAt: string; endsAt: string }
  | { kind: 'LOCKED'; by: string }
  | { kind: 'INVALID_TIME' };

export const confirmCandidateRequestSchema = z.object({
  planId: z.uuid(),
});

/** Plan types that are with another company: the plan names it (feedback 11/2). */
export const PLAN_TYPES_WITH_COMPANY: readonly string[] = ['VISIT', 'ONLINE'];

/** 「会社名・件名」, or whichever of the two there is. */
export function planLabel(plan: { title: string; companyName: string | null }): string {
  const company = plan.companyName?.trim();
  if (!company) return plan.title;
  return plan.title && plan.title !== company ? `${company}・${plan.title}` : company;
}
