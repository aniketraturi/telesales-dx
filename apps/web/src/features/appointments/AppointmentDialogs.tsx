import {
  type AppointmentDetail,
  AppointmentSource,
  type ChangeReason,
  ChangeReason as Reason,
  followUpLabel,
  jstDate,
  jstTime,
} from '@telesales/shared';
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { paths } from '@/app/paths';
import { Alert } from '@/components/ui/Alert';
import { Button } from '@/components/ui/Button';
import { Checkbox } from '@/components/ui/Checkbox';
import { Dialog } from '@/components/ui/Dialog';
import { showDone, useConfirm } from '@/components/ui/feedback';
import { DraftNotice, ResetButton } from '@/components/ui/DraftBar';
import { FormField } from '@/components/ui/FormField';
import { Textarea } from '@/components/ui/Textarea';
import { TextInput } from '@/components/ui/TextInput';
import { type Slot, SlotPicker } from '@/features/schedule/SlotPicker';
import { slotProblemText } from '@/features/schedule/slotProblems';
import { useSlotLock } from '@/features/schedule/useSlotLock';
import { ApiError } from '@/lib/api/ApiError';
import { errorMessageOf } from '@/lib/api/errorMessage';
import { useDraft } from '@/lib/drafts';
import { formatRange, toInstant } from '@/lib/format';
import { ja } from '@/i18n/ja';
import {
  AppointmentFields,
  appointmentRequestFields,
  type AppointmentValues,
  appointmentValuesOf,
  missingAppointmentFields,
  stationRequestField,
} from './AppointmentFields';
import {
  useCancelAppointment,
  useFollowUp,
  useMeetingUrl,
  useReschedule,
  useRequestChange,
  useUpdateAppointment,
} from './api';

interface DialogProps {
  appointment: AppointmentDetail;
  onClose: () => void;
}

function ErrorWithProblems({ error }: { error: unknown }) {
  return (
    <Alert tone="error">
      {errorMessageOf(error)}
      {ApiError.isApiError(error) && Array.isArray(error.details) && (
        <ul className="mt-1 list-inside list-disc">
          {error.details.map((problem, index) => (
            <li key={index}>{slotProblemText(problem)}</li>
          ))}
        </ul>
      )}
    </Alert>
  );
}

/**
 * Moves the same appointment (time and/or rep) with the reason モ変 / 先変 (spec §7).
 * A 調整待ち appointment gets its new date here and comes back to the calendar (12/9).
 */
