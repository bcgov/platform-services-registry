'use client';

import { ReactNode, useMemo, useState } from 'react';
import EmptySearch from '@/components/EmptySearch';
import SearchInput from '@/components/list/SearchInput';
import TableTop from '@/components/table/TableTop';

interface ListCardProps<T> {
  title: string;
  description: string;
  items: T[];
  renderRow: (item: T) => ReactNode;
  emptyMessage: string;
  searchPlaceholder?: string;
  // Extra values to match on besides name and ID (e.g. licence plate).
  extraSearchValues?: (item: T) => (string | undefined)[];
  // Optional grouping; groups render in the order given.
  groups?: { key: string; label: string }[];
  groupOf?: (item: T) => string;
}

// Read-only list wrapped in the registry's "border-2 rounded-xl" table card, with a name/ID search.
export default function ListCard<T extends { id: string; name: string }>({
  title,
  description,
  items,
  renderRow,
  emptyMessage,
  searchPlaceholder = 'Search by name or ID',
  extraSearchValues,
  groups,
  groupOf,
}: ListCardProps<T>) {
  const [search, setSearch] = useState('');

  const filtered = useMemo(() => {
    const term = search.trim().toLowerCase();
    if (!term) return items;
    return items.filter((item) =>
      [item.name, item.id, ...(extraSearchValues?.(item) ?? [])].some((value) => value?.toLowerCase().includes(term)),
    );
  }, [items, search, extraSearchValues]);

  const renderRows = (rows: T[]) => (
    <div className="divide-y divide-grey-200/5">
      {rows.map((item) => (
        <div key={item.id}>{renderRow(item)}</div>
      ))}
    </div>
  );

  let body: ReactNode;
  if (filtered.length === 0) {
    body = (
      <div className="pb-12">
        <EmptySearch message={items.length === 0 ? emptyMessage : 'No results match your search'} />
      </div>
    );
  } else if (groups && groupOf) {
    body = groups.map((group) => {
      const rows = filtered.filter((item) => groupOf(item) === group.key);
      if (rows.length === 0) return null;
      return (
        <section key={group.key}>
          <h3 className="bg-gray-50 border-b px-4 py-2 sm:px-6 lg:px-8 text-sm font-bold uppercase tracking-wide text-gray-600">
            {group.label} <span className="font-normal text-gray-400">({rows.length})</span>
          </h3>
          {renderRows(rows)}
        </section>
      );
    });
  } else {
    body = renderRows(filtered);
  }

  return (
    <div className="border-2 rounded-xl overflow-hidden">
      <TableTop title={title} description={description} />
      <div className="flex justify-between items-center border-b-2 px-4 py-2 w-full">
        <div className="text-sm text-gray-500">
          {filtered.length} of {items.length}
        </div>
        <SearchInput value={search} onChange={setSearch} placeholder={searchPlaceholder} />
      </div>
      {body}
    </div>
  );
}
