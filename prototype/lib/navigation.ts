export interface Tab {
  label: string;
  href: string;
  requiresLogin: boolean;
}

export const tabs: Tab[] = [
  { label: 'HOME', href: '/', requiresLogin: false },
  { label: 'TEAMS', href: '/teams', requiresLogin: true },
  { label: 'PRODUCTS', href: '/products', requiresLogin: true },
  { label: 'RESOURCES', href: '/resources', requiresLogin: true },
  { label: 'CSBC SERVICES', href: '/services', requiresLogin: true },
];

export function removeTrailingSlash(path: string) {
  return path.length > 1 ? path.replace(/\/+$/, '') : path;
}

// Home matches exactly; other tabs stay active on their sub-pages.
export function isActive(href: string, pathname: string) {
  const path = removeTrailingSlash(pathname);
  if (href === '/') return path === '/';
  return path === href || path.startsWith(`${href}/`);
}

export function requiresLogin(pathname: string) {
  return tabs.some((tab) => tab.requiresLogin && isActive(tab.href, pathname));
}
