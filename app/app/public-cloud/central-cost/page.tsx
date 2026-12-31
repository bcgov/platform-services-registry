'use client';

import { Alert, Button, SegmentedControl, Select } from '@mantine/core';
import { IconDownload } from '@tabler/icons-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import LoadingBox from '@/components/generic/LoadingBox';
import { openConfirmModal } from '@/components/modal/confirm';
import { failure, success } from '@/components/notification';
import {
  CENTRAL_COST_SIZES,
  type CentralCostFilters,
  DEFAULT_CENTRAL_COST_FILTERS,
  describeCentralCostFilters,
  filterCentralCostRows,
} from '@/components/public-cloud/central-cost/central-cost-rules';
import { ShowbackNotice } from '@/components/public-cloud/central-cost/CentralCostDisplay';
import CentralCostProjectsTable, {
  type ProjectRowAction,
} from '@/components/public-cloud/central-cost/CentralCostProjectsTable';
import CentralCostSummary from '@/components/public-cloud/central-cost/CentralCostSummary';
import RateCardPanel, { apiErrorMessage } from '@/components/public-cloud/central-cost/RateCardPanel';
import { SizeHistoryModal, SizeOverrideModal } from '@/components/public-cloud/central-cost/SizeActionModals';
import FinanceNav from '@/components/public-cloud/finance/FinanceNav';
import FinancePreviewDisabled from '@/components/public-cloud/finance/FinancePreviewDisabled';
import FinanceQueryError from '@/components/public-cloud/finance/FinanceQueryError';
import { formatFiscalYearLabel, getFiscalYearStartYear } from '@/components/public-cloud/forecast/forecast-grid-utils';
import { GlobalPermissions } from '@/constants';
import createClientPage from '@/core/client-page';
import {
  downloadCentralCostExport,
  getCentralCostRateCards,
  getCentralCostReport,
  runCentralCostSizing,
  setCentralCostOverride,
} from '@/services/backend/public-cloud/central-cost';
import type { CentralCostReportRow } from '@/services/db/public-cloud-central-cost';

const publicCloudCentralCostPage = createClientPage({
  permissions: [GlobalPermissions.ViewPublicCloudCentralCost],
});

