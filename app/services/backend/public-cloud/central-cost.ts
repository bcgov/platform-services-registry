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
  const res = await centralCostInstance.get('', { params: { fiscalYear } });
  return res.data;
}

export async function getCentralCostRateCards(
  fiscalYear: number,
): Promise<{ fiscalYearStart: number; current: RateCardDto | null; history: RateCardDto[] | null }> {
  const res = await centralCostInstance.get('/rate-cards', { params: { fiscalYear } });
  return res.data;
}

export async function saveCentralCostRateCard(body: CentralCostRateCardBody): Promise<RateCardDto> {
  const res = await centralCostInstance.post('/rate-cards', body);
  return res.data;
}

export async function getCentralCostEstimateRateCard(): Promise<EstimateRateCard> {
  const res = await centralCostInstance.get('/rate-cards/current');
  return res.data;
}

export async function runCentralCostSizing(body: { fiscalYearStart: number; licencePlate?: string }) {
  const res = await centralCostInstance.post('/sizing', body);
  return res.data as { sizingRunId: string; projectCount: number; overridesKept: number };
}

export async function setCentralCostOverride(body: {
  fiscalYearStart: number;
  licencePlate: string;
  size: CentralCostSize | null;
  reason: string;
  supersedesId: string | null;
}) {
  const res = await centralCostInstance.post('/overrides', body);
  return res.data;
}

export async function getCentralCostSizeHistory(
  fiscalYear: number,
  licencePlate: string,
): Promise<{ history: SizeHistoryEntry[] }> {
  const res = await centralCostInstance.get(`/history/${licencePlate}`, { params: { fiscalYear } });
  return res.data;
}

export async function downloadCentralCostExport(
  params: CentralCostFilters & { fiscalYear: number; format: 'csv' | 'xlsx' },
) {
  const res = await centralCostInstance.get('/export', { params, responseType: 'blob' });
  downloadFile(res.data, `public-cloud-central-cost.${params.format}`, res.headers);
}

export async function getProductCentralCost(licencePlate: string): Promise<ProductCentralCost> {
  const res = await parentInstance.get(`/products/${licencePlate}/central-cost`);
  return res.data;
}
