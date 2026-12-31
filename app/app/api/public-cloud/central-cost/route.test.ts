import { expect } from '@jest/globals';
import type { Session } from 'next-auth';
import { elapsedFiscalYearMonths, nextTwelveMonths } from '@/components/public-cloud/central-cost/central-cost-rules';
import { lastCompleteMonth } from '@/components/public-cloud/finance/finance-measure-utils';
import { getFiscalYearStartYear } from '@/components/public-cloud/forecast/forecast-grid-utils';
import { GlobalRole } from '@/constants';
import { generateSession } from '@/core/auth-options';
import prisma from '@/core/prisma';
import { getRandomOrganization } from '@/helpers/mock-resources/core';
import { mockNoRoleUsers, upsertMockUser } from '@/helpers/mock-users';
import { DB_DATA } from '@/jest.mock';
import { ProjectStatus, Provider } from '@/prisma/client';
import { mockedGetServerSession, mockSessionByIdirGuid } from '@/services/api-test/core';
import {
  getCentralCostCurrentRateCard,
  getCentralCostExport,
  getCentralCostHistory,
  getCentralCostRateCards,
  getCentralCostReport,
  getProductCentralCost,
  postCentralCostOverride,
  postCentralCostRateCard,
  postCentralCostSizing,
} from '@/services/api-test/public-cloud/central-cost';
import {
  createRateCardVersion,
  getCentralCostReport as loadCentralCostReport,
  getCurrentRateCard,
  runSizing,
  setSizeOverride,
} from '@/services/db/public-cloud-central-cost';

// Illustrative amounts only (public repository).
const FY = getFiscalYearStartYear(new Date());
const owner = mockNoRoleUsers[0];
const roleUser = mockNoRoleUsers[1];

/**
 * Sign in as a user holding exactly `role`. The sandbox mock users for
 * finance-manager and billing-manager share one GUID, so a role-based mock
 * session cannot tell them apart; build the session directly instead.
 */
async function mockSessionByRole(role: GlobalRole) {
  await upsertMockUser(roleUser);
  const session = await generateSession({
    session: {} as Session,
    token: { name: roleUser.displayName, email: roleUser.email, idirGuid: roleUser.idirGuid } as any,
    userSession: {
      roles: [role],
      idirGuid: roleUser.idirGuid,
      teams: [],
      sub: 'test-sub',
      accessToken: 'test-access',
      refreshToken: 'test-refresh',
      idToken: 'test-id',
    },
  });
  mockedGetServerSession.mockResolvedValue(session);
}

function rateCardBody(overrides: Record<string, unknown> = {}) {
  return {
    fiscalYearStart: FY,
    annualCentralCostCad: 3_000_000,
    recoveredOutsideRegistryCad: 300_000,
    lowerBoundM: 500,
    lowerBoundL: 2_000,
    lowerBoundXL: 7_500,
    rates: (['AWS', 'AZURE'] as const).flatMap((providerGroup) => [
      { providerGroup, size: 'S', monthlyCad: 1_000 },
      { providerGroup, size: 'M', monthlyCad: 2_000 },
      { providerGroup, size: 'L', monthlyCad: 4_000 },
      { providerGroup, size: 'XL', monthlyCad: 8_000 },
    ]),
    supersedesId: null,
    ...overrides,
  };
}

let plateCounter = 0;
async function createProduct(provider: Provider, opts: { status?: ProjectStatus; name?: string } = {}) {
  const org = DB_DATA.organizations[0] ?? getRandomOrganization();
  const user = await prisma.user.findFirstOrThrow({ where: { idirGuid: owner.idirGuid } });
  plateCounter += 1;
  return prisma.publicCloudProduct.create({
    data: {
      licencePlate: `cc${plateCounter}${Date.now().toString(36).slice(-4)}`,
      name: opts.name ?? `Central cost test ${plateCounter}`,
      description: 'central cost test',
      status: opts.status ?? ProjectStatus.ACTIVE,
      budget: { dev: 0, test: 0, prod: 0, tools: 0 },
      projectOwnerId: user.id,
      primaryTechnicalLeadId: user.id,
      expenseAuthorityId: user.id,
      organizationId: org.id,
      provider,
      requiresNetworking: false,
      networkingReason: '',
      providerSelectionReasons: ['Cost Efficiency'],
      providerSelectionReasonsNote: 'central cost test',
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
      billingAccountLinks: [],
      members: [],
    },
  });
}

