import { Link, Navigate, useLocation, useSearchParams } from 'react-router-dom';
import { useAuth } from '../../auth/AuthContext';
import { OpsInventoryPage } from './OpsInventoryPage';
import { OpsPurchaseOrdersPage } from './OpsPurchaseOrdersPage';
import { OpsPurchasePage } from './OpsPurchasePage';
import { OpsReplenishmentPage } from './OpsReplenishmentPage';

const inventoryLinks = [
  { to: '/ops/inventory', label: '库存概览' },
  { to: '/ops/inventory?tab=alerts', label: '补货预警' },
];
const purchaseLinks = [
  { to: '/ops/purchase', label: '采购确认' },
  { to: '/ops/purchase?tab=orders', label: '采购单' },
];

function SectionLinks({ links, current, label }: {
  links: typeof inventoryLinks; current: number; label: string;
}) {
  return <nav className="sf-section-links" aria-label={label}>
    {links.map(({ to, label: text }, index) => <Link key={to} to={to}
      aria-current={current === index ? 'page' : undefined}>{text}</Link>)}
  </nav>;
}

export function OpsInventoryWorkspace() {
  const [params] = useSearchParams();
  const alerts = params.get('tab') === 'alerts';
  const navigation = <SectionLinks links={inventoryLinks} current={alerts ? 1 : 0} label="库存监控视图" />;
  return alerts ? <OpsReplenishmentPage navigation={navigation} /> : <OpsInventoryPage navigation={navigation} />;
}

export function OpsPurchaseWorkspace() {
  const [params] = useSearchParams();
  const orders = params.get('tab') === 'orders';
  const navigation = <SectionLinks links={purchaseLinks} current={orders ? 1 : 0} label="采购管理视图" />;
  return orders ? <OpsPurchaseOrdersPage navigation={navigation} /> : <OpsPurchasePage navigation={navigation} />;
}

export function LegacyOpsSectionRedirect({ pathname, tab }: { pathname: string; tab: string }) {
  const { search, hash } = useLocation();
  const params = new URLSearchParams(search);
  params.set('tab', tab);
  return <Navigate replace to={{ pathname, search: `?${params}`, hash }} />;
}

export function LegacyKnowledgeRedirect() {
  const { employee } = useAuth();
  return <Navigate replace to={employee?.profile.role === 'store_admin' ? '/ops/governance' : '/ops/products'} />;
}
