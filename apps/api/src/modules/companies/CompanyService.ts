import {
  type CompanyDetail,
  type CompanyFields,
  type CreateOfficeConflict,
  type CreateOfficeFields,
  CompanyFlag,
  type BulkEditDto,
  type BulkEditRequest,
  type CompanyFilterCondition,
  type CompanyListItem,
  type CompanySearchIdsResponse,
  type CompanySearchRequest,
  MAX_PICKED_COMPANIES,
  type CompanySort,
  type GroupAppointmentDto,
  PREFECTURE_NAMES,
  jstDate,
  ListImportRowStatus,
  type Page,
  BLANK_VALUE,
  phoneDigitsOf,
  splitRange,
  type GroupDepartmentsRequest,
  type ResolveFlagRequest,
  type SetCallTargetRequest,
  type SetCallTargetResult,
  type UpdateCompanyRequest,
} from '@telesales/shared';
import { AuditAction, type AuditLogger } from '../../domain/audit/AuditLogger.js';
import type { Actor } from '../../domain/access/AccessPolicy.js';
import type { Clock } from '../../domain/Clock.js';
import { splitJapaneseAddress } from '../../domain/area/japaneseAddress.js';
import { isSimilarNumber, normalizeCompanyName } from '../../domain/companies/duplicates.js';
import { keywordWhere } from '../../domain/companies/keywordSearch.js';
import { Prisma, type PrismaClient } from '../../generated/prisma/client.js';
import {
  ConflictError,
  InvalidStateError,
  ValidationError,
  NotFoundError,
  VersionConflictError,
} from '../../http/errors/AppError.js';
import { dateOnly, iso, toDbDate, userRef, userRefSelect } from '../../http/mappers.js';

const listInclude = {
  callRecords: {
    orderBy: { calledAt: 'desc' },
    take: 1,
    select: {
      calledAt: true,
      grade: true,
      resultCode: true,
      nextCallDate: true,
      avoidUntil: true,
      telemarketer: userRefSelect,
    },
  },
  // 回数 in the 架電用 list: calls made (E 回避 is not a call).
  _count: { select: { callRecords: { where: { grade: { not: 'E' } } } } },
} satisfies Prisma.CompanyInclude;

type CompanyWithLastCall = Prisma.CompanyGetPayload<{ include: typeof listInclude }>;

/** Company data written on edit, in a stable shape for the change log. */
function auditShape(company: Record<string, unknown>): Record<string, unknown> {
  const keys = [
    'name',
    'office',
    'department',
    'phone',
    'url',
    'postalCode',
    'address',
    'prefecture',
    'city',
    'nearestStation',
    'walkMinutes',
    'capital',
    'industry',
    'customerType',
    'clientNo',
    'listingStatus',
    'companyRank',
    'parentName',
    'companyGroupId',
  ];
  // 資本金 is a bigint in the database; the change log is JSON.
  return Object.fromEntries(
    keys.map((key) => {
      const value = company[key] ?? null;
      return [key, typeof value === 'bigint' ? Number(value) : value];
    }),
  );
}

/** Data for a company row from the editable fields (derived columns filled in). */
export function companyWriteData(fields: CompanyFields) {
  const parts = splitJapaneseAddress(fields.address);
  return {
    name: fields.name,
    nameKey: normalizeCompanyName(fields.name),
    office: fields.office,
    department: fields.department,
    phone: fields.phone,
    phoneDigits: phoneDigitsOf(fields.phone),
    url: fields.url,
    sourceUrl: fields.sourceUrl,
    postalCode: fields.postalCode,
    address: fields.address,
    prefecture: fields.prefecture ?? parts.prefecture,
    city: fields.city ?? parts.city,
    nearestStation: fields.nearestStation,
    walkMinutes: fields.walkMinutes,
    capital:
      fields.capital === undefined
        ? undefined
        : fields.capital === null
          ? null
          : BigInt(fields.capital),
    industry: fields.industry,
    customerType: fields.customerType,
    clientNo: fields.clientNo,
    listingStatus: fields.listingStatus,
    companyRank: fields.companyRank,
    parentName: fields.parentName,
    companyGroupId: fields.companyGroupId ?? null,
  };
}

const bulkEditInclude = {
  actor: userRefSelect,
  restoredBy: userRefSelect,
  items: { select: { company: { select: { id: true, name: true } } } },
} satisfies Prisma.CompanyBulkEditInclude;

function toBulkEditDto(
  row: Prisma.CompanyBulkEditGetPayload<{ include: typeof bulkEditInclude }>,
): BulkEditDto {
  return {
    id: row.id,
    actor: row.actor ? userRef(row.actor) : null,
    changes: row.changes as BulkEditDto['changes'],
    companyCount: row.companyCount,
    companies: row.items.map((item) => item.company),
    createdAt: iso(row.createdAt),
    restoredAt: row.restoredAt ? iso(row.restoredAt) : null,
    restoredBy: row.restoredBy ? userRef(row.restoredBy) : null,
    skippedCount: row.skippedCount,
  };
}

/** The columns one 一括修正 writes; derived columns follow the field they come from. */
function bulkWriteData(changes: BulkEditRequest['changes']) {
  const { capital, name, phone, address, ...rest } = changes;
  const parts = address === undefined ? null : splitJapaneseAddress(address);
  return {
    ...rest,
    ...(name ? { name, nameKey: normalizeCompanyName(name) } : {}),
    ...(phone === undefined ? {} : { phone, phoneDigits: phoneDigitsOf(phone) }),
    ...(address === undefined
      ? {}
      : {
          address,
          // Unless they are changed too, as on a single edit.
          prefecture: rest.prefecture ?? parts?.prefecture ?? null,
          city: rest.city ?? parts?.city ?? null,
        }),
    ...(capital === undefined ? {} : { capital: capital === null ? null : BigInt(capital) }),
  };
}

/** Bigints do not go into JSON: 資本金 is kept as a number there. */
function jsonValue(value: unknown): string {
  return JSON.stringify(typeof value === 'bigint' ? Number(value) : (value ?? null));
}

