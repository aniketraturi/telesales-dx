import {
  DayBeforeResult,
  followUpLabel,
  jstDate,
  meetingFormatLabel,
  OptionCategory,
  Permission,
} from '@telesales/shared';
import {
  CalendarClock,
  CalendarSync,
  FileText,
  Mail,
  MessageSquareWarning,
  Pencil,
  RotateCcw,
  Send,
  XCircle,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router';
import { paths } from '@/app/paths';
import { Alert } from '@/components/ui/Alert';
import { Button, LinkButton } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { DescriptionList } from '@/components/ui/DescriptionList';
import { PageHeader } from '@/components/ui/PageHeader';
import { QueryState } from '@/components/ui/QueryState';
import { useCurrentUser } from '@/features/auth/hooks/useSession';
import { CommentThread } from '@/features/comments/CommentThread';
import { useConfirmCandidate } from '@/features/schedule/api';
import { Badge } from '@/components/ui/Badge';
import { useOptionList } from '@/features/reference/useReference';
import { errorMessageOf } from '@/lib/api/errorMessage';
import { formatDate, formatDateTime, formatRange } from '@/lib/format';
import { ja } from '@/i18n/ja';
import {
  downloadAppointmentFile,
  useAppointment,
  useConfirmAppointment,
  useDayBeforeCheck,
} from './api';
import {
  AppointmentStatusBadge,
  ChangeRequestBadge,
  ConfirmedBadge,
  DayBeforeBadge,
  FollowUpBadge,
  FormatBadge,
} from './AppointmentBadges';
import {
  CancelDialog,
  ChangeFlow,
  ChangeRequestDialog,
  EditDetailsDialog,
  MeetingUrlForm,
} from './AppointmentDialogs';
import { PreparationSection } from './PreparationSection';
import { ResultSection } from './ResultSection';
import { TimelineSection } from './TimelineSection';
import { DayBeforeMemoDialog } from './DayBeforePage';
import { BackBar, BackLink } from '@/components/ui/BackLink';
import { ExternalLink } from '@/components/ui/ExternalLink';
import { AddressWithMaps } from '@/components/maps/MapLinks';

type OpenDialog = 'change' | 'cancel' | 'request' | 'edit' | null;

/**
 * The appointment page (spec §1, §2-2): details, handover notes, preparation, meeting
 * result and comments on one record that everyone involved can see.
 */
export function AppointmentPage() {
  const { id = '' } = useParams();
  const navigate = useNavigate();
  // 「戻って直す」 on the mail screen opens the edit here and goes back to the mail after saving.
  const [search, setSearch] = useSearchParams();
  const backToMail = search.get('then') === 'mail';
  const mailSaved = (useLocation().state as { mailSaved?: boolean } | null)?.mailSaved === true;
  const query = useAppointment(id);
  const confirm = useConfirmAppointment(id);
  const dayBefore = useDayBeforeCheck();
  const [writingDayBefore, setWritingDayBefore] = useState(false);
  const confirmTentative = useConfirmCandidate();
  const me = useCurrentUser();
  const customerTypes = useOptionList(OptionCategory.CustomerType);
  const [dialog, setDialog] = useState<OpenDialog>(() =>
    search.get('edit') === '1' ? 'edit' : null,
  );
  const closeEdit = (saved: boolean) => {
    setDialog(null);
    if (backToMail) {
      navigate(paths.appointmentMail(id, 'booking'), { state: { regenerate: saved } });
    } else if (search.has('edit')) {
      setSearch({}, { replace: true });
    }
  };

  // Opening the page is the sales rep's 「確認」 (11/18: a 「確認しました」 button read like a status
  // yet asked to be pressed). When the assigned rep sees a booked appointment, it is marked
  // 営業確認済み for telemarketing at once — no button; the header shows the status as text.
  const confirmSeen = confirm.mutate;
  const seenFor = useRef<string | null>(null);
  const shown = query.data;
  useEffect(() => {
    if (!shown || seenFor.current === id) return;
    if (
      shown.abilities.confirm &&
      !shown.salesConfirmedAt &&
      shown.status === 'SCHEDULED' &&
      shown.salesRep.id === me.id
    ) {
      seenFor.current = id;
      confirmSeen(undefined);
    }
  }, [shown, id, me.id, confirmSeen]);

  return (
    <QueryState query={query}>
      {(appointment) => {
        const { abilities } = appointment;
        const bookingMail = appointment.emails.filter((email) => email.noticeCode === 'N1');
        const sent = bookingMail.some((email) => email.status === 'SENT');
        const openRequest = appointment.changeRequests.find(
          (request) => request.status === 'REQUESTED' || request.status === 'IN_PROGRESS',
        );
        return (
          <>
            <PageHeader
              sticky
              back={<BackLink to={paths.appointments}>{ja.module.appointments}へ戻る</BackLink>}
              title={appointment.company.name}
              actions={
                <>
                  {abilities.sendBookingMail && !sent && appointment.status !== 'CANCELLED' && (
                    <LinkButton
                      variant="primary"
                      to={paths.appointmentMail(appointment.id, 'booking')}
                      icon={<Send aria-hidden="true" className="size-4" />}
                    >
                      確認して送る
                    </LinkButton>
                  )}
                  {abilities.requestChange && (
                    <Button
                      variant="secondary"
                      icon={<MessageSquareWarning className="size-4" aria-hidden="true" />}
                      onClick={() => setDialog('request')}
                    >
                      変更依頼を出す
                    </Button>
                  )}
                  {/* 12/9: date and rep are changed only through モ変・先変 (担当だけでもモ変). */}
                  {abilities.followUp && (
                    <Button
                      variant="secondary"
                      icon={<CalendarSync className="size-4" aria-hidden="true" />}
                      onClick={() => setDialog('change')}
                    >
                      モ変・先変の対応
                    </Button>
                  )}
                  {abilities.reschedule && appointment.status === 'ON_HOLD' && (
                    <Button
                      icon={<CalendarClock className="size-4" aria-hidden="true" />}
                      onClick={() => setDialog('change')}
                    >
                      新しい日程を入れる
                    </Button>
                  )}
                  {abilities.editDetails && (
                    <Button
                      variant="secondary"
                      icon={<Pencil className="size-4" aria-hidden="true" />}
                      onClick={() => setDialog('edit')}
                    >
                      内容を編集
                    </Button>
                  )}
                  {abilities.cancel && (
                    <Button
                      variant="text"
                      icon={<XCircle className="size-4" aria-hidden="true" />}
                      onClick={() => setDialog('cancel')}
                    >
                      取り消し
                    </Button>
                  )}
                  {abilities.rebook && (
                    <Link
                      to={`${paths.book}?rebookOf=${appointment.id}`}
                      className="inline-flex h-10 items-center gap-2 rounded-(--radius-control) bg-main px-4 text-sm font-bold text-white hover:bg-main-hover"
                    >
                      <RotateCcw className="size-4" aria-hidden="true" />
                      再アポを登録
                    </Link>
                  )}
                </>
              }
            >
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-lg font-bold">
                  {formatRange(appointment.startsAt, appointment.endsAt)}
                </span>
                <FormatBadge format={appointment.format} label={meetingFormatLabel(appointment)} />
                <AppointmentStatusBadge status={appointment.status} />
                {appointment.tentative && <Badge tone="warning">仮予定</Badge>}
                {appointment.status === 'SCHEDULED' && (
                  <ConfirmedBadge confirmedAt={appointment.salesConfirmedAt} />
                )}
                {appointment.source !== 'SALES_BOOKED' && appointment.status === 'SCHEDULED' && (
                  <DayBeforeBadge result={appointment.dayBeforeResult} />
                )}
                {openRequest && <ChangeRequestBadge status={openRequest.status} />}
                {appointment.followUp && <FollowUpBadge followUp={appointment.followUp} />}
              </div>
            </PageHeader>

            <div className="mb-5 flex flex-col gap-2">
              {(confirm.isError || dayBefore.isError || confirmTentative.isError) && (
                <Alert tone="error">
                  {errorMessageOf(confirm.error ?? dayBefore.error ?? confirmTentative.error)}
                </Alert>
              )}
              {appointment.tentative &&
                appointment.status === 'SCHEDULED' &&
                (() => {
                  const canConfirm =
                    Boolean(appointment.planId) &&
                    (appointment.salesRep.id === me.id ||
                      me.permissions.includes(Permission.Administer));
                  const confirmPlan = (planId: string) =>
                    confirmTentative.mutate(planId, { onSuccess: () => void query.refetch() });
                  if (appointment.candidates.length === 0) {
                    return (
                      <Alert
                        tone="warning"
                        action={
                          canConfirm && (
                            <Button
                              size="sm"
                              loading={confirmTentative.isPending}
                              onClick={() => appointment.planId && confirmPlan(appointment.planId)}
                            >
                              確定する
                            </Button>
                          )
                        }
                      >
                        仮予定です。先方と日時が決まったら「確定する」を押してください。
                      </Alert>
                    );
                  }
                  // 候補日 (11/16): pick the time the customer chose; the others are removed.
                  const options = [
                    {
                      planId: appointment.planId,
                      startsAt: appointment.startsAt,
                      endsAt: appointment.endsAt,
                    },
                    ...appointment.candidates,
                  ];
                  return (
                    <Alert tone="warning">
                      <p>
                        仮予定です（候補日{options.length}
                        件）。先方が選んだ日時を「この日時で確定」してください。残りの候補は消えます。
                      </p>
                      <ol className="mt-2 flex flex-col gap-1.5">
                        {options.map((option, index) => (
                          <li key={option.planId ?? index} className="flex items-center gap-2">
                            <span className="flex size-6 shrink-0 items-center justify-center bg-ev-tentative-soft text-xs font-bold text-ev-tentative">
                              {index + 1}
                            </span>
                            <span className="min-w-0 flex-1 font-medium tabular-nums">
                              {formatRange(option.startsAt, option.endsAt)}
                            </span>
                            {canConfirm && option.planId && (
                              <Button
                                size="sm"
                                variant="secondary"
                                disabled={confirmTentative.isPending}
                                onClick={() => option.planId && confirmPlan(option.planId)}
                              >
                                この日時で確定
                              </Button>
                            )}
                          </li>
                        ))}
                      </ol>
                    </Alert>
                  );
                })()}
              {appointment.followUp &&
                (appointment.followUp.state === 'PENDING' ||
                  appointment.followUp.state === 'ON_HOLD') && (
                  <Alert
                    tone={appointment.followUp.state === 'ON_HOLD' ? 'error' : 'warning'}
                    action={
                      appointment.followUp.state === 'ON_HOLD'
                        ? abilities.reschedule && (
                            <Button size="sm" onClick={() => setDialog('change')}>
                              新しい日程を入れる
                            </Button>
                          )
                        : abilities.followUp && (
                            <Button size="sm" onClick={() => setDialog('change')}>
                              対応する
                            </Button>
                          )
                    }
                  >
                    <p className="font-bold">
                      {followUpLabel(appointment.followUp)}
                      {appointment.followUp.since &&
                        `（${formatDateTime(appointment.followUp.since)}・${appointment.followUp.by?.name ?? ''}）`}
                    </p>
                    <p>
                      {appointment.followUp.state === 'ON_HOLD'
                        ? '元の日程は取り消し済みで、カレンダーには出ていません。日程が決まったら「新しい日程を入れる」、調整できなければ「取り消し」にしてください。'
                        : 'あとで日程を変更する予定です。変更したら「済み」に、元の日程のままなら「元の日程のままで確定する」にしてください。'}
                    </p>
                    {appointment.followUp.note && (
                      <p className="mt-1 whitespace-pre-wrap text-ink-sub">
                        {appointment.followUp.note}
                      </p>
                    )}
                  </Alert>
                )}
              {mailSaved && !sent && (
                <Alert tone="success">メール（N1）を下書きとして保存しました。</Alert>
              )}
              {abilities.sendBookingMail && !sent && appointment.status !== 'CANCELLED' && (
                <Alert tone="warning">
                  営業さんへのメール（N1）はまだ送っていません。上の「確認して送る」から送れます。
                </Alert>
              )}
              {appointment.status === 'CANCELLED' && (
                <Alert
                  tone="info"
                  action={
                    abilities.rebook && (
                      <LinkButton
                        variant="primary"
                        size="sm"
                        to={paths.appointmentMail(appointment.id, 'cancellation')}
                        icon={<Send aria-hidden="true" className="size-3.5" />}
                      >
                        取り消しのお知らせ（N8）を送る
                      </LinkButton>
                    )
                  }
                >
                  {appointment.cancelledAt &&
                    `${formatDateTime(appointment.cancelledAt)}に${appointment.cancelledBy?.name ?? ''}さんが取り消しました。`}
                </Alert>
              )}
              {appointment.originalAppointmentId && (
                <Alert
                  tone="info"
                  action={
                    <LinkButton size="sm" to={paths.appointment(appointment.originalAppointmentId)}>
                      元のアポを開く
                    </LinkButton>
                  }
                >
                  取り消したアポの再アポです。
                </Alert>
              )}
              {appointment.rebookingIds.map((rebookingId) => (
                <Alert
                  key={rebookingId}
                  tone="info"
                  action={
                    <LinkButton size="sm" to={paths.appointment(rebookingId)}>
                      再アポを開く
                    </LinkButton>
                  }
                >
                  このアポの再アポがあります。
                </Alert>
              ))}
              {abilities.dayBeforeCheck && (
                <Card>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-bold">前日確認：</span>
                    {Object.values(DayBeforeResult).map((result) => (
                      <Button
                        key={result}
                        variant={appointment.dayBeforeResult === result ? 'primary' : 'secondary'}
                        loading={
                          dayBefore.isPending && dayBefore.variables.request.result === result
                        }
                        onClick={() =>
                          result === DayBeforeResult.Confirmed
                            ? setWritingDayBefore(true)
                            : dayBefore.mutate({
                                id: appointment.id,
                                request: { result, note: null },
                              })
                        }
                      >
                        {ja.dayBefore[result]}
                      </Button>
                    ))}
                    <DayBeforeMemoDialog
                      open={writingDayBefore}
                      companyName={appointment.company.name}
                      initialNote={
                        appointment.dayBeforeResult === DayBeforeResult.Confirmed
                          ? appointment.dayBeforeNote
                          : null
                      }
                      saving={dayBefore.isPending}
                      onClose={() => setWritingDayBefore(false)}
                      onSave={async (note) => {
                        await dayBefore.mutateAsync({
                          id: appointment.id,
                          request: { result: DayBeforeResult.Confirmed, note },
                        });
                        setWritingDayBefore(false);
                      }}
                    />
                    {appointment.dayBeforeResult && (
                      <LinkButton
                        variant="primary"
                        to={paths.appointmentMail(appointment.id, 'dayBefore')}
                        icon={<Send aria-hidden="true" className="size-4" />}
                        className="ml-auto"
                      >
                        確認結果を営業へ送る（N14）
                      </LinkButton>
                    )}
                  </div>
                </Card>
              )}
            </div>

            <div className="grid gap-5 lg:grid-cols-3">
              <div className="flex flex-col gap-5 lg:col-span-2">
                <Card title="アポの詳細">
                  <DescriptionList
                    items={[
                      { label: '担当営業', value: appointment.salesRep.name },
                      {
                        label: '同席者',
                        value: appointment.attendees.map((a) => a.name).join('、'),
                      },
                      {
                        label: '先方担当者',
                        value: [appointment.contactDepartment, appointment.contactName]
                          .filter(Boolean)
                          .join(' '),
                      },
                      ...(appointment.meetingPersonName
                        ? [{ label: '面談される方', value: appointment.meetingPersonName }]
                        : []),
                      {
                        label: '先方TEL',
                        value: appointment.contactPhone ? (
                          <a className="text-link" href={`tel:${appointment.contactPhone}`}>
                            {appointment.contactPhone}
                          </a>
                        ) : null,
                      },
                      { label: '先方Mail', value: appointment.contactEmail },
                      {
                        label: '訪問先',
                        value:
                          appointment.format === 'VISIT' ? (
                            <AddressWithMaps
                              address={appointment.visitAddress ?? appointment.company.address}
                              station={appointment.company.nearestStation}
                            />
                          ) : (
                            meetingFormatLabel(appointment)
                          ),
                      },
                      {
                        label: '伝達事項（取れたときの状況）',
                        value: appointment.handoverNotes,
                        wide: true,
                      },
                      ...(appointment.dayBeforeNote
                        ? [
                            {
                              label: '前日確認のコメント',
                              value: appointment.dayBeforeNote,
                              wide: true,
                            },
                          ]
                        : []),
                      { label: '取引区分', value: customerTypes.labelOf(appointment.customerType) },
                      { label: 'テレマリスト名', value: appointment.listName },
                      {
                        label: 'アポ取得',
                        value: `${formatDate(jstDate(new Date(appointment.bookedAt)))}・${appointment.bookedBy.name}`,
                      },
                      { label: '登録元', value: ja.source[appointment.source] },
                    ]}
                  />
                </Card>
                <PreparationSection appointment={appointment} />
                <ResultSection appointment={appointment} />
                <Card title="質問・コメント">
                  <CommentThread appointmentId={appointment.id} />
                </Card>
              </div>
              <div className="flex flex-col gap-5">
                <Card title="会議URL">
                  <MeetingUrlForm appointment={appointment} />
                </Card>
                <Card title="企業">
                  <DescriptionList
                    items={[
                      {
                        label: '会社名',
                        value: (
                          <Link
                            to={paths.company(appointment.company.id)}
                            className="text-link hover:underline"
                          >
                            {appointment.company.clientNo
                              ? `[${appointment.company.clientNo}] `
                              : ''}
                            {appointment.company.name}
                          </Link>
                        ),
                        wide: true,
                      },
                      { label: '代表TEL', value: appointment.company.phone },
                      { label: '最寄駅', value: appointment.company.nearestStation },
                      {
                        label: '住所',
                        value: (
                          <AddressWithMaps
                            address={appointment.company.address}
                            station={appointment.company.nearestStation}
                          />
                        ),
                        wide: true,
                      },
                      {
                        label: 'URL',
                        value: <ExternalLink value={appointment.company.url} />,
                        wide: true,
                      },
                    ]}
                  />
                </Card>
                <Card title="メール">
                  <ul className="flex flex-col gap-2 text-sm">
                    {appointment.emails.length === 0 && (
                      <li className="text-ink-sub">まだメールはありません。</li>
                    )}
                    {appointment.emails.map((email) => (
                      <li key={email.id} className="flex items-start gap-2">
                        <Mail className="mt-0.5 size-4 shrink-0 text-ink-sub" aria-hidden="true" />
                        <span>
                          {email.subject}
                          <span className="block text-xs text-ink-sub">
                            {email.status === 'SENT' && email.sentAt
                              ? `送信済み ${formatDateTime(email.sentAt)}`
                              : email.status === 'FAILED'
                                ? '送信できませんでした'
                                : '下書き'}
                          </span>
                        </span>
                      </li>
                    ))}
                  </ul>
                  {abilities.sendBookingMail && (
                    <LinkButton
                      size="sm"
                      to={paths.appointmentMail(appointment.id, 'booking')}
                      icon={<Mail aria-hidden="true" className="size-3.5" />}
                      className="mt-3"
                    >
                      営業さんへのメール（N1）を開く
                    </LinkButton>
                  )}
                </Card>
                {appointment.sourceFiles.length > 0 && (
                  <Card title="元のファイル">
                    <ul className="flex flex-col gap-2">
                      {appointment.sourceFiles.map((source) => (
                        <li key={source.file.id} className="flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            onClick={() =>
                              void downloadAppointmentFile(
                                appointment.id,
                                source.file.id,
                                source.file.originalName,
                              )
                            }
                            className="flex h-8 cursor-pointer items-center gap-1.5 border border-line-strong bg-surface px-3 text-[13px] font-medium text-ink transition-colors hover:border-main-line hover:bg-main-soft"
                          >
                            <FileText className="size-4 text-ink-sub" aria-hidden="true" />
                            {source.file.originalName}
                          </button>
                          <span className="text-xs text-ink-sub">
                            {ja.sourceFileType[source.sourceType]}
                            {source.rowNumber !== null && `・${source.rowNumber}行目`}
                          </span>
                        </li>
                      ))}
                    </ul>
                  </Card>
                )}
                <TimelineSection appointment={appointment} />
              </div>
            </div>

            {dialog === 'change' && (
              <ChangeFlow
                appointment={appointment}
                changeRequestId={openRequest?.id}
                onClose={() => setDialog(null)}
              />
            )}
            {dialog === 'cancel' && (
              <CancelDialog appointment={appointment} onClose={() => setDialog(null)} />
            )}
            {dialog === 'request' && (
              <ChangeRequestDialog appointment={appointment} onClose={() => setDialog(null)} />
            )}
            {dialog === 'edit' && (
              <EditDetailsDialog
                appointment={appointment}
                onClose={() => closeEdit(false)}
                onSaved={() => closeEdit(true)}
                saveLabel={backToMail ? '保存してメールに戻る' : undefined}
              />
            )}
            <BackBar to={paths.appointments}>{ja.module.appointments}へ戻る</BackBar>
          </>
        );
      }}
    </QueryState>
  );
}
