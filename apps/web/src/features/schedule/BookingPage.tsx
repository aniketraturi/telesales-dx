import {
  type AppointmentDetail,
  type AppointmentFilePrefill,
  type CallRecordDto,
  type CompanyDetail,
  AppointmentSource,
  type CreateAppointmentRequest,
  jstDate,
  jstTime,
  MeetingFormat,
  meetingFormatLabel,
  OptionCategory,
  Permission,
} from '@telesales/shared';
import {
  Check,
  ChevronRight,
  FileSpreadsheet,
  FileText,
  Lock,
  LockOpen,
  PencilLine,
} from 'lucide-react';
import type { ReactNode, SetStateAction } from 'react';
import { useEffect, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { paths } from '@/app/paths';
import { Alert } from '@/components/ui/Alert';
import { Switch } from '@/components/ui/Switch';
import { BackLink } from '@/components/ui/BackLink';
import { Button, LinkButton } from '@/components/ui/Button';
import { cn } from '@/components/ui/cn';
import { DescriptionList } from '@/components/ui/DescriptionList';
import { DraftNotice, ResetButton } from '@/components/ui/DraftBar';
import { Dialog } from '@/components/ui/Dialog';
import { FileDrop } from '@/components/ui/FileDrop';
import { PageHeader } from '@/components/ui/PageHeader';
import { DAY_UNDER_PAGE_TOP, STICK_UNDER_PAGE_TOP } from './bookingLayout';
import { Spinner } from '@/components/ui/Spinner';
import { Select } from '@/components/ui/Select';
import { FormField } from '@/components/ui/FormField';
import { TextInput } from '@/components/ui/TextInput';
import { useAppointment, useCreateAppointment, usePrefill } from '@/features/appointments/api';
import {
  AppointmentFields,
  appointmentRequestFields,
  type AppointmentValues,
  appointmentValuesOf,
  CompanyFields,
  type CompanyValues,
  emptyAppointment,
  emptyCompany,
  missingAppointmentFields,
  stationRequestField,
} from '@/features/appointments/AppointmentFields';
import { usePermission } from '@/features/auth/hooks/usePermission';
import { useCurrentUser } from '@/features/auth/hooks/useSession';
import { FindRepDialog } from '@/features/calls/FindRepDialog';
import { useCallRecords, useCompany } from '@/features/calls/api';
import { useOptionList, usePeople } from '@/features/reference/useReference';
import { ApiError } from '@/lib/api/ApiError';
import { errorMessageOf } from '@/lib/api/errorMessage';
import { useDraft } from '@/lib/drafts';
import { celebrate } from '@/components/fun/celebrate';
import { showDone } from '@/components/ui/feedback';
import { AttendeePicker } from './AttendeePicker';
import { type Candidate, CandidateEditor } from './CandidateEditor';
import { defaultEndTime, formatDate, formatShortDate, todayJst, toInstant } from '@/lib/format';
import { ja } from '@/i18n/ja';
import {
  lockProblemText,
  type Slot,
  SlotDay,
  SlotInputs,
  SlotPicker,
  SlotProblems,
  useSlotData,
} from './SlotPicker';
import { slotProblemText } from './slotProblems';
import { useSlotLock } from './useSlotLock';

type Source = (typeof AppointmentSource)[keyof typeof AppointmentSource];

/** Empty inputs are sent as null. */
function emptyToNull<T extends object>(values: T): { [K in keyof T]: T[K] | null } {
  return Object.fromEntries(
    Object.entries(values).map(([key, value]) => [key, value === '' ? null : value]),
  ) as {
    [K in keyof T]: T[K] | null;
  };
}

/**
 * Booking (spec §6): find the rep → check free/busy → hold the slot → fill in the details
 * (auto from ①, from the CSV/PDF, or by hand) → confirmation → register → N1 preview.
 *
 * The rep and the time always come from the held slot. For an existing list the rep is
 * decided from the sales area table and the slot is held while the call is still going;
 * the telemarketing system's CSV only exists after the result has been entered there and
 * has no rep column, so the files are read last and only fill in the details.
 */
export function BookingPage() {
  const [params] = useSearchParams();
  const rebookOf = params.get('rebookOf');
  const original = useAppointment(rebookOf ?? '');
  const companyId = params.get('companyId') ?? original.data?.company.id ?? null;
  const company = useCompany(companyId ?? '');
  const records = useCallRecords(companyId ?? '');
  if (original.isLoading || company.isLoading || records.isLoading) {
    return (
      <div className="flex justify-center py-16 text-ink-sub">
        <Spinner className="size-6" label={ja.common.loading} />
      </div>
    );
  }
  return (
    <BookingForm
      key={`${rebookOf ?? ''}:${companyId ?? ''}`}
      original={original.data ?? null}
      company={company.data ?? null}
      records={records.data ?? []}
    />
  );
}

interface BookingFormProps {
  /** Re-booking after cancellation: start from the original appointment. */
  original: AppointmentDetail | null;
  /** New list (①): fill in from the company and the call record. */
  company: CompanyDetail | null;
  records: CallRecordDto[];
}

function initialValues(
  params: URLSearchParams,
  props: BookingFormProps,
  source: Source,
): AppointmentValues {
  const { original, company, records } = props;
  if (original) {
    return { ...appointmentValuesOf(original), bookedById: '' };
  }
  const latest = records.find((record) => record.id === params.get('callRecordId')) ?? records[0];
  return {
    ...emptyAppointment,
    format: params.get('format') === 'ONLINE' ? MeetingFormat.Online : '',
    customerType: company?.customerType ?? '',
    listName: company?.listName ?? '',
    contactName: latest?.contactName ?? '',
    contactDepartment: company?.department ?? '',
    // The number just called (11/18): filled in, and can be changed for a direct line.
    contactPhone: company?.phone ?? '',
    // 訪問先住所 (11/27): the company's address, ready when 訪問 is chosen; can be changed.
    visitAddress: company?.address ?? '',
    // 最寄駅 (12/8): the company's own; changed here, it changes the company too.
    nearestStation: company?.nearestStation ?? '',
    handoverNotes: [latest?.resultDetail, latest?.notes].filter(Boolean).join('\n'),
    isNewAppointment: source === AppointmentSource.CallStatus,
  };
}

function BookingForm(props: BookingFormProps) {
  const { original, company } = props;
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const user = useCurrentUser();
  const canTelema = usePermission(Permission.ManageTelemaAppointments);
  const isAdmin = usePermission(Permission.Administer);
  const rebookOf = original?.id ?? null;
  const [source, setSource] = useState<Source>(
    () =>
      original?.source ??
      (params.get('source') as Source | null) ??
      // Existing list: the telemarketing system's CSV is the usual way in (flow v4).
      (canTelema ? AppointmentSource.File : AppointmentSource.SalesBooked),
  );
  const companyId = company?.id ?? null;
  const customerTypes = useOptionList(OptionCategory.CustomerType);
  const people = usePeople();
  const lock = useSlotLock();
  const create = useCreateAppointment();
  const prefill = usePrefill();
  // Existing list without a rep yet: start by finding the rep from the area table (flow v4 §1).
  const [findRep, setFindRep] = useState(
    () =>
      canTelema &&
      !original &&
      !company &&
      !params.get('repId') &&
      params.get('source') === AppointmentSource.File,
  );
  const [confirming, setConfirming] = useState(false);
  const [files, setFiles] = useState<File[]>([]);
  const [prefilled, setPrefilled] = useState<AppointmentFilePrefill | null>(null);
  const salesBooked = source === AppointmentSource.SalesBooked;

  // Everything typed is kept through a refresh or a closed window until it is registered (11/2).
  // The slot comes back too, but has to be held again (holds end with the page).
  const draft = useDraft<{
    slot: Slot;
    company: CompanyValues;
    values: AppointmentValues;
    /** A rep's own appointment: 仮予定 and 同席者 (11/13), and a 仮予定's 候補日 (11/16). */
    extras?: { tentative: boolean; attendeeIds: string[]; candidates?: Candidate[] };
  }>(`booking:${original?.id ?? company?.id ?? 'new'}:${params.get('source') ?? ''}`, () => {
    const start = params.get('start') ?? '10:00';
    return {
      slot: {
        repId: original?.salesRep.id ?? params.get('repId') ?? (salesBooked ? user.id : ''),
        date: params.get('date') ?? todayJst(),
        start,
        end: params.get('end') ?? defaultEndTime(start),
      },
      company: emptyCompany,
      values: initialValues(params, props, source),
      extras: { tentative: false, attendeeIds: [], candidates: [] },
    };
  });
  const part =
    <K extends 'slot' | 'company' | 'values' | 'extras'>(key: K) =>
    (next: SetStateAction<(typeof draft.value)[K]>) =>
      draft.set((current) => ({
        ...current,
        [key]:
          typeof next === 'function'
            ? (next as (previous: (typeof draft.value)[K]) => (typeof draft.value)[K])(current[key])
            : next,
      }));
  const slot = draft.value.slot;
  const setSlot = part('slot');
  // From MoraBot's 「枠を押さえて登録画面へ」: hold the proposed slot as soon as the page opens.
  const autoHeld = useRef(false);
  useEffect(() => {
    if (autoHeld.current || params.get('hold') !== '1' || !slot.repId) return;
    autoHeld.current = true;
    void lock.acquire(slot.repId, toInstant(slot.date, slot.start), toInstant(slot.date, slot.end));
  }, [params, slot, lock]);
  const companyValues = draft.value.company;
  const setCompanyValues = part('company');
  const values = draft.value.values;
  const setValues = part('values');
  const extras = draft.value.extras ?? { tentative: false, attendeeIds: [] };
  // A draft saved before 候補日 existed has none.
  const candidates = extras.tentative ? (extras.candidates ?? []) : [];
  const candidatesValid = candidates.every((c) => c.date && c.end > c.start);
  const setExtras = (patch: Partial<typeof extras>) =>
    draft.set((current) => ({
      ...current,
      extras: { ...(current.extras ?? { tentative: false, attendeeIds: [] }), ...patch },
    }));

  const readFiles = (selected: File[], rowIndex?: number) => {
    const list = selected.slice(0, 2);
    setFiles(list);
    prefill.mutate(
      { files: list, rowIndex },
      {
        onSuccess: (data) => {
          setPrefilled(data);
          const c = data.company;
          setCompanyValues({
            name: c.name ?? '',
            office: c.office ?? '',
            department: c.department ?? '',
            phone: c.phone ?? '',
            url: '',
            address: c.address ?? '',
            nearestStation: c.nearestStation ?? '',
            industry: c.industry ?? '',
            clientNo: c.clientNo ?? '',
            listingStatus: c.listingStatus ?? '',
          });
          setValues((current) => ({
            ...current,
            format: current.format || data.suggestedFormat || '',
            contactName: data.contactName ?? current.contactName,
            contactPhone: data.contactPhone ?? current.contactPhone,
            handoverNotes: data.handoverNotes ?? current.handoverNotes,
            listName: data.listName ?? current.listName,
            bookedById: data.bookedBy?.id ?? current.bookedById,
            bookedOn: data.bookedOn ?? current.bookedOn,
          }));
        },
      },
    );
  };

  const fileWarnings: string[] = [...(prefilled?.warnings ?? [])];
  if (prefilled?.startsAt) {
    const fileStart = new Date(prefilled.startsAt);
    if (jstDate(fileStart) !== slot.date || jstTime(fileStart) !== slot.start) {
      fileWarnings.push(
        `ファイルの訪問日時（${formatDate(jstDate(fileStart))} ${jstTime(fileStart)}）と、選んだ枠が違います。`,
      );
    }
  }
  if (prefilled?.salesRep && prefilled.salesRep.id !== slot.repId) {
    fileWarnings.push(
      `ファイルの営業担当（${prefilled.salesRep.name}）と、選んだ担当営業が違います。`,
    );
  }

  const needsCompany = !companyId;
  const held = lock.state.status === 'held';
  const missing = missingAppointmentFields(values, !salesBooked);
  const ready = held && missing.length === 0 && (!needsCompany || companyValues.name.trim() !== '');

  const request = (): CreateAppointmentRequest => ({
    source,
    companyId,
    company: needsCompany
      ? { ...emptyToNull(companyValues), name: companyValues.name.trim() }
      : null,
    sourceCallRecordId:
      source === AppointmentSource.CallStatus ? (params.get('callRecordId') ?? null) : null,
    sourceFileIds: source === AppointmentSource.File ? (prefilled?.fileIds ?? []) : [],
    sourceRowKey: source === AppointmentSource.File ? (prefilled?.sourceRowKey ?? null) : null,
    salesRepId: slot.repId,
    startsAt: toInstant(slot.date, slot.start),
    endsAt: toInstant(slot.date, slot.end),
    format: values.format as MeetingFormat,
    bookedById: values.bookedById || null,
    bookedOn: values.bookedOn || null,
    originalAppointmentId: rebookOf,
    // 仮予定・同席者 are asked on a rep's own appointment only (11/13).
    tentative: salesBooked && !rebookOf ? extras.tentative : false,
    attendeeIds: salesBooked && !rebookOf ? extras.attendeeIds : [],
    candidates:
      salesBooked && !rebookOf
        ? candidates.map((c) => ({
            startsAt: toInstant(c.date, c.start),
            endsAt: toInstant(c.date, c.end),
          }))
        : [],
    ...appointmentRequestFields(values),
    // A company typed in here brings its 最寄駅 in `company`.
    ...(company ? stationRequestField(values, company.nearestStation) : {}),
  });

  const submit = () =>
    create.mutate(request(), {
      onSuccess: (appointment) => {
        // A little celebration from the button (11/16).
        celebrate();
        lock.forget();
        draft.reset();
        if (salesBooked) {
          // A rep's own appointment: no mail to anyone (11/17), straight to the appointment.
          showDone('アポを登録しました');
          navigate(paths.appointment(appointment.id), { replace: true });
        } else {
          navigate(paths.appointmentMail(appointment.id, 'booking'), { replace: true });
        }
      },
      onError: () => setConfirming(false),
    });

  const createError = create.error;
  const duplicateOf =
    ApiError.isApiError(createError) && createError.code === 'DUPLICATE_FILE'
      ? (createError.details as { appointmentId?: string } | undefined)?.appointmentId
      : undefined;
  const rep = people.data?.find((person) => person.id === slot.repId);

  // A rep's own appointment (feedback 11/11): only what is needed, beside their day, no scrolling.
  const quick = salesBooked && !rebookOf;
  // The day beside the form (11/19): the slot's, or a candidate's while it is being set; with the
  // 同席者 as columns, so everyone's free time is seen together.
  const [focus, setFocus] = useState<{ date: string; index: number } | null>(null);
  const [focusFor, setFocusFor] = useState(slot.date);
  if (focusFor !== slot.date) {
    setFocusFor(slot.date);
    setFocus(null);
  }
  const shownDate = focus?.date ?? slot.date;
  const slotData = useSlotData(
    slot,
    undefined,
    salesBooked,
    salesBooked ? { attendeeIds: extras.attendeeIds, date: focus?.date } : {},
  );
  const companyName = company?.name ?? companyValues.name;
  const quickReady =
    Boolean(slot.repId) &&
    missing.length === 0 &&
    (!needsCompany || companyValues.name.trim() !== '') &&
    candidatesValid &&
    (held || slotData.result?.ok === true);
  const toConfirm = async () => {
    if (!held) {
      const ok = await lock.acquire(
        slot.repId,
        toInstant(slot.date, slot.start),
        toInstant(slot.date, slot.end),
      );
      if (!ok) return;
    }
    setConfirming(true);
  };

  const errorAlert = createError && (
    <Alert
      tone="error"
      action={
        duplicateOf && (
          <LinkButton size="sm" to={paths.appointment(duplicateOf)}>
            登録済みのアポを開く
          </LinkButton>
        )
      }
    >
      {errorMessageOf(createError)}
      {ApiError.isApiError(createError) && Array.isArray(createError.details) && (
        <ul className="mt-1 list-inside list-disc">
          {createError.details.map((problem, index) => (
            <li key={index}>{slotProblemText(problem)}</li>
          ))}
        </ul>
      )}
    </Alert>
  );

  const confirmDialog = (
    <Dialog
      open={confirming}
      onClose={() => setConfirming(false)}
      title={salesBooked ? 'アポ登録をしますか？' : 'この内容で登録しますか？'}
      size="lg"
      footer={
        <>
          <Button variant="secondary" onClick={() => setConfirming(false)}>
            戻って直す
          </Button>
          <Button loading={create.isPending} onClick={submit}>
            登録する
          </Button>
        </>
      }
    >
      <DescriptionList
        items={[
          {
            label: '会社名',
            value: company?.name ?? original?.company.name ?? companyValues.name,
            wide: true,
          },
          { label: '訪問日時', value: `${formatDate(slot.date)} ${slot.start}〜${slot.end}` },
          { label: '担当営業', value: rep?.name },
          {
            label: '訪問形態',
            value: values.format ? meetingFormatLabel({ ...values, format: values.format }) : '',
          },
          { label: '取引区分', value: customerTypes.labelOf(values.customerType) },
          { label: '先方担当者', value: values.contactName },
          ...(values.meetingPersonName
            ? [{ label: '面談される方', value: values.meetingPersonName }]
            : []),
          { label: '先方TEL', value: values.contactPhone },
          { label: quick ? '備考・メモ' : '伝達事項', value: values.handoverNotes, wide: true },
          { label: 'テレマリスト名', value: values.listName },
          ...(quick && extras.tentative ? [{ label: '仮予定', value: 'はい（あとで確定）' }] : []),
          ...(quick && candidates.length > 0
            ? [
                {
                  label: `候補日（ほか${candidates.length}件）`,
                  value: candidates
                    .map((c) => `${formatShortDate(c.date)} ${c.start}〜${c.end}`)
                    .join('、'),
                  wide: true,
                },
              ]
            : []),
          ...(quick && extras.attendeeIds.length > 0
            ? [
                {
                  label: '同席者',
                  value: extras.attendeeIds
                    .map((id) => people.data?.find((person) => person.id === id)?.name ?? '')
                    .join('、'),
                },
              ]
            : []),
          { label: '登録元', value: ja.source[source] },
        ]}
      />
      <p className="mt-4 text-sm text-ink-sub">
        {salesBooked
          ? '登録すると予定表に入ります。メールは送られません。'
          : '登録すると担当営業に画面でお知らせし、続けて営業さんへのメール（N1）の確認画面を開きます。'}
      </p>
    </Dialog>
  );

  if (quick) {
    const lockProblem = lockProblemText(lock.state);
    return (
      <>
        <PageHeader
          sticky
          eyebrow={ja.module.schedule}
          back={<BackLink onClick={() => navigate(-1)}>{ja.common.back}</BackLink>}
          title="自分で取ったアポの登録"
        />
        <div className="flex flex-col gap-5">
          <DraftNotice restoredAt={draft.restoredAt} onReset={draft.reset} />
          <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-5 lg:grid-cols-[minmax(20rem,2fr)_minmax(24rem,3fr)]">
            <section
              aria-label="アポの内容"
              // The rep's day on the left, the form on the right (feedback 11/11); on a phone
              // the form comes first.
              className="flex min-w-0 flex-col border border-line bg-surface shadow-(--shadow-card) lg:col-start-2 lg:row-start-1"
            >
              <header className="flex items-baseline gap-3 border-b border-line px-5 py-3.5">
                <h2 className="shrink-0 text-base font-bold">アポの内容</h2>
                {isAdmin ? null : (
                  <p className="ml-auto min-w-0 truncate text-xs text-ink-sub">
                    担当営業：<span className="font-bold text-ink">{rep?.name ?? user.name}</span>
                  </p>
                )}
              </header>
              <div className="flex flex-col gap-4 px-5 py-4">
                {needsCompany ? (
                  <FormField label="会社名" required>
                    {(c) => (
                      <TextInput
                        {...c}
                        value={companyValues.name}
                        onChange={(e) =>
                          setCompanyValues((current) => ({ ...current, name: e.target.value }))
                        }
                      />
                    )}
                  </FormField>
                ) : (
                  <div>
                    <p className="mb-1.5 text-[13px] font-bold">会社名</p>
                    <p className="text-sm">{companyName}</p>
                  </div>
                )}
                <SlotInputs
                  slot={slot}
                  onChange={setSlot}
                  held={held}
                  repLocked={!isAdmin}
                  compact
                />
                <AppointmentFields values={values} onChange={setValues} part="essential" />
                <Switch
                  label="仮予定（先方の確定待ち）"
                  checked={extras.tentative}
                  onChange={(tentative) => setExtras({ tentative })}
                />
                {extras.tentative && (
                  <div>
                    <p className="mb-1.5 text-[13px] font-bold">
                      候補日（{candidates.length + 1}件・1つを確定すると、残りは消えます）
                    </p>
                    <CandidateEditor
                      ownerId={slot.repId}
                      first={{ date: slot.date, start: slot.start, end: slot.end }}
                      candidates={candidates}
                      onChange={(next) => setExtras({ candidates: next })}
                      attendeeIds={extras.attendeeIds}
                      onFocusDate={(date, index) =>
                        setFocus(index === null ? null : { date, index })
                      }
                      active={focus ? focus.index : -1}
                    />
                  </div>
                )}
                <div>
                  <p className="mb-1.5 text-[13px] font-bold">
                    同席者
                    {extras.attendeeIds.length > 0 && `（${extras.attendeeIds.length}人）`}
                  </p>
                  <AttendeePicker
                    ownerId={slot.repId}
                    value={extras.attendeeIds}
                    onChange={(attendeeIds) => setExtras({ attendeeIds })}
                  />
                </div>
                <SlotProblems data={slotData} held={held} />
                {lockProblem && <Alert tone="error">{lockProblem}</Alert>}
                {errorAlert}
              </div>
              <footer className="flex flex-col gap-3 border-t border-line px-5 py-3.5">
                {held && (
                  <div className="flex items-center gap-2 text-sm">
                    <Lock className="size-4 shrink-0 text-success" aria-hidden="true" />
                    <span className="min-w-0 flex-1">
                      {slot.start}〜{slot.end} を押さえています
                    </span>
                    <Button
                      size="sm"
                      variant="text"
                      icon={<LockOpen className="size-4" aria-hidden="true" />}
                      onClick={() => void lock.release()}
                    >
                      時間を変える
                    </Button>
                  </div>
                )}
                <div className="flex flex-wrap items-center justify-end gap-2">
                  <ResetButton
                    dirty={draft.dirty}
                    onReset={draft.reset}
                    className="mr-auto max-sm:basis-full"
                  />
                  <Button variant="secondary" onClick={() => navigate(-1)}>
                    キャンセル
                  </Button>
                  <Button
                    disabled={!quickReady}
                    loading={lock.state.status === 'acquiring'}
                    onClick={() => void toConfirm()}
                  >
                    確認画面へ
                  </Button>
                </div>
                {!quickReady && (
                  <p className="text-right text-xs text-ink-sub">
                    {needsCompany && !companyValues.name.trim()
                      ? '会社名と訪問形態を入れてください。'
                      : missing.length > 0
                        ? `${missing.join('・')}を入れてください。`
                        : !candidatesValid
                          ? '候補日の時間を確かめてください（終了は開始より後に）。'
                          : ''}
                  </p>
                )}
              </footer>
            </section>

            <section
              aria-label="担当営業の予定"
              className={cn(
                'flex min-w-0 flex-col gap-3 border border-line bg-surface p-4 shadow-(--shadow-card) lg:col-start-1 lg:row-start-1',
                STICK_UNDER_PAGE_TOP,
              )}
            >
              <h2 className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm font-bold">
                <span>
                  {rep?.name ?? ''}さん
                  {extras.attendeeIds.length > 0 && `・同席者${extras.attendeeIds.length}人`}
                  の予定・{formatDate(shownDate)}
                </span>
                {focus && (
                  <span className="border border-ev-tentative bg-ev-tentative-soft px-1.5 text-[11px] leading-5 text-ev-tentative">
                    候補{focus.index + 2}の日
                  </span>
                )}
                {focus && (
                  <button
                    type="button"
                    onClick={() => setFocus(null)}
                    className="cursor-pointer text-xs font-normal text-link underline-offset-2 hover:underline"
                  >
                    上の日時に戻る
                  </button>
                )}
              </h2>
              <SlotDay
                slot={slot}
                onChange={setSlot}
                held={held}
                data={slotData}
                maxHeight={DAY_UNDER_PAGE_TOP}
                viewDate={focus?.date}
                viewRange={
                  focus
                    ? {
                        start: candidates[focus.index]?.start ?? '',
                        end: candidates[focus.index]?.end ?? '',
                      }
                    : undefined
                }
                onPick={
                  focus
                    ? (start, end) =>
                        setExtras({
                          candidates: candidates.map((candidate, i) =>
                            i === focus.index ? { date: focus.date, start, end } : candidate,
                          ),
                        })
                    : undefined
                }
              />
            </section>
          </div>

          <details className="group border border-line bg-surface shadow-(--shadow-card)">
            <summary className="flex min-h-12 cursor-pointer list-none items-center gap-2 px-5 text-sm font-bold select-none hover:bg-canvas">
              <ChevronRight
                className="size-4 text-ink-sub transition-transform group-open:rotate-90"
                aria-hidden="true"
              />
              そのほかの項目（任意）
              <span className="truncate text-xs font-normal text-ink-sub">
                会社の住所・電話、面談される方、先方の部署・TEL・Mail、取引区分 など
              </span>
            </summary>
            <div className="flex flex-col gap-5 border-t border-line px-5 py-4">
              {needsCompany && (
                <CompanyFields
                  values={companyValues}
                  onChange={setCompanyValues}
                  exclude={['name']}
                />
              )}
              <AppointmentFields
                values={values}
                onChange={setValues}
                part="rest"
                showStation={!needsCompany}
              />
            </div>
          </details>
        </div>
        {confirmDialog}
      </>
    );
  }

  return (
    <>
      <PageHeader
        sticky
        eyebrow={ja.module.schedule}
        back={<BackLink onClick={() => navigate(-1)}>{ja.common.back}</BackLink>}
        title={rebookOf ? '再アポの登録' : salesBooked ? '自分で取ったアポの登録' : 'アポの登録'}
      />
      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_19rem]">
        <div className="flex flex-col gap-5">
          <DraftNotice restoredAt={draft.restoredAt} onReset={draft.reset} />
          {original && (
            <Alert tone="info">
              取り消したアポ（{formatDate(jstDate(new Date(original.startsAt)))}
              ）とつながった新しいアポになります。集計では二重に数えません。
            </Alert>
          )}
          {company && (
            <Alert tone="info">
              <span className="font-bold">{company.name}</span>（{company.phone}
              ）のアポを登録します。企業情報は ① から自動で入ります。
            </Alert>
          )}

          <StepCard
            step={1}
            done={held}
            title="日時と担当営業"
            actions={
              !salesBooked && !companyId && !rebookOf && !held ? (
                <Button variant="secondary" onClick={() => setFindRep(true)}>
                  エリアと取引区分から担当営業を判定
                </Button>
              ) : undefined
            }
          >
            {!salesBooked && !companyId && !rebookOf && !held && (
              <p className="mb-4 text-sm text-ink-sub">
                既存リストは、架電の前に営業担当表（エリア＋取引区分）で担当営業を決め、話している間にこの枠を押さえます。
              </p>
            )}
            <SlotPicker
              slot={slot}
              onChange={setSlot}
              lock={lock.state}
              repLocked={salesBooked && !isAdmin}
              salesBooked={salesBooked}
              onLock={() =>
                void lock.acquire(
                  slot.repId,
                  toInstant(slot.date, slot.start),
                  toInstant(slot.date, slot.end),
                )
              }
              onUnlock={() => void lock.release()}
            />
          </StepCard>

          {needsCompany && !salesBooked && !rebookOf && (
            <StepCard
              step={2}
              done={Boolean(prefilled) || source === AppointmentSource.Manual}
              title="既存リストの読み込み"
            >
              <div className="flex flex-col gap-4">
                <div role="radiogroup" aria-label="入れ方" className="grid gap-3 sm:grid-cols-2">
                  <ChoiceCard
                    on={source === AppointmentSource.File}
                    onClick={() => setSource(AppointmentSource.File)}
                    icon={<FileSpreadsheet className="size-5" />}
                    title="CSV・帳票PDFから読み込む"
                    text="テレマシステムのCSVと伝達事項PDFで自動入力"
                  />
                  <ChoiceCard
                    on={source === AppointmentSource.Manual}
                    onClick={() => setSource(AppointmentSource.Manual)}
                    icon={<PencilLine className="size-5" />}
                    title="手で入力する"
                    text="ファイルがないときはこちら"
                  />
                </div>
                {source === AppointmentSource.File && (
                  <>
                    {!held && (
                      <Alert tone="info">
                        アポが決まったら、テレマシステムに結果を入れてCSVを出し、ここで読み込みます。先に「1.
                        日時と担当営業」で枠を押さえてください。
                      </Alert>
                    )}
                    <FileDrop
                      accept=".csv,.pdf,text/csv,application/pdf"
                      multiple
                      hint="テレマシステムのCSV（Shift-JIS）と「営業さんへの伝達事項」のPDF。どちらか一方でも、両方でも。日時と担当営業は押さえた枠のまま変わりません。"
                      onFiles={(selected) => readFiles(selected)}
                      disabled={!held || prefill.isPending}
                      disabledReason={
                        prefill.isPending
                          ? '読み込み中…'
                          : '先に「1. 日時と担当営業」で「この枠を押さえる」を押してください'
                      }
                    />
                    {files.length > 0 && (
                      <ul className="flex flex-wrap gap-2 text-sm">
                        {files.map((file) => (
                          <li
                            key={file.name}
                            className="flex items-center gap-1.5 rounded-full border border-line px-3 py-1"
                          >
                            <FileText className="size-4 text-ink-sub" aria-hidden="true" />
                            {file.name}
                          </li>
                        ))}
                      </ul>
                    )}
                    {prefill.isPending && <p className="text-sm text-ink-sub">読み込み中…</p>}
                    {prefill.isError && (
                      <Alert tone="error">
                        ファイルを読み込めませんでした。下の項目に手で入力してください。（
                        {errorMessageOf(prefill.error)}）
                      </Alert>
                    )}
                    {prefilled?.alreadyImportedAppointmentId && (
                      <Alert
                        tone="error"
                        action={
                          <LinkButton
                            size="sm"
                            to={paths.appointment(prefilled.alreadyImportedAppointmentId)}
                          >
                            登録済みのアポを開く
                          </LinkButton>
                        }
                      >
                        このファイルはすでにアポとして登録されています。
                      </Alert>
                    )}
                    {prefilled && prefilled.csvRows.length > 1 && (
                      <div className="max-w-xl">
                        <Select
                          aria-label="CSVの行"
                          value={prefilled.sourceRowKey?.replace('row:', '') ?? ''}
                          placeholder="CSVに複数の行があります。使う行を選んでください"
                          options={prefilled.csvRows.map((row) => ({
                            value: String(row.index),
                            label: `${row.index + 1}行目：${row.name}（${row.listName ?? ''} ${row.calledOn ?? ''}）`,
                          }))}
                          onChange={(e) =>
                            e.target.value && readFiles(files, Number(e.target.value))
                          }
                        />
                      </div>
                    )}
                    {prefilled && (
                      <p className="text-sm text-success">
                        読み込みました。下の内容を確かめて、足りない所を入力してください。
                      </p>
                    )}
                  </>
                )}
              </div>
            </StepCard>
          )}

          {needsCompany && (
            <StepCard
              step={salesBooked ? 2 : 3}
              done={companyValues.name.trim() !== ''}
              title="企業"
            >
              {prefilled?.matchedCompanyId && (
                <Alert tone="info" className="mb-4">
                  企業台帳に同じ企業があります。登録するとその企業にアポをつなぎます。
                </Alert>
              )}
              <CompanyFields values={companyValues} onChange={setCompanyValues} />
            </StepCard>
          )}

          <StepCard
            step={needsCompany ? (salesBooked ? 3 : 4) : 2}
            done={missing.length === 0}
            title="アポの内容"
          >
            {fileWarnings.length > 0 && (
              <Alert tone="warning" className="mb-4">
                {fileWarnings.map((warning) => (
                  <p key={warning}>{warning}</p>
                ))}
              </Alert>
            )}
            <AppointmentFields
              values={values}
              onChange={setValues}
              telema={!salesBooked}
              showBookedOn
              showStation={!needsCompany}
            />
          </StepCard>

          {errorAlert}

          <div className="flex flex-wrap items-center justify-end gap-3 lg:hidden">
            <ResetButton dirty={draft.dirty} onReset={draft.reset} className="mr-auto" />
            <Button variant="secondary" onClick={() => navigate(-1)}>
              キャンセル
            </Button>
            <Button size="lg" disabled={!ready} onClick={() => setConfirming(true)}>
              確認画面へ
            </Button>
          </div>
        </div>

        {/* Summary: what will be booked, and what is still missing. */}
        <aside
          className={cn('flex flex-col gap-4', STICK_UNDER_PAGE_TOP)}
          aria-label="登録内容のまとめ"
        >
          <section className="border border-line bg-surface shadow-(--shadow-card)">
            <div className="border-b border-line bg-column px-4 py-3">
              <p className="text-[11px] font-bold text-ink-sub">登録するアポ</p>
              <p className="mt-0.5 truncate text-base font-bold">
                {company?.name ??
                  original?.company.name ??
                  (companyValues.name || '（会社名未入力）')}
              </p>
            </div>
            <dl className="flex flex-col gap-2.5 px-4 py-3 text-sm">
              <SummaryRow label="日時">
                {formatDate(slot.date)}
                <br />
                <span className="font-bold tabular-nums">
                  {slot.start}〜{slot.end}
                </span>
              </SummaryRow>
              <SummaryRow label="担当営業">{rep?.name ?? '―'}</SummaryRow>
              <SummaryRow label="訪問形態">
                {values.format ? meetingFormatLabel({ ...values, format: values.format }) : '―'}
              </SummaryRow>
              <SummaryRow label="登録元">{ja.source[source]}</SummaryRow>
            </dl>
            <ol className="flex flex-col gap-1.5 border-t border-line px-4 py-3 text-sm">
              <Todo done={held}>枠を押さえる</Todo>
              {needsCompany && <Todo done={companyValues.name.trim() !== ''}>会社名を入れる</Todo>}
              <Todo done={values.format !== ''}>訪問形態を選ぶ</Todo>
              {!salesBooked && (
                <Todo
                  done={
                    !missing.some((field) => ['先方担当者', '先方TEL', '伝達事項'].includes(field))
                  }
                >
                  先方担当者・TEL・伝達事項を入れる
                </Todo>
              )}
            </ol>
            <div className="flex flex-col gap-2 border-t border-line p-4">
              <Button size="lg" fullWidth disabled={!ready} onClick={() => setConfirming(true)}>
                確認画面へ
              </Button>
              <Button variant="text" fullWidth onClick={() => navigate(-1)}>
                キャンセル
              </Button>
              <ResetButton dirty={draft.dirty} onReset={draft.reset} className="w-full" />
              {!held && (
                <p className="text-center text-xs text-ink-sub">
                  先に「この枠を押さえる」を押してください。
                </p>
              )}
            </div>
          </section>
        </aside>
      </div>

      {confirmDialog}

      <FindRepDialog
        open={findRep}
        onClose={() => setFindRep(false)}
        onChoose={(repId, webOnly) => {
          setFindRep(false);
          setSlot((current) => ({ ...current, repId }));
          if (webOnly)
            setValues((current) => ({
              ...current,
              format: current.format || MeetingFormat.Online,
            }));
        }}
      />
    </>
  );
}

