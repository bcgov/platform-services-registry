'use client';

import { Loader, UnstyledButton } from '@mantine/core';
import { IconChevronRight } from '@tabler/icons-react';
import Image from 'next/image';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useRef } from 'react';
import Logo from '@/components/assets/logo.svg';
import InitialsAvatar from '@/components/InitialsAvatar';
import { personas, teamRoleLabels } from '@/lib/personas';
import { login, takePostLoginRedirect, useSession } from '@/lib/session';

export default function LoginPage() {
  const router = useRouter();
  const { status } = useSession();
  const redirecting = useRef(false);

  useEffect(() => {
    if (status === 'authenticated' && !redirecting.current) {
      redirecting.current = true;
      router.replace(takePostLoginRedirect());
    }
  }, [status, router]);

  const selectPersona = (personaId: string) => {
    redirecting.current = true;
    const target = takePostLoginRedirect();
    login(personaId);
    router.replace(target);
  };

  return (
    <div className="flex justify-center py-8">
      <div className="w-full max-w-md overflow-hidden rounded-md border border-gray-200 bg-white shadow-md">
        <div className="flex items-center gap-3 border-b-3 border-bcorange bg-bcblue px-6 py-4">
          <Image alt="" src={Logo} width={40} height={36} style={{ maxWidth: '100%', height: 'auto' }} />
          <div className="text-white">
            <div className="text-lg font-bold leading-tight">Log in with IDIR</div>
            <div className="text-sm">Prototype – no real credentials</div>
          </div>
        </div>

        <div className="px-6 py-5">
          {status === 'unauthenticated' ? (
            <>
              <p className="mb-4 text-gray-700">
                Choose a demo user to continue. Do not enter your real IDIR username or password anywhere in this
                prototype.
              </p>

              <ul className="flex flex-col gap-3">
                {personas.map((persona) => (
                  <li key={persona.id}>
                    <UnstyledButton
                      onClick={() => selectPersona(persona.id)}
                      className="flex w-full items-center gap-3 rounded-md border border-gray-300 p-3 text-left transition-colors hover:border-bcblue hover:bg-gray-50"
                    >
                      <InitialsAvatar initials={persona.initials} className="shrink-0" />
                      <span className="grow">
                        <span className="block font-bold text-gray-900">{persona.name}</span>
                        <span className="block text-sm text-gray-600">
                          {teamRoleLabels[persona.teamRole]} ·{' '}
                          {persona.isCsbc ? 'CSBC' : `Ministry (${persona.ministry})`}
                        </span>
                        <span className="block text-sm text-gray-500">{persona.summary}</span>
                      </span>
                      <IconChevronRight className="shrink-0 text-gray-400" aria-hidden />
                    </UnstyledButton>
                  </li>
                ))}
              </ul>

              <div className="mt-5 text-center text-sm">
                <Link href="/" className="underline text-blue-500 hover:text-blue-700">
                  Cancel
                </Link>
              </div>
            </>
          ) : (
            <div className="flex justify-center py-6">
              <Loader color="blue" type="dots" />
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
