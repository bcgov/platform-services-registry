'use client';

import { Button, Menu, Pagination, Table } from '@mantine/core';
import { IconArrowsSort, IconChevronDown, IconSortAscending, IconSortDescending } from '@tabler/icons-react';
import Link from 'next/link';
import { useMemo, useState } from 'react';
import { getProviderLabel } from '@/constants/public-cloud';
import type { CentralCostReportRow } from '@/services/db/public-cloud-central-cost';
import {
  CENTRAL_COST_SIZES,
  type FiscalYearToDate,
  formatCad,
  formatMonthLabel,
  SIZE_SOURCE_LABELS,
} from './central-cost-rules';
import { SizeBadge, SizeSourceBadge, TargetStatusBadge } from './CentralCostDisplay';

type SortKey =
  | 'provider'
  | 'licencePlate'
  | 'name'
  | 'ministryCode'
  | 'lastActualCad'
  | 'forecastAvgCad'
  | 'sizingBasisCad'
  | 'size'
  | 'source'
  | 'monthlyCentralCostCad'
  | 'monthlyTotal'
  | 'toDate'
  | 'target';

const COLUMNS: Array<{ key: SortKey; label: string; numeric?: boolean }> = [
  { key: 'provider', label: 'Provider' },
  { key: 'licencePlate', label: 'Licence plate' },
  { key: 'name', label: 'Product name' },
  { key: 'ministryCode', label: 'Ministry' },
  { key: 'lastActualCad', label: 'Last actual', numeric: true },
  { key: 'forecastAvgCad', label: 'Forecast average', numeric: true },
  { key: 'sizingBasisCad', label: 'Sizing basis', numeric: true },
  { key: 'size', label: 'Size' },
  { key: 'source', label: 'Size source' },
  { key: 'monthlyCentralCostCad', label: 'Monthly central cost', numeric: true },
  { key: 'monthlyTotal', label: 'Monthly total', numeric: true },
  { key: 'toDate', label: 'Fiscal year to date', numeric: true },
  { key: 'target', label: 'Against target' },
];

// Keeps the Actions menu in view when the wide table scrolls sideways.
const STICKY_ACTIONS = 'sticky right-0 bg-white shadow-[-6px_0_6px_-6px_rgba(0,0,0,0.25)]';

function headerClassName(column: (typeof COLUMNS)[number]) {
  if (column.numeric) return 'text-right';
  return '';
}

function sortValue(row: CentralCostReportRow, key: SortKey): string | number {
  switch (key) {
    case 'provider':
      return getProviderLabel(row.provider);
    case 'size':
      return row.size ? CENTRAL_COST_SIZES.indexOf(row.size) : -1;
    case 'source':
      return SIZE_SOURCE_LABELS[row.source];
    case 'monthlyTotal':
      return row.monthlyTotal?.totalCad ?? -Infinity;
    case 'toDate':
      return row.toDate?.totalCad ?? -Infinity;
    case 'target':
      return row.toDate?.percent ?? -Infinity;
    default:
      return row[key] ?? -1;
  }
}

function ToDateCell({ toDate }: Readonly<{ toDate: FiscalYearToDate | null }>) {
  if (toDate?.totalCad == null) return <>—</>;
  return (
    <>
      {formatCad(toDate.totalCad)}
      {toDate.monthsWithActual < toDate.monthsElapsed && (
        <div className="text-xs text-gray-600">
          {toDate.monthsWithActual} of {toDate.monthsElapsed} months
        </div>
      )}
    </>
  );
}

function TargetCell({ toDate }: Readonly<{ toDate: FiscalYearToDate | null }>) {
  if (toDate?.totalCad == null) return <span className="text-gray-600">No actual yet</span>;
  if (toDate.status == null || toDate.percent == null) return <span className="text-gray-600">No forecast</span>;
  return (
    <>
      <TargetStatusBadge percent={toDate.percent} status={toDate.status} />
      <div className="text-xs text-gray-600">Target {formatCad(toDate.targetCad)}</div>
    </>
  );
}

const PAGE_SIZE = 25;

export type ProjectRowAction = 'resize' | 'override' | 'remove-override' | 'history';