function StepCard({
  step,
  title,
  done,
  actions,
  children,
}: {
  step: number;
  title: string;
  done: boolean;
  actions?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="border border-line bg-surface shadow-(--shadow-card)">
      <header className="flex flex-wrap items-center gap-3 border-b border-line px-5 py-3.5">
        <span
          aria-hidden="true"
          className={cn(
            'flex size-7 items-center justify-center text-sm font-bold transition-colors',
            done ? 'bg-success text-white' : 'bg-ink text-white',
          )}
        >
          {done ? <Check className="size-4" /> : step}
        </span>
        <h2 className="text-base font-bold">
          <span className="sr-only">{step}. </span>
          {title}
        </h2>
        {actions && <div className="ml-auto flex flex-wrap items-center gap-2">{actions}</div>}
      </header>
      <div className="p-5">{children}</div>
    </section>
  );
}

function ChoiceCard({
  on,
  onClick,
  icon,
  title,
  text,
}: {
  on: boolean;
  onClick: () => void;
  icon: ReactNode;
  title: string;
  text: string;
}) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={on}
      onClick={onClick}
      className={cn(
        'flex cursor-pointer items-start gap-3 border p-4 text-left transition-[border-color,box-shadow,background-color]',
        on
          ? 'border-main bg-main-soft shadow-[0_0_0_1px_var(--color-main)]'
          : 'border-line-strong bg-surface hover:border-main-line',
      )}
    >
      <span aria-hidden="true" className={cn('mt-0.5', on ? 'text-main' : 'text-ink-sub')}>
        {icon}
      </span>
      <span>
        <span className="block text-sm font-bold">{title}</span>
        <span className="block text-xs text-ink-sub">{text}</span>
      </span>
    </button>
  );
}

function SummaryRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[4.5rem_1fr] gap-2">
      <dt className="text-xs text-ink-sub">{label}</dt>
      <dd className="min-w-0">{children}</dd>
    </div>
  );
}

function Todo({ done, children }: { done: boolean; children: ReactNode }) {
  return (
    <li className={cn('flex items-center gap-2', done ? 'text-ink-sub line-through' : 'text-ink')}>
      <span
        aria-hidden="true"
        className={cn(
          'flex size-4 items-center justify-center border',
          done ? 'border-success bg-success text-white' : 'border-line-strong',
        )}
      >
        {done && <Check className="size-3" />}
      </span>
      <span className="sr-only">{done ? '済み：' : '未：'}</span>
      {children}
    </li>
  );
}
