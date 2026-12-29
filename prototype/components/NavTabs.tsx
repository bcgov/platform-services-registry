'use client';

import { NativeSelect } from '@mantine/core';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { cn } from '@/lib/cn';
import { isActive, tabs } from '@/lib/navigation';
import { useSession } from '@/lib/session';

export default function NavTabs() {
  const pathname = usePathname();
  const router = useRouter();
  const { status } = useSession();

  const visibleTabs = tabs.filter((tab) => !tab.requiresLogin || status === 'authenticated');
  const currentTab = visibleTabs.find((tab) => isActive(tab.href, pathname));

  return (
    <div className="w-full">
      <div className="md:hidden">
        <NativeSelect
          aria-label="Select a tab"
          data={visibleTabs.map((tab) => ({ label: tab.label, value: tab.href }))}
          value={currentTab?.href ?? ''}
          onChange={(event) => router.push(event.currentTarget.value)}
        />
      </div>
      <div className="hidden md:block justify-start">
        <div className="border-b border-gray-200">
          <div className="w-full -mb-px flex justify-between items-center" aria-label="Tabs">
            <div className=" -mb-px flex justify-start">
              {visibleTabs.map((tab) => (
                <Link
                  key={tab.href}
                  href={tab.href}
                  aria-current={isActive(tab.href, pathname) ? 'page' : undefined}
                  className={cn(
                    "first:ml-0 lg:ml-10 mt-2 py-2 px-3 text-center text-lg font-bold relative before:content-[''] before:absolute before:w-full before:border-b-3 before:bottom-0 before:left-1/2 before:-translate-x-1/2 rounded-xl hover:bg-gray-100 transition-colors duration-200",
                    isActive(tab.href, pathname)
                      ? 'text-bcblue before:border-bcorange'
                      : 'text-gray-500 hover:text-gray-700 hover:before:border-gray-500',
                  )}
                >
                  {tab.label}
                </Link>
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