async function addForecast(licencePlate: string, monthlyAmount: number) {
  await prisma.cloudCostForecast.create({
    data: {
      licencePlate,
      monthlyValues: nextTwelveMonths(new Date()).map((m) => ({ ...m, amount: monthlyAmount, currency: 'CAD' })),
    },
  });
}

async function addLastActual(licencePlate: string, provider: Provider, amountCad: number) {
  const complete = lastCompleteMonth(new Date());
  await prisma.monthlyProductSpendRollup.create({
    data: { licencePlate, provider, year: complete.year, month: complete.month, amountCad },
  });
}

async function currentSizeId(licencePlate: string) {
  const report = await loadCentralCostReport({ fiscalYearStart: FY });
  return report.rows.find((row) => row.licencePlate === licencePlate)?.sizeRecordId ?? null;
}

describe('Public Cloud central cost', () => {
  const plates: Record<string, string> = {};
  let rateCardId = '';

  it('denies the report to users without a central cost role', async () => {
    await mockSessionByIdirGuid(owner.idirGuid);
    const res = await getCentralCostReport(FY);
    expect(res.status).toBe(401);
  });

  it('shows the empty state when there is no rate card (E8)', async () => {
    const product = await createProduct(Provider.AZURE);
    plates.empty = product.licencePlate;
    await mockSessionByIdirGuid(owner.idirGuid);
    const res = await getProductCentralCost(product.licencePlate);
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.rateCard).toBeNull();
    expect(data.fiscalYear.start).toBe(FY);
  });

  it('lets a billing reader view but not change the rate card', async () => {
    await mockSessionByRole(GlobalRole.Billingreader);
    expect((await getCentralCostReport(FY)).status).toBe(200);
    expect((await postCentralCostRateCard(rateCardBody())).status).toBe(401);
  });

  it('lets a finance manager create the rate card, rejecting invalid bounds', async () => {
    await mockSessionByRole(GlobalRole.FinanceManager);
    const bad = await postCentralCostRateCard(rateCardBody({ lowerBoundL: 400 }));
    expect(bad.status).toBe(400);

    const res = await postCentralCostRateCard(rateCardBody());
    expect(res.status).toBe(201);
    const card = await res.json();
    rateCardId = card.id;
    expect(card.createdBy).toBe(roleUser.email);
    expect(card.supersedesId).toBeNull();
  });

  it('sizes all active projects and keeps the inputs used (T1 to T4, E9)', async () => {
    const azure = await createProduct(Provider.AZURE);
    await addLastActual(azure.licencePlate, Provider.AZURE, 1_800);
    await addForecast(azure.licencePlate, 2_400);
    plates.azureL = azure.licencePlate;

    const lza = await createProduct(Provider.AWS_LZA);
    await addLastActual(lza.licencePlate, Provider.AWS_LZA, 9_000);
    await addForecast(lza.licencePlate, 6_000);
    plates.lzaXL = lza.licencePlate;

    const classic = await createProduct(Provider.AWS);
    await addForecast(classic.licencePlate, 300);
    plates.classicS = classic.licencePlate;

    const archived = await createProduct(Provider.AZURE, { status: ProjectStatus.INACTIVE });
    await addForecast(archived.licencePlate, 50_000);
    plates.archived = archived.licencePlate;

    await mockSessionByRole(GlobalRole.FinanceManager);
    const res = await postCentralCostSizing({ fiscalYearStart: FY });
    expect(res.status).toBe(200);
    const run = await res.json();
    // empty (no spend data), Azure, LZA and classic; archived excluded.
    expect(run.projectCount).toBe(4);

    const report = await (await getCentralCostReport(FY)).json();
    const byPlate = new Map(report.rows.map((row: any) => [row.licencePlate, row]));
    expect(byPlate.has(plates.archived)).toBe(false);

    expect(byPlate.get(plates.azureL)).toMatchObject({
      size: 'L',
      source: 'SIZING_RUN',
      lastActualCad: 1_800,
      forecastAvgCad: 2_400,
      sizingBasisCad: 2_400,
      monthlyCentralCostCad: 4_000,
      annualCentralCostCad: 48_000,
    });
    expect(byPlate.get(plates.lzaXL)).toMatchObject({
      size: 'XL',
      sizingBasisCad: 9_000,
      monthlyCentralCostCad: 8_000,
    });
    expect(byPlate.get(plates.classicS)).toMatchObject({
      size: 'S',
      providerGroup: 'AWS',
      lastActualYear: null,
      sizingBasisCad: 300,
      monthlyCentralCostCad: 1_000,
    });
    expect(byPlate.get(plates.empty)).toMatchObject({ size: 'S', noSpendData: true });

    // 4 projects: 4,000 + 8,000 + 1,000 + 1,000 = 14,000 a month = 168,000 a year.
    expect(report.summary.totalAnnualCad).toBe(168_000);
    expect(report.totals.unallocated.amountCad).toBe(3_000_000 - 300_000 - 168_000);
  });

  it('shows a project created after the run as estimated, not yet sized (2.4)', async () => {
    const late = await createProduct(Provider.AZURE);
    await addForecast(late.licencePlate, 600);
    plates.lateM = late.licencePlate;

    await mockSessionByRole(GlobalRole.FinanceManager);
    const report = await (await getCentralCostReport(FY)).json();
    const row = report.rows.find((r: any) => r.licencePlate === late.licencePlate);
    expect(row).toMatchObject({ size: 'M', source: 'ESTIMATED', sizedAt: null, monthlyCentralCostCad: 2_000 });
  });

  it('overrides a size with a reason and keeps it through a re-run (T8, E11)', async () => {
    await mockSessionByRole(GlobalRole.PublicAdmin);
    const noReason = await postCentralCostOverride({
      fiscalYearStart: FY,
      licencePlate: plates.azureL,
      size: 'M',
      reason: '   ',
      supersedesId: await currentSizeId(plates.azureL),
    });
    expect(noReason.status).toBe(400);

    const res = await postCentralCostOverride({
      fiscalYearStart: FY,
      licencePlate: plates.azureL,
      size: 'M',
      reason: 'Borderline project',
      supersedesId: await currentSizeId(plates.azureL),
    });
    expect(res.status).toBe(201);

    const rerun = await postCentralCostSizing({ fiscalYearStart: FY, licencePlate: plates.azureL });
    expect((await rerun.json()).overridesKept).toBe(1);

    const report = await (await getCentralCostReport(FY)).json();
    expect(report.rows.find((r: any) => r.licencePlate === plates.azureL)).toMatchObject({
      size: 'M',
      source: 'OVERRIDE',
      computedSize: 'L',
      overrideReason: 'Borderline project',
      monthlyCentralCostCad: 2_000,
    });

    const history = await (await getCentralCostHistory(FY, plates.azureL)).json();
    expect(history.history.map((h: any) => [h.source, h.size, h.computedSize])).toEqual([
      ['OVERRIDE', 'M', 'L'],
      ['OVERRIDE', 'M', 'L'],
      ['SIZING_RUN', 'L', 'L'],
    ]);
    expect(history.history[1].createdBy).toBe(roleUser.email);
  });

  it('removes an override back to the calculated size, with a reason', async () => {
    await mockSessionByRole(GlobalRole.PublicAdmin);
    const res = await postCentralCostOverride({
      fiscalYearStart: FY,
      licencePlate: plates.azureL,
      size: null,
      reason: 'Spend confirmed',
      supersedesId: await currentSizeId(plates.azureL),
    });
    expect(res.status).toBe(201);
    const report = await (await getCentralCostReport(FY)).json();
    expect(report.rows.find((r: any) => r.licencePlate === plates.azureL)).toMatchObject({
      size: 'L',
      source: 'SIZING_RUN',
      overrideReason: null,
    });
    const again = await postCentralCostOverride({
      fiscalYearStart: FY,
      licencePlate: plates.azureL,
      size: null,
      reason: 'twice',
      supersedesId: await currentSizeId(plates.azureL),
    });
    expect(again.status).toBe(400);
  });

  it('keeps every rate card version and applies a change immediately (T11, E7)', async () => {
    await mockSessionByRole(GlobalRole.FinanceManager);
    const updated = rateCardBody({
      supersedesId: rateCardId,
      rates: rateCardBody().rates.map((r) =>
        r.providerGroup === 'AWS' && r.size === 'XL' ? { ...r, monthlyCad: 8_400 } : r,
      ),
    });
    const res = await postCentralCostRateCard(updated);
    expect(res.status).toBe(201);
    const card = await res.json();
    expect(card.supersedesId).toBe(rateCardId);

    // A second editor still holding the old version is refused, not silently overwritten.
    const stale = await postCentralCostRateCard(rateCardBody({ supersedesId: rateCardId }));
    expect(stale.status).toBe(409);

    const report = await (await getCentralCostReport(FY)).json();
    expect(report.rows.find((r: any) => r.licencePlate === plates.lzaXL).monthlyCentralCostCad).toBe(8_400);

    const cards = await (await getCentralCostRateCards(FY)).json();
    expect(cards.current.id).toBe(card.id);
    expect(cards.history).toHaveLength(2);
    expect(cards.history.every((h: any) => h.createdBy && h.createdAt)).toBe(true);
  });

  it('hides rate card history from viewers who cannot manage it (1.2)', async () => {
    await mockSessionByRole(GlobalRole.Billingreader);
    const cards = await (await getCentralCostRateCards(FY)).json();
    expect(cards.current).not.toBeNull();
    expect(cards.history).toBeNull();
    expect((await postCentralCostSizing({ fiscalYearStart: FY })).status).toBe(401);
  });

  it('shows the project section with size, central cost and TCO to the product team', async () => {
    await mockSessionByIdirGuid(owner.idirGuid);
    const res = await getProductCentralCost(plates.lzaXL);
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.size).toMatchObject({ size: 'XL', source: 'SIZING_RUN' });
    expect(data.monthlyCentralCostCad).toBe(8_400);
    expect(data.annualCentralCostCad).toBe(100_800);
    expect(data.rateCard.rates).toHaveLength(4);
    expect(data.rateCard.rates.every((r: any) => r.providerGroup === 'AWS')).toBe(true);
    expect(data.tco).toHaveLength(2);
    expect(data.tco[0].centralCostCad).toBe(100_800);
    expect(data.tco[0].tcoCad).toBe(data.tco[0].forecastSpendCad + 100_800);
    // No next-FY rate card yet: this year's rates are used and noted.
    expect(data.tco[1].note).toMatch(/rates are not set yet/);
  });

  it('gives any signed-in user the current rate card for the new request estimate', async () => {
    await mockSessionByIdirGuid(owner.idirGuid);
    const res = await getCentralCostCurrentRateCard();
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.rateCard.rates).toHaveLength(8);
    expect(data.rateCard.annualCentralCostCad).toBeUndefined();
  });

  it('exports the filtered list and summary as CSV with the showback notice (5.4, 6.1)', async () => {
    await mockSessionByRole(GlobalRole.Billingreader);
    const res = await getCentralCostExport({ fiscalYear: FY, format: 'csv', provider: 'AWS' });
    expect(res.status).toBe(200);
    const csv = await res.text();
    expect(csv.split('\n')[0]).toBe('Showback only. Not an invoice.');
    expect(csv).toContain(plates.lzaXL);
    expect(csv).toContain(plates.classicS);
    expect(csv).not.toContain(plates.azureL);
    expect(csv).toContain('Summary by provider and size');
    expect(csv).toContain('Unallocated (CAD)');

    const xlsx = await getCentralCostExport({ fiscalYear: FY, format: 'xlsx' });
    expect(xlsx.status).toBe(200);
    expect(xlsx.headers.get('Content-Type')).toContain('spreadsheetml');
  });

  it('reports monthly total and fiscal year to date against the forecast', async () => {
    // Last fiscal year at a fixed date, so the result does not depend on the day the test runs.
    const fiscalYearStart = FY - 1;
    const now = new Date(fiscalYearStart, 9, 15); // October: April to September are complete
    await createRateCardVersion({ ...rateCardBody(), fiscalYearStart } as any, 'finance@example.com');

    const product = await createProduct(Provider.AZURE, { name: 'Over target' });
    await prisma.publicCloudProduct.update({
      where: { licencePlate: product.licencePlate },
      data: { createdAt: new Date(Date.UTC(fiscalYearStart, 4, 10)) }, // May: April is out of scope
    });
    const months = elapsedFiscalYearMonths(fiscalYearStart, now);
    await prisma.cloudCostForecast.create({
      data: {
        licencePlate: product.licencePlate,
        monthlyValues: months.map((m) => ({ ...m, amount: 2_000, currency: 'CAD' })),
      },
    });
    await prisma.monthlyProductSpendRollup.createMany({
      data: [...months.slice(1), { year: now.getFullYear(), month: 10 }].map((m) => ({
        ...m,
        licencePlate: product.licencePlate,
        provider: Provider.AZURE,
        amountCad: 3_000,
      })),
    });

    const report = await loadCentralCostReport({ fiscalYearStart, now });
    const row = report.rows.find((r) => r.licencePlate === product.licencePlate)!;
    expect(row.monthlyCentralCostCad).toBe(4_000);
    expect(row.monthlyTotal).toEqual({ year: fiscalYearStart, month: 9, totalCad: 7_000 });
    // May to September: 5 x (3,000 + 4,000) against 5 x (2,000 + 4,000). October is not complete.
    expect(row.toDate).toEqual({
      monthsElapsed: 5,
      monthsWithActual: 5,
      totalCad: 35_000,
      targetCad: 30_000,
      percent: 16.7,
      status: 'OVER',
    });
    expect(report.toDate.through).toEqual({ year: fiscalYearStart, month: 9 });
    expect(report.toDate.groups.find((g) => g.group === 'AZURE')).toMatchObject({ comparedCount: 1, status: 'OVER' });

    await mockSessionByRole(GlobalRole.Billingreader);
    const csv = await (await getCentralCostExport({ fiscalYear: fiscalYearStart, format: 'csv' })).text();
    expect(csv).toContain('Total cost against target, fiscal year to date');
  });

  it('keeps a project name that looks like a formula as text in the CSV', async () => {
    const product = await createProduct(Provider.AWS_LZA, { name: '=1+1 formula name' });
    await mockSessionByRole(GlobalRole.Billingreader);
    const csv = await (await getCentralCostExport({ fiscalYear: FY, format: 'csv' })).text();
    const line = csv.split('\n').find((l) => l.includes(product.licencePlate));
    expect(line).toContain("'=1+1 formula name");
    expect(line).not.toMatch(/,=1\+1/);
  });

  it('refuses every endpoint when the finance preview is off (production)', async () => {
    await mockSessionByRole(GlobalRole.Admin);
    const session = (await mockedGetServerSession()) as Session;
    mockedGetServerSession.mockResolvedValue({
      ...session,
      previews: { ...session.previews, publicCloudFinance: false },
    });
    const card = await getCurrentRateCard(FY);
    const responses = await Promise.all([
      getCentralCostReport(FY),
      getCentralCostExport({ fiscalYear: FY, format: 'csv' }),
      getCentralCostRateCards(FY),
      getCentralCostCurrentRateCard(),
      getCentralCostHistory(FY, plates.azureL),
      getProductCentralCost(plates.azureL),
      postCentralCostRateCard(rateCardBody({ supersedesId: card!.id })),
      postCentralCostSizing({ fiscalYearStart: FY }),
      postCentralCostOverride({
        fiscalYearStart: FY,
        licencePlate: plates.azureL,
        size: 'S',
        reason: 'Preview off',
        supersedesId: await currentSizeId(plates.azureL),
      }),
    ]);
    expect(responses.map((res) => res.status)).toEqual(responses.map(() => 401));
    expect((await getCurrentRateCard(FY))!.id).toBe(card!.id);
  });

  it('refuses an override made from a size that has since changed', async () => {
    const input = { fiscalYearStart: FY, licencePlate: plates.classicS, actor: 'admin@example.com' };
    const opened = await currentSizeId(plates.classicS);
    await setSizeOverride({ ...input, size: 'M', reason: 'First admin', supersedesId: opened });
    await expect(
      setSizeOverride({ ...input, size: 'XL', reason: 'Second admin', supersedesId: opened }),
    ).rejects.toMatchObject({ kind: 'conflict' });
  });

  it('keeps sizing a project whose newest record has an earlier timestamp', async () => {
    const run = { fiscalYearStart: FY, licencePlate: plates.lzaXL, actor: 'sizing@example.com' };
    await runSizing(run);
    const before = await currentSizeId(plates.lzaXL);
    await runSizing({ ...run, now: new Date(Date.now() - 60_000) });
    const after = await currentSizeId(plates.lzaXL);
    expect(after).not.toBe(before);
    await expect(runSizing(run)).resolves.toMatchObject({ projectCount: 1 });
  });

  it('leaves projects that started after a past fiscal year out of its report and sizing', async () => {
    const fiscalYearStart = FY - 1;
    const report = await loadCentralCostReport({ fiscalYearStart });
    expect(report.rows.map((row) => row.licencePlate)).not.toContain(plates.azureL);
    await expect(
      runSizing({ fiscalYearStart, licencePlate: plates.azureL, actor: 'sizing@example.com' }),
    ).rejects.toMatchObject({ kind: 'not-found' });
  });

  it('estimates next year on next year bounds, the same on the product page and central view', async () => {
    const fiscalYearStart = FY + 1;
    await createRateCardVersion({ ...rateCardBody(), fiscalYearStart, lowerBoundL: 3_000 } as any, 'f@example.com');
    const report = await loadCentralCostReport({ fiscalYearStart });
    expect(report.rows.find((row) => row.licencePlate === plates.azureL)?.size).toBe('M');
    await mockSessionByIdirGuid(owner.idirGuid);
    const data = await (await getProductCentralCost(plates.azureL)).json();
    expect(data.tco.map((row: any) => row.size)).toEqual(['L', 'M']);
  });

  it('refuses the second of two overlapping rate card saves', async () => {
    const current = await getCurrentRateCard(FY);
    const body = rateCardBody({ supersedesId: current!.id }) as any;
    const results = await Promise.allSettled([
      createRateCardVersion(body, 'editor-one@example.com'),
      createRateCardVersion(body, 'editor-two@example.com'),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const refused = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
    expect(refused.reason.kind).toBe('conflict');

    const history = await prisma.publicCloudCentralCostRateCard.findMany({ where: { supersedesId: current!.id } });
    expect(history).toHaveLength(1);
  });

  it('never lets a sizing run silently replace an override written at the same time', async () => {
    const plate = plates.lzaXL;
    const results = await Promise.allSettled([
      runSizing({ fiscalYearStart: FY, actor: 'sizing@example.com' }),
      setSizeOverride({
        fiscalYearStart: FY,
        licencePlate: plate,
        size: 'S',
        reason: 'Race test',
        supersedesId: await currentSizeId(plate),
        actor: 'admin@example.com',
      }),
    ]);
    for (const result of results) {
      if (result.status === 'rejected') expect(result.reason.kind).toBe('conflict');
    }

    const latest = await prisma.publicCloudProductCentralCostSize.findUniqueOrThrow({
      where: { id: (await currentSizeId(plate))! },
    });
    // Either the override was saved and is still the current size, or its caller was told it failed.
    if (results[1].status === 'fulfilled') {
      expect(latest.source).toBe('OVERRIDE');
      expect(latest.size).toBe('S');
    }

    // The database refuses a second successor to the same size row.
    const { id, ...copy } = latest;
    await prisma.publicCloudProductCentralCostSize.create({ data: { ...copy, supersedesId: id } });
    await expect(
      prisma.publicCloudProductCentralCostSize.create({ data: { ...copy, supersedesId: id } }),
    ).rejects.toMatchObject({ code: 'P2002' });
  });
});
