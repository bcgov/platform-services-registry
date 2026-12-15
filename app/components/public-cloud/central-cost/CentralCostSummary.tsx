'use client';

import { Table } from '@mantine/core';
import type { CentralCostReport } from '@/services/db/public-cloud-central-cost';
import {
  CENTRAL_COST_PROVIDER_GROUPS,
  CENTRAL_COST_SIZES,
  formatCad,
  PROVIDER_GROUP_LABELS,
} from './central-cost-rules';

const NUM = 'text-right whitespace-nowrap';
// Divider before each provider group so the three columns read as one block.
const GROUP_START = 'border-l border-gray-300';

export default function CentralCostSummary({ report }: Readonly<{ report: CentralCostReport }>) {
  const { summary, totals } = report;
  const cell = (providerGroup: string, size: string) =>
    summary.rows.find((row) => row.providerGroup === providerGroup && row.size === size)!;
  const providerTotals = CENTRAL_COST_PROVIDER_GROUPS.map((group) => {
    const rows = summary.rows.filter((row) => row.providerGroup === group);
    const monthly = rows.reduce((sum, row) => sum + row.monthlyCad, 0);
    return { group, projects: rows.reduce((sum, row) => sum + row.projectCount, 0), monthly, annual: monthly * 12 };
  });

  return (
    <section aria-labelledby="central-cost-summary-heading" className="space-y-4">
      <h2 id="central-cost-summary-heading" className="text-lg font-semibold">
        Summary, all active projects
      </h2>

      <div className="relative overflow-x-auto">
        <Table withTableBorder captionSide="top" className="max-w-5xl">
          <caption className="text-left text-sm font-semibold mb-1">
            Projects and central cost by size and provider, {report.fiscalYearLabel}
          </caption>
          <Table.Thead>
            <Table.Tr>
              <Table.Td />
              {CENTRAL_COST_PROVIDER_GROUPS.map((group) => (
                <Table.Th key={group} scope="colgroup" colSpan={3} className={`text-center ${GROUP_START}`}>
                  {PROVIDER_GROUP_LABELS[group]}
                </Table.Th>
              ))}
              <Table.Th scope="colgroup" colSpan={3} className={`text-center ${GROUP_START}`}>
                All providers
              </Table.Th>
            </Table.Tr>
            <Table.Tr>
              <Table.Th scope="col">Size</Table.Th>
              {[...CENTRAL_COST_PROVIDER_GROUPS, 'ALL'].map((group) => (
                <ProviderColumnHeaders key={group} />
              ))}
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {CENTRAL_COST_SIZES.map((size) => {
              const rows = CENTRAL_COST_PROVIDER_GROUPS.map((group) => cell(group, size));
              const projects = rows.reduce((sum, row) => sum + row.projectCount, 0);
              const monthly = rows.reduce((sum, row) => sum + row.monthlyCad, 0);
              return (
                <Table.Tr key={size}>
                  <Table.Th scope="row">{size}</Table.Th>
                  {rows.map((row) => (
                    <ProviderCells
                      key={row.providerGroup}
                      projects={row.projectCount}
                      monthly={row.monthlyCad}
                      annual={row.annualCad}
                    />
                  ))}
                  <ProviderCells projects={projects} monthly={monthly} annual={monthly * 12} />
                </Table.Tr>
              );
            })}
          </Table.Tbody>
          <Table.Tfoot>
            <Table.Tr className="bg-gray-50 font-semibold">
              <Table.Th scope="row">Total</Table.Th>
              {providerTotals.map((t) => (
                <ProviderCells key={t.group} projects={t.projects} monthly={t.monthly} annual={t.annual} />
              ))}
              <ProviderCells
                projects={summary.totalProjects}
                monthly={summary.totalMonthlyCad}
                annual={summary.totalAnnualCad}
              />
            </Table.Tr>
          </Table.Tfoot>
        </Table>
      </div>

      {totals && (
        <dl className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="rounded border border-gray-200 bg-white p-3">
            <dt className="text-sm text-gray-600">Recovered by registry projects (annual)</dt>
            <dd className="text-lg font-semibold">{formatCad(totals.registryAnnualCad)}</dd>
          </div>
          <div className="rounded border border-gray-200 bg-white p-3">
            <dt className="text-sm text-gray-600">Recovered outside the registry (annual)</dt>
            <dd className="text-lg font-semibold">{formatCad(totals.recoveredOutsideRegistryCad)}</dd>
          </div>
          <div className="rounded border border-gray-200 bg-white p-3">
            <dt className="text-sm text-gray-600">Annual central cost (rate card)</dt>
            <dd className="text-lg font-semibold">{formatCad(totals.annualCentralCostCad)}</dd>
          </div>
          <div
            className={`rounded border p-3 ${
              totals.unallocated.isOverRecovery ? 'border-amber-400 bg-amber-50' : 'border-gray-200 bg-white'
            }`}
          >
            <dt className="text-sm text-gray-600">
              {totals.unallocated.isOverRecovery ? 'Over-recovery' : 'Unallocated'}
            </dt>
            <dd className="text-lg font-semibold">{formatCad(Math.abs(totals.unallocated.amountCad))}</dd>
            {totals.unallocated.isOverRecovery && (
              <dd className="text-xs text-gray-700">The rates recover more than the annual central cost.</dd>
            )}
          </div>
        </dl>
      )}
    </section>
  );
}

function ProviderColumnHeaders() {
  return (
    <>
      <Table.Th scope="col" className={`${NUM} ${GROUP_START}`}>
        Projects
      </Table.Th>
      <Table.Th scope="col" className={NUM}>
        Monthly
      </Table.Th>
      <Table.Th scope="col" className={NUM}>
        Annual
      </Table.Th>
    </>
  );
}

function ProviderCells({ projects, monthly, annual }: Readonly<{ projects: number; monthly: number; annual: number }>) {
  return (
    <>
      <Table.Td className={`${NUM} ${GROUP_START}`}>{projects}</Table.Td>
      <Table.Td className={NUM}>{formatCad(monthly)}</Table.Td>
      <Table.Td className={NUM}>{formatCad(annual)}</Table.Td>
    </>
  );
}
