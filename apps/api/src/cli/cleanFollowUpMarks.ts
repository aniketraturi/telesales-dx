/**
 * Removes 「＊モ変予定」「＊先変予定」 typed into company names and calendar titles by hand
 * before 変更の対応 existed (12/9), and puts the same information where it now belongs:
 * a booked appointment whose title carried the mark becomes モ変予定 / 先変予定 in the app.
 *
 *   pnpm --filter @telesales/api run follow-up:clean --dry-run   # list what would change
 *   pnpm --filter @telesales/api run follow-up:clean --apply     # change it
 *
 * --dry-run  Show every company and plan that has the mark, change nothing.
 * --apply    Remove the marks and set 変更の対応 on the booked appointments.
 * --no-state With --apply: only remove the marks, do not set 変更の対応.
 */
import { parseArgs } from 'node:util';
import { AppConfig } from '../config/AppConfig.js';
import { Container } from '../container.js';
import { AuditAction } from '../domain/audit/AuditLogger.js';
import { normalizeCompanyName } from '../domain/companies/duplicates.js';

const USAGE = 'Usage: (--dry-run | --apply) [--no-state]';

/** 「＊モ変予定」「(モ変予定)」「※先変予定」… with the spaces around it. */
const MARK = /[\s　]*[（(【[]?[\s　]*[＊*※]?[\s　]*([モ先])変予定[\s　]*[）)】\]]?/gu;

export function withoutMark(text: string): string {
  return text.replace(MARK, '').trim();
}

/** OUR_SIDE for モ変, CUSTOMER_SIDE for 先変; null when the text has no mark. */
export function reasonOfMark(text: string): 'OUR_SIDE' | 'CUSTOMER_SIDE' | null {
  const match = new RegExp(MARK.source, 'u').exec(text);
  if (!match) return null;
  return match[1] === '先' ? 'CUSTOMER_SIDE' : 'OUR_SIDE';
}

async function run(): Promise<void> {
  const { values } = parseArgs({
    options: {
      'dry-run': { type: 'boolean', default: false },
      apply: { type: 'boolean', default: false },
      'no-state': { type: 'boolean', default: false },
    },
  });
  if (values.apply === values['dry-run']) throw new Error(USAGE);

  const container = new Container(AppConfig.fromEnv());
  const prisma = container.database.client;
  try {
    const marked = { OR: [{ contains: 'モ変予定' }, { contains: '先変予定' }] };
    const [companies, plans] = await Promise.all([
      prisma.company.findMany({
        where: { OR: marked.OR.map((name) => ({ name })) },
        select: { id: true, name: true },
      }),
      prisma.schedulePlan.findMany({
        where: { deletedAt: null, OR: marked.OR.map((title) => ({ title })) },
        select: {
          id: true,
          title: true,
          startsAt: true,
          appointment: {
            select: { id: true, status: true, followUpState: true, version: true },
          },
        },
      }),
    ]);

    const out = (line: string) => process.stdout.write(`${line}\n`);
    out(`会社名に印があるもの: ${companies.length} 件`);
    companies.forEach((company) => out(`  ${company.name}  →  ${withoutMark(company.name)}`));
    out(`予定の件名に印があるもの: ${plans.length} 件`);
    plans.forEach((plan) => {
      const state =
        plan.appointment?.status === 'SCHEDULED' && !plan.appointment.followUpState
          ? `（アポ → ${reasonOfMark(plan.title) === 'CUSTOMER_SIDE' ? '先変予定' : 'モ変予定'}）`
          : '';
      out(`  ${plan.startsAt.toISOString()}  ${plan.title}  →  ${withoutMark(plan.title)}${state}`);
    });
    if (values['dry-run']) {
      out('（--dry-run のため、何も変更していません）');
      return;
    }

    const now = new Date();
    let states = 0;
    await prisma.$transaction(async (tx) => {
      for (const company of companies) {
        const name = withoutMark(company.name);
        if (!name) continue;
        await tx.company.update({
          where: { id: company.id },
          data: { name, nameKey: normalizeCompanyName(name) },
        });
      }
      for (const plan of plans) {
        const title = withoutMark(plan.title);
        if (!title) continue;
        await tx.schedulePlan.update({ where: { id: plan.id }, data: { title } });
        const appointment = plan.appointment;
        if (
          values['no-state'] ||
          !appointment ||
          appointment.status !== 'SCHEDULED' ||
          appointment.followUpState
        ) {
          continue;
        }
        await tx.appointment.update({
          where: { id: appointment.id },
          data: {
            followUpState: 'PENDING',
            followUpReason: reasonOfMark(plan.title) ?? 'OUR_SIDE',
            followUpSince: now,
            followUpNote: '件名の「＊モ変予定」から移しました',
            version: { increment: 1 },
          },
        });
        states += 1;
      }
    });
    await container.audit.record({
      action: AuditAction.AppointmentFollowUp,
      actorUserId: null,
      targetType: 'maintenance',
      targetId: 'follow-up-marks',
      after: { companies: companies.length, plans: plans.length, followUps: states },
    });
    out(
      `Done. 会社名 ${companies.length} 件・予定 ${plans.length} 件から印を消し、${states} 件のアポを変更の対応「予定」にしました。`,
    );
  } finally {
    await container.dispose();
  }
}

// Run only from the command line, not when the tests import withoutMark.
if (process.argv[1]?.includes('cleanFollowUpMarks')) {
  run().catch((error: unknown) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(1);
  });
}
