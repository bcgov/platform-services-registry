'use client';

import { Tooltip, UnstyledButton } from '@mantine/core';
import { IconCircleX, IconSearch } from '@tabler/icons-react';
import { useId, useRef } from 'react';

// Same markup and classes as the registry's table search (components/generic/table/SearchFilterExport.tsx),
// without router search params, sorting, filters or export.
export default function SearchInput({
  value,
  onChange,
  placeholder = 'Search',
}: {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
}) {
  const id = useId();
  const searchRef = useRef<HTMLInputElement>(null);

  return (
    <div className="grow shrink max-w-sm">
      <label htmlFor={id} className="sr-only">
        Search
      </label>
      <div className="relative w-full">
        <div className="absolute inset-y-0 left-0 flex items-center pl-3 pointer-events-none">
          <IconSearch size={20} />
        </div>
        <input
          type="text"
          id={id}
          ref={searchRef}
          className="w-full h-9 border border-gray-300 text-gray-900 text-sm rounded-lg focus:ring-slate-300-500 focus:border-slate-300-500 block px-9 py-1.5 dark:border-gray-300 dark:placeholder-gray-400 dark:text-darkergrey dark:focus:ring-slate-300 dark:focus:border-slate-300"
          placeholder={placeholder}
          onChange={(e) => onChange(e.target.value)}
          maxLength={30}
          spellCheck={false}
          value={value}
          onKeyDown={(e) => {
            if (e.key === 'Enter') e.preventDefault();
          }}
        />
        {value && (
          <Tooltip label="Clear Search" offset={10}>
            <UnstyledButton
              className="absolute inset-y-0 right-0 pr-3"
              aria-label="Clear Search"
              onClick={() => {
                onChange('');
                searchRef.current?.focus();
              }}
            >
              <IconCircleX size={20} />
            </UnstyledButton>
          </Tooltip>
        )}
      </div>
    </div>
  );
}
