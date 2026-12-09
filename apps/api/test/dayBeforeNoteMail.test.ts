import { DayBeforeResult, MeetingFormat } from '@telesales/shared';
import { describe, expect, it } from 'vitest';
import {
  dayBeforeLine,
  dayBeforeResultMail,
  type MailAppointment,
  tomorrowAppointmentsMail,
} from '../src/modules/appointments/AppointmentMailTemplates.js';

function appointment(overrides: Partial<MailAppointment> = {}): MailAppointment {
  return {
    id: 'a1',
    startsAt: new Date('2026-12-09T04:00:00Z'),
    endsAt: new Date('2026-12-09T04:30:00Z'),
    format: MeetingFormat.Visit,
    onlineTool: null,
    formatNote: null,
    customerTypeLabel: null,
    listName: null,
    bookedAt: new Date('2026-12-04T02:00:00Z'),
    bookerName: '小田 理恵',
    repName: '千原 悠',
    contactName: '佐藤 一郎',
    meetingPersonName: null,
    contactDepartment: null,
    contactPhone: null,
    contactEmail: null,
    handoverNotes: null,
    visitAddress: null,
    meetingUrl: null,
    company: {
      name: '株式会社フジキン',
      clientNo: null,
      nearestStation: null,
      address: '兵庫県神戸市',
      phone: null,
      department: null,
    },
    ...overrides,
  };
}

describe('前日確認のコメント in the mails (12/9)', () => {
  it('N4 shows the result and the memo under each appointment', () => {
    const mail = tomorrowAppointmentsMail(
      '千原 悠',
      ['2026-12-09'],
      [
        appointment({
          dayBeforeResult: DayBeforeResult.Confirmed,
          dayBeforeNote: '予定どおり。\n駐車場は正面左',
        }),
      ],
      'https://example.test',
    );
    expect(mail.body).toContain('　[前日確認] 確認済み：予定どおり。\n　　駐車場は正面左\n');
    // Between the address and the link to the appointment.
    expect(mail.body.indexOf('[前日確認]')).toBeGreaterThan(mail.body.indexOf('住所：'));
    expect(mail.body.indexOf('[前日確認]')).toBeLessThan(mail.body.indexOf('/appointments/a1'));
  });

  it('says 未実施 before the check and 対象外 for a rep’s own appointment', () => {
    expect(dayBeforeLine(appointment())).toBe('[前日確認] 未実施');
    expect(dayBeforeLine(appointment({ salesBooked: true }))).toBe(
      '[前日確認] 対象外（営業が取ったアポ）',
    );
    expect(dayBeforeLine(appointment({ dayBeforeResult: DayBeforeResult.NotReached }))).toBe(
      '[前日確認] 未確認（連絡がつかず）',
    );
  });

  it('N14 carries the memo', () => {
    const mail = dayBeforeResultMail(
      appointment({ dayBeforeNote: '予定どおり' }),
      DayBeforeResult.Confirmed,
      '小田 理恵',
    );
    expect(mail.body).toContain('[確認結果] 確認済み\n[前日確認メモ] 予定どおり\n[確認した人]');
  });
});
