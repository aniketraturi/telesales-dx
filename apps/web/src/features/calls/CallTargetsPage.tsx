import {
  CompanyFlag,
  COMPANY_SORT_LABELS,
  COMPANY_SORTS,
  MENU_SORTS,
  type CompanySort,
  type BulkEditDto,
  type CompanyListItem,
  formatCapital,
  MAX_PICKED_COMPANIES,
  gradeOfResult,
  INDUSTRIES,
  OptionCategory,
  Permission,
  Role,
} from '@telesales/shared';
import { useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { paths } from '@/app/paths';
import { useViewState } from '@/lib/viewState';
import { useIsPhone } from '@/lib/useMediaQuery';
import { AreaPicker } from './AreaPicker';
import { useCompanyFocus, useSalesPanel } from './SalesPanel';
import { CalendarDays, ListChecks, X } from 'lucide-react';
import { StickyExtra } from '@/components/ui/StickyTop';
import { Button } from '@/components/ui/Button';
import { MenuButton, menuItemClass, menuItemDisabled } from '@/components/ui/MenuButton';
import { EmptyState } from '@/components/ui/EmptyState';
import { Pagination } from '@/components/ui/Pagination';
import { QueryState } from '@/components/ui/QueryState';
import { Table, Td, Th } from '@/components/ui/Table';
import { usePermission } from '@/features/auth/hooks/usePermission';
import { useCurrentUser } from '@/features/auth/hooks/useSession';
import { useOptionList, usePeople } from '@/features/reference/useReference';
import { cn } from '@/components/ui/cn';
import { Segmented } from '@/components/ui/Segmented';
import { Select } from '@/components/ui/Select';
import { errorMessageOf } from '@/lib/api/errorMessage';
import { formatDate, formatDateKanji, formatDateTime, todayJst } from '@/lib/format';
import {
  useCityNames,
  useCompanySearch,
  useRestoreBulkEdit,
  useSearchIds,
  useSetCallTargets,
} from './api';
import { AssignDialog } from './AssignDialog';
import { CallSheet } from './CallSheet';
import { BulkEditDialog, BulkEditHistoryDialog } from './BulkEditDialog';
import { FlagBadge, GradeBadge, SAreaBadge } from './CallBadges';
import {
  CallTargetFilters,
  type CallList,
  type Choice,
  type FilterChip,
  type FilterField,
} from './CallTargetFilters';

/** Call target list with AND / OR filters (spec §6). */
/** 事業所名 words offered in 詳細検索 (本社＋支社＋工場 …); anything else can be typed. */
const OFFICE_WORDS = ['本社', '支社', '支店', '営業所', '事業所', '工場', '研究所', '出張所'];

export function CallTargetsPage() {
  const [params] = useSearchParams();
  const initialList = params.get('list');
  // The search and filters come back after opening a company and pressing 戻る (11/18). A link
  // that asks for a particular list (?list=, ?targets=, ?mine=) starts from that instead.
  const fresh = Boolean(initialList || params.get('targets') || params.get('mine'));
  const [name, setName] = useViewState('calls.name', '', { fresh });
  const [keyword, setKeyword] = useViewState('calls.keyword', '', { fresh });
  const [chips, setChips] = useViewState<FilterChip[]>(
    'calls.chips',
    initialList ? [{ key: 1, field: 'listName', value: initialList, values: [] }] : [],
    { fresh },
  );
  const [match, setMatch] = useViewState<'AND' | 'OR'>('calls.match', 'AND', { fresh });
  const [list, setList] = useViewState<CallList>(
    'calls.list',
    params.get('targets') === 'later' ? 'NON_TARGETS' : 'TARGETS',
    { fresh },
  );
  const canImport = usePermission(Permission.ImportLists);
  const isAdmin = usePermission(Permission.Administer);
  const canMove = canImport || isAdmin;
  // Leaders and admins, as with moving companies: it changes many at once, phone numbers too.
  const canBulkEdit = canMove;
  // 検索結果をテレマに割り振る (answer 11/10 No.5 ②): whoever confirms the allocation.
  const canAssign = usePermission(Permission.ConfirmAllocation) || isAdmin;
  const [assignOpen, setAssignOpen] = useState(false);
  const pickAll = useSearchIds();
  const [bulkOpen, setBulkOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [lastBulk, setLastBulk] = useState<BulkEditDto | null>(null);
  const restore = useRestoreBulkEdit();
  const [picked, setPicked] = useState<Set<string>>(() => new Set());
  const move = useSetCallTargets();
  // Today's confirmed allocation (priority 2); the home tile links here with ?mine=1.
  const [onlyMine, setOnlyMine] = useViewState('calls.onlyMine', params.get('mine') === '1', {
    fresh,
  });
  const [page, setPage] = useViewState('calls.page', 1, { fresh });
  // 並び替え (テレマ 11/18): by address (north to south), address then name, or name.
  const [sort, setSort] = useViewState<CompanySort>('calls.sort', 'UPDATED');
  const [sortDir, setSortDir] = useViewState<'asc' | 'desc'>('calls.sortDir', 'asc');
  // 架電用の一覧 (資料A, 11/18): every item in its own column, as telemarketing asked; the
  // grouped rows stay for everyone else. Telemarketers start with the 架電用 one.
  const me = useCurrentUser();
  // Phones (12/9) start with まとめて, shown as cards; 架電用 is still one tap away. Kept apart
  // from the wider screens' choice, so 架電用 picked on a PC does not follow onto a phone.
  const phone = useIsPhone();
  const [wideLayout, setWideLayout] = useViewState<'sheet' | 'cards'>(
    'calls.layout',
    me.roles.some((role) => role === Role.Telema || role === Role.TelemaLead) ? 'sheet' : 'cards',
  );
  const [phoneLayout, setPhoneLayout] = useViewState<'sheet' | 'cards'>(
    'calls.layout.phone',
    'cards',
  );
  const layout = phone ? phoneLayout : wideLayout;
  const setLayout = phone ? setPhoneLayout : setWideLayout;
  const grades = useOptionList(OptionCategory.CallGrade);
  const customerTypes = useOptionList(OptionCategory.CustomerType);
  const ranks = useOptionList(OptionCategory.CompanyRank);
  const results = useOptionList(OptionCategory.CallResult);
  const cities = useCityNames();
  const people = usePeople();
  const telemarketers = (people.data ?? []).filter((person) =>
    person.roles.some((role) => role === Role.Telema || role === Role.TelemaLead),
  );

  const salesReps = (people.data ?? []).filter((person) => person.roles.includes(Role.Sales));

  // The list follows the keyword box shortly after typing stops.
  useEffect(() => {
    const timer = setTimeout(() => {
      const next = name.trim();
      // Only a new keyword goes back to page 1 (coming back keeps the page you were on).
      if (next === keyword) return;
      setKeyword(next);
      setPage(1);
    }, 300);
    return () => clearTimeout(timer);
  }, [name, keyword, setKeyword, setPage]);
  const changed =
    <T,>(set: (value: T) => void) =>
    (value: T) => {
      set(value);
      setPage(1);
    };

  const areaPanel = useSalesPanel();
  const focus = useCompanyFocus(areaPanel);
  const conditions = chips.map((chip) => ({
    field: chip.field,
    value: chip.field === 'nextCallDue' ? todayJst() : chip.value,
    values: chip.values,
  }));
  const search = {
    keyword,
    conditions,
    match,
    callTargetsOnly: list === 'TARGETS',
    nonTargetsOnly: list === 'NON_TARGETS',
    assignedToMe: onlyMine,
    // The area chosen beside the list (a prefecture or city of the 営業担当表, 11/17).
    areas: focus.areas,
    sort,
    sortDir,
  };
  const query = useCompanySearch({ ...search, page, pageSize: 50 });

  const choicesOf = (field: FilterField): Choice[] => {
    // Each grade with its detailed results under it (request 11/2 ②).
    if (field === 'lastGrade')
      return grades.items.flatMap((g) => [
        { value: g.code, label: `${g.code}：${g.label}` },
        ...results.items
          .filter((result) => gradeOfResult(result.code) === g.code)
          .map((result) => ({ value: result.code, label: result.label, nested: true })),
      ]);
    if (field === 'industry') return INDUSTRIES.map((value) => ({ value, label: value }));
    if (field === 'office') return OFFICE_WORDS.map((value) => ({ value, label: value }));
    if (field === 'address') return (cities.data ?? []).map((value) => ({ value, label: value }));
    if (field === 'salesRep')
      return salesReps.map((person) => ({ value: person.id, label: person.name }));
    if (field === 'customerType') return customerTypes.selectOptions;
    if (field === 'companyRank') return ranks.selectOptions;
    if (field === 'telemarketer')
      return telemarketers.map((person) => ({ value: person.id, label: person.name }));
    if (field === 'flag')
      return [
        { value: CompanyFlag.Duplicate, label: '重複' },
        { value: CompanyFlag.NeedsCheck, label: '要確認' },
      ];
    return [];
  };

  const canMoveHere = canMove && list !== 'ALL';
  const canAssignHere = canAssign && list !== 'NON_TARGETS';
  const selectable = canMoveHere || canBulkEdit || canAssignHere;

  // The selection's actions: buttons on wider screens, one 「一括操作」 menu on phones (12/9).
  const selectionHint =
    picked.size > 0
      ? `${picked.size}件を選んでいます`
      : !canMoveHere
        ? '企業を選ぶと、まとめて修正・割り振りができます。'
        : list === 'NON_TARGETS'
          ? '架電を始める企業を選んで「架電対象にする」を押してください。'
          : '企業を選ぶと、まとめて修正・割り振り・架電対象外にできます。';
  const pickAllLabel = (total: number) =>
    total > MAX_PICKED_COMPANIES
      ? `検索結果の最初の${MAX_PICKED_COMPANIES.toLocaleString()}件を選ぶ`
      : `検索結果の${total.toLocaleString()}件をすべて選ぶ`;
  const pickAllResults = () =>
    pickAll.mutate(search, { onSuccess: (found) => setPicked(new Set(found.ids)) });
  const openHistory = () => {
    // It can be undone there; the shortcut here would go stale.
    setLastBulk(null);
    setHistoryOpen(true);
  };
  const moveLabel = list === 'NON_TARGETS' ? '架電対象にする' : '架電対象外にする';
  const movePicked = () =>
    move.mutate(
      { companyIds: [...picked], isCallTarget: list === 'NON_TARGETS' },
      { onSuccess: () => setPicked(new Set()) },
    );
  const pickPage = (items: CompanyListItem[], on: boolean) =>
    setPicked((current) => {
      const next = new Set(current);
      for (const item of items) {
        if (on) next.add(item.id);
        else next.delete(item.id);
      }
      return next;
    });

  return (
    <div className="flex flex-col gap-4">
      {/* Stays in the section's fixed top while the list scrolls (11/17). */}
      <StickyExtra>
        <CallTargetFilters
          name={name}
          onName={setName}
          chips={chips}
          onChips={changed(setChips)}
          match={match}
          onMatch={changed(setMatch)}
          list={list}
          onList={(value) => {
            setList(value);
            setPicked(new Set());
            setPage(1);
          }}
          onlyMine={onlyMine}
          onOnlyMine={changed(setOnlyMine)}
          choicesOf={choicesOf}
        />
        {areaPanel && areaPanel.mode !== 'closed' && (
          <div className="mt-2 flex items-center gap-2">
            <AreaPicker
              area={areaPanel.area}
              onArea={(next) => {
                areaPanel.setArea(next);
                setPage(1);
              }}
            />
            {focus.repName ? (
              <span className="flex min-w-0 items-center gap-1.5 border border-main-line bg-main-soft px-2 py-1 text-xs text-main">
                <span className="truncate font-bold">{focus.label}の企業を表示中</span>
                <button
                  type="button"
                  aria-label="営業での絞り込みをやめる"
                  title="営業での絞り込みをやめる"
                  onClick={() => {
                    areaPanel.setRepId('');
                    setPage(1);
                  }}
                  className="flex size-5 shrink-0 cursor-pointer items-center justify-center hover:bg-main-line/50"
                >
                  <X aria-hidden="true" className="size-3.5" />
                </button>
              </span>
            ) : (
              <span className="text-xs text-ink-sub">
                営業の予定で営業を選ぶと、その人の担当エリアの企業だけになります。
              </span>
            )}
          </div>
        )}
      </StickyExtra>

      <section
        aria-label="企業一覧"
        className="border border-line bg-surface shadow-(--shadow-card)"
      >
        <QueryState query={query}>
          {(data) =>
            data.items.length === 0 ? (
              <EmptyState mood="think">条件に合う企業はありません。</EmptyState>
            ) : (
              <>
                {selectable && (
                  <div className="flex flex-wrap items-center gap-3 border-b border-line bg-column px-4 py-2.5">
                    {/* Phones: this page's 「すべて選ぶ」 and one menu with every action. */}
                    <div className="flex w-full items-center gap-3 md:hidden">
                      {layout === 'cards' ? (
                        <label className="flex min-w-0 cursor-pointer items-center gap-2 text-sm">
                          <input
                            type="checkbox"
                            className="check-input"
                            checked={data.items.every((item) => picked.has(item.id))}
                            onChange={(event) => pickPage(data.items, event.target.checked)}
                          />
                          このページをすべて選ぶ
                        </label>
                      ) : (
                        picked.size > 0 && (
                          <span className="text-sm text-ink-sub">{selectionHint}</span>
                        )
                      )}
                      <MenuButton
                        label={picked.size > 0 ? `一括操作（${picked.size}件）` : '一括操作'}
                        icon={<ListChecks aria-hidden="true" className="size-4" />}
                        width={288}
                        className="ml-auto h-9"
                      >
                        {(close) => (
                          <>
                            <p className="border-b border-line px-4 py-2.5 text-xs text-ink-sub">
                              {selectionHint}
                            </p>
                            {picked.size < data.total && (
                              <button
                                type="button"
                                className={cn(menuItemClass, 'font-bold text-link')}
                                onClick={() => {
                                  pickAllResults();
                                  close();
                                }}
                              >
                                {pickAllLabel(data.total)}
                              </button>
                            )}
                            {picked.size > 0 && (
                              <button
                                type="button"
                                className={menuItemClass}
                                onClick={() => {
                                  setPicked(new Set());
                                  close();
                                }}
                              >
                                選ぶのをやめる
                              </button>
                            )}
                            <div className="my-1 border-t border-line" />
                            {canBulkEdit && (
                              <>
                                <button
                                  type="button"
                                  className={menuItemClass}
                                  onClick={() => {
                                    openHistory();
                                    close();
                                  }}
                                >
                                  一括修正の履歴
                                </button>
                                <button
                                  type="button"
                                  className={cn(menuItemClass, menuItemDisabled)}
                                  disabled={picked.size === 0}
                                  onClick={() => {
                                    setBulkOpen(true);
                                    close();
                                  }}
                                >
                                  一括修正
                                </button>
                              </>
                            )}
                            {canAssignHere && (
                              <button
                                type="button"
                                className={cn(menuItemClass, menuItemDisabled)}
                                disabled={picked.size === 0}
                                onClick={() => {
                                  setAssignOpen(true);
                                  close();
                                }}
                              >
                                テレマに割り振る
                              </button>
                            )}
                            {canMoveHere && (
                              <button
                                type="button"
                                className={cn(menuItemClass, menuItemDisabled)}
                                disabled={picked.size === 0 || move.isPending}
                                onClick={() => {
                                  movePicked();
                                  close();
                                }}
                              >
                                {moveLabel}
                              </button>
                            )}
                          </>
                        )}
                      </MenuButton>
                    </div>
                    <span className="text-sm text-ink-sub max-md:hidden">{selectionHint}</span>
                    {picked.size < data.total && (
                      <Button
                        size="sm"
                        variant="text"
                        className="max-md:hidden"
                        loading={pickAll.isPending}
                        onClick={pickAllResults}
                      >
                        {pickAllLabel(data.total)}
                      </Button>
                    )}
                    {picked.size > 0 && (
                      <Button
                        size="sm"
                        variant="text"
                        className="max-md:hidden"
                        onClick={() => setPicked(new Set())}
                      >
                        選ぶのをやめる
                      </Button>
                    )}
                    {pickAll.isError && (
                      <span className="text-sm text-danger">{errorMessageOf(pickAll.error)}</span>
                    )}
                    {lastBulk && (
                      <span className="flex flex-wrap items-center gap-2 text-sm text-success">
                        {`${lastBulk.companyCount}社を修正しました`}
                        <Button
                          size="sm"
                          variant="secondary"
                          loading={restore.isPending}
                          onClick={() =>
                            restore.mutate(lastBulk.id, { onSuccess: () => setLastBulk(null) })
                          }
                        >
                          元に戻す
                        </Button>
                      </span>
                    )}
                    {move.data && !move.isPending && (
                      <span className="text-sm text-success">
                        {`${move.data.changed}件を移しました`}
                        {move.data.skipped > 0 &&
                          `（回避企業・重複の${move.data.skipped}件は移していません）`}
                      </span>
                    )}
                    <div className="ml-auto flex flex-wrap items-center gap-2 max-md:hidden">
                      {canBulkEdit && (
                        <>
                          <Button size="sm" variant="secondary" onClick={openHistory}>
                            一括修正の履歴
                          </Button>
                          <Button
                            size="sm"
                            variant="secondary"
                            disabled={picked.size === 0}
                            onClick={() => setBulkOpen(true)}
                          >
                            一括修正
                          </Button>
                        </>
                      )}
                      {canAssignHere && (
                        <Button
                          size="sm"
                          variant="secondary"
                          disabled={picked.size === 0}
                          onClick={() => setAssignOpen(true)}
                        >
                          テレマに割り振る
                        </Button>
                      )}
                      {canMoveHere && (
                        <Button
                          size="sm"
                          variant={list === 'NON_TARGETS' ? 'primary' : 'secondary'}
                          disabled={picked.size === 0}
                          loading={move.isPending}
                          onClick={movePicked}
                        >
                          {moveLabel}
                        </Button>
                      )}
                    </div>
                  </div>
                )}
                <div className="flex flex-wrap items-center border-b border-line max-md:gap-3 max-md:px-4 max-md:py-2.5">
                  <label className="flex items-center gap-2 text-sm text-ink-sub max-md:min-w-0 max-md:flex-1 md:pl-4">
                    <span className="max-md:sr-only">並び替え</span>
                    <Select
                      size="sm"
                      aria-label="並び替え"
                      value={sort}
                      // The menu's 4 orders, plus the column now sorted by from the table headers.
                      options={COMPANY_SORTS.filter(
                        (value) => MENU_SORTS.includes(value) || value === sort,
                      ).map((value) => ({
                        value,
                        label: `${COMPANY_SORT_LABELS[value]}${
                          value === sort && sortDir === 'desc' ? '（逆順）' : ''
                        }`,
                      }))}
                      onChange={(event) => {
                        setSort(event.target.value as CompanySort);
                        setSortDir('asc');
                        setPage(1);
                      }}
                    />
                  </label>
                  <Segmented
                    size="sm"
                    aria-label="表示"
                    className="shrink-0 md:ml-3"
                    value={layout}
                    onChange={setLayout}
                    options={[
                      { value: 'sheet', label: '架電用' },
                      { value: 'cards', label: 'まとめて' },
                    ]}
                  />
                  <div className="min-w-0 flex-1 max-md:hidden">
                    <Pagination
                      page={data.page}
                      pageSize={data.pageSize}
                      total={data.total}
                      onChange={setPage}
                    />
                  </div>
                </div>
                {layout === 'sheet' ? (
                  <CallSheet
                    items={data.items}
                    sort={sort}
                    sortDir={sortDir}
                    onSort={(next, dir) => {
                      setSort(next);
                      setSortDir(dir);
                      setPage(1);
                    }}
                    gradeLabelOf={grades.labelOf}
                    resultLabelOf={results.labelOf}
                    picked={selectable ? picked : undefined}
                    setPicked={selectable ? setPicked : undefined}
                  />
                ) : (
                  <>
                    {/* Phones (12/9): one card per company; 「すべて選ぶ」 is in the selection line. */}
                    <ul className="divide-y divide-line md:hidden">
                      {data.items.map((company) => (
                        <CompanyCard
                          key={company.id}
                          company={company}
                          gradeLabel={grades.labelOf(company.lastCall?.grade)}
                          rankLabel={
                            company.companyRank ? ranks.labelOf(company.companyRank) : null
                          }
                          picked={selectable ? picked.has(company.id) : undefined}
                          onPick={(on) =>
                            setPicked((current) => {
                              const next = new Set(current);
                              if (on) next.add(company.id);
                              else next.delete(company.id);
                              return next;
                            })
                          }
                        />
                      ))}
                    </ul>
                    <div className="max-md:hidden">
                      <Table stickyHeader>
                        <thead>
                          <tr>
                            {selectable && (
                              <Th className="w-0 pl-4">
                                <input
                                  type="checkbox"
                                  className="check-input"
                                  aria-label="このページをすべて選ぶ"
                                  checked={data.items.every((item) => picked.has(item.id))}
                                  onChange={(event) =>
                                    setPicked((current) => {
                                      const next = new Set(current);
                                      for (const item of data.items) {
                                        if (event.target.checked) next.add(item.id);
                                        else next.delete(item.id);
                                      }
                                      return next;
                                    })
                                  }
                                />
                              </Th>
                            )}
                            <Th className={selectable ? undefined : 'pl-4'}>会社名</Th>
                            <Th>エリア</Th>
                            <Th className="max-md:hidden">業種・ランク・資本金</Th>
                            <Th className="max-xl:hidden">リスト名</Th>
                            <Th>最新の架電</Th>
                            <Th className="pr-4">B次回架電日</Th>
                          </tr>
                        </thead>
                        <tbody>
                          {data.items.map((company) => (
                            <CompanyRow
                              key={company.id}
                              company={company}
                              gradeLabel={grades.labelOf(company.lastCall?.grade)}
                              rankLabel={
                                company.companyRank ? ranks.labelOf(company.companyRank) : null
                              }
                              picked={selectable ? picked.has(company.id) : undefined}
                              onPick={(on) =>
                                setPicked((current) => {
                                  const next = new Set(current);
                                  if (on) next.add(company.id);
                                  else next.delete(company.id);
                                  return next;
                                })
                              }
                            />
                          ))}
                        </tbody>
                      </Table>
                    </div>
                  </>
                )}
                <div className="border-t border-line">
                  <Pagination
                    centeredOnPhone
                    page={data.page}
                    pageSize={data.pageSize}
                    total={data.total}
                    onChange={setPage}
                  />
                </div>
              </>
            )
          }
        </QueryState>
      </section>
      {bulkOpen && (
        <BulkEditDialog
          open
          companyIds={[...picked]}
          onClose={() => setBulkOpen(false)}
          onDone={(edit) => {
            setBulkOpen(false);
            setPicked(new Set());
            setLastBulk(edit);
          }}
        />
      )}
      {historyOpen && <BulkEditHistoryDialog open onClose={() => setHistoryOpen(false)} />}
      {assignOpen && <AssignDialog companyIds={[...picked]} onClose={() => setAssignOpen(false)} />}
    </div>
  );
}

/** One company; the whole row opens it (the name stays a real link for keyboards). */
function CompanyRow({
  company,
  gradeLabel,
  rankLabel,
  picked,
  onPick,
}: {
  company: CompanyListItem;
  rankLabel: string | null;
  gradeLabel: string;
  /** Shown with a checkbox when companies can be moved between the lists. */
  picked?: boolean;
  onPick: (on: boolean) => void;
}) {
  const navigate = useNavigate();
  const panel = useSalesPanel();
  const today = todayJst();
  const due = company.nextCallDate !== null && company.nextCallDate <= today;
  const open = (event: React.MouseEvent) => {
    if ((event.target as HTMLElement).closest('a,button,input,label')) return;
    if (window.getSelection()?.toString()) return;
    navigate(paths.company(company.id));
  };
  return (
    <tr
      onClick={open}
      className={cn(
        'cursor-pointer transition-colors duration-100 hover:bg-main-soft/60 [&>td]:py-2.5',
        // Today's own calls stand out in the list (テレマ 11/18).
        company.mineToday && 'bg-main-soft/40 shadow-[inset_3px_0_0_var(--color-main)]',
      )}
    >
      {picked !== undefined && (
        <Td className="pl-4">
          <input
            type="checkbox"
            className="check-input mt-1"
            aria-label={`${company.name}を選ぶ`}
            checked={picked}
            onChange={(event) => onPick(event.target.checked)}
          />
        </Td>
      )}
      <Td className={picked !== undefined ? undefined : 'pl-4'}>
        <div className="min-w-44">
          <div className="flex items-start gap-1.5">
            <Link
              to={paths.company(company.id)}
              className="font-bold text-link underline-offset-2 hover:underline"
            >
              {company.name}
            </Link>
            {company.mineToday && (
              <span className="shrink-0 border border-main-line bg-surface px-1.5 text-[11px] leading-5 font-bold whitespace-nowrap text-main">
                今日の担当
              </span>
            )}
            {/* Its rep's calendar beside the list, without leaving it (11/17). */}
            {panel && panel.mode !== 'closed' && (
              <button
                type="button"
                title="担当営業の予定を見る"
                aria-label={`${company.name}の担当営業の予定を見る`}
                onClick={() => panel.openFor({ id: company.id, name: company.name })}
                className="flex size-6 shrink-0 cursor-pointer items-center justify-center text-ink-sub hover:bg-main-soft hover:text-main max-md:hidden"
              >
                <CalendarDays aria-hidden="true" className="size-4" />
              </button>
            )}
          </div>
          <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-ink-sub">
            {company.office && <span>{company.office}</span>}
            {company.phone && (
              <span className="whitespace-nowrap tabular-nums">{company.phone}</span>
            )}
            <FlagBadge flag={company.flag} />
            <SAreaBadge prefecture={company.prefecture} />
          </div>
        </div>
      </Td>
      <Td className="whitespace-nowrap">
        {company.prefecture}
        {company.city && <span className="ml-1 text-ink-sub">{company.city}</span>}
      </Td>
      <Td className="max-w-44 max-md:hidden">
        <div className="truncate" title={company.industry ?? undefined}>
          {company.industry}
        </div>
        {(rankLabel || company.capital !== null) && (
          <div className="mt-0.5 flex flex-wrap items-center gap-x-2 text-xs text-ink-sub">
            {rankLabel && <span className="font-bold text-ink">{rankLabel}</span>}
            {company.capital !== null && (
              <span className="tabular-nums">{formatCapital(company.capital)}</span>
            )}
          </div>
        )}
      </Td>
      <Td className="max-xl:hidden">
        {company.listName && (
          <span
            title={company.listName}
            className="inline-block max-w-48 truncate border border-line bg-column px-1.5 py-0.5 align-top text-xs text-ink-sub"
          >
            {company.listName}
          </span>
        )}
      </Td>
      <Td className="min-w-40">
        <LastCall company={company} gradeLabel={gradeLabel} today={today} />
      </Td>
      <Td className="pr-4 whitespace-nowrap tabular-nums">
        {company.nextCallDate &&
          (due ? (
            <span className="flex flex-col items-start gap-1 font-bold text-warning-ink">
              {formatDate(company.nextCallDate)}
              <span className="bg-warning-soft px-1.5 py-0.5 text-[11px]">
                {company.nextCallDate === today ? '今日' : '過ぎています'}
              </span>
            </span>
          ) : (
            formatDate(company.nextCallDate)
          ))}
      </Td>
    </tr>
  );
}

/** 最新の架電: the result, when and by whom, and 架電回避 (the table row and the phone card). */
function LastCall({
  company,
  gradeLabel,
  today,
}: {
  company: CompanyListItem;
  gradeLabel: string;
  today: string;
}) {
  return company.lastCall ? (
    <div className="flex flex-col gap-0.5">
      <GradeBadge grade={company.lastCall.grade} label={gradeLabel} />
      <span className="text-xs text-ink-sub tabular-nums">
        <span className="whitespace-nowrap">{formatDateTime(company.lastCall.calledAt)}</span>・
        {company.lastCall.telemarketer.name}
      </span>
      {company.lastCall.avoidUntil && (
        <span
          className={cn(
            'w-fit px-1.5 py-0.5 text-[11px] font-bold tabular-nums',
            company.lastCall.avoidUntil >= today
              ? 'bg-warning-soft text-warning-ink'
              : 'bg-column text-ink-sub',
          )}
        >
          {company.lastCall.avoidUntil >= today
            ? `${formatDateKanji(company.lastCall.avoidUntil)}までは架電回避`
            : `${formatDateKanji(company.lastCall.avoidUntil)}まで架電回避（終了）`}
        </span>
      )}
    </div>
  ) : (
    <span className="inline-block border border-dashed border-line-strong px-1.5 py-0.5 text-xs text-ink-sub">
      未架電
    </span>
  );
}

/**
 * One company on a phone (まとめて, 12/9): everything its table row has, 業種・ランク・資本金 and
 * リスト名 too (hidden in the narrow table). The whole card opens the company.
 */
function CompanyCard({
  company,
  gradeLabel,
  rankLabel,
  picked,
  onPick,
}: {
  company: CompanyListItem;
  rankLabel: string | null;
  gradeLabel: string;
  picked?: boolean;
  onPick: (on: boolean) => void;
}) {
  const navigate = useNavigate();
  const today = todayJst();
  const due = company.nextCallDate !== null && company.nextCallDate <= today;
  const open = (event: React.MouseEvent) => {
    if ((event.target as HTMLElement).closest('a,button,input,label')) return;
    if (window.getSelection()?.toString()) return;
    navigate(paths.company(company.id));
  };
  return (
    <li
      onClick={open}
      className={cn(
        'flex cursor-pointer gap-3 px-4 py-3 transition-colors duration-100 hover:bg-main-soft/60',
        company.mineToday && 'bg-main-soft/40 shadow-[inset_3px_0_0_var(--color-main)]',
      )}
    >
      {picked !== undefined && (
        <input
          type="checkbox"
          className="check-input mt-1 shrink-0"
          aria-label={`${company.name}を選ぶ`}
          checked={picked}
          onChange={(event) => onPick(event.target.checked)}
        />
      )}
      <div className="flex min-w-0 flex-1 flex-col gap-1.5">
        <div className="flex items-start gap-1.5">
          <Link
            to={paths.company(company.id)}
            className="font-bold text-link underline-offset-2 hover:underline"
          >
            {company.name}
          </Link>
          {company.mineToday && (
            <span className="shrink-0 border border-main-line bg-surface px-1.5 text-[11px] leading-5 font-bold whitespace-nowrap text-main">
              今日の担当
            </span>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-ink-sub">
          {company.office && <span>{company.office}</span>}
          {company.phone && <span className="whitespace-nowrap tabular-nums">{company.phone}</span>}
          <FlagBadge flag={company.flag} />
          <SAreaBadge prefecture={company.prefecture} />
        </div>
        <div className="text-sm">
          {company.prefecture}
          {company.city && <span className="ml-1 text-ink-sub">{company.city}</span>}
        </div>
        {(company.industry || rankLabel || company.capital !== null) && (
          <div className="flex flex-wrap items-center gap-x-2 text-xs text-ink-sub">
            {company.industry && <span>{company.industry}</span>}
            {rankLabel && <span className="font-bold text-ink">{rankLabel}</span>}
            {company.capital !== null && (
              <span className="tabular-nums">{formatCapital(company.capital)}</span>
            )}
          </div>
        )}
        <LastCall company={company} gradeLabel={gradeLabel} today={today} />
        {company.listName && (
          <span className="w-fit max-w-full truncate border border-line bg-column px-1.5 py-0.5 text-xs text-ink-sub">
            {company.listName}
          </span>
        )}
        {company.nextCallDate && (
          <div className="flex flex-wrap items-center gap-2 text-xs tabular-nums">
            <span className="text-ink-sub">B次回架電日</span>
            <span className={cn(due && 'font-bold text-warning-ink')}>
              {formatDate(company.nextCallDate)}
            </span>
            {due && (
              <span className="bg-warning-soft px-1.5 py-0.5 text-[11px] font-bold text-warning-ink">
                {company.nextCallDate === today ? '今日' : '過ぎています'}
              </span>
            )}
          </div>
        )}
      </div>
    </li>
  );
}
