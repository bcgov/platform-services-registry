import axios from 'axios';
import type { CentralCostFilters, CentralCostSize } from '@/components/public-cloud/central-cost/central-cost-rules';
import type {
  CentralCostReport,
  getEstimateRateCard,
  getProductCentralCost as getProductCentralCostDb,
  listSizeHistory,
  RateCardDto,
} from '@/services/db/public-cloud-central-cost';
import { downloadFile } from '@/utils/browser';
import type { CentralCostRateCardBody } from '@/validation-schemas/central-cost';
import { instance as parentInstance } from './instance';

export const centralCostInstance = axios.create({
  ...parentInstance.defaults,
  baseURL: `${parentInstance.defaults.baseURL}/central-cost`,
});

export type EstimateRateCard = Awaited<ReturnType<typeof getEstimateRateCard>>;
export type ProductCentralCost = NonNullable<Awaited<ReturnType<typeof getProductCentralCostDb>>>;
export type SizeHistoryEntry = Awaited<ReturnType<typeof listSizeHistory>>[number];

export async function getCentralCostReport(fiscalYear: number): Promise<CentralCostReport> {
  return centralCostInstance.get('', { params: { fiscalYear } }).then((res) => res.data);
}

export async function getCentralCostRateCards(
  fiscalYear: number,
): Promise<{ fiscalYearStart: number; current: RateCardDto | null; history: RateCardDto[] | null }> {
  return centralCostInstance.get('/rate-cards', { params: { fiscalYear } }).then((res) => res.data);
}

export async function saveCentralCostRateCard(body: CentralCostRateCardBody): Promise<RateCardDto> {
  return centralCostInstance.post('/rate-cards', body).then((res) => res.data);
}

export async function getCentralCostEstimateRateCard(): Promise<EstimateRateCard> {
  return centralCostInstance.get('/rate-cards/current').then((res) => res.data);
}

export async function runCentralCostSizing(body: { fiscalYearStart: number; licencePlate?: string }) {
  return centralCostInstance
    .post('/sizing', body)
    .then((res) => res.data as { sizingRunId: string; projectCount: number; overridesKept: number });
}

export async function setCentralCostOverride(body: {
  fiscalYearStart: number;
  licencePlate: string;
  size: CentralCostSize | null;
  reason: string;
}) {
  return centralCostInstance.post('/overrides', body).then((res) => res.data);
}

export async function getCentralCostSizeHistory(
  fiscalYear: number,
  licencePlate: string,
): Promise<{ history: SizeHistoryEntry[] }> {
  return centralCostInstance.get(`/history/${licencePlate}`, { params: { fiscalYear } }).then((res) => res.data);
}

export async function downloadCentralCostExport(
  params: CentralCostFilters & { fiscalYear: number; format: 'csv' | 'xlsx' },
) {
  const res = await centralCostInstance.get('/export', { params, responseType: 'blob' });
  downloadFile(res.data, `public-cloud-central-cost.${params.format}`, res.headers);
}

export async function getProductCentralCost(licencePlate: string): Promise<ProductCentralCost> {
  return parentInstance.get(`/products/${licencePlate}/central-cost`).then((res) => res.data);
}
