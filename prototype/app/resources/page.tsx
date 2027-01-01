'use client';

import { Badge, SegmentedControl } from '@mantine/core';
import { IconPoint } from '@tabler/icons-react';
import _truncate from 'lodash-es/truncate';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { Suspense } from 'react';
import ListCard from '@/components/list/ListCard';
import ListRow from '@/components/list/ListRow';
import PageSections from '@/components/list/PageSections';
import RowDates from '@/components/list/RowDates';
import { AssignmentBadge, ResourceCopyId, ResourceDetails } from '@/components/resources/ResourceParts';
import ResourcesByProductCard from '@/components/resources/ResourcesByProductCard';
import { hostingBadgeColor, hostingLabel } from '@/lib/reference-data';
import { assignmentStatus, getMyProducts, productsForResource, usesLicencePlateAsId } from '@/lib/relations';
import { useSession } from '@/lib/session';
import { usePrototypeData } from '@/lib/store';
import type { PrototypeData, Resource, ResourceType } from '@/lib/types';

type View = 'product' | 'type';

const resourceTypeOrder: ResourceType[] = ['OPENSHIFT', 'AWS', 'AZURE', 'GCP', 'ON_PREM'];
const resourceGroups = resourceTypeOrder.map((type) => ({ key: type, label: hostingLabel[type] }));

function ResourceRow({ resource, data }: { resource: Resource; data: PrototypeData }) {
  const linked = productsForResource(data, resource.id);
  const status = resource.type === 'ON_PREM' ? assignmentStatus(data, resource) : null;

  return (
    <ListRow>
      <div className="md:col-span-2 lg:col-span-3">
        <h2 className="min-w-0 text-base text-gray-700">
          <span className="font-bold">{_truncate(resource.name, { length: 100 })}</span>
          <Badge autoContrast size="sm" color={hostingBadgeColor[resource.type]} radius="sm" className="ml-1 mt-1">
            {hostingLabel[resource.type]}
          </Badge>
        </h2>
        <div className="mt-1 flex items-center text-sm gap-x-1 leading-5 text-gray-700">
          {!usesLicencePlateAsId(resource) && (
            <>
              <div className="whitespace-nowrap">{resource.id}</div>
              <IconPoint size={10} />
            </>
          )}
          <ResourceDetails resource={resource} />
        </div>
        <RowDates createdAt={resource.createdAt} />
      </div>

      <div className="md:col-span-2 lg:col-span-3 text-sm text-gray-700">
        {status && <AssignmentBadge status={status} />}
      </div>

      <div className="lg:col-span-1 hidden lg:block"></div>

      <div className="md:col-span-2 lg:col-span-4">
        <div className="text-sm text-gray-400">Linked products</div>
        {linked.length === 0 ? (
          <div className="text-sm text-gray-500">No linked products</div>
        ) : (
          <ul className="text-base text-gray-700">
            {linked.map(({ product, allocationPercent }) => (
              <li key={product.id}>
                <span className="font-bold">{product.name}</span>
                {allocationPercent !== undefined && <span className="text-gray-500"> · {allocationPercent}%</span>}
              </li>
            ))}
          </ul>
        )}
      </div>
      <div className="md:col-span-1">
        <ResourceCopyId resource={resource} />
      </div>
    </ListRow>
  );
}

function ResourcesContent() {
  const { persona } = useSession();
  const data = usePrototypeData();
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const view: View = searchParams.get('view') === 'type' ? 'type' : 'product';

  const setView = (next: string) => {
    const params = new URLSearchParams(searchParams.toString());
    params.set('view', next);
    router.replace(`${pathname}?${params.toString()}`, { scroll: false });
  };

  const myProducts = getMyProducts(data, persona);
  const myResourceIds = new Set(myProducts.flatMap((product) => product.resourceLinks.map((link) => link.resourceId)));
  const myResources = data.resources.filter((resource) => myResourceIds.has(resource.id));
  const linkedResourceIds = new Set(
    data.products.flatMap((product) => product.resourceLinks.map((link) => link.resourceId)),
  );
  const unlinkedResources = data.resources.filter((resource) => !linkedResourceIds.has(resource.id));

  const renderRow = (resource: Resource) => <ResourceRow resource={resource} data={data} />;
  const extraSearchValues = (resource: Resource) => [resource.licencePlate, resource.serverAssetTag];

  const myDescription = "Hosting resources linked to your teams' products.";
  const allDescription =
    'Every hosting resource. Existing OpenShift, AWS and Azure resources use their licence plate as the ID.';

  return (
    <PageSections title="Resources">
      <div className="space-y-4">
        <SegmentedControl
          value={view}
          onChange={setView}
          aria-label="Group resources"
          data={[
            { label: 'By product', value: 'product' },
            { label: 'By type', value: 'type' },
          ]}
        />
        <p className="bg-blue-50 p-3 rounded-md text-sm text-blue-700">
          On-premises server assignments show how each server is shared among products. They always total 100% per
          server.
        </p>
      </div>

      {view === 'product' ? (
        <>
          <ResourcesByProductCard
            title="My resources"
            description={myDescription}
            data={data}
            products={myProducts}
            unlinkedResources={[]}
            emptyMessage="You have no products yet"
          />
          <ResourcesByProductCard
            title="All resources"
            description={allDescription}
            data={data}
            products={data.products}
            unlinkedResources={unlinkedResources}
            emptyMessage="There are no resources to be displayed"
          />
        </>
      ) : (
        <>
          <ListCard
            title="My resources"
            description={myDescription}
            items={myResources}
            renderRow={renderRow}
            emptyMessage="None of your products are linked to a hosting resource"
            searchPlaceholder="Search by name, ID or licence plate"
            extraSearchValues={extraSearchValues}
            groups={resourceGroups}
            groupOf={(resource) => resource.type}
          />
          <ListCard
            title="All resources"
            description={allDescription}
            items={data.resources}
            renderRow={renderRow}
            emptyMessage="There are no resources to be displayed"
            searchPlaceholder="Search by name, ID or licence plate"
            extraSearchValues={extraSearchValues}
            groups={resourceGroups}
            groupOf={(resource) => resource.type}
          />
        </>
      )}
    </PageSections>
  );
}

// useSearchParams needs a Suspense boundary for the static export.
export default function ResourcesPage() {
  return (
    <Suspense>
      <ResourcesContent />
    </Suspense>
  );
}
