'use client';

import { Badge, Tooltip } from '@mantine/core';
import { IconPoint } from '@tabler/icons-react';
import _truncate from 'lodash-es/truncate';
import CopyableButton from '@/components/generic/button/CopyableButton';
import DraftBadge from '@/components/list/DraftBadge';
import ListCard from '@/components/list/ListCard';
import ListRow from '@/components/list/ListRow';
import PageSections from '@/components/list/PageSections';
import RowDates from '@/components/list/RowDates';
import TruncatedTooltip from '@/components/table/TruncatedTooltip';
import { hostingBadgeColor, hostingLabel, ministryNameByCode } from '@/lib/reference-data';
import { getMyProducts, teamNames } from '@/lib/relations';
import { useSession } from '@/lib/session';
import { usePrototypeData } from '@/lib/store';
import type { Product, PrototypeData } from '@/lib/types';

function ProductRow({ product, data }: { product: Product; data: PrototypeData }) {
  const teams = teamNames(data, product);

  return (
    <ListRow>
      <div className="md:col-span-2 lg:col-span-3">
        <h2 className="min-w-0 text-base text-gray-700">
          <TruncatedTooltip label={product.description}>
            <span className="font-bold">{_truncate(product.name, { length: 100 })}</span>
          </TruncatedTooltip>
          {product.status === 'DRAFT' && <DraftBadge className="ml-1 mt-1" />}
          {product.isExistingCloudExample && (
            <Badge autoContrast size="md" color="info" radius="sm" className="ml-1 mt-1">
              EXISTING CLOUD PRODUCT
            </Badge>
          )}
        </h2>
        <div className="mt-1 flex items-center text-sm gap-x-1 leading-5 text-gray-700">
          <div>
            Ministries supported:{' '}
            {product.ministriesSupported.map((code, index) => (
              <span key={code}>
                {index > 0 && ', '}
                <Tooltip label={ministryNameByCode[code] ?? code} offset={10}>
                  <span>{code}</span>
                </Tooltip>
              </span>
            ))}
          </div>
        </div>
        <RowDates createdAt={product.createdAt} updatedAt={product.updatedAt} />
      </div>
      <div className="md:col-span-2 lg:col-span-3">
        <div className="flex flex-wrap gap-1">
          {product.hostingTypes.map((type) => (
            <Badge key={type} autoContrast size="md" color={hostingBadgeColor[type]} radius="sm">
              {hostingLabel[type]}
            </Badge>
          ))}
        </div>
      </div>

      <div className="lg:col-span-1 hidden lg:block"></div>

      <div className="md:col-span-2 lg:col-span-4">
        <div className="text-sm text-gray-400">{teams.length === 1 ? 'Team' : 'Teams'}</div>
        <div className="flex flex-wrap items-center gap-x-1 text-base font-bold text-gray-700">
          {teams.map((name, index) => (
            <span key={`${name}-${index}`} className="flex items-center gap-x-1">
              {index > 0 && <IconPoint size={10} className="text-gray-400" />}
              {name}
            </span>
          ))}
        </div>
      </div>
      <div className="md:col-span-1">
        <CopyableButton className="whitespace-nowrap">{product.id}</CopyableButton>
      </div>
    </ListRow>
  );
}

export default function ProductsPage() {
  const { persona } = useSession();
  const data = usePrototypeData();
  const myProducts = getMyProducts(data, persona);

  const renderRow = (product: Product) => <ProductRow product={product} data={data} />;

  return (
    <PageSections title="Products">
      <ListCard
        title="My products"
        description="Products owned by teams you are a member of."
        items={myProducts}
        renderRow={renderRow}
        emptyMessage="None of your teams have a product yet"
      />
      <ListCard
        title="All products"
        description="Every product in the registry, including drafts and products with no hosting yet."
        items={data.products}
        renderRow={renderRow}
        emptyMessage="There are no products to be displayed"
      />
    </PageSections>
  );
}
