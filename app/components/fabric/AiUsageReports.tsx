'use client';

import { Alert, Button, Loader, SegmentedControl } from '@mantine/core';
import { useQuery } from '@tanstack/react-query';
import { isAxiosError } from 'axios';
import dynamic from 'next/dynamic';
import { useState } from 'react';
import { getPrivateCloudProductAiUsageEmbed } from '@/services/backend/private-cloud/products';
import { getPublicCloudProductAiUsageEmbed } from '@/services/backend/public-cloud/products';
import { AiUsageReportKey } from '@/types/fabric';

const FabricReportEmbed = dynamic(() => import('./FabricReportEmbed'), {
  ssr: false,
  loading: () => <p role="status">Loading report...</p>,
});

const fetchers = {
  private: getPrivateCloudProductAiUsageEmbed,
  public: getPublicCloudProductAiUsageEmbed,
};

const reports: Record<AiUsageReportKey, { label: string; heading: string; description: string; empty: string }> = {
  team: {
    label: 'Team Metrics',
    heading: 'Team AI Usage Metrics',
    description: 'Showing telemetry for team on project: ',
    empty: 'There are no valid GitHub usernames associated with the team members for this project.',
  },
  quality: {
    label: 'Code Quality',
    heading: 'Code Quality AI Usage Metrics',
    description: 'Showing code quality metrics for repositories on project: ',
    empty: 'No valid repositories configured. Add GitHub repository URLs to this product to view code quality metrics.',
  },
};

function getErrorMessage(error: unknown) {
  if (isAxiosError(error) && typeof error.response?.data?.error === 'string') {
    return error.response.data.error;
  }

  if (error instanceof Error) return error.message;
  return 'Unable to load the AI usage report. Please try again later.';
}

export default function AiUsageReports({ cloud, licencePlate }: { cloud: 'private' | 'public'; licencePlate: string }) {
  const [reportKey, setReportKey] = useState<AiUsageReportKey>('team');
  const { heading, description, empty } = reports[reportKey];
  const { data, isPending, isError, error, refetch } = useQuery({
    queryKey: ['ai-usage-embed', cloud, licencePlate, reportKey],
    queryFn: () => fetchers[cloud](licencePlate, reportKey),
    enabled: !!licencePlate,
    gcTime: 0,
    refetchOnWindowFocus: false,
    retry: 1,
  });

  return (
    <div className="rounded-lg bg-white p-6">
      <div className="mb-6">
        <div className="flex flex-wrap items-center gap-4">
          <h2 className="m-0 text-2xl font-semibold text-bcblue">{heading}</h2>
          <SegmentedControl
            aria-label="AI usage view"
            value={reportKey}
            onChange={(value) => setReportKey(value as AiUsageReportKey)}
            data={Object.entries(reports).map(([value, { label }]) => ({ value, label }))}
          />
        </div>
        <p className="mt-2 text-gray-600">
          {description}
          <strong className="text-black">{licencePlate}</strong>
        </p>
      </div>
      {isPending && (
        <div className="flex min-h-24 items-center justify-center" role="status" aria-label="Loading report">
          <Loader />
        </div>
      )}
      {isError && (
        <Alert color="red" title="Report unavailable">
          <p>{getErrorMessage(error)}</p>
          <Button size="xs" onClick={() => void refetch()}>
            Retry
          </Button>
        </Alert>
      )}
      {!isPending && !isError && data?.available === false && <Alert color="blue">{empty}</Alert>}
      {!isPending && !isError && data?.available && (
        <FabricReportEmbed key={data.embedToken} info={data} onReload={() => refetch()} />
      )}
    </div>
  );
}
