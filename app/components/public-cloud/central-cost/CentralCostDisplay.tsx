'use client';

import { Alert, Badge, Table } from '@mantine/core';
import { IconInfoCircle } from '@tabler/icons-react';
import {
  CENTRAL_COST_SIZES,
  type CentralCostProviderGroup,
  type CentralCostRate,
  type CentralCostSize,
  type CentralCostSizeBounds,
  type CentralCostSizeSource,
  findRate,
  formatCad,
  formatMonthLabel,
  PROVIDER_GROUP_LABELS,
  SHOWBACK_NOTICE,
  SIZE_SOURCE_LABELS,
  sizeRangeLabel,
  type TcoBreakdown,
} from './central-cost-rules';

// Colour is a secondary cue only; the size letter and source are always written out (WCAG 1.4.1).
const SIZE_COLORS: Record<CentralCostSize, string> = { S: 'teal', M: 'blue', L: 'violet', XL: 'orange' };
const SOURCE_COLORS: Record<CentralCostSizeSource, string> = {
  SIZING_RUN: 'gray',
  OVERRIDE: 'yellow',
  ESTIMATED: 'cyan',
};

export function ShowbackNotice({ className = '' }: Readonly<{ className?: string }>) {
  return (
    <p className={`flex items-center gap-1 text-sm font-medium text-gray-700 ${className}`}>
      <IconInfoCircle size={16} aria-hidden="true" />
      {SHOWBACK_NOTICE}
    </p>
  );
}

export function SizeBadge({ size }: Readonly<{ size: CentralCostSize | null }>) {
  if (!size) return <span className="text-gray-600">Not sized</span>;
  return (
    <Badge color={SIZE_COLORS[size]} variant="light" radius="sm" aria-label={`Size ${size}`}>
      Size {size}
    </Badge>
  );
}

export function SizeSourceBadge({ source }: Readonly<{ source: CentralCostSizeSource }>) {
  return (
    <Badge color={SOURCE_COLORS[source]} variant="outline" radius="sm">
      {SIZE_SOURCE_LABELS[source]}
    </Badge>
  );
}

export function formatShortDate(iso: string) {
  return new Date(iso).toLocaleDateString('en-CA', { year: 'numeric', month: 'short', day: 'numeric' });
}

/** One-line explanation of how the size was set. */
export function sizeSourceSentence(input: {
  source: CentralCostSizeSource;
  fiscalYearLabel: string;
  sizedAt: string | null;
  overrideReason: string | null;
}) {
  if (input.source === 'OVERRIDE') return `Size set by admin: ${input.overrideReason ?? 'no reason recorded'}`;
  if (input.source === 'SIZING_RUN') {
    return `Sized for ${input.fiscalYearLabel}${input.sizedAt ? ` on ${formatShortDate(input.sizedAt)}` : ''}`;
  }
  return 'Estimated, not yet sized';
}

export type SizingFacts = {
  lastActualCad: number | null;
  lastActualYear?: number | null;
  lastActualMonth?: number | null;
  forecastAvgCad: number;
  sizingBasisCad: number;
  size: CentralCostSize | null;
  computedSize?: CentralCostSize | null;
  source: CentralCostSizeSource;
  noSpendData?: boolean;
};

/** "How the size was set": last actual, 12-month forecast average, the greater of the two, and its size range. */
export function SizingFactsList({
  facts,
  bounds,
  newRequest = false,
}: Readonly<{ facts: SizingFacts; bounds: CentralCostSizeBounds; newRequest?: boolean }>) {
  const lastActualLabel =
    facts.lastActualYear && facts.lastActualMonth
      ? `Last complete month actual (${formatMonthLabel(facts.lastActualYear, facts.lastActualMonth)})`
      : 'Last complete month actual';
  const lastActualValue =
    facts.lastActualYear && facts.lastActualMonth ? formatCad(facts.lastActualCad) : `${formatCad(0)} (no actual)`;

  return (
    <dl className="grid grid-cols-1 sm:grid-cols-[max-content_1fr] gap-x-6 gap-y-1 text-sm">
      {!newRequest && (
        <>
          <dt className="text-gray-600">{lastActualLabel}</dt>
          <dd>{lastActualValue}</dd>
        </>
      )}
      <dt className="text-gray-600">12-month forecast average</dt>
      <dd>{formatCad(facts.forecastAvgCad)}</dd>
      <dt className="text-gray-600">{newRequest ? 'Sizing basis' : 'Sizing basis (the greater)'}</dt>
      <dd className="font-semibold">{formatCad(facts.sizingBasisCad)} per month</dd>
      {facts.size && (
        <>
          <dt className="text-gray-600">Size range</dt>
          <dd>
            {facts.size}: {sizeRangeLabel(facts.size, bounds)} per month
          </dd>
        </>
      )}
      {facts.source === 'OVERRIDE' && facts.computedSize && (
        <>
          <dt className="text-gray-600">Calculated size</dt>
          <dd>
            {facts.computedSize}: {sizeRangeLabel(facts.computedSize, bounds)} per month
          </dd>
        </>
      )}
      {facts.noSpendData && !newRequest && (
        <>
          <dt className="text-gray-600">Spend data</dt>
          <dd>No spend data: no actual and no forecast</dd>
        </>
      )}
    </dl>
  );
}

