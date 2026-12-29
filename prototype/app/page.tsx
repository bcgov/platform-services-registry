'use client';

import { Loader } from '@mantine/core';
import Link from 'next/link';
import Landing from '@/components/Landing';
import { useSession } from '@/lib/session';

const sections = [
  { href: '/teams', title: 'Teams', description: 'Register and view teams.' },
  { href: '/products', title: 'Products', description: 'Register products and link them to teams.' },
  { href: '/resources', title: 'Resources', description: 'See the hosting resources products run on.' },
  { href: '/services', title: 'CSBC services', description: 'Browse the CSBC service list.' },
];

export default function HomePage() {
  const { status, persona } = useSession();

  if (status === 'loading') {
    return (
      <div className="flex justify-center py-12">
        <Loader color="blue" type="dots" />
      </div>
    );
  }

  if (!persona) return <Landing />;

  return (
    <div className="flex flex-col py-4">
      <h1 className="text-3xl font-semibold text-gray-900 mb-6 tracking-wider">Welcome, {persona.name}</h1>
      <p className="text-xl text-gray-700 mb-6">You are signed in as a demo user. Where would you like to go?</p>
      <ul className="list-disc pl-8">
        {sections.map((section) => (
          <li key={section.href} className="mb-2 text-gray-700">
            <Link href={section.href} className="underline text-blue-500 hover:text-blue-700">
              {section.title}
            </Link>{' '}
            – {section.description}
          </li>
        ))}
      </ul>
    </div>
  );
}
