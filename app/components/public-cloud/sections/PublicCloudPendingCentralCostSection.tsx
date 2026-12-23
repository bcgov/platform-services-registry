'use client';

import type { ForecastMonth } from '@/components/public-cloud/central-cost/central-cost-rules';
import CentralCostEstimatePanel from '@/components/public-cloud/central-cost/CentralCostEstimatePanel';
import { usePublicProductState } from '@/states/global';

function pendingForecastMonths(value: unknown): ForecastMonth[] {
  if (!value || typeof value !== 'object') return [];
  const months = (value as { monthlyValues?: ForecastMonth[] }).monthlyValues;
  return Array.isArray(months) ? months.map((m) => ({ year: m.year, month: m.month, amount: m.amount })) : [];
}

/** Request review: the same estimate, from the forecast submitted with the create request. */
export default function PublicCloudPendingCentralCostSection() {
  const [, snap] = usePublicProductState();
  const request = snap.currentRequest;
  if (!request?.decisionData) return null;

  return (
    <CentralCostEstimatePanel
      provider={request.decisionData.provider}
      forecastMonthlyValues={pendingForecastMonths(request.pendingForecast)}
      // The 12 sizing months start with the month the request was submitted.
      now={new Date(request.createdAt)}
    />
  );
}
