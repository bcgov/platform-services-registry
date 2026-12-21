import prisma from '@/core/prisma';
import { isQuotaUpgrade } from '@/helpers/quota-change';
import {
  Cluster,
  DecisionStatus,
  QuotaUpgradeResourceDetail,
  RequestType,
  ResourceType,
  ResourceRequestsEnv,
  ResourceRequests,
} from '@/prisma/client';
import { getResourceDetails } from '@/services/k8s/metrics';
import { iterateObject } from '@/utils/js';

const allowedAutoApprovalPercentage = 50;

export const AUTO_APPROVAL_COOLDOWN_DAYS = 14;
export const AUTO_APPROVAL_MAX_CPU = 16;
export const AUTO_APPROVAL_MAX_MEMORY = 32;
export const AUTO_APPROVAL_MAX_STORAGE = 128;

const allowedMinResource = {
  cpu: 1,
  memory: 2,
  storage: 32,
};

export const allowedMaxAutoApprovalResource = {
  cpu: AUTO_APPROVAL_MAX_CPU,
  memory: AUTO_APPROVAL_MAX_MEMORY,
  storage: AUTO_APPROVAL_MAX_STORAGE,
} as const;

export function checkAutoApprovalEligibility({
  allocation,
  deployment,
  resourceType,
}: QuotaUpgradeResourceDetail): boolean {
  if (
    !Number.isFinite(allocation.request) ||
    allocation.request <= 0 ||
    !Number.isFinite(deployment.usage) ||
    deployment.usage < 0
  ) {
    return false;
  }

  // Calculate usage-to-request utilization ratio
  const utilizationRate = deployment.usage / allocation.request;
  if (resourceType === ResourceType.storage) {
    // Approve if storage usage exceeds 80% of allocation
    return utilizationRate > 0.8;
  }

  // Approve CPU/Memory if utilization is at least 35%
  return utilizationRate >= 0.35;
}

export async function hasRecentQuotaIncrease(licencePlate: string): Promise<boolean> {
  const cooldownCutoff = new Date(Date.now() - AUTO_APPROVAL_COOLDOWN_DAYS * 24 * 60 * 60 * 1000);

  const recentEdits = await prisma.privateCloudRequest.findMany({
    where: {
      licencePlate,
      type: RequestType.EDIT,
      decisionStatus: {
        in: [
          DecisionStatus.APPROVED,
          DecisionStatus.AUTO_APPROVED,
          DecisionStatus.PARTIALLY_PROVISIONED,
          DecisionStatus.PROVISIONED,
        ],
      },
      OR: [
        { decisionDate: { gte: cooldownCutoff } },
        { provisionedDate: { gte: cooldownCutoff } },
        { createdAt: { gte: cooldownCutoff } },
      ],
    },
    select: {
      originalData: { select: { resourceRequests: true } },
      decisionData: { select: { resourceRequests: true } },
      changes: { select: { quotasIncrease: true } },
    },
  });

  // Reviewers can revise quotas after submission. Use the approved values when both snapshots exist.
  return recentEdits.some(({ originalData, decisionData, changes }) =>
    originalData
      ? isQuotaUpgrade(originalData.resourceRequests, decisionData.resourceRequests)
      : changes?.quotasIncrease === true,
  );
}

function extractResourceRequests(resourceRequests: ResourceRequestsEnv) {
  const { development, test, production, tools } = resourceRequests;
  return { development, test, production, tools };
}

const metricResourceTypes = [ResourceType.cpu, ResourceType.memory, ResourceType.storage] as const;
type MetricResourceType = (typeof metricResourceTypes)[number];

type ResourceCheckTarget = {
  env: keyof ResourceRequestsEnv;
  resourceName: MetricResourceType;
};

type QuotaChangeSummary = {
  hasChange: boolean;
  hasIncrease: boolean;
  hasSignificantIncrease: boolean;
  resourcesToCheck: ResourceCheckTarget[];
};

