import { OptionCategory, Permission } from '@telesales/shared';
import { CalendarSync, Pencil, Video } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { paths } from '@/app/paths';
import { Alert } from '@/components/ui/Alert';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { DescriptionList } from '@/components/ui/DescriptionList';
import { Dialog } from '@/components/ui/Dialog';
import { useCurrentUser } from '@/features/auth/hooks/useSession';
import { useAppointment } from '@/features/appointments/api';
import { FollowUpBadge } from '@/features/appointments/AppointmentBadges';
import { ChangeFlow, EditDetailsDialog } from '@/features/appointments/AppointmentDialogs';
import { useOptionList } from '@/features/reference/useReference';
import { errorMessageOf } from '@/lib/api/errorMessage';
import { formatRange } from '@/lib/format';
import { ja } from '@/i18n/ja';
import { useConfirmCandidate, useDeletePlan, useDeleteTimeOff } from './api';
import { type CalendarEvent, EVENT_STYLE } from './events';
import { appointmentFacts } from './calendar/appointmentFacts';
import { useTelemaHours } from './telemaHours';
import { AddressWithMaps } from '@/components/maps/MapLinks';

interface EventDetailDialogProps {
  event: CalendarEvent | null;
  onClose: () => void;
  onEdit: (event: CalendarEvent) => void;
}