function toJson(values: Record<string, unknown>): Prisma.InputJsonObject {
  return JSON.parse(
    JSON.stringify(values, (_key, value: unknown) =>
      typeof value === 'bigint' ? Number(value) : value,
    ),
  ) as Prisma.InputJsonObject;
}

function pickColumns(company: Record<string, unknown>, columns: string[]): Record<string, unknown> {
  return Object.fromEntries(columns.map((column) => [column, company[column] ?? null]));
}

function restoreData(before: Record<string, unknown>): Prisma.CompanyUpdateInput {
  const { capital, ...rest } = before;
  return {
    ...rest,
    ...(capital === undefined
      ? {}
      : { capital: capital === null ? null : BigInt(capital as number) }),
  };
}

/** The company register (企業台帳) and the call-target list of ①. */
/** Address / name order is worked out in memory, for up to this many matches. */
const MAX_SORTED_COMPANIES = 30000;

const SEARCH_ORDER: Prisma.CompanyOrderByWithRelationInput[] = [
  { updatedAt: 'desc' },
  { id: 'asc' },
];

export class CompanyService {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly audit: AuditLogger,
    private readonly clock: Clock,
  ) {}

  /** `viewerId` is needed for "assigned to me today" (confirmed allocation). */
  async search(request: CompanySearchRequest, viewerId?: string): Promise<Page<CompanyListItem>> {
    const where = await this.searchWhere(request, viewerId);
    if (request.sort !== 'UPDATED') {
      const ids = await this.sortedIds(where, request.sort, request.sortDir);
      const pageIds = ids.slice(
        (request.page - 1) * request.pageSize,
        request.page * request.pageSize,
      );
      const rows = await this.prisma.company.findMany({
        where: { id: { in: pageIds } },
        include: listInclude,
      });
      const byId = new Map(rows.map((row) => [row.id, row]));
      return {
        items: await this.markMine(
          pageIds.flatMap((id) => {
            const row = byId.get(id);
            return row ? [this.toListItem(row)] : [];
          }),
          viewerId,
        ),
        total: ids.length,
        page: request.page,
        pageSize: request.pageSize,
      };
    }
    const [total, rows] = await Promise.all([
      this.prisma.company.count({ where }),
      this.prisma.company.findMany({
        where,
        include: listInclude,
        orderBy: SEARCH_ORDER,
        skip: (request.page - 1) * request.pageSize,
        take: request.pageSize,
      }),
    ]);
    return {
      items: await this.markMine(
        rows.map((row) => this.toListItem(row)),
        viewerId,
      ),
      total,
      page: request.page,
      pageSize: request.pageSize,
    };
  }

  /** Marks the companies in the viewer's confirmed call allocation for today (11/18). */
  private async markMine(items: CompanyListItem[], viewerId?: string): Promise<CompanyListItem[]> {
    if (!viewerId || items.length === 0) return items;
    const mine = await this.prisma.allocation.findMany({
      where: {
        companyId: { in: items.map((item) => item.id) },
        date: toDbDate(jstDate(this.clock.now())),
        kind: 'CALL',
        assigneeId: viewerId,
        status: 'CONFIRMED',
      },
      select: { companyId: true },
    });
    const ids = new Set(mine.map((row) => row.companyId));
    return items.map((item) => (ids.has(item.id) ? { ...item, mineToday: true } : item));
  }

  /** Every company the search finds, in the list's order (一括修正, 割り振り). */
  async searchIds(
    request: CompanySearchRequest,
    viewerId?: string,
  ): Promise<CompanySearchIdsResponse> {
    const where = await this.searchWhere(request, viewerId);
    if (request.sort !== 'UPDATED') {
      const ids = await this.sortedIds(where, request.sort, request.sortDir);
      return {
        ids: ids.slice(0, MAX_PICKED_COMPANIES),
        total: ids.length,
        capped: ids.length > MAX_PICKED_COMPANIES,
      };
    }
    const [total, rows] = await Promise.all([
      this.prisma.company.count({ where }),
      this.prisma.company.findMany({
        where,
        select: { id: true },
        orderBy: SEARCH_ORDER,
        take: MAX_PICKED_COMPANIES,
      }),
    ]);
    return { ids: rows.map((row) => row.id), total, capped: total > MAX_PICKED_COMPANIES };
  }

  /**
   * Every match in address or name order (テレマ 11/18). 都道府県 go north to south as usual
   * (not by character code), then 市区町村 and the rest in Japanese order; companies without an
   * address come last. Sorted here because that order cannot be asked of the database.
   */
  private async sortedIds(
    where: Prisma.CompanyWhereInput,
    sort: CompanySort,
    dir: 'asc' | 'desc' = 'asc',
  ): Promise<string[]> {
    const rows = await this.prisma.company.findMany({
      where,
      select: {
        id: true,
        name: true,
        prefecture: true,
        city: true,
        address: true,
        telemaIdNo: true,
        industry: true,
        office: true,
        department: true,
        phone: true,
        nearestStation: true,
        listName: true,
        callRecords: {
          orderBy: { calledAt: 'desc' },
          take: 1,
          select: {
            grade: true,
            resultCode: true,
            calledAt: true,
            telemarketer: { select: { name: true } },
          },
        },
        _count: { select: { callRecords: { where: { grade: { not: 'E' } } } } },
      },
      take: MAX_SORTED_COMPANIES,
    });
    const collator = new Intl.Collator('ja', { numeric: true });
    const sign = dir === 'desc' ? -1 : 1;
    const prefectureRank = (value: string | null) => {
      const index = value ? PREFECTURE_NAMES.indexOf(value) : -1;
      return index === -1 ? PREFECTURE_NAMES.length + (value ? 0 : 1) : index;
    };
    // Empty values last whatever the direction; the rest in Japanese order, numbers by value.
    const text = (a: string | null | undefined, b: string | null | undefined) => {
      if (!a || !b) return (a ? 0 : 1) - (b ? 0 : 1);
      return sign * collator.compare(a, b);
    };
    const num = (a: number | null, b: number | null) => {
      if (a === null || b === null) return (a === null ? 1 : 0) - (b === null ? 1 : 0);
      return sign * (a - b);
    };
    type Row = (typeof rows)[number];
    const last = (row: Row) => row.callRecords[0];
    const byName = (a: Row, b: Row) => collator.compare(a.name, b.name);
    const byPlace = (a: Row, b: Row) =>
      sign * (prefectureRank(a.prefecture) - prefectureRank(b.prefecture)) ||
      text(a.prefecture, b.prefecture) ||
      text(a.city, b.city);
    const compare: Record<Exclude<CompanySort, 'UPDATED'>, (a: Row, b: Row) => number> = {
      ADDRESS: (a, b) => byPlace(a, b) || text(a.address, b.address) || byName(a, b),
      ADDRESS_NAME: (a, b) => byPlace(a, b) || byName(a, b) || text(a.address, b.address),
      NAME: (a, b) => sign * byName(a, b) || byPlace(a, b),
      TELEMA_ID: (a, b) => text(a.telemaIdNo, b.telemaIdNo),
      INDUSTRY: (a, b) => text(a.industry, b.industry) || byName(a, b),
      OFFICE: (a, b) => text(a.office, b.office) || byName(a, b),
      DEPARTMENT: (a, b) => text(a.department, b.department) || byName(a, b),
      PHONE: (a, b) => text(a.phone, b.phone),
      STATION: (a, b) => text(a.nearestStation, b.nearestStation) || byName(a, b),
      GRADE: (a, b) => text(last(a)?.grade, last(b)?.grade) || byName(a, b),
      RESULT: (a, b) => text(last(a)?.resultCode, last(b)?.resultCode) || byName(a, b),
      LAST_CALL: (a, b) =>
        num(last(a)?.calledAt.getTime() ?? null, last(b)?.calledAt.getTime() ?? null) ||
        byName(a, b),
      CALL_COUNT: (a, b) => sign * (a._count.callRecords - b._count.callRecords) || byName(a, b),
      TELEMARKETER: (a, b) =>
        text(last(a)?.telemarketer.name, last(b)?.telemarketer.name) || byName(a, b),
      LIST: (a, b) => text(a.listName, b.listName) || byName(a, b),
    };
    const order = compare[sort as Exclude<CompanySort, 'UPDATED'>];
    return rows.sort((a, b) => order(a, b) || a.id.localeCompare(b.id)).map((row) => row.id);
  }

  private async searchWhere(
    request: CompanySearchRequest,
    viewerId?: string,
  ): Promise<Prisma.CompanyWhereInput> {
    const conditions = await Promise.all(request.conditions.map((c) => this.conditionToWhere(c)));
    const filters = conditions.filter((where): where is Prisma.CompanyWhereInput => where !== null);
    const where: Prisma.CompanyWhereInput = {
      AND: [
        request.nonTargetsOnly
          ? { isCallTarget: false }
          : request.callTargetsOnly
            ? { isCallTarget: true, flag: { not: CompanyFlag.Duplicate } }
            : {},
        request.assignedToMe && viewerId
          ? {
              allocations: {
                some: {
                  date: toDbDate(jstDate(this.clock.now())),
                  kind: 'CALL',
                  assigneeId: viewerId,
                  status: 'CONFIRMED',
                },
              },
            }
          : {},
        // The chosen sales area (11/17) always narrows, whatever the match. A city matches when
        // the company's city contains it (神戸市北区; 上郡町 in 赤穂郡上郡町).
        request.areas.length > 0
          ? {
              OR: request.areas.map((area) =>
                area.city
                  ? {
                      prefecture: area.prefecture,
                      // Older rows keep only 「神戸市」 as the city; the address has the ward.
                      OR: [{ city: { contains: area.city } }, { address: { contains: area.city } }],
                    }
                  : { prefecture: area.prefecture },
              ),
            }
          : {},
        filters.length === 0 ? {} : request.match === 'AND' ? { AND: filters } : { OR: filters },
        keywordWhere(request.keyword) ?? {},
      ],
    };
    return where;
  }

  async get(id: string): Promise<CompanyDetail> {
    const company = await this.prisma.company.findUnique({
      where: { id },
      include: {
        ...listInclude,
        formerNames: { orderBy: { changedAt: 'desc' } },
        flagMatch: { select: { id: true, name: true, phone: true } },
        importRows: {
          orderBy: { createdAt: 'desc' },
          include: { listImport: { select: { id: true, listName: true, purpose: true } } },
        },
        // Copies from later lists flagged against this company, not yet merged by a lead:
        // their list names count as this company's too (request 10/29 ③ リスト取り込み ②).
        flaggedBy: {
          where: { flag: CompanyFlag.Duplicate },
          select: {
            importRows: {
              include: { listImport: { select: { id: true, listName: true, purpose: true } } },
            },
          },
        },
      },
    });
    if (!company) {
      throw new NotFoundError();
    }
    const sameName = await this.prisma.company.findMany({
      where: { nameKey: company.nameKey, id: { not: company.id } },
      select: {
        id: true,
        name: true,
        office: true,
        department: true,
        phone: true,
        phoneDigits: true,
        parentId: true,
      },
      orderBy: { createdAt: 'asc' },
      take: 50,
    });
    const rootId = company.parentId ?? company.id;
    const groupMembers = await this.prisma.company.findMany({
      where: { OR: [{ id: rootId }, { parentId: rootId }], id: { not: company.id } },
      include: listInclude,
      orderBy: { createdAt: 'asc' },
      take: 100,
    });
    // The office table is shown for a company with one office too (12/9): its own アポ as well.
    const groupIds = [company.id, ...groupMembers.map((m) => m.id)];
    const groupAppointmentRows = await this.prisma.appointment.findMany({
      where: { companyId: { in: groupIds }, status: { not: 'CANCELLED' } },
      select: {
        id: true,
        companyId: true,
        startsAt: true,
        status: true,
        salesRep: userRefSelect,
      },
      orderBy: { startsAt: 'desc' },
    });
    const groupAppointments: Record<string, GroupAppointmentDto> = {};
    for (const row of groupAppointmentRows) {
      groupAppointments[row.companyId] ??= {
        id: row.id,
        startsAt: iso(row.startsAt),
        status: row.status,
        salesRep: userRef(row.salesRep),
      };
    }
    const grouped = new Set(groupMembers.map((member) => member.id));
    const refOf = (other: {
      id: string;
      name: string;
      office: string | null;
      department: string | null;
      phone: string | null;
    }) => ({
      id: other.id,
      name: other.name,
      office: other.office,
      department: other.department,
      phone: other.phone,
      isGroupRoot: other.id === rootId,
    });
    const avoided = company.phoneDigits
      ? await this.prisma.avoidPhone.findUnique({
          where: { phoneDigits: company.phoneDigits },
          include: { createdBy: userRefSelect },
        })
      : null;
    return {
      ...this.toListItem(company),
      department: company.department,
      walkMinutes: company.walkMinutes,
      postalCode: company.postalCode,
      url: company.url,
      sourceUrl: company.sourceUrl,
      address: company.address,
      nearestStation: company.nearestStation,
      clientNo: company.clientNo,
      telemaIdNo: company.telemaIdNo,
      listingStatus: company.listingStatus,
      parentName: company.parentName,
      telemaMemo: company.telemaMemo,
      companyGroupId: company.companyGroupId,
      extra: (company.extra as Record<string, string> | null) ?? null,
      formerNames: company.formerNames.map((former) => former.name),
      avoided: avoided
        ? { by: userRef(avoided.createdBy), at: iso(avoided.createdAt), source: avoided.source }
        : null,
      groupMembers: groupMembers.map((member) => ({
        ...refOf(member),
        row: this.toListItem(member),
      })),
      groupAppointments,
      sameNameCompanies: sameName.filter((other) => !grouped.has(other.id)).map(refOf),
      similarNumbers: sameName
        .filter((other) => isSimilarNumber(other.phoneDigits, company.phoneDigits))
        .map(({ id: otherId, name, phone }) => ({ id: otherId, name, phone })),
      flagMatches: company.flagMatch ? [company.flagMatch] : [],
      imports: [
        ...company.importRows,
        ...company.flaggedBy.flatMap((copy) =>
          copy.importRows.map((row) => ({ ...row, status: ListImportRowStatus.Duplicate })),
        ),
      ]
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
        .map((row) => ({
          listImportId: row.listImport.id,
          listName: row.listImport.listName,
          purpose: row.listImport.purpose,
          rowNumber: row.rowNumber,
          status: row.status,
          importedAt: iso(row.createdAt),
        })),
      updatedAt: iso(company.updatedAt),
    };
  }

  /**
   * 別の事業所・支店 (answer 11/10 No.10, No.11): a new company learned about during a call
   * on another one. Refused when the phone number is registered already or on the 回避 list;
   * with the same name it joins the company's group, and it is on the call list straight away.
   */
  async createOffice(
    actor: Actor,
    fromId: string,
    input: CreateOfficeFields,
  ): Promise<CompanyDetail> {
    const from = await this.prisma.company.findUnique({
      where: { id: fromId },
      select: { id: true, nameKey: true, parentId: true, listName: true, autoAllocate: true },
    });
    if (!from) {
      throw new NotFoundError();
    }
    const data = companyWriteData(input);
    const digits = data.phoneDigits;
    if (!digits) {
      throw new ValidationError({ phone: ['required'] });
    }
    const registered = await this.prisma.company.findFirst({
      where: { phoneDigits: digits },
      select: { id: true, name: true, office: true },
      orderBy: { createdAt: 'asc' },
    });
    if (registered) {
      throw new ConflictError({
        reason: 'phone_registered',
        companyId: registered.id,
        companyName: registered.name,
        office: registered.office,
      } satisfies CreateOfficeConflict);
    }
    const avoided = await this.prisma.avoidPhone.findUnique({
      where: { phoneDigits: digits },
      select: { companyName: true },
    });
    if (avoided) {
      throw new ConflictError({
        reason: 'phone_avoided',
        companyName: avoided.companyName,
      } satisfies CreateOfficeConflict);
    }
    const created = await this.prisma.company.create({
      data: {
        ...data,
        listName: from.listName,
        isCallTarget: true,
        autoAllocate: from.autoAllocate,
        // Same company name: shown together with the company it was found on.
        parentId: data.nameKey === from.nameKey ? (from.parentId ?? from.id) : null,
        createdById: actor.id,
      },
      select: { id: true, parentId: true },
    });
    await this.audit.record({
      action: AuditAction.CompanyCreated,
      actorUserId: actor.id,
      targetType: 'company',
      targetId: created.id,
      after: { ...auditShape({ ...data, listName: from.listName }), foundOn: from.id },
    });
    return this.get(created.id);
  }

  async update(actor: Actor, id: string, input: UpdateCompanyRequest): Promise<CompanyDetail> {
    const before = await this.prisma.company.findUnique({ where: { id } });
    if (!before) {
      throw new NotFoundError();
    }
    if (before.updatedAt.toISOString() !== new Date(input.expectedUpdatedAt).toISOString()) {
      throw new VersionConflictError();
    }
    const data = companyWriteData(input);
    await this.prisma.$transaction(async (tx) => {
      await tx.company.update({ where: { id }, data });
      // Renamed companies keep the former name for search and duplicate checks (spec §7).
      if (before.name !== input.name) {
        await tx.companyFormerName.create({
          data: { companyId: id, name: before.name, nameKey: before.nameKey },
        });
      }
    });
    await this.audit.record({
      action: AuditAction.CompanyUpdated,
      actorUserId: actor.id,
      targetType: 'company',
      targetId: id,
      before: auditShape(before),
      after: auditShape({ ...before, ...data }),
    });
    return this.get(id);
  }

  async updateTelemaMemo(
    actor: Actor,
    id: string,
    telemaMemo: string | null,
  ): Promise<CompanyDetail> {
    const before = await this.prisma.company.findUnique({
      where: { id },
      select: { telemaMemo: true },
    });
    if (!before) {
      throw new NotFoundError();
    }
    await this.prisma.company.update({ where: { id }, data: { telemaMemo } });
    await this.audit.record({
      action: AuditAction.CompanyUpdated,
      actorUserId: actor.id,
      targetType: 'company',
      targetId: id,
      before: { telemaMemo: before.telemaMemo },
      after: { telemaMemo },
    });
    return this.get(id);
  }

  async listFlagged(): Promise<CompanyDetail[]> {
    const rows = await this.prisma.company.findMany({
      where: { flag: { not: CompanyFlag.None } },
      orderBy: { createdAt: 'desc' },
      take: 500,
      select: { id: true },
    });
    return Promise.all(rows.map((row) => this.get(row.id)));
  }

  /**
   * A lead decides how a duplicate / check flag is handled (spec §4). MERGE treats the row as the
   * company it matched: the list history and any records move there and the flagged copy goes away,
   * so one company keeps its history across lists. Returns the company that remains.
   */
  async resolveFlag(actor: Actor, id: string, input: ResolveFlagRequest): Promise<CompanyDetail> {
    const company = await this.prisma.company.findUnique({
      where: { id },
      include: {
        importRows: {
          orderBy: { createdAt: 'desc' },
          take: 1,
          select: { listImport: { select: { purpose: true } } },
        },
      },
    });
    if (!company) {
      throw new NotFoundError();
    }
    if (company.flag === CompanyFlag.None) {
      throw new InvalidStateError({ reason: 'not_flagged' });
    }
    if (input.action === 'MERGE') {
      return this.mergeInto(actor, company);
    }
    if (input.action === 'DEPARTMENT') {
      if (!company.flagMatchId) {
        throw new InvalidStateError({ reason: 'no_match' });
      }
      await this.groupDepartments(actor, company.flagMatchId, { companyIds: [company.id] });
    }
    const kept = input.action === 'KEEP' || input.action === 'DEPARTMENT';
    const callable = kept && company.importRows[0]?.listImport.purpose === 'CALL_REQUEST';
    await this.prisma.company.update({
      where: { id },
      data: {
        flag: CompanyFlag.None,
        isCallTarget: kept ? callable || company.isCallTarget : false,
      },
    });
    await this.audit.record({
      action: AuditAction.CompanyFlagResolved,
      actorUserId: actor.id,
      targetType: 'company',
      targetId: id,
      before: { flag: company.flag, isCallTarget: company.isCallTarget },
      after: { flag: CompanyFlag.None, action: input.action },
    });
    return this.get(id);
  }

  /**
   * 一括修正 (Sano 11/2): the same change to the chosen companies, one transaction. The previous
   * values of every column written are kept per company so that it can be undone.
   */
  async bulkEdit(actor: Actor, input: BulkEditRequest): Promise<BulkEditDto> {
    const { changes } = input;
    const data = bulkWriteData(changes);
    const columns = Object.keys(data);
    const companies = await this.prisma.company.findMany({
      where: { id: { in: input.companyIds } },
    });
    if (companies.length === 0) throw new NotFoundError();
    const edit = await this.prisma.$transaction(async (tx) => {
      const created = await tx.companyBulkEdit.create({
        data: {
          actorId: actor.id,
          applied: toJson(data),
          changes: toJson(changes),
          companyCount: companies.length,
          items: {
            create: companies.map((company) => ({
              companyId: company.id,
              before: toJson(pickColumns(company, columns)),
            })),
          },
        },
      });
      await tx.company.updateMany({
        where: { id: { in: companies.map((company) => company.id) } },
        data,
      });
      // Renamed companies keep the former name, as with a single edit (spec §7).
      if (data.name) {
        await tx.companyFormerName.createMany({
          data: companies
            .filter((company) => company.name !== data.name)
            .map((company) => ({
              companyId: company.id,
              name: company.name,
              nameKey: company.nameKey,
            })),
        });
      }
      return created;
    });
    await this.audit.record({
      action: AuditAction.CompanyBulkEdited,
      actorUserId: actor.id,
      targetType: 'company_bulk_edit',
      targetId: edit.id,
      after: toJson(changes),
      metadata: { companyIds: companies.map((company) => company.id) },
    });
    return this.bulkEditDto(edit.id);
  }

  async listBulkEdits(): Promise<BulkEditDto[]> {
    const rows = await this.prisma.companyBulkEdit.findMany({
      orderBy: { createdAt: 'desc' },
      take: 50,
      include: bulkEditInclude,
    });
    return rows.map(toBulkEditDto);
  }

  /**
   * Puts the previous values back. A company where someone has since changed one of these fields
   * is left alone and counted: their later work is not overwritten.
   */
  async restoreBulkEdit(actor: Actor, id: string): Promise<BulkEditDto> {
    const edit = await this.prisma.companyBulkEdit.findUnique({
      where: { id },
      include: { items: { include: { company: true } } },
    });
    if (!edit) throw new NotFoundError();
    if (edit.restoredAt) throw new InvalidStateError({ reason: 'already_restored' });
    const applied = edit.applied as Record<string, unknown>;
    const columns = Object.keys(applied);
    const untouched = edit.items.filter((item) =>
      columns.every(
        (column) =>
          jsonValue((item.company as Record<string, unknown>)[column]) ===
          jsonValue(applied[column]),
      ),
    );
    await this.prisma.$transaction(async (tx) => {
      for (const item of untouched) {
        await tx.company.update({
          where: { id: item.companyId },
          data: restoreData(item.before as Record<string, unknown>),
        });
        // The former name this edit recorded is the current name again.
        const before = item.before as { name?: string };
        if (before.name && before.name !== applied.name) {
          await tx.companyFormerName.deleteMany({
            where: {
              companyId: item.companyId,
              name: before.name,
              changedAt: { gte: edit.createdAt },
            },
          });
        }
      }
      await tx.companyBulkEdit.update({
        where: { id },
        data: {
          restoredAt: this.clock.now(),
          restoredById: actor.id,
          skippedCount: edit.items.length - untouched.length,
        },
      });
    });
    await this.audit.record({
      action: AuditAction.CompanyBulkRestored,
      actorUserId: actor.id,
      targetType: 'company_bulk_edit',
      targetId: id,
      metadata: {
        companyIds: untouched.map((item) => item.companyId),
        skipped: edit.items.length - untouched.length,
      },
    });
    return this.bulkEditDto(id);
  }

  private async bulkEditDto(id: string): Promise<BulkEditDto> {
    return toBulkEditDto(
      await this.prisma.companyBulkEdit.findUniqueOrThrow({
        where: { id },
        include: bulkEditInclude,
      }),
    );
  }

  /**
   * 架電対象 ⇄ 架電対象外 (request 11/2: lists registered for later are moved in when it is their
   * turn). Numbers on the 回避企業 list and unresolved duplicates never move in.
   */
  async setCallTargets(actor: Actor, input: SetCallTargetRequest): Promise<SetCallTargetResult> {
    const companies = await this.prisma.company.findMany({
      where: { id: { in: input.companyIds } },
      select: { id: true, phoneDigits: true, flag: true, isCallTarget: true },
    });
    let movable = companies.filter((company) => company.isCallTarget !== input.isCallTarget);
    if (input.isCallTarget) {
      const avoided = new Set(
        (
          await this.prisma.avoidPhone.findMany({
            where: {
              phoneDigits: {
                in: movable.flatMap((company) =>
                  company.phoneDigits ? [company.phoneDigits] : [],
                ),
              },
            },
            select: { phoneDigits: true },
          })
        ).map((entry) => entry.phoneDigits),
      );
      movable = movable.filter(
        (company) =>
          company.flag !== CompanyFlag.Duplicate &&
          !(company.phoneDigits && avoided.has(company.phoneDigits)),
      );
    }
    const ids = movable.map((company) => company.id);
    await this.prisma.company.updateMany({
      where: { id: { in: ids } },
      data: { isCallTarget: input.isCallTarget },
    });
    await this.audit.record({
      action: AuditAction.CompanyUpdated,
      actorUserId: actor.id,
      targetType: 'company',
      metadata: { companyIds: ids },
      after: { isCallTarget: input.isCallTarget },
    });
    const unchanged = companies.filter((c) => c.isCallTarget === input.isCallTarget).length;
    return { changed: ids.length, skipped: companies.length - unchanged - ids.length };
  }

  /**
   * Same name, another department or office (request 11/2): the companies are kept apart (each has
   * its own phone and call history) but grouped under one company, shown together on its page.
   */
  async groupDepartments(
    actor: Actor,
    id: string,
    input: GroupDepartmentsRequest,
  ): Promise<CompanyDetail> {
    const company = await this.prisma.company.findUnique({
      where: { id },
      select: { id: true, nameKey: true, parentId: true },
    });
    if (!company) {
      throw new NotFoundError();
    }
    const rootId = company.parentId ?? company.id;
    const others = await this.prisma.company.findMany({
      where: { id: { in: input.companyIds.filter((other) => other !== rootId) } },
      select: { id: true, nameKey: true },
    });
    if (others.some((other) => other.nameKey !== company.nameKey)) {
      throw new ValidationError({ companyIds: ['different_name'] });
    }
    const ids = others.map((other) => other.id);
    await this.prisma.$transaction([
      // A company that headed its own group brings its departments along.
      this.prisma.company.updateMany({
        where: { parentId: { in: ids } },
        data: { parentId: rootId },
      }),
      this.prisma.company.updateMany({ where: { id: { in: ids } }, data: { parentId: rootId } }),
    ]);
    await this.audit.record({
      action: AuditAction.CompanyUpdated,
      actorUserId: actor.id,
      targetType: 'company',
      targetId: rootId,
      metadata: { groupedDepartments: ids },
    });
    return this.get(id);
  }

  /** Takes one company out of its group. */
  async ungroup(actor: Actor, id: string): Promise<CompanyDetail> {
    const company = await this.prisma.company.findUnique({
      where: { id },
      select: { id: true, parentId: true },
    });
    if (!company) {
      throw new NotFoundError();
    }
    if (company.parentId) {
      await this.prisma.company.update({ where: { id }, data: { parentId: null } });
    } else {
      // The head of the group leaves: the oldest department heads it instead.
      const [next, ...rest] = await this.prisma.company.findMany({
        where: { parentId: id },
        orderBy: { createdAt: 'asc' },
        select: { id: true },
      });
      if (next) {
        await this.prisma.$transaction([
          this.prisma.company.update({ where: { id: next.id }, data: { parentId: null } }),
          this.prisma.company.updateMany({
            where: { id: { in: rest.map((r) => r.id) } },
            data: { parentId: next.id },
          }),
        ]);
      }
    }
    await this.audit.record({
      action: AuditAction.CompanyUpdated,
      actorUserId: actor.id,
      targetType: 'company',
      targetId: id,
      before: { parentId: company.parentId },
      after: { parentId: null },
    });
    return this.get(id);
  }

  private async mergeInto(
    actor: Actor,
    company: { id: string; name: string; flag: CompanyFlag; flagMatchId: string | null },
  ): Promise<CompanyDetail> {
    const targetId = company.flagMatchId;
    if (!targetId) {
      throw new InvalidStateError({ reason: 'no_match' });
    }
    const moved = await this.prisma.$transaction(async (tx) => {
      const from = { companyId: company.id };
      const to = { companyId: targetId };
      const counts = {
        importRows: (await tx.listImportRow.updateMany({ where: from, data: to })).count,
        callRecords: (await tx.callRecord.updateMany({ where: from, data: to })).count,
        appointments: (await tx.appointment.updateMany({ where: from, data: to })).count,
        allocations: (await tx.allocation.updateMany({ where: from, data: to })).count,
        formerNames: (await tx.companyFormerName.updateMany({ where: from, data: to })).count,
      };
      await tx.company.updateMany({
        where: { parentId: company.id },
        data: { parentId: targetId },
      });
      await tx.company.updateMany({
        where: { flagMatchId: company.id },
        data: { flagMatchId: targetId },
      });
      await tx.company.delete({ where: { id: company.id } });
      return counts;
    });
    await this.audit.record({
      action: AuditAction.CompanyMerged,
      actorUserId: actor.id,
      targetType: 'company',
      targetId,
      before: { mergedCompanyId: company.id, name: company.name, flag: company.flag },
      after: { companyId: targetId, moved },
    });
    return this.get(targetId);
  }

  /** Cities registered so far, to pick from when searching by address. */
  async cityNames(): Promise<string[]> {
    const rows = await this.prisma.company.findMany({
      where: { city: { not: null } },
      distinct: ['city'],
      orderBy: { city: 'asc' },
      select: { city: true },
    });
    return rows.flatMap((row) => (row.city ? [row.city] : []));
  }

  async listNames(): Promise<string[]> {
    const rows = await this.prisma.company.findMany({
      where: { listName: { not: null } },
      distinct: ['listName'],
      select: { listName: true },
      orderBy: { listName: 'asc' },
      take: 500,
    });
    return rows.flatMap((row) => (row.listName ? [row.listName] : []));
  }

  private toListItem(row: CompanyWithLastCall): CompanyListItem {
    const last = row.callRecords[0];
    return {
      id: row.id,
      name: row.name,
      createdAt: iso(row.createdAt),
      office: row.office,
      telemaIdNo: row.telemaIdNo,
      department: row.department,
      address: row.address,
      nearestStation: row.nearestStation,
      callCount: row._count.callRecords,
      phone: row.phone,
      prefecture: row.prefecture,
      city: row.city,
      industry: row.industry,
      customerType: row.customerType,
      listName: row.listName,
      flag: row.flag,
      companyRank: row.companyRank,
      capital: row.capital === null ? null : Number(row.capital),
      isCallTarget: row.isCallTarget,
      lastCall: last
        ? {
            calledAt: iso(last.calledAt),
            grade: last.grade,
            resultCode: last.resultCode,
            telemarketer: userRef(last.telemarketer),
            avoidUntil: dateOnly(last.avoidUntil),
          }
        : null,
      nextCallDate: dateOnly(last?.nextCallDate ?? null),
    };
  }

  private async conditionToWhere(
    condition: CompanyFilterCondition,
  ): Promise<Prisma.CompanyWhereInput | null> {
    const value = condition.value.trim();
    // A condition holds one value or several picks; a company matches any of them.
    const picks = condition.values.length > 0 ? condition.values : value ? [value] : [];
    const words = picks.filter((pick) => pick !== BLANK_VALUE);
    const blank = picks.includes(BLANK_VALUE);
    /** Equal to one of the picks, or empty when 「空白」 is picked. */
    const exactly = (field: 'industry' | 'companyRank' | 'prefecture' | 'customerType') =>
      picks.length === 0
        ? null
        : {
            OR: [
              { [field]: { in: words } },
              ...(blank ? [{ [field]: null }, { [field]: '' }] : []),
            ],
          };
    /** Contains one of the picks, in any of these fields. */
    const containing = (
      ...fields: ('office' | 'department' | 'address' | 'city' | 'prefecture')[]
    ) =>
      picks.length === 0
        ? null
        : {
            OR: [
              ...words.flatMap((word) =>
                fields.map((field) => ({
                  [field]: { contains: word, mode: 'insensitive' as const },
                })),
              ),
              ...(blank ? [{ [fields[0] as string]: null }, { [fields[0] as string]: '' }] : []),
            ],
          };
    switch (condition.field) {
      case 'name': {
        if (!value) return null;
        const key = normalizeCompanyName(value);
        return {
          OR: [
            { nameKey: { contains: key } },
            { name: { contains: value, mode: 'insensitive' } },
            { formerNames: { some: { nameKey: { contains: key } } } },
          ],
        };
      }
      case 'prefecture':
        return exactly('prefecture');
      case 'city':
        return containing('city');
      case 'industry':
        return exactly('industry');
      case 'office':
        return containing('office');
      case 'department':
        return containing('department');
      case 'address':
        // 「大阪市」「神戸市」: the city is also kept apart from the written address.
        return containing('address', 'city', 'prefecture');
      case 'postalCode':
        return value
          ? {
              OR: [
                { postalCode: { contains: value } },
                { postalCode: { contains: value.replace(/\D/g, '') || value } },
              ],
            }
          : null;
      case 'nearestStation':
        return value ? { nearestStation: { contains: value, mode: 'insensitive' } } : null;
      case 'phone': {
        if (!value) return null;
        const digits = phoneDigitsOf(value);
        return {
          OR: [
            { phone: { contains: value } },
            ...(digits ? [{ phoneDigits: { contains: digits } }] : []),
          ],
        };
      }
      case 'remarks': {
        if (!value) return null;
        const has = { contains: value, mode: 'insensitive' as const };
        return {
          OR: [
            { telemaMemo: has },
            { callRecords: { some: { OR: [{ notes: has }, { resultDetail: has }] } } },
          ],
        };
      }
      case 'salesRep': {
        const ids = words.filter((id) => /^[0-9a-f-]{36}$/i.test(id));
        return ids.length > 0 ? { appointments: { some: { salesRepId: { in: ids } } } } : null;
      }
      case 'visitDate': {
        const range = dateRange(value);
        if (!range) return null;
        return {
          appointments: {
            some: {
              status: { not: 'CANCELLED' },
              startsAt: {
                ...(range.from ? { gte: jstDayStart(range.from) } : {}),
                ...(range.to ? { lt: jstDayStart(nextDay(range.to)) } : {}),
              },
            },
          },
        };
      }
      case 'capital': {
        const { from, to } = splitRange(value);
        const low = /^\d{1,15}$/.test(from) ? BigInt(from) : null;
        const high = /^\d{1,15}$/.test(to) ? BigInt(to) : null;
        if (low === null && high === null) return null;
        return {
          capital: {
            ...(low !== null ? { gte: low } : {}),
            ...(high !== null ? { lte: high } : {}),
          },
        };
      }
      case 'headOffice':
        return { office: { contains: '本社' } };
      case 'visitCancelled':
        return { appointments: { some: { status: 'CANCELLED' } } };
      case 'listName':
        // A company can be on several lists; its own listName is the first one.
        return value
          ? {
              OR: [
                { listName: { contains: value, mode: 'insensitive' } },
                {
                  importRows: {
                    some: { listImport: { listName: { contains: value, mode: 'insensitive' } } },
                  },
                },
              ],
            }
          : null;
      case 'customerType':
        return exactly('customerType');
      case 'flag':
        return words.length > 0 ? { flag: { in: words as CompanyFlag[] } } : null;
      case 'neverCalled':
        return { callRecords: { none: {} } };
      case 'lastGrade': {
        if (picks.length === 0) return null;
        // A grade (「B」) or a result under it (「B-01」); 空白 = not called yet.
        const ids = await this.companyIdsByLatestCall(
          Prisma.sql`(grade = ANY(${words}::text[]) OR result_code = ANY(${words}::text[]))`,
        );
        return {
          OR: [{ id: { in: ids } }, ...(blank ? [{ callRecords: { none: {} } }] : [])],
        };
      }
      case 'companyRank':
        return exactly('companyRank');
      case 'telemarketer': {
        const people = words.filter((id) => /^[0-9a-f-]{36}$/i.test(id));
        if (people.length === 0) return null;
        const ids = await this.companyIdsByLatestCall(
          Prisma.sql`telemarketer_id = ANY(${people}::uuid[])`,
        );
        return { id: { in: ids } };
      }
      case 'telemaIdNo': {
        const { from, to } = splitRange(value);
        const low = /^\d{1,15}$/.test(from) ? BigInt(from) : null;
        const high = /^\d{1,15}$/.test(to) ? BigInt(to) : null;
        if (low === null && high === null) {
          return from ? { telemaIdNo: { contains: from } } : null;
        }
        const bounds = [
          Prisma.sql`telema_id_no ~ '^[0-9]{1,15}$'`,
          ...(low !== null ? [Prisma.sql`telema_id_no::bigint >= ${low}`] : []),
          ...(high !== null ? [Prisma.sql`telema_id_no::bigint <= ${high}`] : []),
        ];
        const rows = await this.prisma.$queryRaw<{ id: string }[]>`
          SELECT id FROM companies WHERE ${Prisma.join(bounds, ' AND ')}`;
        return { id: { in: rows.map((row) => row.id) } };
      }
      case 'lastCallDate': {
        const range = dateRange(value);
        if (!range) return null;
        const day = Prisma.sql`(called_at AT TIME ZONE 'Asia/Tokyo')::date`;
        const ids = await this.companyIdsByLatestCall(
          Prisma.join(
            [
              ...(range.from ? [Prisma.sql`${day} >= ${toDbDate(range.from)}`] : []),
              ...(range.to ? [Prisma.sql`${day} <= ${toDbDate(range.to)}`] : []),
            ],
            ' AND ',
          ),
        );
        return { id: { in: ids } };
      }
      case 'nextCallDate': {
        const range = dateRange(value);
        if (!range) return null;
        const ids = await this.companyIdsByLatestCall(
          Prisma.join(
            [
              ...(range.from ? [Prisma.sql`next_call_date >= ${toDbDate(range.from)}`] : []),
              ...(range.to ? [Prisma.sql`next_call_date <= ${toDbDate(range.to)}`] : []),
            ],
            ' AND ',
          ),
        );
        return { id: { in: ids } };
      }
      case 'importedDate': {
        const range = dateRange(value);
        if (!range) return null;
        return {
          importRows: {
            some: {
              listImport: {
                createdAt: {
                  ...(range.from ? { gte: jstDayStart(range.from) } : {}),
                  ...(range.to ? { lt: jstDayStart(nextDay(range.to)) } : {}),
                },
              },
            },
          },
        };
      }
      case 'nextCallDue': {
        const date = /^\d{4}-\d{2}-\d{2}$/.test(value)
          ? value
          : new Date().toISOString().slice(0, 10);
        const ids = await this.companyIdsByLatestCall(
          Prisma.sql`next_call_date <= ${toDbDate(date)}`,
        );
        return { id: { in: ids } };
      }
    }
  }

  /** Companies whose most recent call record matches the predicate. */
  private async companyIdsByLatestCall(predicate: Prisma.Sql): Promise<string[]> {
    const rows = await this.prisma.$queryRaw<{ company_id: string }[]>`
      SELECT company_id FROM (
        SELECT DISTINCT ON (company_id)
          company_id, grade, result_code, next_call_date, telemarketer_id, called_at
        FROM call_records
        ORDER BY company_id, called_at DESC
      ) latest
      WHERE ${predicate}`;
    return rows.map((row) => row.company_id);
  }
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** A 「from~to」 day range; null when neither side is a date. */
function dateRange(value: string): { from: string | null; to: string | null } | null {
  const { from, to } = splitRange(value);
  const range = { from: DATE.test(from) ? from : null, to: DATE.test(to) ? to : null };
  return range.from || range.to ? range : null;
}

/** 00:00 JST of a day. */
function jstDayStart(date: string): Date {
  return new Date(`${date}T00:00:00+09:00`);
}

function nextDay(date: string): string {
  const next = new Date(`${date}T00:00:00Z`);
  next.setUTCDate(next.getUTCDate() + 1);
  return next.toISOString().slice(0, 10);
}
