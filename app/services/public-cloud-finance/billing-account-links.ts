import { isFinanceProvider, publicCloudEnvironmentKeys, PublicCloudEnvironmentKey } from '@/constants/public-cloud';
import { Provider } from '@/prisma/client';
import { normalizeStoredAwsLzaAccounts } from '@/services/aws-lza/accounts';
import { normalizeStoredAzureSubscriptions } from '@/services/azure/subscriptions';

export type BillingAccountLink = {
  provider: Provider;
  accountIdentifier: string;
  environment?: PublicCloudEnvironmentKey;
};

function isProvider(value: unknown): value is Provider {
  return value === Provider.AWS || value === Provider.AWS_LZA || value === Provider.AZURE;
}

function isEnvironment(value: unknown): value is PublicCloudEnvironmentKey {
  return typeof value === 'string' && publicCloudEnvironmentKeys.includes(value as PublicCloudEnvironmentKey);
}

/** Normalize stored billingAccountLinks Json. */
export function normalizeBillingAccountLinks(links: unknown): BillingAccountLink[] {
  if (!Array.isArray(links)) return [];

  return links.filter((link): link is BillingAccountLink => {
    if (!link || typeof link !== 'object' || Array.isArray(link)) return false;
    const candidate = link as Record<string, unknown>;
    if (!isProvider(candidate.provider)) return false;
    if (typeof candidate.accountIdentifier !== 'string' || candidate.accountIdentifier.length === 0) return false;
    if (candidate.environment !== undefined && !isEnvironment(candidate.environment)) return false;
    return true;
  });
}

/**
 * Resolve account/subscription identifiers used for spend join: explicit
 * billingAccountLinks plus the provisioned AWS_LZA awsAccounts / Azure
 * azureSubscriptions, de-duplicated (links win on conflicts).
 *
 * Native accounts are always included so an account provisioned after an admin
 * resolves an unmatched line (which writes billingAccountLinks) still matches.
 * Classic AWS has no native account field — links only.
 */
export function resolveBillingAccountIdentifiers(product: {
  provider: Provider;
  billingAccountLinks?: unknown;
  awsAccounts?: unknown;
  azureSubscriptions?: unknown;
}): BillingAccountLink[] {
  const merged = new Map<string, BillingAccountLink>();
  for (const link of [...normalizeBillingAccountLinks(product.billingAccountLinks), ...nativeAccountLinks(product)]) {
    const key = accountJoinKey(link.provider, link.accountIdentifier);
    if (!merged.has(key)) merged.set(key, link);
  }
  return [...merged.values()];
}

function nativeAccountLinks(product: {
  provider: Provider;
  awsAccounts?: unknown;
  azureSubscriptions?: unknown;
}): BillingAccountLink[] {
  if (product.provider === Provider.AWS_LZA) {
    return normalizeStoredAwsLzaAccounts(product.awsAccounts).map((account) => ({
      provider: Provider.AWS_LZA,
      accountIdentifier: account.accountId,
      environment: account.environment,
    }));
  }

  if (product.provider === Provider.AZURE) {
    return normalizeStoredAzureSubscriptions(product.azureSubscriptions).map((subscription) => ({
      provider: Provider.AZURE,
      accountIdentifier: subscription.subscriptionId,
      environment: subscription.environment,
    }));
  }

  return [];
}

export function accountJoinKey(provider: Provider, accountIdentifier: string) {
  return `${provider}:${accountIdentifier.trim().toLowerCase()}`;
}

/**
 * Account IDs that belong to another ingested provider. Lines for these are
 * skipped by `ingestProvider` because they attach on that provider's own ingest.
 * Classic AWS is never ingested, so its links are not "known" (otherwise those
 * dollars would disappear instead of reaching the unmatched queue).
 */
export function collectKnownAccountIds(
  products: Array<{
    provider: Provider;
    billingAccountLinks?: unknown;
    awsAccounts?: unknown;
    azureSubscriptions?: unknown;
  }>,
  ingestProvider?: Provider,
): Set<string> {
  const ids = new Set<string>();
  for (const product of products) {
    for (const link of resolveBillingAccountIdentifiers(product)) {
      if (!isFinanceProvider(link.provider) || link.provider === ingestProvider) continue;
      ids.add(link.accountIdentifier.trim().toLowerCase());
    }
  }
  return ids;
}

/** Build a lookup map. Colliding account IDs are omitted so spend stays unmatched. */
export function buildAccountToLicencePlateMap(
  products: Array<{
    licencePlate: string;
    provider: Provider;
    billingAccountLinks?: unknown;
    awsAccounts?: unknown;
    azureSubscriptions?: unknown;
  }>,
): { map: Map<string, string>; collisions: string[] } {
  const map = new Map<string, string>();
  const collisions = new Set<string>();
  for (const product of products) {
    for (const link of resolveBillingAccountIdentifiers(product)) {
      const key = accountJoinKey(link.provider, link.accountIdentifier);
      const existing = map.get(key);
      if (collisions.has(key)) continue;
      if (existing && existing !== product.licencePlate) {
        collisions.add(key);
        map.delete(key);
        continue;
      }
      map.set(key, product.licencePlate);
    }
  }
  return { map, collisions: [...collisions] };
}

/** Invented demo billing links for local/dev seed (never real account IDs). */
export function inventDemoBillingLinks(licencePlate: string, provider: Provider): BillingAccountLink[] {
  const plate = licencePlate.replace(/[^a-zA-Z0-9]/g, '').toLowerCase();
  if (provider === Provider.AZURE) {
    return [
      {
        provider: Provider.AZURE,
        accountIdentifier: `00000000-demo-azure-${plate.padEnd(12, '0').slice(0, 12)}`,
        environment: 'production',
      },
    ];
  }

  if (provider === Provider.AWS || provider === Provider.AWS_LZA) {
    // Fake 12-digit AWS account id derived from plate (not a real account).
    const digits = Array.from(plate)
      .map((ch) => ((ch.codePointAt(0) ?? 0) % 10).toString())
      .join('')
      .padEnd(12, '0')
      .slice(0, 12);
    return [
      { provider, accountIdentifier: digits, environment: 'development' },
      {
        provider,
        accountIdentifier: digits.replace(/.$/, (d) => String((Number(d) + 1) % 10)),
        environment: 'production',
      },
    ];
  }

  return [];
}
