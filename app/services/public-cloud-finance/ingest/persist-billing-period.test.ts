import prisma from '@/core/prisma';
import { getRandomOrganization } from '@/helpers/mock-resources/core';
import { mockNoRoleUsers } from '@/helpers/mock-users';
import { DB_DATA } from '@/jest.mock';
import { FinanceIngestionStatus, ProjectStatus, Provider } from '@/prisma/client';
import { evaluateSpendFlagsForPeriodAndLater } from './evaluate-flags';
import { EmptyReplaceRefusedError } from './ingest-errors';
import { persistBillingPeriod } from './persist-billing-period';

jest.mock('@/services/public-cloud-finance/monthly-fx-rate', () => ({
  ensureMonthlyUsdCadRate: jest.fn().mockResolvedValue({
    rate: 1.35,
    rateDate: new Date('2026-07-31T00:00:00.000Z'),
  }),
}));

jest.mock('./evaluate-flags', () => ({
  evaluateSpendFlagsForPeriodAndLater: jest.fn().mockResolvedValue(0),
}));

const owner = mockNoRoleUsers[0];
const period = { year: 2026, month: 7 };
// Months with no other test writes, so the empty-replace guard does not apply.
const emptyPeriod = { year: 2026, month: 4 };
let productSeq = 0;

function nextAccount(prefix: string) {
  productSeq += 1;
  return `${prefix}${String(productSeq).padStart(4, '0')}${String(Date.now()).slice(-4)}`;
}

async function createLinkedProduct(accountIdentifier: string) {
  const org = DB_DATA.organizations[0] ?? getRandomOrganization();
  const user = await prisma.user.findFirstOrThrow({ where: { idirGuid: owner.idirGuid } });
  return prisma.publicCloudProduct.create({
    data: {
      licencePlate: `fp${String(productSeq).padStart(2, '0')}${Date.now().toString(36).slice(-4)}`,
      name: 'Persist billing period test',
      description: 'persist-billing-period integration test',
      status: ProjectStatus.ACTIVE,
      budget: { dev: 0, test: 0, prod: 0, tools: 0 },
      projectOwnerId: user.id,
      primaryTechnicalLeadId: user.id,
      expenseAuthorityId: user.id,
      organizationId: org.id,
      provider: Provider.AWS_LZA,
      requiresNetworking: false,
      networkingReason: '',
      providerSelectionReasons: ['Cost Efficiency'],
      providerSelectionReasonsNote: 'persist test',
      environmentsEnabled: {
        production: true,
        productionRequiresNetworking: false,
        test: false,
        testRequiresNetworking: false,
        development: false,
        developmentRequiresNetworking: false,
        tools: false,
        toolsRequiresNetworking: false,
      },
      createdAt: new Date(Date.UTC(2025, 3, 1)),
      billingAccountLinks: [{ provider: Provider.AWS_LZA, accountIdentifier }],
      members: [],
    },
  });
}

