import { Suspense, useEffect, useState } from 'react';
import { Outlet, useLocation } from 'react-router-dom';
import { BUYER_NAV } from '../config/nav';
import { PageLoading } from '../components/AppLoading';
import { SideNav } from '../components/SideNav';
import { Topbar } from '../components/Topbar';
import { useAuth } from '../auth/AuthContext';
import { BuyerDeliveryProvider, DeliveryLocationButton } from '../pages/buyer/BuyerDeliveryAddress';

export function BuyerLayout() {
  const { buyer } = useAuth();
  const location = useLocation();
  const [mobileNavOpen, setMobileNavOpen] = useState(false);

  useEffect(() => {
    setMobileNavOpen(false);
    window.scrollTo({ top: 0 });
  }, [location.pathname]);

  if (!buyer) return null;

  return (
    <BuyerDeliveryProvider key={buyer.token} token={buyer.token}>
      <div className="app-shell sf-app buyer-app">
        <SideNav
          portal="buyer"
          groups={BUYER_NAV}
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
          <Topbar portal="buyer" buyerAction={<DeliveryLocationButton />} onOpenMobileNav={() => setMobileNavOpen(true)} />
          <div className="page">
            <Suspense fallback={<PageLoading />}><Outlet /></Suspense>
          </div>
        </div>
      </div>
    </BuyerDeliveryProvider>
  );
}
