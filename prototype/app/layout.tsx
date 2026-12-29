import '@mantine/core/styles.css';
import './globals.css';
import { ColorSchemeScript, mantineHtmlProps } from '@mantine/core';
import type { Metadata } from 'next';
import localFont from 'next/font/local';
import AuthGate from '@/components/AuthGate';
import Footer from '@/components/layouts/Footer';
import Header from '@/components/layouts/Header';
import NavTabs from '@/components/NavTabs';
import PrototypeBanner from '@/components/PrototypeBanner';
import Providers from '@/components/Providers';
import { cn } from '@/lib/cn';

const bcsans = localFont({
  src: [
    {
      path: '../public/fonts/bcsans-regular.woff',
      weight: '400',
      style: 'normal',
    },
    {
      path: '../public/fonts/bcsans-italic.woff',
      weight: '400',
      style: 'italic',
    },
    {
      path: '../public/fonts/bcsans-bold.woff',
      weight: '700',
      style: 'normal',
    },
    {
      path: '../public/fonts/bcsans-bold-italic.woff',
      weight: '700',
      style: 'italic',
    },
  ],
});

export const metadata: Metadata = {
  title: 'Product Registry – Prototype',
  robots: { index: false, follow: false },
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" {...mantineHtmlProps}>
      <head>
        <ColorSchemeScript />
      </head>
      <body className="box-border overflow-x-hidden">
        <Providers>
          <div className={cn('flex flex-col min-h-screen', bcsans.className)}>
            <div className="sticky top-0 z-50">
              <PrototypeBanner />
              <Header />
            </div>
            <main className="grow">
              <div className="mt-2 mb-8 h-full mx-4 lg:mx-20">
                <NavTabs />
                <div className="mt-6">
                  <AuthGate>{children}</AuthGate>
                </div>
              </div>
            </main>
            <Footer />
          </div>
        </Providers>
      </body>
    </html>
  );
}
