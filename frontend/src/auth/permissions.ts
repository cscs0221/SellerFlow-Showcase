import type { EmployeeProfile, EmployeeRole, EmployeeStore } from '../api/types';

export const ROLE_LABELS: Record<EmployeeRole, string> = {
  operations: '运营',
  store_admin: '店铺管理员',
};

const OPERATIONS_PREFIXES = [
  '/ops/workbench',
  '/ops/notifications',
  '/ops/confirmations',
  '/ops/products',
  '/ops/content',
  '/ops/inventory',
  '/ops/replenishment',
  '/ops/purchase',
  '/ops/purchase-orders',
  '/ops/agent',
  '/ops/logistics',
  '/ops/service',
  '/ops/after-sales',
];

const ADMIN_PREFIXES = [
  '/ops/governance',
  '/ops/staff',
];

const SHARED_STORE_PREFIXES = ['/ops/knowledge', '/ops/settings'];

function matchesPrefix(pathname: string, prefixes: string[]): boolean {
  return prefixes.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`),
  );
}

export function isCommonOpsPath(pathname: string): boolean {
  return (
    pathname === '/ops' ||
    pathname === '/ops/stores' ||
    pathname === '/ops/forbidden'
  );
}

export function canAccessOpsPath(
  role: EmployeeRole,
  pathname: string,
): boolean {
  if (isCommonOpsPath(pathname) || matchesPrefix(pathname, SHARED_STORE_PREFIXES)) return true;
  if (role === 'operations') return matchesPrefix(pathname, OPERATIONS_PREFIXES);
  return matchesPrefix(pathname, ADMIN_PREFIXES);
}

export function isStoreScopedOpsPath(pathname: string): boolean {
  return (
    matchesPrefix(pathname, SHARED_STORE_PREFIXES) ||
    matchesPrefix(pathname, OPERATIONS_PREFIXES) ||
    matchesPrefix(pathname, ADMIN_PREFIXES)
  );
}

export function getActiveStores(profile: EmployeeProfile): EmployeeStore[] {
  return profile.stores.filter(
    (store) => store.authorization_status === 'active',
  );
}

export function getCurrentStore(
  profile: EmployeeProfile,
): EmployeeStore | undefined {
  if (!profile.current_store_id) return undefined;
  return getActiveStores(profile).find(
    (store) => store.id === profile.current_store_id,
  );
}

export function defaultOpsPath(
  role: EmployeeRole,
  hasActiveStore: boolean,
): string {
  if (!hasActiveStore) return '/ops/stores';
  return role === 'store_admin' ? '/ops/governance' : '/ops/workbench';
}

export function employeeHomePath(profile: EmployeeProfile): string {
  const hasStore = getActiveStores(profile).length > 0;
  return defaultOpsPath(profile.role, hasStore);
}

function localPath(value: string) {
  if (!value.startsWith('/') || value.startsWith('//') || value.includes('\\')) return undefined;
  const url = new URL(value, 'https://sellerflow.invalid');
  return url.pathname;
}

export function safeBuyerReturnTo(value: unknown): string {
  if (typeof value !== 'string' || !value.startsWith('/buyer/')) return '/buyer/home';
  const pathname = localPath(value);
  if (!pathname?.startsWith('/buyer/') || pathname.startsWith('/buyer/login') ||
      pathname.startsWith('/buyer/register')) return '/buyer/home';
  return value;
}

export function safeOpsReturnTo(
  role: EmployeeRole,
  returnTo: string | null | undefined,
): string | undefined {
  if (!returnTo?.startsWith('/ops/')) return undefined;
  const pathname = localPath(returnTo);
  if (!pathname || !isStoreScopedOpsPath(pathname)) return undefined;
  return canAccessOpsPath(role, pathname) ? returnTo : undefined;
}
