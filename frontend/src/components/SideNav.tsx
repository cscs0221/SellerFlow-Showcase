import { ShopOutlined } from '@ant-design/icons';
import { Link, useLocation } from 'react-router-dom';
import { opsNavigationPath, type NavGroup } from '../config/nav';
import { useAuth } from '../auth/AuthContext';
import {
  getCurrentStore,
  ROLE_LABELS,
} from '../auth/permissions';

function isPathMatch(pathname: string, path: string): boolean {
  return pathname === path || pathname.startsWith(`${path}/`);
}

export function SideNav({
  portal,
  groups,
  onNavigate,
  open = false,
}: {
  portal: 'buyer' | 'employee';
  groups: NavGroup[];
  onNavigate?: () => void;
  open?: boolean;
}) {
  const location = useLocation();
  const { buyer, employee } = useAuth();
  const isBuyer = portal === 'buyer';
  const flatItems = groups.flatMap((group) => group.items);
  const activeItem = flatItems
    .filter((item) => isPathMatch(isBuyer ? location.pathname : opsNavigationPath(location.pathname), item.path))
    .sort((a, b) => b.path.length - a.path.length)[0];

  const currentStore =
    !isBuyer && employee ? getCurrentStore(employee.profile) : undefined;
  const brandTarget = isBuyer ? '/buyer/home' : '/ops/stores';
  const displayName = isBuyer
    ? buyer?.profile.display_name || buyer?.profile.username || '买家'
    : employee?.profile.display_name || employee?.profile.username || '员工';
  const roleLabel = isBuyer
    ? '买家账号'
    : employee
      ? ROLE_LABELS[employee.profile.role]
      : '员工账号';

  return (
    <aside
      className={`sidebar${isBuyer ? ' is-buyer' : ''}${
        open ? ' is-open' : ''
      }`}
    >
      <Link className="sb-brand" to={brandTarget} onClick={onNavigate}>
        <div className="sb-logo">SF</div>
        <div>
          <div className="sb-name">SellerFlow</div>
          <div className="sb-sub">
            {isBuyer ? '买家端 · BUYER' : '运营端 · CONSOLE'}
          </div>
        </div>
      </Link>

      {isBuyer ? (
        <Link className="sb-store" to="/buyer/home" onClick={onNavigate}>
          <div className="label">多店铺商城</div>
          <div className="name">
            <ShopOutlined />
            <span>跨店选购</span>
          </div>
          <div className="meta">同一购物车 · 按店铺拆单结算</div>
        </Link>
      ) : (
        <Link className="sb-store" to="/ops/stores" onClick={onNavigate}>
          <div className="label">当前店铺</div>
          <div className="name">
            <ShopOutlined />
            <span className="sf-sb-store-name">
              {currentStore ? currentStore.name : '选择店铺'}
            </span>
          </div>
          <div className="meta">
            {roleLabel}
            {currentStore?.code ? ` · ${currentStore.code}` : ' · 固定角色'}
          </div>
        </Link>
      )}

      <nav className="sb-nav" aria-label="主导航">
        {groups.map((group) => (
          <div className="sb-group" key={group.title}>
            <div className="sb-group-t">{group.title}</div>
            {group.items.map((item) => {
              const Icon = item.icon;
              return (
                <Link
                  key={item.path}
                  className={`sb-item${
                    activeItem?.path === item.path ? ' active' : ''
                  }`}
                  to={item.path}
                  onClick={onNavigate}
                  aria-label={item.label}
                  title={item.label}
                  aria-current={
                    activeItem?.path === item.path ? 'page' : undefined
                  }
                >
                  <Icon />
                  <span className="txt">{item.label}</span>
                </Link>
              );
            })}
          </div>
        ))}
      </nav>

      <div className="sb-foot">
        <div className="sb-user">
          <div className={`avatar${isBuyer ? '' : ' dark'}`}>
            {displayName.charAt(0)}
          </div>
          <div>
            <div className="nm">{displayName}</div>
            <div className="rl">{roleLabel}</div>
          </div>
        </div>
      </div>
    </aside>
  );
}
