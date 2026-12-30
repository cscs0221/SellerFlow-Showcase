import { Navigate, Outlet, useLocation } from 'react-router-dom';
import type { EmployeeRole } from '../api/types';
import { AccessDenied } from '../components/AccessDenied';
import { AppLoading } from '../components/AppLoading';
import {
  getCurrentStore,
  defaultOpsPath,
  safeBuyerReturnTo,
  safeOpsReturnTo,
} from './permissions';
import { useAuth } from './AuthContext';
import { hasSessionExpiredNotice } from './notices';

export function RequireBuyer() {
  const { buyer, restoring } = useAuth();
  const location = useLocation();

  if (restoring) return <AppLoading />;
  if (!buyer) {
    return (
      <Navigate
        to={hasSessionExpiredNotice('buyer') ? '/buyer/login?reason=expired' : '/buyer/login'}
        replace
        state={{ from: `${location.pathname}${location.search}${location.hash}` }}
      />
    );
  }
  return <Outlet />;
}

export function RequireEmployeeAuth() {
  const { employee, restoring } = useAuth();
  const location = useLocation();

  if (restoring) return <AppLoading />;
  if (!employee) {
    return (
      <Navigate
        to={hasSessionExpiredNotice('employee') ? '/ops/login?reason=expired' : '/ops/login'}
        replace
        state={{ from: `${location.pathname}${location.search}${location.hash}` }}
      />
    );
  }
  return <Outlet />;
}

export function RequireEmployeeApp() {
  const { employee, restoring } = useAuth();
  const location = useLocation();

  if (restoring) return <AppLoading />;
  if (!employee) {
    return (
      <Navigate
        to={hasSessionExpiredNotice('employee') ? '/ops/login?reason=expired' : '/ops/login'}
        replace
        state={{ from: `${location.pathname}${location.search}${location.hash}` }}
      />
    );
  }
  if (employee.profile.must_change_password) {
    return <Navigate to="/ops/change-password" replace />;
  }
  return <Outlet />;
}

export function PublicBuyerOnly() {
  const { buyer, restoring } = useAuth();
  const location = useLocation();
  if (restoring) return <AppLoading />;
  if (buyer) {
    const state = location.state as { from?: unknown } | null;
    return <Navigate to={safeBuyerReturnTo(state?.from)} replace />;
  }
  return <Outlet />;
}

export function PublicEmployeeOnly() {
  const { employee, restoring } = useAuth();
  const location = useLocation();
  if (restoring) return <AppLoading />;
  if (!employee) return <Outlet />;
  if (employee.profile.must_change_password) {
    return <Navigate to="/ops/change-password" replace />;
  }
  const state = location.state as { from?: unknown } | null;
  const returnTo = safeOpsReturnTo(
    employee.profile.role,
    typeof state?.from === 'string' ? state.from : undefined,
  );
  const currentStore = getCurrentStore(employee.profile);
  if (currentStore) {
    return (
      <Navigate
        to={returnTo ?? defaultOpsPath(employee.profile.role, true)}
        replace
      />
    );
  }
  return (
    <Navigate
      to="/ops/stores"
      replace
      state={returnTo ? { returnTo } : undefined}
    />
  );
}

export function RequireOpsRoleAccess({
  role,
  requireStore = true,
}: {
  role?: EmployeeRole;
  requireStore?: boolean;
}) {
  const { employee } = useAuth();
  const location = useLocation();

  if (!employee) {
    return <Navigate to="/ops/login" replace />;
  }
  if (role && employee.profile.role !== role) {
    return <AccessDenied />;
  }
  if (requireStore && !getCurrentStore(employee.profile)) {
    return (
      <Navigate
        to="/ops/stores"
        replace
        state={{ returnTo: `${location.pathname}${location.search}${location.hash}` }}
      />
    );
  }
  return <Outlet />;
}

export function OpsIndexRedirect() {
  const { employee } = useAuth();
  if (!employee) return <Navigate to="/ops/login" replace />;
  if (employee.profile.must_change_password) {
    return <Navigate to="/ops/change-password" replace />;
  }
  const hasStore = Boolean(getCurrentStore(employee.profile));
  return (
    <Navigate
      to={defaultOpsPath(employee.profile.role, hasStore)}
      replace
    />
  );
}

export function RootRedirect() {
  const { buyer, restoring } = useAuth();
  if (restoring) return <AppLoading />;
  return <Navigate to={buyer ? '/buyer/home' : '/buyer/login'} replace />;
}
