import {
  AppointmentStatus,
  ChangeRequestStatus,
  DayBeforeResult,
  type FollowUpDto,
  followUpLabel,
  FollowUpState,
  MeetingFormat,
} from '@telesales/shared';
import { Building2, MoreHorizontal, Phone, Video } from 'lucide-react';
import { MetaLabel, StatusLabel, type StatusTone } from '@/components/ui/StatusLabel';
import { ja } from '@/i18n/ja';

/*
 * Appointment states. The main state is a dot and dark text; follow-up states
 * (sales check, day-before check, change request) are smaller and grey, so only the
 * dots carry colour and a row never turns into a strip of coloured boxes.
 */

const STATUS_TONE: Record<AppointmentStatus, StatusTone> = {
  [AppointmentStatus.Scheduled]: 'info',
  [AppointmentStatus.Completed]: 'success',
  [AppointmentStatus.Cancelled]: 'neutral',
  [AppointmentStatus.OnHold]: 'warning',
};

export function AppointmentStatusBadge({ status }: { status: AppointmentStatus }) {
  return <StatusLabel tone={STATUS_TONE[status]}>{ja.appointmentStatus[status]}</StatusLabel>;
}

export const FORMAT_ICON: Record<MeetingFormat, typeof Video> = {
  [MeetingFormat.Visit]: Building2,
  [MeetingFormat.Online]: Video,
  [MeetingFormat.Phone]: Phone,
  [MeetingFormat.Other]: MoreHorizontal,
};

/** The format, with its detail (「オンライン（Zoom）」) when given. */
export function FormatBadge({ format, label }: { format: MeetingFormat; label?: string }) {
  return <MetaLabel icon={FORMAT_ICON[format]}>{label ?? ja.format[format]}</MetaLabel>;
}

const DAY_BEFORE_TONE: Record<DayBeforeResult, StatusTone> = {
  [DayBeforeResult.Confirmed]: 'success',
  [DayBeforeResult.NotReached]: 'warning',
  [DayBeforeResult.Changed]: 'info',
};

export function DayBeforeBadge({ result }: { result: DayBeforeResult | null }) {
  if (!result) {
    return (
      <StatusLabel tone="warning" secondary>
        前日確認 未入力
      </StatusLabel>
    );
  }
  return (
    <StatusLabel tone={DAY_BEFORE_TONE[result]} secondary>
      前日確認：{ja.dayBefore[result]}
    </StatusLabel>
  );
}

const REQUEST_TONE: Record<ChangeRequestStatus, StatusTone> = {
  [ChangeRequestStatus.Requested]: 'danger',
  [ChangeRequestStatus.InProgress]: 'warning',
  [ChangeRequestStatus.Done]: 'success',
  [ChangeRequestStatus.Withdrawn]: 'neutral',
};

export function ChangeRequestBadge({ status }: { status: ChangeRequestStatus }) {
  return (
    <StatusLabel tone={REQUEST_TONE[status]} secondary>
      変更依頼：{ja.changeRequestStatus[status]}
    </StatusLabel>
  );
}

const FOLLOW_UP_TONE: Record<FollowUpState, StatusTone> = {
  [FollowUpState.Pending]: 'warning',
  [FollowUpState.OnHold]: 'danger',
  [FollowUpState.Done]: 'success',
  [FollowUpState.Kept]: 'success',
};

/** 変更の対応 (12/9): 「モ変予定」「先変調整待ち」「モ変済み」… */
export function FollowUpBadge({ followUp }: { followUp: Pick<FollowUpDto, 'state' | 'reason'> }) {
  return (
    <StatusLabel tone={FOLLOW_UP_TONE[followUp.state]} secondary>
      {followUpLabel(followUp)}
    </StatusLabel>
  );
}

export function ConfirmedBadge({ confirmedAt }: { confirmedAt: string | null }) {
  return confirmedAt ? (
    <StatusLabel tone="success" secondary>
      営業確認済み
    </StatusLabel>
  ) : (
    <StatusLabel tone="warning" secondary>
      営業 未確認
    </StatusLabel>
  );
}
