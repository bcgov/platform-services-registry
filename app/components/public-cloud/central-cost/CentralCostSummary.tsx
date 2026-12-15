'use client';

import { Table } from '@mantine/core';
import type { CentralCostReport } from '@/services/db/public-cloud-central-cost';
import { CENTRAL_COST_PROVIDER_GROUPS, formatCad, PROVIDER_GROUP_LABELS, unallocatedLabel } from './central-cost-rules';

export default function CentralCostSummary({ report }: Readonly<{ report: CentralCostReport }>) {
  const { summary, totals } = report;
  return (
    <section aria-labelledby="central-cost-summary-heading" className="space-y-4">
      <h2 id="central-cost-summary-heading" className="text-lg font-semibold">
        Summary, all active projects
      </h2>

      <div className="relative overflow-x-auto">
        <Table withTableBorder captionSide="top" className="max-w-3xl">
          <caption className="text-left text-sm font-semibold mb-1">
            Projects and central cost by provider and size, {report.fiscalYearLabel}
          </caption>
          <Table.Thead>
            <Table.Tr>
              <Table.Th scope="col">Provider</Table.Th>
              <Table.Th scope="col">Size</Table.Th>
              <Table.Th scope="col" className="text-right">
                Projects
              </Table.Th>
              <Table.Th scope="col" className="text-right">
                Monthly central cost
              </Table.Th>
              <Table.Th scope="col" className="text-right">
                Annual subtotal
              </Table.Th>
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {CENTRAL_COST_PROVIDER_GROUPS.map((group) => {
              const rows = summary.rows.filter((row) => row.providerGroup === group);
              const projects = rows.reduce((sum, row) => sum + row.projectCount, 0);
              const monthly = rows.reduce((sum, row) => sum + row.monthlyCad, 0);
              return [
                ...rows.map((row) => (
                  <Table.Tr key={`${group}-${row.size}`}>
                    <Table.Th scope="row" className="font-normal">
                      {PROVIDER_GROUP_LABELS[group]}
                    </Table.Th>
                    <Table.Td>{row.size}</Table.Td>
                    <Table.Td className="text-right">{row.projectCount}</Table.Td>
                    <Table.Td className="text-right">{formatCad(row.monthlyCad)}</Table.Td>
                    <Table.Td className="text-right">{formatCad(row.annualCad)}</Table.Td>
                  </Table.Tr>
                )),
                <Table.Tr key={`${group}-subtotal`} className="bg-gray-50 font-semibold">
                  <Table.Th scope="row">{PROVIDER_GROUP_LABELS[group]} subtotal</Table.Th>
                  <Table.Td>All sizes</Table.Td>
                  <Table.Td className="text-right">{projects}</Table.Td>
                  <Table.Td className="text-right">{formatCad(monthly)}</Table.Td>
                  <Table.Td className="text-right">{formatCad(monthly * 12)}</Table.Td>
                </Table.Tr>,
              ];
            })}
            <Table.Tr className="font-semibold">
              <Table.Th scope="row">Total</Table.Th>
              <Table.Td>All sizes</Table.Td>
              <Table.Td className="text-right">{summary.totalProjects}</Table.Td>
              <Table.Td className="text-right">{formatCad(summary.totalMonthlyCad)}</Table.Td>
              <Table.Td className="text-right">{formatCad(summary.totalAnnualCad)}</Table.Td>
            </Table.Tr>
          </Table.Tbody>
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
            <dd className="text-lg font-semibold">{unallocatedLabel(totals.unallocated.amountCad)}</dd>
            {totals.unallocated.isOverRecovery && (
              <dd className="text-xs text-gray-700">The rates recover more than the annual central cost.</dd>
            )}
          </div>
        </dl>
      )}
    </section>
  );
}
