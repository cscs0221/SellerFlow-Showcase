import { Suspense, useEffect, useState } from 'react';
import { Outlet, useLocation } from 'react-router-dom';
import { useAuth } from '../auth/AuthContext';
import { getOpsNav } from '../config/nav';
import { PageLoading } from '../components/AppLoading';
import { SideNav } from '../components/SideNav';
import { Topbar } from '../components/Topbar';

export function OpsLayout() {
  const { employee } = useAuth();
  const location = useLocation();
  const [mobileNavOpen, setMobileNavOpen] = useState(false);

  useEffect(() => {
    setMobileNavOpen(false);
    window.scrollTo({ top: 0 });
  }, [location.pathname]);

  if (!employee) return null;

  const groups = getOpsNav(employee.profile.role);

  return (
    <div className="app-shell sf-app ops-app">
      <SideNav
        portal="employee"
        groups={groups}
        onNavigate={() => setMobileNavOpen(false)}
        open={mobileNavOpen}
      />
      {mobileNavOpen ? (
        <button
          type="button"
          className="sf-nav-overlay"
          aria-label="关闭导航"
          onClick={() => setMobileNavOpen(false)}
        />
      ) : null}

      <div className="main">
        <Topbar
          portal="employee"
          onOpenMobileNav={() => setMobileNavOpen(true)}
        />
        <div className="page">
          <Suspense fallback={<PageLoading />}><Outlet /></Suspense>
        </div>
      </div>
    </div>
  );
}
