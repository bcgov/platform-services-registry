import { NextResponse } from 'next/server';
import { GlobalPermissions } from '@/constants';
import createApiHandler from '@/core/api-handler';
import { UnauthorizedResponse } from '@/core/responses';
import { resolveFiscalYear } from '@/helpers/central-cost-api';
import { buildCentralCostCsv, buildCentralCostWorkbookBuffer } from '@/helpers/central-cost-export';
import { contentDispositionAttachment } from '@/helpers/finance-export';
import { getCentralCostReport } from '@/services/db/public-cloud-central-cost';
import { centralCostExportQuerySchema } from '@/validation-schemas/central-cost';

/** Filtered project list plus the summary, as CSV or Excel. Showback only. */
export const GET = createApiHandler({
  permissions: [GlobalPermissions.ViewPublicCloudCentralCost],
  validations: { queryParams: centralCostExportQuerySchema },
})(async ({ queryParams, session }) => {
  if (!session.previews.publicCloudFinance) return UnauthorizedResponse();
  const report = await getCentralCostReport({ fiscalYearStart: resolveFiscalYear(queryParams.fiscalYear) });
  const filters = { provider: queryParams.provider, size: queryParams.size, source: queryParams.source };
  const basename = `public-cloud-central-cost-${report.fiscalYearLabel.replace('/', '-')}`;

  if (queryParams.format === 'csv') {
    return new NextResponse(buildCentralCostCsv(report, filters), {
      status: 200,
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': contentDispositionAttachment(`${basename}.csv`),
      },
    });
  }

  const buffer = await buildCentralCostWorkbookBuffer(report, filters);
  return new NextResponse(new Uint8Array(buffer), {
    status: 200,
    headers: {
      'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'Content-Disposition': contentDispositionAttachment(`${basename}.xlsx`),
    },
  });
});