export function RescheduleDialog({
  appointment,
  onClose,
  changeRequestId,
  initialReason,
}: DialogProps & { changeRequestId?: string; initialReason?: ChangeReason | null }) {
  const reschedule = useReschedule(appointment.id);
  const lock = useSlotLock();
  const start = new Date(appointment.startsAt);
  const end = new Date(appointment.endsAt);
  const [slot, setSlot] = useState<Slot>({
    repId: appointment.salesRep.id,
    date: jstDate(start),
    start: jstTime(start),
    end: jstTime(end),
  });
  const onHold = appointment.status === 'ON_HOLD';
  const [reason, setReason] = useState<ChangeReason | ''>(
    initialReason ?? appointment.followUp?.reason ?? '',
  );

  const close = () => {
    void lock.release();
    onClose();
  };
  const submit = () =>
    reschedule.mutate(
      {
        expectedVersion: appointment.version,
        salesRepId: slot.repId,
        startsAt: toInstant(slot.date, slot.start),
        endsAt: toInstant(slot.date, slot.end),
        reason: reason as ChangeReason,
        changeRequestId: changeRequestId ?? null,
      },
      {
        onSuccess: () => {
          lock.forget();
          onClose();
          showDone(onHold ? '新しい日程を入れました' : '日時・担当を変更しました');
        },
      },
    );

  return (
    <Dialog
      open
      onClose={close}
      size="xl"
      title={onHold ? '新しい日程を入れる' : '日時・担当営業の変更'}
      footer={
        <>
          <Button variant="secondary" onClick={close}>
            キャンセル
          </Button>
          <Button
            loading={reschedule.isPending}
            disabled={lock.state.status !== 'held' || !reason}
            onClick={submit}
          >
            変更する
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <p className="text-sm text-ink-sub">
          {onHold ? '元の日程' : 'いま'}：{formatRange(appointment.startsAt, appointment.endsAt)}・
          {appointment.salesRep.name}
          。同じアポのまま日時を移します（新しいアポは作りません）。
          {onHold && '元の日程に戻すこともできます。'}
        </p>
        {reschedule.isError && <ErrorWithProblems error={reschedule.error} />}
        <SlotPicker
          slot={slot}
          onChange={setSlot}
          lock={lock.state}
          appointmentId={appointment.id}
          onLock={() =>
            void lock.acquire(
              slot.repId,
              toInstant(slot.date, slot.start),
              toInstant(slot.date, slot.end),
            )
          }
          onUnlock={() => void lock.release()}
          // Wide and tall (11/27): the whole working day is in view without scrolling the dialog.
          dayHeight="max(22rem, calc(100dvh - 27rem))"
        />
        {initialReason ? (
          // Chosen a step before in 「モ変・先変の対応」: not asked twice (12/9).
          <p className="text-sm">
            <span className="font-bold">理由：</span>
            {ja.changeReason[initialReason]}
          </p>
        ) : (
          <fieldset>
            <legend className="mb-1 text-sm font-bold">理由</legend>
            <div className="flex gap-6">
              {[Reason.OurSide, Reason.CustomerSide].map((value) => (
                <Checkbox
                  key={value}
                  type="radio"
                  name="reason"
                  label={ja.changeReason[value]}
                  checked={reason === value}
                  onChange={() => setReason(value)}
                />
              ))}
            </div>
          </fieldset>
        )}
        <p className="text-xs text-ink-sub">
          担当営業だけを入れ替えるときも、ここで担当を選び直します（モ変）。変更すると、予定表・前日確認・担当営業へのお知らせ（N6）に反映され、「
          {reason ? followUpLabel({ state: 'DONE', reason }) : 'モ変済み／先変済み'}
          」になります。
        </p>
      </div>
    </Dialog>
  );
}

/**
 * The one way to change an appointment's date or rep (12/9): 「モ変・先変の対応」 first, then — for
 * 「すぐ日程を変更する」 — the date change with the reason already chosen. The calendar, the
 * appointment page and the change requests all open this, so every change gets its state.
 * A 調整待ち appointment opens straight on the date change (「新しい日程を入れる」).
 */
export function ChangeFlow({
  appointment,
  onClose,
  changeRequestId,
}: DialogProps & { changeRequestId?: string }) {
  const [reason, setReason] = useState<ChangeReason | null>(null);
  if (appointment.status === 'ON_HOLD' || reason) {
    return (
      <RescheduleDialog
        appointment={appointment}
        changeRequestId={changeRequestId}
        initialReason={reason}
        onClose={onClose}
      />
    );
  }
  return <FollowUpDialog appointment={appointment} onClose={onClose} onRescheduleNow={setReason} />;
}

type FollowUpChoice = 'now' | 'PENDING' | 'ON_HOLD' | 'KEPT';

/**
 * 変更の対応 (12/9): モ変・先変 can be done on the spot or later. Later either keeps the date on
 * the calendar (予定) or gives it up (調整待ち: off the calendar so the rep does not go).
 * 「すぐ日程を変更する」 goes on to the date change, which makes it 済み.
 */
export function FollowUpDialog({
  appointment,
  onClose,
  onRescheduleNow,
}: DialogProps & { onRescheduleNow: (reason: ChangeReason) => void }) {
  const followUp = useFollowUp(appointment.id);
  const confirm = useConfirm();
  const pending = appointment.followUp?.state === 'PENDING';
  const [reason, setReason] = useState<ChangeReason | ''>(appointment.followUp?.reason ?? '');
  const [choice, setChoice] = useState<FollowUpChoice | ''>('');
  const [note, setNote] = useState(pending ? (appointment.followUp?.note ?? '') : '');
  const when = formatRange(appointment.startsAt, appointment.endsAt);

  const choices: { value: FollowUpChoice; label: string; description: string }[] = [
    {
      value: 'now',
      label: 'すぐ変更する',
      description:
        '新しい日時、または入れ替える担当営業が決まっている。このあと日時・担当を選びます（「済み」になります）。',
    },
    {
      value: 'PENDING',
      label: 'あとで変更する（元の日程は残す）',
      description:
        '元の日程はまだ生きている。カレンダーに「予定」の印が付きます。元の日程のままになることもあります。',
    },
    {
      value: 'ON_HOLD',
      label: 'あとで調整する（元の日程は取り消す）',
      description:
        '元の日程はなくなった。カレンダーから外して営業の枠を空け、「調整待ち」で残します。3・5・10日後にテレマ全員へお知らせが届きます。',
    },
    ...(pending
      ? [
          {
            value: 'KEPT' as const,
            label: '元の日程のままで確定する',
            description: '調整の結果、日程を変えずに済んだ。',
          },
        ]
      : []),
  ];

  const submit = async () => {
    if (!reason || !choice) return;
    if (choice === 'now') {
      onRescheduleNow(reason);
      return;
    }
    if (choice === 'ON_HOLD') {
      const ok = await confirm({
        title: '元の日程を取り消して調整待ちにしますか？',
        message: (
          <>
            <p>
              {when} の予定をカレンダーから外し、担当営業の枠を空けます。担当営業（
              {appointment.salesRep.name}さん）とテレマ全員にお知らせが届きます。
            </p>
            <p className="mt-2">
              アポの内容は残ります。日程が決まったら「新しい日程を入れる」から戻せます。
            </p>
          </>
        ),
        confirmLabel: '調整待ちにする',
        danger: true,
      });
      if (!ok) return;
    }
    followUp.mutate(
      { expectedVersion: appointment.version, state: choice, reason, note },
      {
        onSuccess: () => {
          onClose();
          showDone(`「${followUpLabel({ state: choice, reason })}」にしました`);
        },
      },
    );
  };

  return (
    <Dialog
      open
      onClose={onClose}
      title="モ変・先変の対応"
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            キャンセル
          </Button>
          <Button
            loading={followUp.isPending}
            disabled={!reason || !choice}
            variant={choice === 'ON_HOLD' ? 'danger' : 'primary'}
            onClick={() => void submit()}
          >
            {choice === 'now' ? '日時の変更へ進む' : '保存する'}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        {followUp.isError && <Alert tone="error">{errorMessageOf(followUp.error)}</Alert>}
        <p className="text-sm text-ink-sub">
          {appointment.company.name}・{when}・{appointment.salesRep.name}
          {appointment.followUp && `（いま：${followUpLabel(appointment.followUp)}）`}
        </p>
        <fieldset>
          <legend className="mb-1 text-sm font-bold">理由</legend>
          <div className="flex flex-wrap gap-x-6">
            {[Reason.OurSide, Reason.CustomerSide].map((value) => (
              <Checkbox
                key={value}
                type="radio"
                name="follow-up-reason"
                label={ja.changeReason[value]}
                checked={reason === value}
                onChange={() => setReason(value)}
              />
            ))}
          </div>
        </fieldset>
        <fieldset>
          <legend className="mb-1 text-sm font-bold">いつ対応しますか</legend>
          <div className="flex flex-col">
            {choices.map((option) => (
              <Checkbox
                key={option.value}
                type="radio"
                name="follow-up-choice"
                label={option.label}
                description={option.description}
                checked={choice === option.value}
                onChange={() => setChoice(option.value)}
              />
            ))}
          </div>
        </fieldset>
        {choice && choice !== 'now' && (
          <FormField
            label="メモ"
            hint="例：先方から来週以降で再調整の連絡をもらう。12/15に架電する。"
          >
            {(c) => (
              <Textarea {...c} rows={3} value={note} onChange={(e) => setNote(e.target.value)} />
            )}
          </FormField>
        )}
      </div>
    </Dialog>
  );
}

/** Manual, confirmed cancellation. The notice e-mail (N8) is checked and sent next. */
export function CancelDialog({ appointment, onClose }: DialogProps) {
  const cancel = useCancelAppointment(appointment.id);
  const navigate = useNavigate();
  const draft = useDraft(`appointment-cancel:${appointment.id}`, '');
  const note = draft.value;
  const setNote = draft.set;
  return (
    <Dialog
      open
      onClose={onClose}
      title="アポを取り消しますか？"
      footer={
        <>
          <ResetButton dirty={draft.dirty} onReset={draft.reset} className="mr-auto" />
          <Button variant="secondary" onClick={onClose}>
            やめる
          </Button>
          <Button
            variant="danger"
            loading={cancel.isPending}
            onClick={() =>
              cancel.mutate(
                { expectedVersion: appointment.version, note },
                {
                  onSuccess: () => {
                    draft.reset();
                    // A rep's own appointment needs no mail (11/17): just say it is done.
                    if (appointment.source === AppointmentSource.SalesBooked) {
                      onClose();
                      showDone('アポを取り消しました');
                    } else {
                      navigate(paths.appointmentMail(appointment.id, 'cancellation'));
                    }
                  },
                },
              )
            }
          >
            取り消す
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <DraftNotice restoredAt={draft.restoredAt} onReset={draft.reset} />
        {cancel.isError && <Alert tone="error">{errorMessageOf(cancel.error)}</Alert>}
        <p className="text-sm">
          {appointment.company.name}（{formatRange(appointment.startsAt, appointment.endsAt)}
          ）を取り消します。枠は空きに戻ります。
          このあと、取り消しのお知らせメール（N8）の確認画面を開きます。
        </p>
        <FormField label="理由・メモ">
          {(c) => (
            <Textarea {...c} rows={3} value={note} onChange={(e) => setNote(e.target.value)} />
          )}
        </FormField>
      </div>
    </Dialog>
  );
}

/** Sales ask telemarketing to change the appointment (N7 to all telemarketers). */
export function ChangeRequestDialog({ appointment, onClose }: DialogProps) {
  const request = useRequestChange(appointment.id);
  const confirm = useConfirm();
  const draft = useDraft(`change-request:${appointment.id}`, '');
  const message = draft.value;
  const setMessage = draft.set;
  return (
    <Dialog
      open
      onClose={onClose}
      title="変更依頼を出す"
      footer={
        <>
          <ResetButton dirty={draft.dirty} onReset={draft.reset} className="mr-auto" />
          <Button variant="secondary" onClick={onClose}>
            キャンセル
          </Button>
          <Button
            loading={request.isPending}
            disabled={!message.trim()}
            onClick={async () => {
              // Asked once more before it goes out (11/17), and told afterwards.
              const ok = await confirm({
                title: '変更依頼を送りますか？',
                message: (
                  <>
                    <p>テレマ全員に届き、対応する人が日時を変えます。</p>
                    <p className="mt-2 border-l-2 border-line-strong pl-3 whitespace-pre-wrap text-ink-sub">
                      {message.trim()}
                    </p>
                  </>
                ),
                confirmLabel: '依頼を送る',
              });
              if (!ok) return;
              request.mutate(message.trim(), {
                onSuccess: () => {
                  draft.reset();
                  onClose();
                  showDone('変更を依頼しました');
                },
              });
            }}
          >
            依頼する
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <DraftNotice restoredAt={draft.restoredAt} onReset={draft.reset} />
        {request.isError && <Alert tone="error">{errorMessageOf(request.error)}</Alert>}
        <p className="text-sm text-ink-sub">
          テレマが取ったアポは営業からは変えられません。依頼はテレマ全員に届き、対応する人が日時を変えます。
        </p>
        <FormField
          label="依頼の内容"
          required
          hint="例：先方都合で、10/20（火）の午後に変更をお願いします。"
        >
          {(c) => (
            <Textarea
              {...c}
              rows={4}
              value={message}
              onChange={(e) => setMessage(e.target.value)}
            />
          )}
        </FormField>
      </div>
    </Dialog>
  );
}

export function EditDetailsDialog({
  appointment,
  onClose,
  onSaved = onClose,
  saveLabel = '保存する',
}: DialogProps & { onSaved?: () => void; saveLabel?: string }) {
  const update = useUpdateAppointment(appointment.id);
  const telema = appointment.source !== AppointmentSource.SalesBooked;
  const draft = useDraft<AppointmentValues>(`appointment-edit:${appointment.id}`, () =>
    appointmentValuesOf(appointment),
  );
  const values = draft.value;
  const setValues = draft.set;
  const missing = missingAppointmentFields(values, telema);
  const submit = () =>
    update.mutate(
      {
        expectedVersion: appointment.version,
        format: values.format || appointment.format,
        ...appointmentRequestFields(values),
        ...stationRequestField(values, appointment.company.nearestStation),
        ...(telema && values.bookedById ? { bookedById: values.bookedById } : {}),
      },
      {
        onSuccess: () => {
          draft.reset();
          onSaved();
          showDone('アポの内容を保存しました');
        },
      },
    );
  return (
    <Dialog
      open
      onClose={onClose}
      size="lg"
      title="アポの内容を編集"
      footer={
        <>
          <ResetButton dirty={draft.dirty} onReset={draft.reset} className="mr-auto" />
          <Button variant="secondary" onClick={onClose}>
            キャンセル
          </Button>
          <Button loading={update.isPending} disabled={missing.length > 0} onClick={submit}>
            {saveLabel}
          </Button>
        </>
      }
    >
      <DraftNotice restoredAt={draft.restoredAt} onReset={draft.reset} className="mb-4" />
      {missing.length > 0 && (
        <Alert tone="warning" className="mb-4">
          {`入力してください：${missing.join('、')}`}
        </Alert>
      )}
      {update.isError && (
        <Alert tone="error" className="mb-4">
          {errorMessageOf(update.error)}
        </Alert>
      )}
      <AppointmentFields values={values} onChange={setValues} telema={telema} />
      <p className="mt-4 text-xs text-ink-sub">
        メール（N1）を送ったあとに内容を直した場合は、メール画面から【再送】できます。
      </p>
    </Dialog>
  );
}

export function MeetingUrlForm({ appointment }: { appointment: AppointmentDetail }) {
  const save = useMeetingUrl(appointment.id);
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(appointment.meetingUrl ?? '');
  if (!editing) {
    return (
      <div className="flex flex-col gap-2">
        {appointment.meetingUrl ? (
          <a
            href={appointment.meetingUrl}
            target="_blank"
            rel="noreferrer noopener"
            className="text-sm break-all text-link hover:underline"
          >
            {appointment.meetingUrl}
          </a>
        ) : (
          <p className="text-sm text-ink-sub">
            {appointment.format === 'ONLINE'
              ? '会議URLはまだ登録されていません。'
              : '訪問のため不要です（オンラインに変えたときは登録してください）。'}
          </p>
        )}
        {appointment.abilities.editMeetingUrl && (
          <div>
            <Button variant="secondary" onClick={() => setEditing(true)}>
              {appointment.meetingUrl ? 'URLを変更' : 'URLを登録'}
            </Button>
          </div>
        )}
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-2">
      {save.isError && <Alert tone="error">URLは https:// から入力してください。</Alert>}
      <TextInput
        type="url"
        value={value}
        onChange={(e) => setValue(e.target.value)}
        placeholder="https://teams.microsoft.com/…"
        aria-label="会議URL"
      />
      <div className="flex gap-2">
        <Button variant="secondary" onClick={() => setEditing(false)}>
          キャンセル
        </Button>
        <Button
          loading={save.isPending}
          onClick={() => save.mutate(value.trim() || null, { onSuccess: () => setEditing(false) })}
        >
          保存する
        </Button>
      </div>
    </div>
  );
}
