import { expect } from '@jest/globals';
import prisma from '@/core/prisma';
import {
  AUTO_APPROVAL_COOLDOWN_DAYS,
  AUTO_APPROVAL_MAX_CPU,
  AUTO_APPROVAL_MAX_MEMORY,
  AUTO_APPROVAL_MAX_STORAGE,
  checkAutoApprovalEligibility,
  getQuotaChangeStatus,
} from '@/helpers/auto-approval-check';
import {
  Cluster,
  Env,
  QuotaUpgradeResourceDetail,
  ResourceRequests,
  ResourceRequestsEnv,
  ResourceType,
} from '@/prisma/client';
import { getResourceDetails } from '@/services/k8s/metrics';

const baseResources: ResourceRequestsEnv = {
  development: { cpu: 4, memory: 8, storage: 16, gpu: 0 },
  test: { cpu: 2, memory: 4, storage: 8, gpu: 0 },
  production: { cpu: 4, memory: 8, storage: 16, gpu: 0 },
  tools: { cpu: 2, memory: 4, storage: 8, gpu: 0 },
};

type ResourceDetailOverrides = Omit<Partial<QuotaUpgradeResourceDetail>, 'allocation' | 'deployment'> & {
  allocation?: Partial<QuotaUpgradeResourceDetail['allocation']>;
  deployment?: Partial<QuotaUpgradeResourceDetail['deployment']>;
};

function makeResourceDetail(overrides: ResourceDetailOverrides = {}): QuotaUpgradeResourceDetail {
  return {
    env: overrides.env ?? Env.development,
    resourceType: overrides.resourceType ?? ResourceType.cpu,
    allocation: {
      request: 4000,
      limit: 8000,
      ...overrides.allocation,
    },
    deployment: {
      request: 2000,
      limit: 4000,
      usage: 2000,
      ...overrides.deployment,
    },
  };
}

function expectEligibility(overrides: ResourceDetailOverrides, expected: boolean) {
  expect(checkAutoApprovalEligibility(makeResourceDetail(overrides))).toBe(expected);
}

function withDevResources(overrides: Partial<ResourceRequests>): ResourceRequestsEnv {
  return {
    ...baseResources,
    development: {
      ...baseResources.development,
      ...overrides,
    },
  };
}

function evaluateQuotaChange(
  currentResourceRequests: ResourceRequestsEnv,
  requestedResourceRequests: ResourceRequestsEnv,
) {
  return getQuotaChangeStatus({
    licencePlate: 'abc123',
    cluster: Cluster.SILVER,
    currentResourceRequests,
    requestedResourceRequests,
  });
}

