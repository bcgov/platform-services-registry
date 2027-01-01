'use client';

import { Badge } from '@mantine/core';
import { IconPoint } from '@tabler/icons-react';
import _truncate from 'lodash-es/truncate';
import { ReactNode, useMemo, useState } from 'react';
import EmptySearch from '@/components/EmptySearch';
import DraftBadge from '@/components/list/DraftBadge';
import ListRow from '@/components/list/ListRow';
import SearchInput from '@/components/list/SearchInput';
import { ResourceCopyId, ResourceDetails } from '@/components/resources/ResourceParts';
import TableTop from '@/components/table/TableTop';
import { hostingBadgeColor, hostingLabel } from '@/lib/reference-data';
import { usesLicencePlateAsId } from '@/lib/relations';
import type { Product, PrototypeData, Resource } from '@/lib/types';

interface LinkedResource {
  resource: Resource;
  allocationPercent?: number;
}

interface Group {
  key: string;
  heading: ReactNode;
  emptyText?: string;
  rows: LinkedResource[];
}

function matches(values: (string | undefined)[], term: string) {
  return values.some((value) => value?.toLowerCase().includes(term));
}

function resourceMatches(resource: Resource, term: string) {
  return matches([resource.name, resource.id, resource.licencePlate, resource.serverAssetTag], term);
}

function ProductHeading({ product }: { product: Product }) {
  return (
    <div className="flex flex-wrap items-center gap-x-2">
      <span className="text-base font-bold">{_truncate(product.name, { length: 100 })}</span>
      <span className="text-sm text-gray-500">{product.id}</span>
      {product.status === 'DRAFT' && <DraftBadge />}
      {product.hostingTypes.map((type) => (
        <Badge key={type} autoContrast size="sm" color={hostingBadgeColor[type]} radius="sm" className="mt-1">
          {hostingLabel[type]}
        </Badge>
      ))}
    </div>
  );
}

function LinkedResourceRow({ resource, allocationPercent }: LinkedResource) {
  return (
    <ListRow>
      <div className="md:col-span-4 lg:col-span-7">
        <div className="text-base text-gray-700">
          <span className="font-bold">{_truncate(resource.name, { length: 100 })}</span>
          <Badge autoContrast size="sm" color={hostingBadgeColor[resource.type]} radius="sm" className="ml-1 mt-1">
            {hostingLabel[resource.type]}
          </Badge>
        </div>
        <div className="mt-1 flex items-center text-sm gap-x-1 leading-5 text-gray-700">
          {!usesLicencePlateAsId(resource) && (
            <>
              <div className="whitespace-nowrap">{resource.id}</div>
              <IconPoint size={10} />
            </>
          )}
          <ResourceDetails resource={resource} />
        </div>
      </div>
      <div className="md:col-span-1 lg:col-span-3 text-sm text-gray-700">
        {resource.type === 'ON_PREM' && allocationPercent !== undefined && (
          <>
            <div className="text-gray-400">Assigned to this product</div>
            <div className="text-base font-bold">{allocationPercent}%</div>
          </>
        )}
      </div>
      <div className="md:col-span-1 lg:col-span-2">
        <ResourceCopyId resource={resource} />
      </div>
    </ListRow>
  );
}

// Resources grouped under each product (sorted by name); a shared resource appears under every product using it.
export default function ResourcesByProductCard({
  title,
  description,
  data,
  products,
  unlinkedResources,
  emptyMessage,
}: {
  title: string;
  description: string;
  data: PrototypeData;
  products: Product[];
  unlinkedResources: Resource[];
  emptyMessage: string;
}) {
  const [search, setSearch] = useState('');

  const allGroups = useMemo(() => {
    const resourceById = new Map(data.resources.map((resource) => [resource.id, resource]));
    const productGroups = [...products]
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((product) => ({
        product,
        rows: product.resourceLinks.flatMap((link) => {
          const resource = resourceById.get(link.resourceId);
          return resource ? [{ resource, allocationPercent: link.allocationPercent }] : [];
        }),
      }));
    return { productGroups, unlinked: unlinkedResources.map((resource) => ({ resource })) };
  }, [data.resources, products, unlinkedResources]);

  const groups = useMemo(() => {
    const term = search.trim().toLowerCase();
    const result: Group[] = [];

    for (const { product, rows } of allGroups.productGroups) {
      const productHit = !term || matches([product.name, product.id], term);
      const visibleRows = productHit ? rows : rows.filter(({ resource }) => resourceMatches(resource, term));
      if (!productHit && visibleRows.length === 0) continue;

      result.push({
        key: product.id,
        heading: <ProductHeading product={product} />,
        emptyText: product.hostingTypes.includes('NONE_TBD') ? 'No hosting yet' : 'No linked resources',
        rows: visibleRows,
      });
    }

    const unlinkedRows = term
      ? allGroups.unlinked.filter(({ resource }) => resourceMatches(resource, term))
      : allGroups.unlinked;
    if (unlinkedRows.length > 0) {
      result.push({
        key: 'unlinked',
        heading: (
          <span className="text-sm font-bold uppercase tracking-wide text-gray-600">Not linked to a product</span>
        ),
        rows: unlinkedRows,
      });
    }

    return result;
  }, [allGroups, search]);

  const totalGroups = allGroups.productGroups.length + (allGroups.unlinked.length > 0 ? 1 : 0);

  let body: ReactNode;
  if (groups.length === 0) {
    body = (
      <div className="pb-12">
        <EmptySearch message={totalGroups === 0 ? emptyMessage : 'No results match your search'} />
      </div>
    );
  } else {
    body = groups.map((group) => (
      <section key={group.key}>
        <h3 className="bg-gray-50 border-b px-4 py-2 sm:px-6 lg:px-8 text-gray-700">{group.heading}</h3>
        {group.rows.length === 0 ? (
          <div className="px-4 py-3 sm:px-6 lg:px-8 text-sm text-gray-500">{group.emptyText}</div>
        ) : (
          <div className="divide-y divide-grey-200/5">
            {group.rows.map((row) => (
              <div key={row.resource.id}>
                <LinkedResourceRow {...row} />
              </div>
            ))}
          </div>
        )}
      </section>
    ));
  }

  return (
    <div className="border-2 rounded-xl overflow-hidden">
      <TableTop title={title} description={description} />
      <div className="flex justify-between items-center border-b-2 px-4 py-2 w-full">
        <div className="text-sm text-gray-500">
          {groups.length} of {totalGroups} groups
        </div>
        <SearchInput value={search} onChange={setSearch} placeholder="Search by product, resource or licence plate" />
      </div>
      {body}
    </div>
  );
}
