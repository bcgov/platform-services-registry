'use client';

import { useQuery } from '@tanstack/react-query';
import LoadingBox from '@/components/generic/LoadingBox';
import {
  CentralCostFigures,
  CentralCostTables,
  NoRateCardNotice,
  ProviderRateCardTable,
  ShowbackNotice,
  SizeBadge,
  SizeSourceBadge,
  SizingFactsList,
  sizeSourceSentence,
  TcoTable,
} from '@/components/public-cloud/central-cost/CentralCostDisplay';
import FinanceQueryError from '@/components/public-cloud/finance/FinanceQueryError';
import { getProductCentralCost } from '@/services/backend/public-cloud/central-cost';
import { usePublicProductState } from '@/states/global';

/** Central cost (TCO showback) on the PRODUCT tab. Read-only; shown to anyone who can see the spend forecast. */
export default function PublicCloudCentralCostSection({ licencePlate }: Readonly<{ licencePlate: string }>) {
  const [, productSnap] = usePublicProductState();
  const canViewForecast = Boolean(productSnap.currentProduct?._permissions.viewForecast);

  const { data, isLoading, isError, error, refetch } = useQuery({
    // Nested under the forecast key: saving the forecast refreshes TCO and the estimated size.
    queryKey: ['forecast', licencePlate, 'central-cost'],
    queryFn: () => getProductCentralCost(licencePlate),
    enabled: !!licencePlate && canViewForecast,
    retry: 1,
  });

  if (!canViewForecast) return null;

  if (isLoading) {
    return (
      <LoadingBox isLoading>
        <div className="min-h-24" />
      </LoadingBox>
    );
  }
  if (isError) {
    return <FinanceQueryError error={error} onRetry={() => refetch()} title="Could not load central cost" />;
  }
  if (!data) return null;

  if (data.archived) {
    return (
      <div className="space-y-3">
        <ShowbackNotice />
        <p className="text-sm text-gray-700">Archived projects have no central cost.</p>
      </div>
    );
  }
  if (!data.rateCard) {
    return (
      <div className="space-y-3">
        <ShowbackNotice />
        <NoRateCardNotice fiscalYearLabel={data.fiscalYear.label} />
      </div>
    );
  }

  const { size, rateCard } = data;
  return (
    <div className="space-y-6">
      <ShowbackNotice />

      <section aria-labelledby="central-cost-size-heading" className="space-y-3">
        <h3 id="central-cost-size-heading" className="text-base font-semibold">
          Size for {data.fiscalYear.label}
        </h3>
        <div className="flex flex-wrap items-center gap-2">
          <SizeBadge size={size.size} />
          <SizeSourceBadge source={size.source} />
          <span className="text-sm text-gray-700">
            {sizeSourceSentence({
              source: size.source,
              fiscalYearLabel: data.fiscalYear.label,
              sizedAt: size.sizedAt,
              overrideReason: size.overrideReason,
            })}
          </span>
        </div>
        <SizingFactsList facts={size} bounds={rateCard} />
      </section>

      <CentralCostFigures monthlyCad={data.monthlyCentralCostCad} annualCad={data.annualCentralCostCad} />

      <CentralCostTables>
        <TcoTable caption="Total cost of ownership (forecast cloud spend + central cost)" rows={data.tco} />

        <ProviderRateCardTable
          providerGroup={data.providerGroup}
          rates={rateCard.rates}
          bounds={rateCard}
          fiscalYearLabel={rateCard.label}
          currentSize={size.size}
        />
      </CentralCostTables>
    </div>
  );
}
