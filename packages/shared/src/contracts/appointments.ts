import { z } from 'zod';
import type {
  AppointmentSource,
  AppointmentStatus,
  ChangeReason,
  ChangeRequestStatus,
  DayBeforeResult,
  EmailStatus,
  FollowUpState,
  MeetingFormat,
  SourceFileType,
} from '../enums.js';
import {
  dateString,
  type FileDto,
  instantString,
  optionalText,
  requiredText,
  type UserRef,
} from './common.js';
import { companyFieldsSchema } from './companies.js';

const appointmentContactFields = {
  visitAddress: optionalText(300),
  /** Microsoft Teams / Zoom / Google Meet or written in (online only). */
  onlineTool: optionalText(50),
  /** What 「その他」 is, e.g. 来社. */
  formatNote: optionalText(100),
  contactName: optionalText(100),
  /** The person the rep will meet, when not the person on the phone. */
  meetingPersonName: optionalText(100),
  contactDepartment: optionalText(100),
  contactPhone: optionalText(64),
  contactEmail: z
    .string()
    .trim()
    .max(254)
    .nullish()
    .transform((value) => (value ? value : null))
    .pipe(z.email().nullable()),
  handoverNotes: optionalText(10_000),
  customerType: optionalText(48),
  listName: optionalText(200),
  isNewAppointment: z.boolean().default(false),
  /**
   * 最寄駅 is the company's own, the same everywhere (12/8): sent only when it was changed in the
   * form, and then saved to the company. Left out: the company's stays as it is; empty: cleared.
   */
  nearestStation: z
    .string()
    .trim()
    .max(100)
    .nullish()
    .transform((value) => (value === undefined ? undefined : value || null)),
};

export const createAppointmentRequestSchema = z
  .object({
    source: z.enum(['CALL_STATUS', 'FILE', 'MANUAL', 'SALES_BOOKED']),
    /** Link to a company already in the register… */
    companyId: z.uuid().nullish(),
    /** …or company data to register / update (existing lists, sales-booked). */
    company: companyFieldsSchema.nullish(),
    sourceCallRecordId: z.uuid().nullish(),
    /** CSV / handover PDF the data was read from (stored with the appointment). */
    sourceFileIds: z.array(z.uuid()).max(2).default([]),
    /** Which CSV row was used when the export had several rows. */
    sourceRowKey: z.string().max(20).nullish(),
    salesRepId: z.uuid(),
    startsAt: instantString,
    endsAt: instantString,
    format: z.enum(['VISIT', 'ONLINE', 'PHONE', 'OTHER']),
    /** Booker as read from the file; defaults to the signed-in user. */
    bookedById: z.uuid().nullish(),
    bookedOn: dateString.nullish(),
    /** Re-booking after a cancellation links to the original. */
    originalAppointmentId: z.uuid().nullish(),
    /** 仮予定 (11/13): not yet confirmed with the customer; the rep confirms it later. */
    tentative: z.boolean().default(false),
    /**
     * 候補日 (11/16): more candidate times for a 仮予定, besides startsAt–endsAt. Saved as one
     * group; confirming one moves the appointment there and removes the others.
     */
    candidates: z
      .array(z.object({ startsAt: instantString, endsAt: instantString }))
      .max(9)
      .default([]),
    /** 同席者 (11/13): colleagues joining the meeting (N9). */
    attendeeIds: z.array(z.uuid()).max(20).default([]),
    ...appointmentContactFields,
  })
  .refine((value) => value.companyId || value.company, { path: ['company'], message: 'required' });
export type CreateAppointmentRequest = z.input<typeof createAppointmentRequestSchema>;
export type CreateAppointmentCommand = z.output<typeof createAppointmentRequestSchema>;

export const updateAppointmentDetailsRequestSchema = z.object({
  expectedVersion: z.number().int().min(1),
  format: z.enum(['VISIT', 'ONLINE', 'PHONE', 'OTHER']),
  /** アポ取得者: the telemarketer who got it can differ from who registered it (11/2). */
  bookedById: z.uuid().optional(),
  ...appointmentContactFields,
});
export type UpdateAppointmentDetailsRequest = z.input<typeof updateAppointmentDetailsRequestSchema>;

