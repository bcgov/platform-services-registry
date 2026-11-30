'use client';

import { Alert, Button } from '@mantine/core';
import { useQuery } from '@tanstack/react-query';
import dynamic from 'next/dynamic';
import { useParams } from 'next/navigation';
import LoadingBox from '@/components/generic/LoadingBox';
import { getPrivateCloudProductAiUsageEmbed } from '@/services/backend/private-cloud/products';

const FabricReportEmbed = dynamic(() => import('@/components/fabric/FabricReportEmbed'), {
  ssr: false,
  loading: () => <p role="status">Loading report...</p>,
});

export default function AIUsagePage() {
  const { licencePlate } = useParams<{ licencePlate: string }>();
  const { data, isPending, isError, error, refetch } = useQuery({
    queryKey: ['private-cloud-ai-usage-embed', licencePlate, 'team'],
    queryFn: () => getPrivateCloudProductAiUsageEmbed(licencePlate, 'team'),
  });

  return (
    <div style={{ padding: '24px', backgroundColor: '#ffffff', borderRadius: '8px' }}>
      <div style={{ marginBottom: '24px' }}>
        <h2 style={{ fontSize: '24px', fontWeight: '600', color: '#003366', margin: 0 }}>Team AI Usage Metrics</h2>
        <p style={{ color: '#4b5563', marginTop: '8px' }}>
          Showing telemetry for team on project: <strong style={{ color: '#000' }}>{licencePlate}</strong>
        </p>
      </div>
      {isPending && (
        <LoadingBox isLoading>
          <div className="min-h-24" role="status">
            Loading report...
          </div>
        </LoadingBox>
      )}
      {isError && (
        <Alert color="red" title="Unable to load AI usage report">
          <p>{error.message}</p>
          <Button size="xs" onClick={() => refetch()}>
            Retry
          </Button>
        </Alert>
      )}
      {!isError && data?.available === false && (
        <Alert color="blue" title="AI usage report unavailable">
          There are no GitHub usernames associated with the team members for this project.
        </Alert>
      )}
      {!isError && data?.available && (
        <FabricReportEmbed key={data.embedToken} info={data} onReload={() => refetch()} />
      )}
    </div>
  );
}