describe('checkAutoApprovalEligibility', () => {
  it.each([
    { resourceType: ResourceType.cpu, usage: 500 },
    { resourceType: ResourceType.memory, usage: 1024 },
    { resourceType: ResourceType.storage, usage: 1024 },
  ])(
    'returns false when allocation.request is zero for $resourceType to prevent division by zero',
    ({ resourceType, usage }) => {
      expectEligibility({ resourceType, allocation: { request: 0 }, deployment: { usage } }, false);
    },
  );

  it('returns false when allocation.request is negative or non-finite', () => {
    for (const request of [-1, -100, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      expectEligibility({ allocation: { request }, deployment: { usage: 1000 } }, false);
    }
  });

  it('returns false when deployment.usage is negative or non-finite', () => {
    for (const usage of [-1, -0.1, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      expectEligibility({ allocation: { request: 4000 }, deployment: { usage } }, false);
    }
  });

  it.each([
    { resourceType: ResourceType.cpu, usage: 350, expected: true },
    { resourceType: ResourceType.memory, usage: 349, expected: false },
    { resourceType: ResourceType.storage, usage: 800, expected: false },
    { resourceType: ResourceType.storage, usage: 801, expected: true },
  ])('evaluates $resourceType threshold at usage $usage / 1000 as $expected', ({ resourceType, usage, expected }) => {
    expectEligibility({ resourceType, allocation: { request: 1000 }, deployment: { usage } }, expected);
  });
});

describe('getQuotaChangeStatus', () => {
  const mockedGetResourceDetails = getResourceDetails as jest.Mock;
  let findManySpy: jest.SpyInstance;

  beforeEach(() => {
    mockedGetResourceDetails.mockReset();
    mockedGetResourceDetails.mockResolvedValue(
      makeResourceDetail({
        allocation: { request: 4000 },
        deployment: { usage: 2000 },
      }),
    );
    findManySpy = jest.spyOn(prisma.privateCloudRequest, 'findMany').mockResolvedValue([]);
  });

  afterEach(() => {
    findManySpy.mockRestore();
  });

  it.each([
    {
      label: 'CPU',
      currentDev: { cpu: 12 },
      requestedDev: { cpu: AUTO_APPROVAL_MAX_CPU + 2 },
    },
    {
      label: 'memory',
      currentDev: { memory: 24 },
      requestedDev: { memory: AUTO_APPROVAL_MAX_MEMORY + 4 },
    },
    {
      label: 'storage',
      currentDev: { storage: 100 },
      requestedDev: { storage: AUTO_APPROVAL_MAX_STORAGE + 10 },
    },
  ])(
    'requires manual review when $label increase exceeds the auto-approval ceiling',
    async ({ currentDev, requestedDev }) => {
      const status = await evaluateQuotaChange(withDevResources(currentDev), withDevResources(requestedDev));

      expect(status.hasChange).toBe(true);
      expect(status.hasIncrease).toBe(true);
      expect(status.hasSignificantIncrease).toBe(true);
      expect(status.isEligibleForAutoApproval).toBe(false);
      expect(mockedGetResourceDetails).not.toHaveBeenCalled();
    },
  );

  it('allows eligible quota increases up to the auto-approval ceiling when not in cooldown', async () => {
    const status = await evaluateQuotaChange(
      withDevResources({ cpu: 12 }),
      withDevResources({ cpu: AUTO_APPROVAL_MAX_CPU }),
    );

    expect(status.hasChange).toBe(true);
    expect(status.hasIncrease).toBe(true);
    expect(status.isEligibleForAutoApproval).toBe(true);
    expect(mockedGetResourceDetails).toHaveBeenCalledTimes(1);
  });

  it('rejects auto-approval when current allocation is zero even if usage is positive', async () => {
    mockedGetResourceDetails.mockResolvedValue(
      makeResourceDetail({
        allocation: { request: 0 },
        deployment: { usage: 500 },
      }),
    );

    const status = await evaluateQuotaChange(withDevResources({ cpu: 0 }), withDevResources({ cpu: 0.5 }));

    expect(status.hasIncrease).toBe(true);
    expect(status.isEligibleForAutoApproval).toBe(false);
  });

  it('requires manual review when a recent quota increase exists within the cooldown window', async () => {
    findManySpy.mockResolvedValue([{ originalData: null, changes: { quotasIncrease: true } }]);

    const status = await evaluateQuotaChange(baseResources, withDevResources({ cpu: 6 }));

    expect(status.hasChange).toBe(true);
    expect(status.hasIncrease).toBe(true);
    expect(status.isEligibleForAutoApproval).toBe(false);
    expect(mockedGetResourceDetails).not.toHaveBeenCalled();

    const queryArg = findManySpy.mock.calls[0][0];
    expect(queryArg.where.licencePlate).toBe('abc123');
    expect(queryArg.where.type).toBe('EDIT');
    const cutoffDate = queryArg.where.OR[0].decisionDate.gte as Date;
    const elapsedDays = (Date.now() - cutoffDate.getTime()) / (24 * 60 * 60 * 1000);
    expect(elapsedDays).toBeGreaterThanOrEqual(AUTO_APPROVAL_COOLDOWN_DAYS - 0.01);
    expect(elapsedDays).toBeLessThanOrEqual(AUTO_APPROVAL_COOLDOWN_DAYS + 0.01);
  });

  it('uses the approved quotas when a reviewer removes the requested increase', async () => {
    findManySpy.mockResolvedValue([
      {
        originalData: { resourceRequests: baseResources },
        decisionData: { resourceRequests: withDevResources({ cpu: 3 }) },
        changes: { quotasIncrease: true },
      },
    ]);

    const status = await evaluateQuotaChange(baseResources, withDevResources({ cpu: 6 }));
    expect(status.isEligibleForAutoApproval).toBe(true);
  });

  it('checks every increase across environments and skips decreases', async () => {
    mockedGetResourceDetails
      .mockResolvedValueOnce(makeResourceDetail())
      .mockResolvedValueOnce(
        makeResourceDetail({ env: Env.tools, resourceType: ResourceType.storage, deployment: { usage: 3200 } }),
      );
    const status = await evaluateQuotaChange(baseResources, {
      ...withDevResources({ cpu: 6 }),
      production: { ...baseResources.production, memory: 4 },
      tools: { ...baseResources.tools, storage: 12 },
    });

    expect(mockedGetResourceDetails.mock.calls.map(([{ env, resourceName }]) => [env, resourceName])).toEqual([
      [Env.development, ResourceType.cpu],
      [Env.tools, ResourceType.storage],
    ]);
    expect(status.isEligibleForAutoApproval).toBe(false);
  });

  it('requires review if a later environment exceeds its ceiling', async () => {
    const current = { ...baseResources, tools: { ...baseResources.tools, memory: 32 } };
    const status = await evaluateQuotaChange(current, {
      ...withDevResources({ cpu: 6 }),
      tools: { ...current.tools, memory: 33 },
    });
    expect(status.hasSignificantIncrease).toBe(true);
    expect(status.isEligibleForAutoApproval).toBe(false);
    expect(mockedGetResourceDetails).not.toHaveBeenCalled();
  });

  it('allows non-quota edits and quota decreases even during cooldown or above ceiling', async () => {
    findManySpy.mockResolvedValue([{ originalData: null, changes: { quotasIncrease: true } }]);

    const highQuotaResources = withDevResources({ cpu: AUTO_APPROVAL_MAX_CPU + 8 });

    const noChangeStatus = await evaluateQuotaChange(highQuotaResources, highQuotaResources);
    expect(noChangeStatus.hasChange).toBe(false);
    expect(noChangeStatus.hasIncrease).toBe(false);
    expect(noChangeStatus.isEligibleForAutoApproval).toBe(true);

    const decreaseStatus = await evaluateQuotaChange(
      highQuotaResources,
      withDevResources({ cpu: AUTO_APPROVAL_MAX_CPU + 4 }),
    );
    expect(decreaseStatus.hasChange).toBe(true);
    expect(decreaseStatus.hasIncrease).toBe(false);
    expect(decreaseStatus.isEligibleForAutoApproval).toBe(true);
    expect(findManySpy).not.toHaveBeenCalled();
  });
});
