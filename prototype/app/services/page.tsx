'use client';

import { Alert } from '@mantine/core';
import { IconInfoCircle } from '@tabler/icons-react';
import CopyableButton from '@/components/generic/button/CopyableButton';
import ListCard from '@/components/list/ListCard';
import ListRow from '@/components/list/ListRow';
import PageSections from '@/components/list/PageSections';
import { getMyProducts, productsForService } from '@/lib/relations';
import { useSession } from '@/lib/session';
import { usePrototypeData } from '@/lib/store';
import type { CsbcService, PrototypeData } from '@/lib/types';

function ServiceRow({ service, data }: { service: CsbcService; data: PrototypeData }) {
  const products = productsForService(data, service.id);

  return (
    <ListRow>
      <div className="md:col-span-3 lg:col-span-6">
        <h2 className="min-w-0 text-base text-gray-700">
          <span className="font-bold">{service.name}</span>
        </h2>
        <div className="mt-1 text-sm leading-5 text-gray-700">{service.description}</div>
      </div>

      <div className="lg:col-span-1 hidden lg:block"></div>

      <div className="md:col-span-2 lg:col-span-4">
        <div className="text-sm text-gray-400">
          {products.length} linked {products.length === 1 ? 'product' : 'products'}
        </div>
        {products.length > 0 && (
          <ul className="text-base font-bold text-gray-700">
            {products.map((product) => (
              <li key={product.id}>{product.name}</li>
            ))}
          </ul>
        )}
      </div>
      <div className="md:col-span-1">
        <CopyableButton className="whitespace-nowrap">{service.id}</CopyableButton>
      </div>
    </ListRow>
  );
}

export default function ServicesPage() {
  const { persona } = useSession();
  const data = usePrototypeData();
  const myServiceIds = new Set(getMyProducts(data, persona).flatMap((product) => product.csbcServiceIds));
  const myServices = data.csbcServices.filter((service) => myServiceIds.has(service.id));

  const renderRow = (service: CsbcService) => <ServiceRow service={service} data={data} />;

  return (
    <PageSections title="CSBC services">
      <Alert variant="light" color="info" icon={<IconInfoCircle />}>
        Placeholder list – the approved CSBC service list will come from the Service Catalogue working group.
      </Alert>
      <ListCard
        title="My services"
        description="CSBC services used by your teams' products."
        items={myServices}
        renderRow={renderRow}
        emptyMessage="None of your products use a CSBC service"
      />
      <ListCard
        title="All services"
        description="Every CSBC service and the products that use it."
        items={data.csbcServices}
        renderRow={renderRow}
        emptyMessage="There are no services to be displayed"
      />
    </PageSections>
  );
}