export const rescheduleRequestSchema = z.object({
  expectedVersion: z.number().int().min(1),
  salesRepId: z.uuid(),
  startsAt: instantString,
  endsAt: instantString,
  reason: z.enum(['OUR_SIDE', 'CUSTOMER_SIDE']),
  changeRequestId: z.uuid().nullish(),
});
export type RescheduleRequest = z.infer<typeof rescheduleRequestSchema>;

/**
 * 変更の対応 (12/9), when the change is not made on the spot:
 * PENDING  — モ変予定 / 先変予定: the date stays on the calendar with a mark.
 * ON_HOLD  — 調整待ち: the date is given up (off the calendar, the slot is free).
 * KEPT     — it stays on the original date after all (from PENDING only).
 * Moving it to a new date is the reschedule, which makes it 済み.
 */
export const followUpRequestSchema = z.object({
  expectedVersion: z.number().int().min(1),
  state: z.enum(['PENDING', 'ON_HOLD', 'KEPT']),
  /** Needed to start one; kept from before when left out. */
  reason: z.enum(['OUR_SIDE', 'CUSTOMER_SIDE']).nullish(),
  note: optionalText(1000),
});
export type FollowUpRequest = z.input<typeof followUpRequestSchema>;
export type FollowUpCommand = z.output<typeof followUpRequestSchema>;

export const cancelAppointmentRequestSchema = z.object({
  expectedVersion: z.number().int().min(1),
  note: optionalText(500),
});
export type CancelAppointmentRequest = z.infer<typeof cancelAppointmentRequestSchema>;

export const meetingUrlRequestSchema = z.object({
  meetingUrl: z
    .string()
    .trim()
    .max(500)
    .nullish()
    .transform((value) => (value ? value : null))
    .pipe(z.url({ protocol: /^https?$/ }).nullable()),
});
export type MeetingUrlRequest = z.input<typeof meetingUrlRequestSchema>;

export const meetingResultRequestSchema = z.object({
  visitedOn: dateString,
  attendee: optionalText(100),
  discussion: requiredText(10_000),
  response: optionalText(48),
  dealStatus: optionalText(48),
  nextAction: optionalText(2000),
  nextActionDate: dateString.nullish(),
});
export type MeetingResultRequest = z.input<typeof meetingResultRequestSchema>;

export const changeRequestRequestSchema = z.object({
  message: requiredText(2000),
});
export type ChangeRequestRequest = z.infer<typeof changeRequestRequestSchema>;

export const dayBeforeCheckRequestSchema = z.object({
  result: z.enum(['CONFIRMED', 'NOT_REACHED', 'CHANGED']),
  /**
   * Memo of the call (12/9): what the customer said. Written when 確認済み is chosen and
   * printed under the appointment in N4 and in N14. Empty or left out = no memo.
   */
  note: z.string().trim().max(1000).nullish(),
});
export type DayBeforeCheckRequest = z.infer<typeof dayBeforeCheckRequestSchema>;

export const appointmentListQuerySchema = z.object({
  /** Meeting date range (JST). */
  from: dateString.optional(),
  to: dateString.optional(),
  /** Booking date range (JST) — the report uses this one. */
  bookedFrom: dateString.optional(),
  bookedTo: dateString.optional(),
  salesRepId: z.uuid().optional(),
  bookedById: z.uuid().optional(),
  companyId: z.uuid().optional(),
  status: z.enum(['SCHEDULED', 'COMPLETED', 'CANCELLED', 'ON_HOLD']).optional(),
  listName: z.string().trim().max(200).optional(),
  q: z.string().trim().max(100).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(50),
});
export type AppointmentListQuery = Omit<
  z.input<typeof appointmentListQuerySchema>,
  'page' | 'pageSize'
> & {
  page?: number;
  pageSize?: number;
};

export const reportQuerySchema = z.object({
  bookedFrom: dateString,
  bookedTo: dateString,
});

export interface AppointmentCompanyRef {
  id: string;
  name: string;
  clientNo: string | null;
}

export interface AppointmentListItem {
  id: string;
  company: AppointmentCompanyRef;
  salesRep: UserRef;
  bookedBy: UserRef;
  bookedAt: string;
  startsAt: string;
  endsAt: string;
  format: MeetingFormat;
  status: AppointmentStatus;
  source: AppointmentSource;
  customerType: string | null;
  listName: string | null;
  isNewAppointment: boolean;
  salesConfirmedAt: string | null;
  dayBeforeResult: DayBeforeResult | null;
  dayBeforeNote: string | null;
  hasMeetingUrl: boolean;
  hasResult: boolean;
  openChangeRequest: ChangeRequestStatus | null;
  /** 変更の対応 (12/9): モ変予定 / 先変調整待ち / モ変済み …; null when there was none. */
  followUp: FollowUpDto | null;
}

