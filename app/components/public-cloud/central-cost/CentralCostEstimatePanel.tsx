'use client';

import { useQuery } from '@tanstack/react-query';
import LoadingBox from '@/components/generic/LoadingBox';
import FinanceQueryError from '@/components/public-cloud/finance/FinanceQueryError';
import { getCentralCostEstimateRateCard } from '@/services/backend/public-cloud/central-cost';
import {
  centralCost,
  type ForecastMonth,
  providerGroupFor,
  sizeNewRequest,
  twelveMonthTcoEstimate,
} from './central-cost-rules';
import {
  CentralCostFigures,
  CentralCostTables,
  NoRateCardNotice,
  ProviderRateCardTable,
  ShowbackNotice,
  SizeBadge,
  SizeSourceBadge,
  SizingFactsList,
  TcoTable,
} from './CentralCostDisplay';

/**
 * Estimated size, central cost and 12-month TCO for a new project, from the
 * first 12 months of its spend forecast. Read-only and never blocks submission
 * or approval.
 */
export default function CentralCostEstimatePanel({
  provider,
  forecastMonthlyValues,
  now,
}: Readonly<{
  provider: string | null | undefined;
  forecastMonthlyValues: readonly ForecastMonth[] | null | undefined;
  /** Start of the 12 sizing months: today on the form, the request date on review. */
  now: Date;
}>) {
  const { data, isLoading, isError, error, refetch } = useQuery({
    queryKey: ['central-cost-estimate-rate-card'],
    queryFn: getCentralCostEstimateRateCard,
    retry: 1,
    staleTime: 5 * 60 * 1000,
  });

  if (isLoading) {
    return (
      <LoadingBox isLoading>
        <div className="min-h-24" />
      </LoadingBox>
    );
  }
  if (isError) {
    return (
      <FinanceQueryError error={error} onRetry={() => refetch()} title="Could not load the central cost rate card" />
    );
  }
  if (!data) return null;
  if (!data.rateCard) {
    return (
      <div className="space-y-3">
        <ShowbackNotice />
        <NoRateCardNotice fiscalYearLabel={data.label} />
      </div>
    );
  }
  if (!provider) {
    return (
      <div className="space-y-3">
        <ShowbackNotice />
        <p className="text-sm text-gray-700">Choose a cloud provider in Product description to see the estimate.</p>
      </div>
    );
  }

  const rateCard = data.rateCard;
  const providerGroup = providerGroupFor(provider);
  const sizing = sizeNewRequest({ forecastMonthlyValues, now, bounds: rateCard });
  const { monthlyCad, annualCad } = centralCost({ providerGroup, size: sizing.size, rateCard });
  const tco = twelveMonthTcoEstimate({ forecastMonthlyValues, now, monthlyCentralCostCad: monthlyCad });

  return (
    <div className="space-y-6">
      <ShowbackNotice />
      <section className="space-y-3" aria-live="polite">
        <div className="flex flex-wrap items-center gap-2">
          <SizeBadge size={sizing.size} />
          <SizeSourceBadge source="ESTIMATED" />
          <span className="text-sm text-gray-700">Estimated from the first 12 months of the spend forecast</span>
        </div>
        <SizingFactsList facts={{ ...sizing, source: 'ESTIMATED' }} bounds={rateCard} newRequest />
      </section>
      <CentralCostFigures monthlyCad={monthlyCad} annualCad={annualCad} />
      <CentralCostTables>
        <TcoTable
          caption="Estimated total cost of ownership, first 12 months"
          rows={[{ label: 'Next 12 months', ...tco }]}
        />
        <ProviderRateCardTable
          providerGroup={providerGroup}
          rates={rateCard.rates}
          bounds={rateCard}
          fiscalYearLabel={data.label}
          currentSize={sizing.size}
        />
      </CentralCostTables>
      <p className="text-sm text-gray-600">
        The estimate does not affect submission or approval. Projects are sized when Finance runs sizing for the fiscal
        year.
      </p>
    </div>
  );
}