export default publicCloudCentralCostPage(({ session }) => {
  const queryClient = useQueryClient();
  const currentFy = getFiscalYearStartYear(new Date());
  const [fiscalYear, setFiscalYear] = useState(currentFy);
  const [filters, setFilters] = useState<CentralCostFilters>(DEFAULT_CENTRAL_COST_FILTERS);
  const [busyExport, setBusyExport] = useState<'csv' | 'xlsx' | null>(null);
  const [sizingAll, setSizingAll] = useState(false);
  const [overrideTarget, setOverrideTarget] = useState<{
    row: CentralCostReportRow;
    mode: 'override' | 'remove-override';
  } | null>(null);
  const [historyRow, setHistoryRow] = useState<CentralCostReportRow | null>(null);

  const canManage = Boolean(session?.permissions.managePublicCloudCentralCost);
  const showFinanceNav = Boolean(session?.permissions.viewPublicCloudForecast);
  const enabled = Boolean(session?.previews.publicCloudFinance);
  const fyLabel = formatFiscalYearLabel(fiscalYear);

  const report = useQuery({
    queryKey: ['central-cost', 'report', fiscalYear],
    queryFn: () => getCentralCostReport(fiscalYear),
    enabled,
  });
  const rateCards = useQuery({
    queryKey: ['central-cost', 'rate-cards', fiscalYear],
    queryFn: () => getCentralCostRateCards(fiscalYear),
    enabled,
  });
  // Previous FY's card prefills a new fiscal year's rate card.
  const previousRateCards = useQuery({
    queryKey: ['central-cost', 'rate-cards', fiscalYear - 1],
    queryFn: () => getCentralCostRateCards(fiscalYear - 1),
    enabled: enabled && canManage && rateCards.data?.current === null,
  });

  if (!enabled) return <FinancePreviewDisabled />;

  const refresh = () => queryClient.invalidateQueries({ queryKey: ['central-cost'] });

  const sizeAll = async () => {
    const res = await openConfirmModal({
      content: `Size all active projects for ${fyLabel}? Each project gets a new size record and previous results are kept. Overrides stay in place.`,
      submitColor: 'primary',
    });
    if (!res.state.confirmed) return;
    setSizingAll(true);
    try {
      const result = await runCentralCostSizing({ fiscalYearStart: fiscalYear });
      success({
        message: `Sized ${result.projectCount} projects for ${fyLabel}${
          result.overridesKept ? ` (${result.overridesKept} overrides kept)` : ''
        }.`,
      });
      await refresh();
    } catch (error) {
      failure({ title: 'Sizing failed', message: apiErrorMessage(error, 'Could not size projects.') });
    } finally {
      setSizingAll(false);
    }
  };

  const onAction = async (action: ProjectRowAction, row: CentralCostReportRow) => {
    if (action === 'history') return setHistoryRow(row);
    if (action === 'override' || action === 'remove-override') return setOverrideTarget({ row, mode: action });
    try {
      await runCentralCostSizing({ fiscalYearStart: fiscalYear, licencePlate: row.licencePlate });
      success({ message: `Re-ran sizing for ${row.licencePlate}.` });
      await refresh();
    } catch (error) {
      failure({ title: 'Sizing failed', message: apiErrorMessage(error, 'Could not size the project.') });
    }
  };

  const exportAs = async (format: 'csv' | 'xlsx') => {
    setBusyExport(format);
    try {
      await downloadCentralCostExport({ ...filters, fiscalYear, format });
    } catch {
      failure({ message: 'Export failed.' });
    } finally {
      setBusyExport(null);
    }
  };

  const data = report.data;
  const filteredRows = data ? filterCentralCostRows(data.rows, filters) : [];
  const hasRateCard = Boolean(data?.rateCard);

  return (
    <div className="pt-5 space-y-8">
      <header>
        <h1 className="text-xl lg:text-2xl 2xl:text-4xl font-semibold leading-7 text-gray-900">
          Public Cloud central cost
        </h1>
        <p className="mt-2 text-sm text-gray-600 max-w-3xl">
          Each project&apos;s T-shirt size, central cost and total cost against target, by provider. Projects are sized
          on the greater of their last complete month actual and the average of their next 12 forecast months. All
          amounts in CAD.
        </p>
        <ShowbackNotice className="mt-2" />
        {showFinanceNav && (
          <div className="mt-4">
            <FinanceNav />
          </div>
        )}
      </header>

      <div className="flex flex-wrap items-end gap-4">
        <Select
          label="Fiscal year"
          value={String(fiscalYear)}
          onChange={(v) => v && setFiscalYear(Number(v))}
          data={[currentFy - 1, currentFy, currentFy + 1].map((fy) => ({
            value: String(fy),
            label: `${formatFiscalYearLabel(fy)}${fy === currentFy ? ' (current)' : ''}`,
          }))}
          allowDeselect={false}
          className="w-56"
        />
        {canManage && (
          <Button onClick={sizeAll} loading={sizingAll} disabled={!hasRateCard}>
            Size all projects for {fyLabel}
          </Button>
        )}
      </div>

      {rateCards.isError && (
        <FinanceQueryError
          error={rateCards.error}
          onRetry={() => rateCards.refetch()}
          title="Could not load rate card"
        />
      )}
      {rateCards.data && (
        <RateCardPanel
          key={fiscalYear}
          fiscalYearStart={fiscalYear}
          fiscalYearLabel={fyLabel}
          current={rateCards.data.current}
          history={rateCards.data.history}
          template={previousRateCards.data?.current ?? null}
          templateLoading={previousRateCards.isLoading}
          canManage={canManage}
        />
      )}

      {report.isLoading && (
        <LoadingBox isLoading>
          <div className="min-h-40" />
        </LoadingBox>
      )}
      {report.isError && (
        <FinanceQueryError error={report.error} onRetry={() => report.refetch()} title="Could not load central cost" />
      )}

      {data && (
        <>
          {hasRateCard && <CentralCostSummary report={data} />}

          <section aria-labelledby="central-cost-projects-heading" className="space-y-4">
            <h2 id="central-cost-projects-heading" className="text-lg font-semibold">
              Active projects
            </h2>
            {!hasRateCard && (
              <Alert color="yellow">
                No rate card for {fyLabel}: sizes and central cost appear once the rate card exists. Sizing bases are
                shown below.
              </Alert>
            )}

            <div className="flex flex-wrap items-end gap-4">
              <div>
                <span id="provider-filter-label" className="block text-sm font-medium mb-1">
                  Provider
                </span>
                <SegmentedControl
                  aria-labelledby="provider-filter-label"
                  value={filters.provider}
                  onChange={(v) => setFilters((f) => ({ ...f, provider: v as CentralCostFilters['provider'] }))}
                  data={[
                    { label: 'All', value: 'ALL' },
                    { label: 'AWS', value: 'AWS' },
                    { label: 'Azure', value: 'AZURE' },
                  ]}
                />
              </div>
              <Select
                label="Size"
                value={filters.size}
                onChange={(v) => setFilters((f) => ({ ...f, size: (v || 'ALL') as CentralCostFilters['size'] }))}
                data={[
                  { value: 'ALL', label: 'All sizes' },
                  ...CENTRAL_COST_SIZES.map((s) => ({ value: s, label: s })),
                ]}
                allowDeselect={false}
                className="w-36"
              />
              <Select
                label="Size source"
                value={filters.source}
                onChange={(v) => setFilters((f) => ({ ...f, source: (v || 'ALL') as CentralCostFilters['source'] }))}
                data={[
                  { value: 'ALL', label: 'All sources' },
                  { value: 'SIZING_RUN', label: 'Sized' },
                  { value: 'OVERRIDE', label: 'Override' },
                  { value: 'ESTIMATED', label: 'Estimated' },
                ]}
                allowDeselect={false}
                className="w-44"
              />
              <div className="flex gap-2 ml-auto">
                <Button
                  variant="default"
                  leftSection={<IconDownload size={16} aria-hidden="true" />}
                  loading={busyExport === 'csv'}
                  onClick={() => exportAs('csv')}
                >
                  Export CSV
                </Button>
                <Button
                  variant="default"
                  leftSection={<IconDownload size={16} aria-hidden="true" />}
                  loading={busyExport === 'xlsx'}
                  onClick={() => exportAs('xlsx')}
                >
                  Export Excel
                </Button>
              </div>
            </div>

            <p className="text-sm text-gray-700" aria-live="polite">
              Showing {filteredRows.length} of {data.rows.length} active projects ({describeCentralCostFilters(filters)}
              ). Exports include the filtered list and the summary.
            </p>

            <CentralCostProjectsTable
              key={`${fiscalYear}-${filters.provider}-${filters.size}-${filters.source}`}
              rows={filteredRows}
              caption={`Active Public Cloud projects, ${fyLabel} central cost`}
              canManage={canManage && hasRateCard}
              onAction={onAction}
            />
          </section>
        </>
      )}

      <SizeOverrideModal
        row={overrideTarget?.row ?? null}
        mode={overrideTarget?.mode ?? 'override'}
        fiscalYearLabel={fyLabel}
        onClose={() => setOverrideTarget(null)}
        onSubmit={async ({ size, reason }) => {
          if (!overrideTarget) return null;
          try {
            await setCentralCostOverride({
              fiscalYearStart: fiscalYear,
              licencePlate: overrideTarget.row.licencePlate,
              size,
              reason,
              supersedesId: overrideTarget.row.sizeRecordId,
            });
            success({
              message: size
                ? `${overrideTarget.row.licencePlate} set to size ${size}.`
                : `Override removed for ${overrideTarget.row.licencePlate}.`,
            });
            await refresh();
            return null;
          } catch (error) {
            return apiErrorMessage(error, 'Could not save the override.');
          }
        }}
      />
      <SizeHistoryModal
        row={historyRow}
        fiscalYearStart={fiscalYear}
        fiscalYearLabel={fyLabel}
        onClose={() => setHistoryRow(null)}
      />
    </div>
  );
});
