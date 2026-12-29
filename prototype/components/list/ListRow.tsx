import { ReactNode } from 'react';

// Row grid copied from the registry's TableBodyPrivateProducts (read-only, so no click handler).
export default function ListRow({ children }: { children: ReactNode }) {
  return (
    <div className="hover:bg-gray-100 transition-colors duration-200 grid grid-cols-1 md:grid-cols-6 lg:grid-cols-12 gap-4 px-4 py-3 sm:px-6 lg:px-8">
      {children}
    </div>
  );
}
