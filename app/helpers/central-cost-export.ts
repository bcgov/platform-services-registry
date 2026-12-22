import { stringify } from 'csv-stringify/sync';
import ExcelJS from 'exceljs';
import {
  type CentralCostFilters,
  describeCentralCostFilters,
  filterCentralCostRows,
  formatMonthLabel,
  PROVIDER_GROUP_LABELS,
  SHOWBACK_NOTICE,
  SIZE_SOURCE_LABELS,
  unallocatedLabel,
} from '@/components/public-cloud/central-cost/central-cost-rules';
import { getProviderLabel } from '@/constants/public-cloud';
import type { CentralCostReport, CentralCostReportRow } from '@/services/db/public-cloud-central-cost';

const PROJECT_HEADERS = [
  'Provider',
  'Licence plate',
  'Product name',
  'Ministry',
  'Last complete month',
  'Last actual (CAD)',
  '12-month forecast average (CAD)',
  'Sizing basis (CAD)',
  'Size',
  'Size source',
  'Calculated size',
  'Override reason',
  'No spend data',
  'Monthly central cost (CAD)',
  'Annual central cost (CAD)',
];

function projectRow(row: CentralCostReportRow) {
  return [
    getProviderLabel(row.provider),
    row.licencePlate,
    row.name,
    row.ministryCode,
    row.lastActualYear && row.lastActualMonth ? formatMonthLabel(row.lastActualYear, row.lastActualMonth) : 'No actual',
    row.lastActualCad,
    row.forecastAvgCad,
    row.sizingBasisCad,
    row.size ?? '',
    SIZE_SOURCE_LABELS[row.source],
    row.computedSize ?? '',
    row.overrideReason ?? '',
    row.noSpendData ? 'Yes' : 'No',
    row.monthlyCentralCostCad ?? '',
    row.annualCentralCostCad ?? '',
  ];
}

function summaryRows(report: CentralCostReport) {
  return report.summary.rows.map((row) => [
    PROVIDER_GROUP_LABELS[row.providerGroup],
    row.size,
    row.projectCount,
    row.monthlyCad,
    row.annualCad,
  ]);
}

function totalsRows(report: CentralCostReport): Array<[string, string | number]> {
  const rows: Array<[string, string | number]> = [
    ['Active projects', report.summary.totalProjects],
    ['Monthly central cost, registry projects (CAD)', report.summary.totalMonthlyCad],
    ['Annual central cost recovered by registry projects (CAD)', report.summary.totalAnnualCad],
  ];
  if (report.totals) {
    rows.push(
      ['Recovered outside the registry (CAD)', report.totals.recoveredOutsideRegistryCad],
      ['Annual central cost from the rate card (CAD)', report.totals.annualCentralCostCad],
      ['Unallocated (CAD)', report.totals.unallocated.amountCad],
      ['Unallocated status', unallocatedLabel(report.totals.unallocated.amountCad)],
    );
  } else {
    rows.push(['Rate card', `No rate card for ${report.fiscalYearLabel}`]);
  }
  return rows;
}

function metadataRows(report: CentralCostReport, filters: CentralCostFilters, projectCount: number) {
  return [
    [SHOWBACK_NOTICE],
    [`Public Cloud central cost (TCO showback), ${report.fiscalYearLabel}. All amounts in CAD.`],
    [`Generated ${report.generatedAt}`],
    [`Project filter: ${describeCentralCostFilters(filters)} (${projectCount} projects)`],
    ['Summary and totals cover all active projects.'],
  ];
}

export function buildCentralCostCsv(report: CentralCostReport, filters: CentralCostFilters) {
  const projects = filterCentralCostRows(report.rows, filters);
  const records: Array<Array<string | number>> = [
    ...metadataRows(report, filters, projects.length),
    [],
    ['Projects'],
    PROJECT_HEADERS,
    ...projects.map(projectRow),
    [],
    ['Summary by provider and size'],
    ['Provider', 'Size', 'Projects', 'Monthly central cost (CAD)', 'Annual central cost (CAD)'],
    ...summaryRows(report),
    [],
    ['Totals'],
    ...totalsRows(report),
  ];
  // Project names are user-entered; keep a leading = + - @ as text, not a formula.
  return stringify(records, { escape_formulas: true });
}

function addNoticeRows(sheet: ExcelJS.Worksheet, rows: Array<Array<string | number>>) {
  for (const row of rows) sheet.addRow(row);
  sheet.getRow(1).font = { bold: true };
  sheet.addRow([]);
}

function addHeaderRow(sheet: ExcelJS.Worksheet, headers: string[]) {
  const row = sheet.addRow(headers);
  row.font = { bold: true };
  return row;
}

export async function buildCentralCostWorkbookBuffer(report: CentralCostReport, filters: CentralCostFilters) {
  const projects = filterCentralCostRows(report.rows, filters);
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'Platform Services Registry';
  workbook.created = new Date(report.generatedAt);
  const meta = metadataRows(report, filters, projects.length);

  const projectSheet = workbook.addWorksheet('Projects');
  addNoticeRows(projectSheet, meta);
  addHeaderRow(projectSheet, PROJECT_HEADERS);
  for (const project of projects) projectSheet.addRow(projectRow(project));

  const summarySheet = workbook.addWorksheet('Summary');
  addNoticeRows(summarySheet, meta);
  addHeaderRow(summarySheet, [
    'Provider',
    'Size',
    'Projects',
    'Monthly central cost (CAD)',
    'Annual central cost (CAD)',
  ]);
  for (const row of summaryRows(report)) summarySheet.addRow(row);
  summarySheet.addRow([]);
  addHeaderRow(summarySheet, ['Totals', '']);
  for (const row of totalsRows(report)) summarySheet.addRow(row);

  const rateSheet = workbook.addWorksheet('Rate card');
  addNoticeRows(rateSheet, meta);
  if (report.rateCard) {
    const rc = report.rateCard;
    addHeaderRow(rateSheet, ['Provider', 'S', 'M', 'L', 'XL']);
    for (const group of ['AWS', 'AZURE'] as const) {
      rateSheet.addRow([
        PROVIDER_GROUP_LABELS[group],
        ...(['S', 'M', 'L', 'XL'] as const).map(
          (size) => rc.rates.find((r) => r.providerGroup === group && r.size === size)?.monthlyCad ?? '',
        ),
      ]);
    }
    rateSheet.addRow([]);
    rateSheet.addRow([
      'Size lower bounds (CAD per month)',
      'S 0',
      `M ${rc.lowerBoundM}`,
      `L ${rc.lowerBoundL}`,
      `XL ${rc.lowerBoundXL}`,
    ]);
    rateSheet.addRow(['Version saved', rc.createdAt, 'by', rc.createdBy]);
  } else {
    rateSheet.addRow([`No rate card for ${report.fiscalYearLabel}`]);
  }

  const buffer = await workbook.xlsx.writeBuffer();
  return Buffer.from(buffer);
}