export interface FollowUpDto {
  state: FollowUpState;
  reason: ChangeReason | null;
  /** When the current state was set. */
  since: string | null;
  by: UserRef | null;
  note: string | null;
}

/** 「モ変予定」「先変調整待ち」「モ変済み」「元の日程で確定（先変）」 */
export function followUpLabel(followUp: Pick<FollowUpDto, 'state' | 'reason'>): string {
  const reason =
    followUp.reason === 'OUR_SIDE' ? 'モ変' : followUp.reason === 'CUSTOMER_SIDE' ? '先変' : '変更';
  switch (followUp.state) {
    case 'PENDING':
      return `${reason}予定`;
    case 'ON_HOLD':
      return `${reason}調整待ち`;
    case 'DONE':
      return `${reason}済み`;
    case 'KEPT':
      return `元の日程で確定（${reason}）`;
  }
}

/** 変更の対応 list: what is still open (予定 and 調整待ち). */
export interface FollowUpListItem extends AppointmentListItem {
  followUp: FollowUpDto;
  /** Whole days since the current state was set. */
  days: number;
}

/** Day-before checks of one check date, with who was allocated each (after confirmation). */
export interface DayBeforeListResponse {
  checkDate: string;
  dates: string[];
  /** True once the lead has confirmed the day's allocation. */
  allocated: boolean;
  items: (AppointmentListItem & { assignee: UserRef | null })[];
}

export interface PreparationDto {
  id: string;
  author: UserRef;
  note: string | null;
  files: FileDto[];
  createdAt: string;
}

export interface MeetingResultDto {
  id: string;
  author: UserRef;
  visitedOn: string;
  attendee: string | null;
  discussion: string;
  response: string | null;
  dealStatus: string | null;
  nextAction: string | null;
  nextActionDate: string | null;
  nextActionDoneAt: string | null;
  createdAt: string;
}

/** A sales rep's own next actions (spec §6, priority 2). */
export interface NextActionDto {
  resultId: string;
  appointmentId: string;
  company: { id: string; name: string };
  visitedOn: string;
  nextAction: string;
  nextActionDate: string | null;
  doneAt: string | null;
  author: UserRef;
}

export const nextActionsQuerySchema = z.object({
  includeDone: z.enum(['true', 'false']).default('false'),
});

export const nextActionDoneRequestSchema = z.object({ done: z.boolean() });

export interface AppointmentChangeDto {
  id: string;
  changedBy: UserRef;
  reason: ChangeReason | null;
  before: { startsAt?: string; endsAt?: string; salesRep?: UserRef; [key: string]: unknown };
  after: { startsAt?: string; endsAt?: string; salesRep?: UserRef; [key: string]: unknown };
  createdAt: string;
}

export interface ChangeRequestDto {
  id: string;
  appointmentId: string;
  requestedBy: UserRef;
  handler: UserRef | null;
  message: string;
  status: ChangeRequestStatus;
  createdAt: string;
  takenAt: string | null;
  doneAt: string | null;
}

export interface ChangeRequestListItem extends ChangeRequestDto {
  appointment: Pick<
    AppointmentListItem,
    'id' | 'company' | 'salesRep' | 'startsAt' | 'endsAt' | 'bookedBy'
  >;
}

export interface EmailSummaryDto {
  id: string;
  noticeCode: string;
  subject: string;
  status: EmailStatus;
  sentAt: string | null;
  createdBy: UserRef | null;
}

/** What the signed-in user may do on this appointment (computed by the server). */
export interface AppointmentAbilities {
  confirm: boolean;
  editMeetingUrl: boolean;
  addPreparation: boolean;
  addResult: boolean;
  requestChange: boolean;
  reschedule: boolean;
  /** 変更の対応: mark モ変・先変 予定 / 調整待ち / 元の日程で確定 (12/9). */
  followUp: boolean;
  cancel: boolean;
  rebook: boolean;
  editDetails: boolean;
  dayBeforeCheck: boolean;
  sendBookingMail: boolean;
  comment: boolean;
}