function isSignificantMetricIncrease(
  resourceName: MetricResourceType,
  currentValue: number,
  requestedValue: number,
): boolean {
  if (requestedValue > allowedMaxAutoApprovalResource[resourceName]) {
    return true;
  }

  const diffPerc =
    currentValue === 0 ? Number.POSITIVE_INFINITY : ((requestedValue - currentValue) / currentValue) * 100;
  return requestedValue > allowedMinResource[resourceName] && diffPerc > allowedAutoApprovalPercentage;
}

function evaluateEnvironmentQuotaChange(
  env: keyof ResourceRequestsEnv,
  currentEnv: ResourceRequests,
  requestedEnv: ResourceRequests,
  summary: QuotaChangeSummary,
): boolean {
  for (const resourceName of metricResourceTypes) {
    const currentValue = currentEnv[resourceName];
    const requestedValue = requestedEnv[resourceName];
    const diffValue = requestedValue - currentValue;

    if (diffValue !== 0) {
      summary.hasChange = true;
    }

    if (diffValue > 0) {
      summary.hasIncrease = true;
      if (isSignificantMetricIncrease(resourceName, currentValue, requestedValue)) {
        summary.hasSignificantIncrease = true;
        return false;
      }

      summary.resourcesToCheck.push({ env, resourceName });
    }
  }

  const gpuDiff = (requestedEnv.gpu ?? 0) - (currentEnv.gpu ?? 0);
  if (gpuDiff !== 0) {
    summary.hasChange = true;
  }

  if (gpuDiff > 0) {
    summary.hasIncrease = true;
    summary.hasSignificantIncrease = true;
    return false;
  }

  return true;
}

export async function getQuotaChangeStatus({
  licencePlate,
  cluster,
  currentResourceRequests,
  requestedResourceRequests,
}: {
  licencePlate: string;
  cluster: Cluster;
  currentResourceRequests: ResourceRequestsEnv;
  requestedResourceRequests: ResourceRequestsEnv;
}) {
  const _currentResourceRequests = extractResourceRequests(currentResourceRequests);
  const _requestedResourceRequests = extractResourceRequests(requestedResourceRequests);

  const summary: QuotaChangeSummary = {
    hasChange: false,
    hasIncrease: false,
    hasSignificantIncrease: false,
    resourcesToCheck: [],
  };

  iterateObject(_currentResourceRequests, (resourceRequests: ResourceRequests, env: keyof ResourceRequestsEnv) =>
    evaluateEnvironmentQuotaChange(env, resourceRequests, _requestedResourceRequests[env], summary),
  );

  if (summary.hasSignificantIncrease) {
    return {
      hasChange: true,
      hasIncrease: true,
      hasSignificantIncrease: true,
      isEligibleForAutoApproval: false,
      resourceCheckRequired: false,
      resourceDetailList: [],
    };
  }

  if (summary.hasIncrease) {
    const inCooldown = await hasRecentQuotaIncrease(licencePlate);
    if (inCooldown) {
      return {
        hasChange: true,
        hasIncrease: true,
        hasSignificantIncrease: false,
        isEligibleForAutoApproval: false,
        resourceCheckRequired: false,
        resourceDetailList: [],
      };
    }

    const resourceDetailList = await Promise.all(
      summary.resourcesToCheck.map(async ({ env, resourceName }) =>
        getResourceDetails({ licencePlate, cluster, env, resourceName, currentResourceRequests }),
      ),
    );

    return {
      hasChange: true,
      hasIncrease: true,
      hasSignificantIncrease: false,
      resourceCheckRequired: true,
      isEligibleForAutoApproval:
        resourceDetailList.length > 0 && resourceDetailList.every(checkAutoApprovalEligibility),
      resourceDetailList,
    };
  }

  return {
    hasChange: summary.hasChange,
    hasIncrease: false,
    hasSignificantIncrease: false,
    isEligibleForAutoApproval: true,
    resourceCheckRequired: false,
    resourceDetailList: [],
  };
}
