'use client';

import { Badge, Tooltip } from '@mantine/core';
import { IconPoint } from '@tabler/icons-react';
import _truncate from 'lodash-es/truncate';
import CopyableButton from '@/components/generic/button/CopyableButton';
import ListCard from '@/components/list/ListCard';
import ListRow from '@/components/list/ListRow';
import PageSections from '@/components/list/PageSections';
import RowDates from '@/components/list/RowDates';
import { hostingBadgeColor, hostingLabel } from '@/lib/reference-data';
import { getMyProducts, productsForResource, totalAllocation } from '@/lib/relations';
import { useSession } from '@/lib/session';
import { usePrototypeData } from '@/lib/store';
import type { PrototypeData, Resource, ResourceType } from '@/lib/types';

const resourceTypeOrder: ResourceType[] = ['OPENSHIFT', 'AWS', 'AZURE', 'GCP', 'ON_PREM'];
const resourceGroups = resourceTypeOrder.map((type) => ({ key: type, label: hostingLabel[type] }));

function ResourceDetails({ resource }: { resource: Resource }) {
  switch (resource.type) {
    case 'OPENSHIFT':
      return <div>Cluster: {resource.cluster}</div>;
    case 'AWS':
      return <div>AWS account: {resource.accountId}</div>;
    case 'AZURE':
      return <div>Azure subscription: {resource.accountId}</div>;
    case 'GCP':
      return <div>GCP projects: {(resource.gcpProjects ?? []).join(', ')}</div>;
    case 'ON_PREM':
      return <div>Server: {resource.serverAssetTag}</div>;
    default:
      return null;
  }
}

function ResourceRow({ resource, data }: { resource: Resource; data: PrototypeData }) {
  const linked = productsForResource(data, resource.id);
  const allocated = resource.type === 'ON_PREM' ? totalAllocation(data, resource) : null;
  const identifier = resource.type === 'ON_PREM' ? resource.serverAssetTag : resource.licencePlate;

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
          <div className="whitespace-nowrap">{resource.id}</div>
          <IconPoint size={10} />
          <ResourceDetails resource={resource} />
        </div>
        <RowDates createdAt={resource.createdAt} />
      </div>

      <div className="md:col-span-2 lg:col-span-3 text-sm text-gray-700">
        {allocated !== null && (
          <Tooltip label="Total allocation across all linked products" offset={10}>
            <Badge autoContrast size="md" radius="sm" color={allocated > 100 ? 'danger' : 'success'}>
              {allocated}% allocated
            </Badge>
          </Tooltip>
        )}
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
      <div className="md:col-span-1">{identifier && <CopyableButton>{identifier}</CopyableButton>}</div>
    </ListRow>
  );
}

export default function ResourcesPage() {
  const { persona } = useSession();
  const data = usePrototypeData();
  const myResourceIds = new Set(
    getMyProducts(data, persona).flatMap((product) => product.resourceLinks.map((link) => link.resourceId)),
  );
  const myResources = data.resources.filter((resource) => myResourceIds.has(resource.id));

  const renderRow = (resource: Resource) => <ResourceRow resource={resource} data={data} />;
  const extraSearchValues = (resource: Resource) => [resource.licencePlate, resource.serverAssetTag];

  return (
    <PageSections title="Resources">
      <ListCard
        title="My resources"
        description="Hosting resources linked to your teams' products."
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
        description="Every hosting resource. Existing cloud licence plates stay with their hosting resource."
        items={data.resources}
        renderRow={renderRow}
        emptyMessage="There are no resources to be displayed"
        searchPlaceholder="Search by name, ID or licence plate"
        extraSearchValues={extraSearchValues}
        groups={resourceGroups}
        groupOf={(resource) => resource.type}
      />
    </PageSections>
  );
}