export function CentralCostFigures({ monthlyCad, annualCad }: Readonly<{ monthlyCad: number; annualCad: number }>) {
  return (
    <dl className="flex flex-wrap gap-6">
      <div>
        <dt className="text-sm text-gray-600">Monthly central cost</dt>
        <dd className="text-xl font-semibold">{formatCad(monthlyCad)}</dd>
      </div>
      <div>
        <dt className="text-sm text-gray-600">Annual central cost (x 12)</dt>
        <dd className="text-xl font-semibold">{formatCad(annualCad)}</dd>
      </div>
    </dl>
  );
}

export function TcoTable({
  caption,
  rows,
}: Readonly<{ caption: string; rows: Array<TcoBreakdown & { label: string; note?: string | null }> }>) {
  return (
    <div className="overflow-x-auto">
      <Table withTableBorder className="max-w-2xl">
        <caption className="text-left text-sm font-semibold mb-1">{caption}</caption>
        <Table.Thead>
          <Table.Tr>
            <Table.Th scope="col">Period</Table.Th>
            <Table.Th scope="col" className="text-right">
              Forecast cloud spend
            </Table.Th>
            <Table.Th scope="col" className="text-right">
              Central cost
            </Table.Th>
            <Table.Th scope="col" className="text-right">
              TCO
            </Table.Th>
          </Table.Tr>
        </Table.Thead>
        <Table.Tbody>
          {rows.map((row) => (
            <Table.Tr key={row.label}>
              <Table.Th scope="row" className="font-normal">
                {row.label}
                {row.note && <div className="text-xs text-gray-600">{row.note}</div>}
              </Table.Th>
              <Table.Td className="text-right">{formatCad(row.forecastSpendCad)}</Table.Td>
              <Table.Td className="text-right">{formatCad(row.centralCostCad)}</Table.Td>
              <Table.Td className="text-right font-semibold">{formatCad(row.tcoCad)}</Table.Td>
            </Table.Tr>
          ))}
        </Table.Tbody>
      </Table>
    </div>
  );
}

/** All four sizes for the project's provider, so teams can see what moving size would mean. */
export function ProviderRateCardTable({
  providerGroup,
  rates,
  bounds,
  fiscalYearLabel,
  currentSize,
}: Readonly<{
  providerGroup: CentralCostProviderGroup;
  rates: readonly CentralCostRate[];
  bounds: CentralCostSizeBounds;
  fiscalYearLabel: string;
  currentSize: CentralCostSize | null;
}>) {
  return (
    <div className="overflow-x-auto">
      <Table withTableBorder className="max-w-2xl">
        <caption className="text-left text-sm font-semibold mb-1">
          {fiscalYearLabel} rate card, {PROVIDER_GROUP_LABELS[providerGroup]}
        </caption>
        <Table.Thead>
          <Table.Tr>
            <Table.Th scope="col">Size</Table.Th>
            <Table.Th scope="col">Sizing basis per month</Table.Th>
            <Table.Th scope="col" className="text-right">
              Monthly central cost
            </Table.Th>
            <Table.Th scope="col" className="text-right">
              Annual central cost
            </Table.Th>
          </Table.Tr>
        </Table.Thead>
        <Table.Tbody>
          {CENTRAL_COST_SIZES.map((size) => {
            const monthly = findRate(rates, providerGroup, size);
            const isCurrent = size === currentSize;
            return (
              <Table.Tr key={size} className={isCurrent ? 'bg-blue-50 font-semibold' : undefined}>
                <Table.Th scope="row">
                  {size}
                  {isCurrent && <span className="ml-2 text-xs font-normal">(this project)</span>}
                </Table.Th>
                <Table.Td>{sizeRangeLabel(size, bounds)}</Table.Td>
                <Table.Td className="text-right">{formatCad(monthly)}</Table.Td>
                <Table.Td className="text-right">{formatCad(monthly == null ? null : monthly * 12)}</Table.Td>
              </Table.Tr>
            );
          })}
        </Table.Tbody>
      </Table>
    </div>
  );
}

export function NoRateCardNotice({ fiscalYearLabel }: Readonly<{ fiscalYearLabel: string }>) {
  return (
    <Alert variant="light" color="gray" icon={<IconInfoCircle />} title="Central cost not available yet">
      Central cost not available yet: no rate card for {fiscalYearLabel}.
    </Alert>
  );
}
