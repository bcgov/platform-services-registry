/**
 * Seed an illustrative Public Cloud central cost rate card for the current
 * fiscal year, for local TCO showback testing. Amounts are illustrative only.
 * Run: pnpm run seed-central-cost-local
 *
 * Append-only: does nothing when the fiscal year already has a rate card.
 */
import { formatFiscalYearLabel, getFiscalYearStartYear } from '../components/public-cloud/forecast/forecast-grid-utils';
import prisma from '../core/prisma';
import { createRateCardVersion, getCurrentRateCard } from '../services/db/public-cloud-central-cost';

const ACTOR = 'seed-central-cost-local';

async function main() {
  const fiscalYearStart = getFiscalYearStartYear(new Date());
  const label = formatFiscalYearLabel(fiscalYearStart);
  if (await getCurrentRateCard(fiscalYearStart)) {
    console.log(`${label} already has a rate card; nothing to do.`);
    return;
  }

  await createRateCardVersion(
    {
      fiscalYearStart,
      annualCentralCostCad: 3_000_000,
      recoveredOutsideRegistryCad: 300_000,
      lowerBoundM: 500,
      lowerBoundL: 2_000,
      lowerBoundXL: 7_500,
      rates: (['AWS', 'AZURE'] as const).flatMap((providerGroup) => [
        { providerGroup, size: 'S' as const, monthlyCad: 1_000 },
        { providerGroup, size: 'M' as const, monthlyCad: 2_000 },
        { providerGroup, size: 'L' as const, monthlyCad: 4_000 },
        { providerGroup, size: 'XL' as const, monthlyCad: 8_000 },
      ]),
      supersedesId: null,
    },
    ACTOR,
  );
  console.log(`Created an illustrative ${label} central cost rate card.`);
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
