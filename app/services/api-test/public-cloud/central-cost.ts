import { GET as getExportRoute } from '@/app/api/public-cloud/central-cost/export/route';
import { GET as getHistoryRoute } from '@/app/api/public-cloud/central-cost/history/[licencePlate]/route';
import { POST as postOverrideRoute } from '@/app/api/public-cloud/central-cost/overrides/route';
import { GET as getCurrentRateCardRoute } from '@/app/api/public-cloud/central-cost/rate-cards/current/route';
import {
  GET as getRateCardsRoute,
  POST as postRateCardRoute,
} from '@/app/api/public-cloud/central-cost/rate-cards/route';
import { GET as getReportRoute } from '@/app/api/public-cloud/central-cost/route';
import { POST as postSizingRoute } from '@/app/api/public-cloud/central-cost/sizing/route';
import { GET as getProductCentralCostRoute } from '@/app/api/public-cloud/products/[licencePlate]/central-cost/route';
import { createRoute } from '../core';

const centralCostRoute = createRoute('/public-cloud/central-cost');
const productRoute = createRoute('/public-cloud/products');

export function getCentralCostReport(fiscalYear: number) {
  return centralCostRoute.get(getReportRoute, '', { queryParams: { fiscalYear } });
}

export function getCentralCostRateCards(fiscalYear: number) {
  return centralCostRoute.get(getRateCardsRoute, '/rate-cards', { queryParams: { fiscalYear } });
}

export function postCentralCostRateCard(body: unknown) {
  return centralCostRoute.post(postRateCardRoute, '/rate-cards', body);
}

export function getCentralCostCurrentRateCard() {
  return centralCostRoute.get(getCurrentRateCardRoute, '/rate-cards/current');
}

export function postCentralCostSizing(body: { fiscalYearStart: number; licencePlate?: string }) {
  return centralCostRoute.post(postSizingRoute, '/sizing', body);
}

export function postCentralCostOverride(body: {
  fiscalYearStart: number;
  licencePlate: string;
  size: string | null;
  reason: string;
  supersedesId: string | null;
}) {
  return centralCostRoute.post(postOverrideRoute, '/overrides', body);
}

export function getCentralCostHistory(fiscalYear: number, licencePlate: string) {
  return centralCostRoute.get(getHistoryRoute, '/history/{{licencePlate}}', {
    pathParams: { licencePlate },
    queryParams: { fiscalYear },
  });
}

export function getCentralCostExport(queryParams: Record<string, string | number>) {
  return centralCostRoute.get(getExportRoute, '/export', { queryParams });
}

export function getProductCentralCost(licencePlate: string) {
  return productRoute.get(getProductCentralCostRoute, '/{{licencePlate}}/central-cost', {
    pathParams: { licencePlate },
  });
}
