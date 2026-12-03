'use client';

import { useParams } from 'next/navigation';
import AiUsageReports from '@/components/fabric/AiUsageReports';

export default function AIUsagePage() {
  const { licencePlate } = useParams<{ licencePlate: string }>();
  return <AiUsageReports cloud="private" licencePlate={licencePlate} />;
}
