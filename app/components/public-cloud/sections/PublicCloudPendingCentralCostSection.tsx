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

  // Provisioning moves the forecast to the project, so there is nothing left here to estimate from.
  const forecastMonthlyValues = pendingForecastMonths(request.pendingForecast);
  if (forecastMonthlyValues.length === 0) {
    return (
      <p className="text-sm text-gray-600">
        No estimate: this request has no pending spend forecast. After provisioning, central cost is on the product
        page.
      </p>
    );
  }

  return (
    <CentralCostEstimatePanel
      provider={request.decisionData.provider}
      forecastMonthlyValues={forecastMonthlyValues}
      // The 12 sizing months start with the month the request was submitted.
      now={new Date(request.createdAt)}
    />
  );
}