export function EventDetailDialog({ event, onClose, onEdit }: EventDetailDialogProps) {
  const { permissions } = useCurrentUser();
  const types = useOptionList(OptionCategory.PlanType);
  const deletePlan = useDeletePlan();
  const deleteTimeOff = useDeleteTimeOff();
  const confirm = useConfirmCandidate();
  const [confirmDelete, setConfirmDelete] = useState(false);
  // Telemarketing edits its appointments right here, without opening the アポ page (11/27).
  const telema = useTelemaHours();
  const appointmentId = telema ? (event?.plan?.appointment?.id ?? '') : '';
  const appointment = useAppointment(appointmentId);
  const [appointmentDialog, setAppointmentDialog] = useState<'change' | 'edit' | null>(null);
  if (!event) return null;
  const abilities = appointment.data?.abilities;
  if (appointmentDialog && appointment.data) {
    const done = () => {
      setAppointmentDialog(null);
      onClose();
    };
    return appointmentDialog === 'change' ? (
      <ChangeFlow appointment={appointment.data} onClose={done} />
    ) : (
      <EditDetailsDialog appointment={appointment.data} onClose={done} />
    );
  }

  const plan = event.plan;
  const error = deletePlan.error ?? deleteTimeOff.error ?? confirm.error;
  const canEditTimeOff = [
    Permission.WriteSalesPlans,
    Permission.WriteShifts,
    Permission.Administer,
  ].some((p) => permissions.includes(p));
  const close = () => {
    setConfirmDelete(false);
    onClose();
  };

  return (
    <Dialog
      open
      onClose={close}
      title={EVENT_STYLE[event.kind].label}
      footer={
        <>
          {/* 参加 (11/17, as in Teams): open the online meeting straight from the calendar. */}
          {plan?.appointment?.meetingUrl && (
            <a
              href={plan.appointment.meetingUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex h-10 items-center gap-2 bg-success px-4 text-sm font-bold text-white hover:brightness-110"
            >
              <Video aria-hidden="true" className="size-4" />
              参加
            </a>
          )}
          {/* 12/9: one way to change date or rep, the same as on the appointment page. */}
          {abilities?.followUp && (
            <Button
              variant="secondary"
              icon={<CalendarSync className="size-4" aria-hidden="true" />}
              onClick={() => setAppointmentDialog('change')}
            >
              モ変・先変の対応
            </Button>
          )}
          {abilities?.editDetails && (
            <Button
              variant="secondary"
              icon={<Pencil className="size-4" aria-hidden="true" />}
              onClick={() => setAppointmentDialog('edit')}
            >
              内容を編集
            </Button>
          )}
          {plan?.appointment && (
            <Link
              to={paths.appointment(plan.appointment.id)}
              className="inline-flex h-10 items-center rounded-(--radius-control) bg-main px-4 text-sm font-bold text-white hover:bg-main-hover"
            >
              アポのページを開く
            </Link>
          )}
          {plan?.canConfirm && (
            <Button
              variant="secondary"
              loading={confirm.isPending}
              onClick={() => confirm.mutate(plan.id, { onSuccess: close })}
            >
              {plan.appointment ? '仮予定を確定する' : 'この候補日で確定'}
            </Button>
          )}
          {plan?.canEdit && (
            <>
              <Button variant="secondary" onClick={() => onEdit(event)}>
                変更
              </Button>
              {confirmDelete ? (
                <>
                  {plan.seriesId && (
                    <Button
                      variant="danger"
                      loading={deletePlan.isPending}
                      onClick={() =>
                        deletePlan.mutate({ id: plan.id, series: true }, { onSuccess: close })
                      }
                    >
                      これ以降の繰り返しも削除
                    </Button>
                  )}
                  <Button
                    variant="danger"
                    loading={deletePlan.isPending}
                    onClick={() =>
                      deletePlan.mutate({ id: plan.id, series: false }, { onSuccess: close })
                    }
                  >
                    この予定を削除
                  </Button>
                </>
              ) : (
                <Button variant="text" onClick={() => setConfirmDelete(true)}>
                  削除
                </Button>
              )}
            </>
          )}
          {event.timeOff && canEditTimeOff && (
            <Button
              variant="danger"
              loading={deleteTimeOff.isPending}
              onClick={() =>
                event.timeOff && deleteTimeOff.mutate(event.timeOff.id, { onSuccess: close })
              }
            >
              この休みを削除
            </Button>
          )}
        </>
      }
    >
      <div className="flex flex-col gap-4">
        {error && <Alert tone="error">{errorMessageOf(error)}</Alert>}
        {plan && (
          <DescriptionList
            items={[
              ...(plan.companyName
                ? [
                    {
                      label: plan.type === 'ONLINE' ? '相手の会社' : '訪問先の会社',
                      value: plan.companyName,
                      wide: true,
                    },
                  ]
                : []),
              ...(plan.title !== plan.companyName
                ? [
                    {
                      label: '件名',
                      // 変更の対応 next to the name (12/9), as on the calendar.
                      value: plan.appointment?.followUp ? (
                        <span className="inline-flex flex-wrap items-center gap-2">
                          {plan.title}
                          <FollowUpBadge followUp={plan.appointment.followUp} />
                        </span>
                      ) : (
                        plan.title
                      ),
                      wide: true,
                    },
                  ]
                : []),
              // 住所・最寄駅・部署・訪問先担当者 (11/27).
              ...(plan.appointment
                ? appointmentFacts(plan.appointment).map((fact) => ({
                    label: fact.label,
                    value:
                      fact.key === 'address' && plan.appointment ? (
                        <AddressWithMaps
                          address={fact.value}
                          station={plan.appointment.nearestStation}
                        />
                      ) : (
                        fact.value
                      ),
                    wide: fact.key === 'address',
                  }))
                : []),
              {
                label: '日時',
                value: plan.allDay
                  ? `${formatRange(plan.startsAt, plan.endsAt)}（終日）`
                  : formatRange(plan.startsAt, plan.endsAt),
                wide: true,
              },
              { label: '持ち主', value: plan.owner.name },
              { label: '種別', value: types.labelOf(plan.type) },
              {
                label: '状態',
                value: (
                  <Badge tone={plan.status === 'TENTATIVE' ? 'outline' : 'info'}>
                    {ja.planStatus[plan.status]}
                  </Badge>
                ),
              },
              { label: '同席者', value: plan.attendees.map((a) => a.name).join('、') },
              { label: '登録した人', value: plan.createdBy.name },
              ...(plan.holidayWork ? [{ label: '休日出勤', value: 'あり' }] : []),
              { label: 'メモ', value: plan.note, wide: true },
            ]}
          />
        )}
        {plan?.appointment?.isTelema && (
          <p className="text-xs text-ink-sub">
            テレマが取ったアポは、営業からは変更できません（アポのページから変更依頼を出せます）。
          </p>
        )}
        {event.timeOff && (
          <DescriptionList
            items={[
              { label: '誰', value: event.timeOff.user.name },
              { label: '種類', value: ja.timeOff[event.timeOff.kind] },
              {
                label: '日時',
                value: formatRange(event.timeOff.startsAt, event.timeOff.endsAt),
                wide: true,
              },
              { label: '入力した人', value: event.timeOff.enteredBy.name },
              { label: 'メモ', value: event.timeOff.note, wide: true },
            ]}
          />
        )}
        {event.lock && (
          <p className="text-sm">
            {event.lock.lockedBy.name}さんが {formatRange(event.lock.startsAt, event.lock.endsAt)}{' '}
            を編集中です。保存かキャンセルで解除されます。
          </p>
        )}
      </div>
    </Dialog>
  );
}