export interface AppointmentDetail extends AppointmentListItem {
  version: number;
  company: AppointmentCompanyRef & {
    office: string | null;
    department: string | null;
    phone: string | null;
    address: string | null;
    nearestStation: string | null;
    url: string | null;
  };
  visitAddress: string | null;
  onlineTool: string | null;
  formatNote: string | null;
  contactName: string | null;
  meetingPersonName: string | null;
  contactDepartment: string | null;
  contactPhone: string | null;
  contactEmail: string | null;
  handoverNotes: string | null;
  meetingUrl: string | null;
  dayBeforeCheckedBy: UserRef | null;
  dayBeforeCheckedAt: string | null;
  cancelledAt: string | null;
  cancelledBy: UserRef | null;
  sourceCallRecordId: string | null;
  originalAppointmentId: string | null;
  rebookingIds: string[];
  /** The CSV and/or PDF an existing-list appointment was read from. */
  sourceFiles: AppointmentSourceFileDto[];
  attendees: UserRef[];
  /** The schedule plan that holds this appointment's time. */
  planId: string | null;
  /** 仮予定: not confirmed with the customer yet (11/13). */
  tentative: boolean;
  /** The other candidate times of a 仮予定 (11/16); confirming one moves the appointment there. */
  candidates: { planId: string; startsAt: string; endsAt: string }[];
  preparations: PreparationDto[];
  results: MeetingResultDto[];
  changes: AppointmentChangeDto[];
  changeRequests: ChangeRequestDto[];
  emails: EmailSummaryDto[];
  abilities: AppointmentAbilities;
  createdAt: string;
}

/** Fields read from the telemarketing CSV / handover PDF, shown for checking before saving. */
export interface AppointmentFilePrefill {
  fileIds: string[];
  /** Send back with the booking so the same file and row are never registered twice. */
  sourceRowKey: string | null;
  alreadyImportedAppointmentId: string | null;
  company: {
    name: string | null;
    office: string | null;
    department: string | null;
    phone: string | null;
    address: string | null;
    prefecture: string | null;
    city: string | null;
    nearestStation: string | null;
    industry: string | null;
    clientNo: string | null;
    telemaIdNo: string | null;
    listingStatus: string | null;
  };
  matchedCompanyId: string | null;
  listName: string | null;
  bookedBy: UserRef | null;
  bookedByName: string | null;
  bookedOn: string | null;
  salesRep: UserRef | null;
  salesRepName: string | null;
  startsAt: string | null;
  contactName: string | null;
  contactPhone: string | null;
  handoverNotes: string | null;
  suggestedFormat: MeetingFormat | null;
  /** Several CSV rows: the telemarketer picks one. */
  csvRows: { index: number; name: string; listName: string | null; calledOn: string | null }[];
  warnings: string[];
}

export interface EmailDraftDto {
  id: string;
  noticeCode: string;
  appointmentId: string | null;
  to: string[];
  cc: string[];
  subject: string;
  body: string;
  status: EmailStatus;
  sentAt: string | null;
}

export const updateEmailDraftRequestSchema = z.object({
  to: z.array(z.email()).min(1).max(50),
  cc: z.array(z.email()).max(100).default([]),
  subject: requiredText(300),
  body: requiredText(20_000),
});
export type UpdateEmailDraftRequest = z.input<typeof updateEmailDraftRequestSchema>;

export const createCommentRequestSchema = z
  .object({
    appointmentId: z.uuid().nullish(),
    callRecordId: z.uuid().nullish(),
    parentId: z.uuid().nullish(),
    body: requiredText(4000),
  })
  .refine((value) => Boolean(value.appointmentId) !== Boolean(value.callRecordId), {
    path: ['appointmentId'],
    message: 'exactly_one_target',
  });
export type CreateCommentRequest = z.input<typeof createCommentRequestSchema>;

export interface CommentDto {
  id: string;
  parentId: string | null;
  author: UserRef;
  body: string;
  createdAt: string;
  replies: CommentDto[];
}

export interface AppointmentSourceFileDto {
  file: FileDto;
  sourceType: SourceFileType;
  /** CSV row (header = 1); null for PDFs and one-row CSVs. */
  rowNumber: number | null;
}
