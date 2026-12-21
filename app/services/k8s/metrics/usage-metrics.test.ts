import { expect } from '@jest/globals';
import { Cluster } from '@/prisma/client';
import { getK8sClients, queryPrometheus } from './core';
import { getLastTwoWeeksAvgUsage, getPvcUsage, getUsageMetrics, SUSTAINED_USAGE_WINDOW_SECONDS } from './usage-metrics';

jest.mock('./core', () => ({
  getK8sClients: jest.fn(),
  queryPrometheus: jest.fn(),
}));

const mockedQueryPrometheus = queryPrometheus as jest.Mock;
const mockedGetK8sClients = getK8sClients as jest.Mock;

function mockMetricPoint(value: string, container?: string) {
  return {
    metric: container ? { container } : {},
    value: [1700000000, value],
  };
}

describe('usage-metrics PromQL queries', () => {
  beforeEach(() => {
    mockedQueryPrometheus.mockReset();
    mockedGetK8sClients.mockReset();
  });

  it('computes CPU and memory over the full 2-week sustained window in getLastTwoWeeksAvgUsage', async () => {
    mockedQueryPrometheus
      .mockResolvedValueOnce([mockMetricPoint('0.45', 'web')])
      .mockResolvedValueOnce([mockMetricPoint('536870912', 'web')]);

    const result = await getLastTwoWeeksAvgUsage(Cluster.SILVER, 'abc123-dev', 'web-pod-1');

    expect(mockedQueryPrometheus).toHaveBeenCalledTimes(2);
    const [cpuQuery, cpuCluster] = mockedQueryPrometheus.mock.calls[0];
    const [memoryQuery, memoryCluster] = mockedQueryPrometheus.mock.calls[1];

    expect(cpuCluster).toBe(Cluster.SILVER);
    expect(memoryCluster).toBe(Cluster.SILVER);

    expect(cpuQuery).toContain(
      'increase(container_cpu_usage_seconds_total{namespace="abc123-dev", pod="web-pod-1"}[2w])',
    );
    expect(cpuQuery).toContain(`/ ${SUSTAINED_USAGE_WINDOW_SECONDS}`);
    expect(cpuQuery).not.toContain('rate(');

    expect(memoryQuery).toContain(
      'avg_over_time(container_memory_usage_bytes{namespace="abc123-dev", pod="web-pod-1"}[2w])',
    );
    expect(memoryQuery).toContain('kube_pod_created{namespace="abc123-dev", pod="web-pod-1"}');
    expect(memoryQuery).toContain(`/ ${SUSTAINED_USAGE_WINDOW_SECONDS}`);
    expect(memoryQuery).toContain('clamp_max(');
    expect(memoryQuery).toContain('clamp_min(');

    expect(result).toEqual([
      {
        containerName: 'web',
        usage: {
          cpu: 0.45,
          memory: 536870912,
        },
      },
    ]);
  });

  it('sanitizes missing, NaN, and negative values in getLastTwoWeeksAvgUsage', async () => {
    mockedQueryPrometheus
      .mockResolvedValueOnce([mockMetricPoint('NaN', 'api'), mockMetricPoint('-0.5', 'worker')])
      .mockResolvedValueOnce([mockMetricPoint('1048576', 'sidecar')]);

    const result = await getLastTwoWeeksAvgUsage(Cluster.GOLD, 'abc123-prod', 'app-pod-1');

    expect(result).toEqual([
      { containerName: 'api', usage: { cpu: 0, memory: 0 } },
      { containerName: 'worker', usage: { cpu: 0, memory: 0 } },
      { containerName: 'sidecar', usage: { cpu: 0, memory: 1048576 } },
    ]);
  });

  it('uses a 2-week average query for PVC storage usage instead of an instantaneous gauge', async () => {
    mockedQueryPrometheus
      .mockResolvedValueOnce([mockMetricPoint('8589934592')])
      .mockResolvedValueOnce([mockMetricPoint('10737418240')])
      .mockResolvedValueOnce([mockMetricPoint('500000')]);

    const result = await getPvcUsage(Cluster.SILVER, 'abc123-dev', 'data-pvc');

    expect(mockedQueryPrometheus).toHaveBeenCalledTimes(3);
    const [usageQuery] = mockedQueryPrometheus.mock.calls[0];
    expect(usageQuery).toContain(
      'avg_over_time(kubelet_volume_stats_used_bytes{persistentvolumeclaim="data-pvc", namespace="abc123-dev"}[2w])',
    );
    expect(usageQuery).not.toBe(
      'kubelet_volume_stats_used_bytes{persistentvolumeclaim="data-pvc", namespace="abc123-dev"}',
    );

    expect(result).toEqual({
      usage: 8589934592,
      requests: 10737418240,
      freeInodes: 500000,
    });
  });

  it('returns zeros from getPvcUsage when Prometheus returns no data', async () => {
    mockedQueryPrometheus.mockResolvedValue([]);

    const result = await getPvcUsage(Cluster.SILVER, 'abc123-dev', 'empty-pvc');

    expect(result).toEqual({ usage: 0, requests: 0, freeInodes: 0 });
  });

  it('aggregates sustained PVC and pod metrics via getUsageMetrics', async () => {
    mockedGetK8sClients.mockReturnValue({
      apiClient: {
        listNamespacedPersistentVolumeClaim: jest.fn().mockResolvedValue({
          items: [
            {
              metadata: { name: 'app-data' },
              spec: { volumeName: 'pv-1', storageClassName: 'netapp-file-standard' },
            },
          ],
        }),
        readNamespacedPodStatus: jest.fn().mockResolvedValue({
          spec: {
            containers: [
              {
                name: 'web',
                resources: { requests: { cpu: '500m', memory: '1Gi' } },
              },
            ],
          },
        }),
      },
      metricsClient: {
        getPodMetrics: jest.fn().mockResolvedValue({
          items: [
            {
              metadata: { name: 'web-0' },
              containers: [{ name: 'web' }],
            },
          ],
        }),
      },
    });

    const queryResponses: [string, ReturnType<typeof mockMetricPoint>[]][] = [
      ['kubelet_volume_stats_used_bytes', [mockMetricPoint('2147483648')]],
      ['kubelet_volume_stats_capacity_bytes', [mockMetricPoint('4294967296')]],
      ['kubelet_volume_stats_inodes_free', [mockMetricPoint('10000')]],
      ['container_cpu_usage_seconds_total', [mockMetricPoint('0.25', 'web')]],
      ['container_memory_usage_bytes', [mockMetricPoint('536870912', 'web')]],
    ];

    mockedQueryPrometheus.mockImplementation(
      async (query: string) => queryResponses.find(([key]) => query.includes(key))?.[1] ?? [],
    );

    const metrics = await getUsageMetrics('abc123', 'development', Cluster.SILVER);

    expect(metrics.pvcMetrics).toEqual([
      {
        name: 'app-data',
        pvName: 'pv-1',
        storageClassName: 'netapp-file-standard',
        usage: 2147483648,
        requests: 4294967296,
        freeInodes: 10000,
      },
    ]);
    expect(metrics.podMetrics).toEqual([
      {
        name: 'web-0',
        containers: [
          {
            name: 'web',
            usage: { cpu: 250, memory: 536870912 },
            requests: { cpu: 500, memory: 1073741824 },
          },
        ],
      },
    ]);
  });
});
