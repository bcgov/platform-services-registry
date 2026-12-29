'use client';

import { Loader } from '@mantine/core';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useRef } from 'react';
import { requiresLogin } from '@/lib/navigation';
import { storePostLoginRedirect, useSession, type SessionStatus } from '@/lib/session';

export default function AuthGate({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const { status } = useSession();
  const previousStatus = useRef<SessionStatus>('loading');
  const isProtected = requiresLogin(pathname);

  useEffect(() => {
    const justLoggedOut = previousStatus.current === 'authenticated';
    previousStatus.current = status;

    if (!isProtected || status !== 'unauthenticated') return;

    // Logging out on a protected page goes home, like the real registry's sign-out.
    if (justLoggedOut) {
      router.replace('/');
      return;
    }

    storePostLoginRedirect(`${pathname}${window.location.search}${window.location.hash}`);
    router.replace('/login');
  }, [isProtected, status, pathname, router]);

  if (!isProtected || status === 'authenticated') return children;

  return (
    <div className="flex justify-center py-12">
      <Loader color="blue" type="dots" />
    </div>
  );
}
