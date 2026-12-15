'use client';

import { useMemo } from 'react';
import { useFormContext } from 'react-hook-form';
import CentralCostEstimatePanel from '@/components/public-cloud/central-cost/CentralCostEstimatePanel';
import type { MonthlyValue } from '@/components/public-cloud/forecast/forecast-grid-utils';

/** New project form: live estimate from the forecast the requester is entering. */
export default function PublicCloudCreateCentralCostSection() {
  const { watch } = useFormContext();
  const provider = watch('provider') as string | undefined;
  const forecastMonthlyValues = watch('forecastMonthlyValues') as MonthlyValue[] | undefined;
  const now = useMemo(() => new Date(), []);

  return <CentralCostEstimatePanel provider={provider} forecastMonthlyValues={forecastMonthlyValues} now={now} />;
}