export default function CentralCostProjectsTable({
  rows,
  caption,
  canManage,
  onAction,
}: Readonly<{
  rows: CentralCostReportRow[];
  caption: string;
  canManage: boolean;
  onAction: (action: ProjectRowAction, row: CentralCostReportRow) => void;
}>) {
  const [sort, setSort] = useState<{ key: SortKey; dir: 'asc' | 'desc' }>({ key: 'name', dir: 'asc' });
  // The parent remounts this table when filters change, so paging restarts at page 1.
  const [page, setPage] = useState(1);

  const sorted = useMemo(() => {
    const factor = sort.dir === 'asc' ? 1 : -1;
    return [...rows].sort((a, b) => {
      const av = sortValue(a, sort.key);
      const bv = sortValue(b, sort.key);
      const cmp = typeof av === 'number' && typeof bv === 'number' ? av - bv : String(av).localeCompare(String(bv));
      return cmp * factor || a.licencePlate.localeCompare(b.licencePlate);
    });
  }, [rows, sort]);

  const toggleSort = (key: SortKey) => {
    setSort((prev) => (prev.key === key ? { key, dir: prev.dir === 'asc' ? 'desc' : 'asc' } : { key, dir: 'asc' }));
    setPage(1);
  };

  const pageCount = Math.max(1, Math.ceil(sorted.length / PAGE_SIZE));
  const currentPage = Math.min(page, pageCount);
  const firstIndex = (currentPage - 1) * PAGE_SIZE;
  const pageRows = sorted.slice(firstIndex, firstIndex + PAGE_SIZE);

  return (
    <div className="space-y-3">
      <div className="relative overflow-x-auto rounded border border-gray-200 bg-white">
        <Table striped highlightOnHover className="min-w-[72rem] text-sm">
          <caption className="sr-only">{caption}</caption>
          <Table.Thead>
            <Table.Tr>
              {COLUMNS.map((column) => {
                const active = sort.key === column.key;
                let SortIcon = IconArrowsSort;
                if (active) SortIcon = sort.dir === 'asc' ? IconSortAscending : IconSortDescending;
                let ariaSort: 'ascending' | 'descending' | 'none' = 'none';
                if (active) ariaSort = sort.dir === 'asc' ? 'ascending' : 'descending';
                return (
                  <Table.Th key={column.key} scope="col" aria-sort={ariaSort} className={headerClassName(column)}>
                    <button
                      type="button"
                      onClick={() => toggleSort(column.key)}
                      className="inline-flex items-center gap-1 font-semibold hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-600"
                    >
                      {column.label}
                      <SortIcon size={14} aria-hidden="true" />
                    </button>
                  </Table.Th>
                );
              })}
              {canManage && (
                <Table.Th scope="col" className={STICKY_ACTIONS}>
                  <span className="sr-only">Actions</span>
                </Table.Th>
              )}
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {sorted.length === 0 && (
              <Table.Tr>
                <Table.Td colSpan={COLUMNS.length + (canManage ? 1 : 0)}>No projects match the filters.</Table.Td>
              </Table.Tr>
            )}
            {pageRows.map((row) => (
              <Table.Tr key={row.licencePlate}>
                <Table.Td>{getProviderLabel(row.provider)}</Table.Td>
                <Table.Th scope="row" className="font-normal">
                  <Link
                    href={`/public-cloud/products/${row.licencePlate}/edit`}
                    className="text-blue-700 underline"
                    aria-label={`${row.licencePlate}, open ${row.name}`}
                  >
                    {row.licencePlate}
                  </Link>
                </Table.Th>
                <Table.Td className="whitespace-nowrap">{row.name}</Table.Td>
                <Table.Td title={row.ministryName}>{row.ministryCode}</Table.Td>
                <Table.Td className="text-right whitespace-nowrap">
                  {row.lastActualYear && row.lastActualMonth ? (
                    <>
                      {formatCad(row.lastActualCad)}
                      <div className="text-xs text-gray-600">
                        {formatMonthLabel(row.lastActualYear, row.lastActualMonth)}
                      </div>
                    </>
                  ) : (
                    <span className="text-gray-600">No actual yet</span>
                  )}
                </Table.Td>
                <Table.Td className="text-right whitespace-nowrap">{formatCad(row.forecastAvgCad)}</Table.Td>
                <Table.Td className="text-right whitespace-nowrap">
                  {formatCad(row.sizingBasisCad)}
                  {row.noSpendData && <div className="text-xs font-semibold text-amber-800">No spend data</div>}
                </Table.Td>
                <Table.Td>
                  <SizeBadge size={row.size} compact />
                  {row.source === 'OVERRIDE' && row.computedSize && (
                    <div className="text-xs text-gray-600">Calculated {row.computedSize}</div>
                  )}
                </Table.Td>
                <Table.Td>
                  <SizeSourceBadge source={row.source} />
                  {row.overrideReason && <div className="text-xs text-gray-600 max-w-48">{row.overrideReason}</div>}
                </Table.Td>
                <Table.Td className="text-right whitespace-nowrap">{formatCad(row.monthlyCentralCostCad)}</Table.Td>
                <Table.Td className="text-right whitespace-nowrap">
                  {formatCad(row.monthlyTotal?.totalCad)}
                  {row.monthlyTotal && (
                    <div className="text-xs text-gray-600">
                      {formatMonthLabel(row.monthlyTotal.year, row.monthlyTotal.month)}
                    </div>
                  )}
                </Table.Td>
                <Table.Td className="text-right whitespace-nowrap">
                  <ToDateCell toDate={row.toDate} />
                </Table.Td>
                <Table.Td className="whitespace-nowrap">
                  <TargetCell toDate={row.toDate} />
                </Table.Td>
                {canManage && (
                  <Table.Td className={STICKY_ACTIONS}>
                    <Menu position="bottom-end" withinPortal>
                      <Menu.Target>
                        <Button
                          size="xs"
                          variant="default"
                          rightSection={<IconChevronDown size={14} aria-hidden="true" />}
                          aria-label={`Actions for ${row.licencePlate}`}
                        >
                          Actions
                        </Button>
                      </Menu.Target>
                      <Menu.Dropdown>
                        <Menu.Item onClick={() => onAction('resize', row)}>Re-run sizing</Menu.Item>
                        <Menu.Item onClick={() => onAction('override', row)}>Override size</Menu.Item>
                        {row.source === 'OVERRIDE' && (
                          <Menu.Item onClick={() => onAction('remove-override', row)}>Remove override</Menu.Item>
                        )}
                        <Menu.Item onClick={() => onAction('history', row)}>Size history</Menu.Item>
                      </Menu.Dropdown>
                    </Menu>
                  </Table.Td>
                )}
              </Table.Tr>
            ))}
          </Table.Tbody>
        </Table>
      </div>
      {sorted.length > PAGE_SIZE && (
        <nav aria-label="Project table pages" className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-sm text-gray-700">
            Rows {firstIndex + 1}–{Math.min(firstIndex + PAGE_SIZE, sorted.length)} of {sorted.length}
          </p>
          <Pagination
            total={pageCount}
            value={currentPage}
            onChange={setPage}
            getControlProps={(control) => ({ 'aria-label': `${control} page` })}
            getItemProps={(item) => ({ 'aria-label': `Page ${item}` })}
          />
        </nav>
      )}
    </div>
  );
}
