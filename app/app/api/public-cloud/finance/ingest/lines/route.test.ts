import { expect } from '@jest/globals';
import { NextRequest } from 'next/server';
import { GlobalRole } from '@/constants';
import { FinanceIngestionStatus } from '@/prisma/client';
import { mockSessionByRole } from '@/services/api-test/core';
import { postFinanceIngestLines } from '@/services/api-test/public-cloud/finance';
import { persistBillingPeriod } from '@/services/public-cloud-finance/ingest/persist-billing-period';
import { MAX_FINANCE_INGEST_LINES } from '@/validation-schemas/cloud-cost';
import { POST } from './route';

jest.mock('@/services/public-cloud-finance/ingest/persist-billing-period', () => ({
  persistBillingPeriod: jest.fn(),
}));

const mockPersist = persistBillingPeriod as jest.MockedFunction<typeof persistBillingPeriod>;

describe('POST /api/public-cloud/finance/ingest/lines', () => {
  afterEach(() => {
    mockPersist.mockReset();
  });

  it('persists fetched lines', async () => {
    await mockSessionByRole(GlobalRole.Admin);
    mockPersist.mockResolvedValue({
      runId: 'run-1',
      rowsLoaded: 1,
      rowsUnmatched: 0,
      flagsRaised: 0,
      status: FinanceIngestionStatus.SUCCESS,
    });
    const lines = [{ accountIdentifier: '111122223333', serviceLine: 'AmazonEC2', amount: 10, currency: 'USD' }];
    const res = await postFinanceIngestLines({
      provider: 'AWS_LZA',
      year: 2026,
      month: 7,
      lines,
    });
    expect(res.status).toBe(200);
    expect(mockPersist).toHaveBeenCalledWith(
      expect.objectContaining({
        provider: 'AWS_LZA',
        period: { year: 2026, month: 7 },
        lines,
      }),
    );
  });

  it('rejects classic AWS', async () => {
    await mockSessionByRole(GlobalRole.Admin);
    const res = await postFinanceIngestLines({
      provider: 'AWS',
      year: 2026,
      month: 7,
      lines: [{ accountIdentifier: '1', serviceLine: 'S3', amount: 1, currency: 'USD' }],
    });
    expect(res.status).toBe(400);
    expect(mockPersist).not.toHaveBeenCalled();
  });

  it('returns 409 when ingest is already running', async () => {
    await mockSessionByRole(GlobalRole.Admin);
    mockPersist.mockRejectedValue(new Error('Ingest already running for AWS_LZA 2026-7'));
    const res = await postFinanceIngestLines({
      provider: 'AWS_LZA',
      year: 2026,
      month: 7,
      lines: [{ accountIdentifier: '1', serviceLine: 'S3', amount: 1, currency: 'USD' }],
    });
    expect(res.status).toBe(409);
    expect(res.headers.get('retry-after')).toBe('5');
  });

  it('passes an explicit empty replacement through to persistence', async () => {
    await mockSessionByRole(GlobalRole.Admin);
    const req = new NextRequest('http://localhost/api/public-cloud/finance/ingest/lines', {
      method: 'POST',
      body: JSON.stringify({ provider: 'AWS_LZA', year: 2026, month: 7, lines: [], allowEmptyReplace: true }),
    });
    mockPersist.mockResolvedValue({
      runId: 'empty',
      rowsLoaded: 0,
      rowsUnmatched: 0,
      flagsRaised: 0,
      status: FinanceIngestionStatus.SUCCESS,
    });
    expect((await POST(req, {})).status).toBe(200);
    expect(mockPersist).toHaveBeenCalledWith(expect.objectContaining({ lines: [], allowEmptyReplace: true }));
  });

  it('rejects payloads exceeding the maximum line count', async () => {
    await mockSessionByRole(GlobalRole.Admin);
    const lines = Array.from({ length: MAX_FINANCE_INGEST_LINES + 1 }, () => ({
      accountIdentifier: '111122223333',
      serviceLine: 'AmazonEC2',
      amount: 1,
      currency: 'USD' as const,
    }));
    const req = new NextRequest('http://localhost/api/public-cloud/finance/ingest/lines', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        provider: 'AWS_LZA',
        year: 2026,
        month: 7,
        lines,
      }),
    });
    const res = await POST(req, {});
    expect(res.status).toBe(400);
    expect(mockPersist).not.toHaveBeenCalled();
  });
});
