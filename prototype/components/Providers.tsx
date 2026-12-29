'use client';

import { MantineProvider } from '@mantine/core';
import { theme } from '@/app/mantine-theme';

export default function Providers({ children }: { children: React.ReactNode }) {
  return (
    <MantineProvider withGlobalClasses withCssVariables theme={theme}>
      {children}
    </MantineProvider>
  );
}
