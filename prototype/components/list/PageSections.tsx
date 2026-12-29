import { ReactNode } from 'react';

export default function PageSections({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="flex flex-col py-4">
      <h1 className="text-3xl font-semibold text-gray-900 mb-6 tracking-wider">{title}</h1>
      <div className="space-y-8">{children}</div>
    </div>
  );
}
