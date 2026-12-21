import { IS_PROD, IS_TEST } from '@/config';
import { environmentShortNames } from '@/constants';
import { logger } from '@/core/logging';
import { normalizeMemory, normalizeCpu } from '@/helpers/resource-metrics';
import { Cluster, ResourceRequestsEnv } from '@/prisma/client';
import type { UsageMetrics } from '@/types/usage';
import { getK8sClients, queryPrometheus } from './core';

const isLocal = !(IS_PROD || IS_TEST);

export const SUSTAINED_USAGE_WINDOW_SECONDS = 14 * 86400;

function parseNonNegativeMetricValue(rawValue?: string): number {
  if (!rawValue) return 0;
  const parsed = Number(rawValue);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
}

export async function getLastTwoWeeksAvgUsage(cluster: Cluster, namespace: string, podName: string) {
  const queryFilter = `namespace="${namespace}", pod="${podName}"`;
  // Average CPU usage across the full 14-day window so short-lived pods are normalized over 2 weeks
  const cpuUsageQuery = `sum by (container) (increase(container_cpu_usage_seconds_total{${queryFilter}}[2w])) / ${SUSTAINED_USAGE_WINDOW_SECONDS}`;
  // Scale 2-week average memory usage by the pod's age relative to the full 14-day window (clamped to [0, 1])
  const memoryUsageQuery = `avg by (container) (avg_over_time(container_memory_usage_bytes{${queryFilter}}[2w])) * on() group_left clamp_min(clamp_max((time() - max(kube_pod_created{${queryFilter}})) / ${SUSTAINED_USAGE_WINDOW_SECONDS}, 1), 0)`;

  const [usageCPU, usageMemory] = await Promise.all(
    [cpuUsageQuery, memoryUsageQuery].map((query) => queryPrometheus(query, cluster)),
  );

  // Combine containers reported by either metric and default missing values to zero
  const cpuUsageByContainer = new Map(usageCPU.map((item) => [item.metric.container, item]));
  const memoryUsageByContainer = new Map(usageMemory.map((item) => [item.metric.container, item]));
  const containerNames = new Set<string>([
    ...usageCPU.map((item) => item.metric.container).filter(Boolean),
    ...usageMemory.map((item) => item.metric.container).filter(Boolean),
  ]);

  return Array.from(containerNames, (containerName) => ({
    containerName,
    usage: {
      cpu: parseNonNegativeMetricValue(cpuUsageByContainer.get(containerName)?.value?.[1]),
      memory: parseNonNegativeMetricValue(memoryUsageByContainer.get(containerName)?.value?.[1]),
    },
  }));
}

export async function getPvcUsage(cluster: Cluster, namespace: string, name: string) {
  const queryFilter = `persistentvolumeclaim="${name}", namespace="${namespace}"`;
  const [usageQuery, capacityQuery, freeInodesQuery] = [
    // Count intervals without samples as zero so a newly mounted claim cannot look full for two weeks.
    `avg_over_time((avg(avg_over_time(kubelet_volume_stats_used_bytes{${queryFilter}}[15m])) or vector(0))[2w:15m])`,
    `kubelet_volume_stats_capacity_bytes{${queryFilter}}`,
    `kubelet_volume_stats_inodes_free{${queryFilter}}`,
  ];

  const [usageResult, capacityResult, freeInodesResult] = await Promise.all(
    [usageQuery, capacityQuery, freeInodesQuery].map((query) => queryPrometheus(query, cluster)),
  );

  if (usageResult.length === 0 || capacityResult.length === 0 || freeInodesResult.length === 0) {
    return { usage: 0, requests: 0, freeInodes: 0 };
  }
  // each result array contains a single item with a timestamp and value:
  // Example: { value: [timestamp, value] }
  const [, usageStr] = usageResult[0].value;
  const [, requestsStr] = capacityResult[0].value;
  const [, freeInodesStr] = freeInodesResult[0].value;

  const usage = parseNonNegativeMetricValue(usageStr);
  const requests = parseNonNegativeMetricValue(requestsStr);
  const freeInodes = Math.trunc(parseNonNegativeMetricValue(freeInodesStr));

  return { usage, requests, freeInodes };
}

async function getPvcMetrics(cluster: Cluster, namespace: string) {
  const { apiClient } = getK8sClients(cluster);
  const res = await apiClient.listNamespacedPersistentVolumeClaim({ namespace });
  const pvcs = res.items;

  const pvcPromises = pvcs.map(async (pvc) => {
    const pvcName = pvc.metadata?.name;
    if (!pvcName) return null;

    const pvcMetricsNums = await getPvcUsage(cluster, namespace, pvcName);

    return {
      ...pvcMetricsNums,
      name: pvcName,
      pvName: pvc.spec?.volumeName || '',
      storageClassName: pvc.spec?.storageClassName || '',
    };
  });

  const pvcMetrics = (await Promise.all(pvcPromises)).filter((pvc) => pvc !== null);
  return pvcMetrics;
}

async function getPodMetrics(cluster: Cluster, namespace: string) {
  const { apiClient, metricsClient } = getK8sClients(cluster);
  const metrics = await metricsClient.getPodMetrics(namespace);

  if (!metrics.items || metrics.items.length === 0) {
    return [];
  }

  const podMetrics = await Promise.all(
    metrics.items.map(async (item) => {
      const podName = item.metadata.name;

      // Collect average CPU and memory usage for the specific pod
      const avgUsage = await getLastTwoWeeksAvgUsage(cluster, namespace, podName);

      // Create a map for quick lookup of usage data by container name
      const usageMap = avgUsage.reduce(
        (acc, { containerName, usage }) => {
          acc[containerName] = usage;
          return acc;
        },
        {} as Record<string, { cpu: number; memory: number }>,
      );

      const podStatus = await apiClient.readNamespacedPodStatus({ name: podName, namespace });

      const containers = item.containers
        .filter((container) => container.name !== 'POD') // Exclude pseudo-container
        .map((container) => {
          // The name of each app and init container in a Pod must be unique
          // https://kubernetes.io/docs/reference/kubernetes-api/workload-resources/pod-v1/#containers
          const resourceDef = podStatus.spec?.containers.find((cont) => cont.name === container.name);

          if (!resourceDef) {
            logger.warn(`No resource found for container: ${container.name}`);
            return null;
          }

          // Retrieve last two weeks usage for the container
          const lastTwoWeeksUsage = usageMap[container.name] || { cpu: 0, memory: 0 };

          return {
            name: container.name,
            usage: {
              cpu: normalizeCpu(lastTwoWeeksUsage.cpu),
              memory: normalizeMemory(lastTwoWeeksUsage.memory),
            },
            requests: {
              cpu: normalizeCpu(resourceDef.resources?.requests?.cpu || 0),
              memory: normalizeMemory(resourceDef.resources?.requests?.memory || 0),
            },
          };
        })
        .filter((container) => container !== null);

      return {
        name: podName,
        containers,
      };
    }),
  );

  return podMetrics;
}

export async function getUsageMetrics(
  licencePlate: string,
  environment: keyof ResourceRequestsEnv,
  cluster: Cluster,
): Promise<UsageMetrics> {
  const namespace = `${isLocal ? 'e3913e' : licencePlate}-${environmentShortNames[environment]}`;
  const resolvedCluster = isLocal ? 'KLAB' : cluster;

  const [pvcMetrics, podMetrics] = await Promise.all([
    getPvcMetrics(resolvedCluster, namespace),
    getPodMetrics(resolvedCluster, namespace),
  ]);

  return {
    pvcMetrics,
    podMetrics,
  };
}