describe('persistBillingPeriod', () => {
  it('writes spend, a SUCCESS unscoped run, and a rollup', async () => {
    const account = nextAccount('5555');
    const product = await createLinkedProduct(account);
    const result = await persistBillingPeriod({
      provider: Provider.AWS_LZA,
      period,
      triggeredBy: 'persist.test',
      lines: [{ accountIdentifier: account, serviceLine: 'AmazonEC2', amount: 10, currency: 'USD' }],
    });

    expect(result.status).toBe(FinanceIngestionStatus.SUCCESS);
    expect(result.rowsLoaded).toBe(1);
    expect(result.rowsUnmatched).toBe(0);

    const run = await prisma.ingestionRun.findUniqueOrThrow({ where: { id: result.runId } });
    expect(run.isScoped).toBe(false);
    expect(run.status).toBe(FinanceIngestionStatus.SUCCESS);

    const spend = await prisma.actualSpend.findFirst({
      where: { licencePlate: product.licencePlate, ingestionRunId: result.runId, supersededBy: null },
    });
    expect(spend).toEqual(expect.objectContaining({ amountCad: 13.5, serviceLine: 'AmazonEC2' }));

    const rollup = await prisma.monthlyProductSpendRollup.findUnique({
      where: {
        licencePlate_provider_year_month: {
          licencePlate: product.licencePlate,
          provider: Provider.AWS_LZA,
          year: 2026,
          month: 7,
        },
      },
    });
    expect(rollup?.amountCad).toBe(13.5);
  });

  it('supersedes the previous active generation on a second persist', async () => {
    const account = nextAccount('5555');
    const product = await createLinkedProduct(account);
    const first = await persistBillingPeriod({
      provider: Provider.AWS_LZA,
      period,
      triggeredBy: 'persist.test',
      lines: [{ accountIdentifier: account, serviceLine: 'AmazonEC2', amount: 10, currency: 'CAD' }],
    });
    const second = await persistBillingPeriod({
      provider: Provider.AWS_LZA,
      period,
      triggeredBy: 'persist.test',
      lines: [{ accountIdentifier: account, serviceLine: 'AmazonEC2', amount: 22, currency: 'CAD' }],
    });

    const active = await prisma.actualSpend.findMany({
      where: { licencePlate: product.licencePlate, supersededBy: null },
    });
    expect(active).toHaveLength(1);
    expect(active[0]?.amountCad).toBe(22);
    expect(active[0]?.ingestionRunId).toBe(second.runId);

    const superseded = await prisma.actualSpend.findMany({
      where: { licencePlate: product.licencePlate, ingestionRunId: first.runId },
    });
    expect(superseded).toHaveLength(1);
    expect(superseded[0]?.supersededBy).toBeTruthy();
  });

  it('writes unmatched rows for unknown accounts', async () => {
    const result = await persistBillingPeriod({
      provider: Provider.AWS_LZA,
      period,
      triggeredBy: 'persist.test',
      lines: [{ accountIdentifier: nextAccount('9999'), serviceLine: 'AmazonS3', amount: 8, currency: 'CAD' }],
    });

    expect(result.rowsLoaded).toBe(0);
    expect(result.rowsUnmatched).toBe(1);
    const unmatched = await prisma.unmatchedBillingLine.findFirst({
      where: { ingestionRunId: result.runId },
    });
    expect(unmatched?.amountCad).toBe(8);
  });

  it('persists an empty month as SUCCESS with a $0 rollup', async () => {
    const product = await createLinkedProduct(nextAccount('5555'));
    const result = await persistBillingPeriod({
      provider: Provider.AWS_LZA,
      period: emptyPeriod,
      triggeredBy: 'persist.test',
      lines: [],
    });

    expect(result.status).toBe(FinanceIngestionStatus.SUCCESS);
    expect(result.rowsLoaded).toBe(0);
    const run = await prisma.ingestionRun.findUniqueOrThrow({ where: { id: result.runId } });
    expect(run.isScoped).toBe(false);

    const rollup = await prisma.monthlyProductSpendRollup.findUnique({
      where: {
        licencePlate_provider_year_month: {
          licencePlate: product.licencePlate,
          provider: Provider.AWS_LZA,
          year: 2026,
          month: 4,
        },
      },
    });
    expect(rollup?.amountCad).toBe(0);
  });

  it('rejects classic AWS before creating a run', async () => {
    await expect(
      persistBillingPeriod({
        provider: Provider.AWS,
        period,
        triggeredBy: 'persist.test',
        lines: [{ accountIdentifier: nextAccount('5555'), serviceLine: 'AmazonEC2', amount: 1, currency: 'CAD' }],
      }),
    ).rejects.toThrow(/AWS_LZA/);

    const runs = await prisma.ingestionRun.findMany({ where: { provider: Provider.AWS, triggeredBy: 'persist.test' } });
    expect(runs).toHaveLength(0);
  });

  async function persistLines(
    provider: Provider,
    at: { year: number; month: number },
    account: string,
    amount: number,
  ) {
    return persistBillingPeriod({
      provider,
      period: at,
      triggeredBy: 'persist.test',
      lines: [{ accountIdentifier: account, serviceLine: 'AmazonEC2', amount, currency: 'CAD' }],
    });
  }

  async function activeAmounts(licencePlate: string, at: { year: number; month: number }) {
    const rows = await prisma.actualSpend.findMany({
      where: { licencePlate, year: at.year, month: at.month, supersededBy: null },
    });
    return rows.map((row) => row.amountCad);
  }

  async function rollupAmount(licencePlate: string, at: { year: number; month: number }) {
    const rollup = await prisma.monthlyProductSpendRollup.findUnique({
      where: {
        licencePlate_provider_year_month: {
          licencePlate,
          provider: Provider.AWS_LZA,
          year: at.year,
          month: at.month,
        },
      },
    });
    return rollup?.amountCad;
  }

  it('refuses to replace existing actuals with an empty set', async () => {
    const at = { year: 2026, month: 8 };
    const account = nextAccount('5555');
    const product = await createLinkedProduct(account);
    await persistLines(Provider.AWS_LZA, at, account, 40);

    await expect(
      persistBillingPeriod({ provider: Provider.AWS_LZA, period: at, triggeredBy: 'persist.test', lines: [] }),
    ).rejects.toBeInstanceOf(EmptyReplaceRefusedError);

    expect(await activeAmounts(product.licencePlate, at)).toEqual([40]);
    expect(await rollupAmount(product.licencePlate, at)).toBe(40);
  });

  it('replaces existing actuals with an empty set when explicitly allowed', async () => {
    const at = { year: 2026, month: 9 };
    const account = nextAccount('5555');
    const product = await createLinkedProduct(account);
    await persistLines(Provider.AWS_LZA, at, account, 40);

    const result = await persistBillingPeriod({
      provider: Provider.AWS_LZA,
      period: at,
      triggeredBy: 'persist.test',
      lines: [],
      allowEmptyReplace: true,
    });

    expect(result.status).toBe(FinanceIngestionStatus.SUCCESS);
    expect(await activeAmounts(product.licencePlate, at)).toEqual([]);
    expect(await rollupAmount(product.licencePlate, at)).toBe(0);
  });

  it('rolls back to the previous generation when a run fails after writing', async () => {
    const at = { year: 2026, month: 10 };
    const account = nextAccount('5555');
    const product = await createLinkedProduct(account);
    await persistLines(Provider.AWS_LZA, at, account, 40);

    (evaluateSpendFlagsForPeriodAndLater as jest.Mock).mockRejectedValueOnce(new Error('flag evaluation exploded'));
    await expect(persistLines(Provider.AWS_LZA, at, account, 75)).rejects.toThrow('flag evaluation exploded');

    expect(await activeAmounts(product.licencePlate, at)).toEqual([40]);
    expect(await rollupAmount(product.licencePlate, at)).toBe(40);
    const failed = await prisma.ingestionRun.findFirst({
      where: {
        provider: Provider.AWS_LZA,
        status: FinanceIngestionStatus.FAILED,
        errorMessage: 'flag evaluation exploded',
      },
    });
    expect(failed).toBeTruthy();
    expect(await prisma.actualSpend.count({ where: { ingestionRunId: failed!.id } })).toBe(0);
  });

  it('recovers a run interrupted mid-swap before writing the next generation', async () => {
    const at = { year: 2026, month: 11 };
    const account = nextAccount('5555');
    const product = await createLinkedProduct(account);
    const first = await persistLines(Provider.AWS_LZA, at, account, 40);

    // Simulate a pod killed after superseding the old generation but before activating the new one.
    const interrupted = await prisma.ingestionRun.create({
      data: {
        provider: Provider.AWS_LZA,
        periodStart: new Date(Date.UTC(at.year, at.month - 1, 1)),
        periodEnd: new Date(Date.UTC(at.year, at.month, 0, 23, 59, 59, 999)),
        status: FinanceIngestionStatus.RUNNING,
        triggeredBy: 'persist.test',
        isScoped: false,
      },
    });
    await prisma.actualSpend.updateMany({
      where: { ingestionRunId: first.runId },
      data: { supersededBy: interrupted.id },
    });
    await prisma.actualSpend.create({
      data: {
        licencePlate: product.licencePlate,
        provider: Provider.AWS_LZA,
        serviceLine: 'AmazonEC2',
        year: at.year,
        month: at.month,
        amountCad: 999,
        sourceCurrency: 'CAD',
        ingestionRunId: interrupted.id,
        supersededBy: interrupted.id,
      },
    });
    expect(await activeAmounts(product.licencePlate, at)).toEqual([]);

    const next = await persistLines(Provider.AWS_LZA, at, account, 55);

    expect(next.status).toBe(FinanceIngestionStatus.SUCCESS);
    expect(await activeAmounts(product.licencePlate, at)).toEqual([55]);
    expect(await rollupAmount(product.licencePlate, at)).toBe(55);
    expect(await prisma.actualSpend.count({ where: { ingestionRunId: interrupted.id } })).toBe(0);
    const recovered = await prisma.ingestionRun.findUniqueOrThrow({ where: { id: interrupted.id } });
    expect(recovered.status).toBe(FinanceIngestionStatus.FAILED);
  });

  it('refuses a payload whose lines all normalize to zero when actuals exist', async () => {
    const at = { year: 2026, month: 5 };
    const account = nextAccount('5555');
    const product = await createLinkedProduct(account);
    await persistLines(Provider.AWS_LZA, at, account, 40);

    await expect(persistLines(Provider.AWS_LZA, at, account, 0)).rejects.toBeInstanceOf(EmptyReplaceRefusedError);
    expect(await activeAmounts(product.licencePlate, at)).toEqual([40]);
  });

  it('rolls back a failed first ingest without leaving CA$0 rollups or unmatched rows', async () => {
    const at = { year: 2026, month: 6 };
    const account = nextAccount('5555');
    const product = await createLinkedProduct(account);
    const strayAccount = nextAccount('9999');

    (evaluateSpendFlagsForPeriodAndLater as jest.Mock).mockRejectedValueOnce(new Error('first load exploded'));
    await expect(
      persistBillingPeriod({
        provider: Provider.AWS_LZA,
        period: at,
        triggeredBy: 'persist.test',
        lines: [
          { accountIdentifier: account, serviceLine: 'AmazonEC2', amount: 12, currency: 'CAD' },
          { accountIdentifier: strayAccount, serviceLine: 'AmazonS3', amount: 3, currency: 'CAD' },
        ],
      }),
    ).rejects.toThrow('first load exploded');

    expect(await activeAmounts(product.licencePlate, at)).toEqual([]);
    expect(await rollupAmount(product.licencePlate, at)).toBeUndefined();
    expect(
      await prisma.unmatchedBillingLine.count({
        where: { provider: Provider.AWS_LZA, accountIdentifier: strayAccount },
      }),
    ).toBe(0);
    // Flags are re-evaluated after the rollback (first call rejected, retry after restore).
    expect((evaluateSpendFlagsForPeriodAndLater as jest.Mock).mock.calls.length).toBeGreaterThanOrEqual(2);
  });

  it('restores unmatched rows that a failed run updated or removed', async () => {
    const at = { year: 2026, month: 3 };
    const keptAccount = nextAccount('9999');
    const droppedAccount = nextAccount('9999');
    await persistBillingPeriod({
      provider: Provider.AWS_LZA,
      period: at,
      triggeredBy: 'persist.test',
      lines: [
        { accountIdentifier: keptAccount, serviceLine: 'AmazonS3', amount: 5, currency: 'CAD' },
        { accountIdentifier: droppedAccount, serviceLine: 'AmazonS3', amount: 7, currency: 'CAD' },
      ],
    });

    (evaluateSpendFlagsForPeriodAndLater as jest.Mock).mockRejectedValueOnce(new Error('second load exploded'));
    await expect(
      persistBillingPeriod({
        provider: Provider.AWS_LZA,
        period: at,
        triggeredBy: 'persist.test',
        lines: [{ accountIdentifier: keptAccount, serviceLine: 'AmazonS3', amount: 50, currency: 'CAD' }],
      }),
    ).rejects.toThrow('second load exploded');

    const rows = await prisma.unmatchedBillingLine.findMany({
      where: {
        provider: Provider.AWS_LZA,
        year: at.year,
        month: at.month,
        accountIdentifier: { in: [keptAccount, droppedAccount] },
      },
      select: { accountIdentifier: true, amountCad: true },
    });
    const amounts = new Map(rows.map((row) => [row.accountIdentifier, row.amountCad]));
    expect(amounts.get(keptAccount)).toBe(5);
    expect(amounts.get(droppedAccount)).toBe(7);
  });
});
