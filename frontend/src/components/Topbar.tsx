import {
  DownOutlined,
  LogoutOutlined,
  MenuOutlined,
  ShopOutlined,
  UserOutlined,
} from '@ant-design/icons';
import { App as AntdApp, Dropdown, type MenuProps } from 'antd';
import { type ReactNode, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../auth/AuthContext';
import { LOGOUT_FAILED_MESSAGE } from '../auth/authErrors';
import {
  getBuyerTrail,
  getOpsTrail,
} from '../config/nav';
import { getCurrentStore, ROLE_LABELS } from '../auth/permissions';
import { MockBadge } from './MockBadge';

export function Topbar({
  portal,
  onOpenMobileNav,
  buyerAction,
}: {
  portal: 'buyer' | 'employee';
  onOpenMobileNav: () => void;
  buyerAction?: ReactNode;
}) {
  const { buyer, employee, logoutBuyer, logoutEmployee } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();
  const { message } = AntdApp.useApp();
  const [loggingOut, setLoggingOut] = useState(false);
  const isBuyer = portal === 'buyer';

  const profile = isBuyer ? buyer?.profile : employee?.profile;
  if (!profile) return null;

  const currentStore =
    !isBuyer && employee ? getCurrentStore(employee.profile) : undefined;
  const trail = isBuyer
    ? getBuyerTrail(location.pathname)
    : getOpsTrail(employee!.profile.role, location.pathname);
  const displayName =
    profile.display_name || profile.username || (isBuyer ? '买家' : '员工');
  const roleLabel = isBuyer
    ? '买家账号'
    : ROLE_LABELS[employee!.profile.role];

  const logout = async () => {
    if (loggingOut) return;
    setLoggingOut(true);
    try {
      if (isBuyer) await logoutBuyer();
      else await logoutEmployee();
      message.success('已安全退出登录');
      navigate(isBuyer ? '/buyer/login' : '/ops/login', { replace: true });
    } catch {
      message.error(LOGOUT_FAILED_MESSAGE);
    } finally {
      setLoggingOut(false);
    }
  };

  const items: MenuProps['items'] = isBuyer
    ? [
        {
          key: 'account',
          icon: <UserOutlined />,
          label: '账号信息',
        },
        { type: 'divider' },
        {
          key: 'logout',
          icon: <LogoutOutlined />,
          label: loggingOut ? '正在退出…' : '退出登录',
          danger: true,
          disabled: loggingOut,
        },
      ]
    : [
        {
          key: 'switch-store',
          icon: <ShopOutlined />,
          label: '切换店铺',
        },
        { type: 'divider' },
        {
          key: 'logout',
          icon: <LogoutOutlined />,
          label: loggingOut ? '正在退出…' : '退出登录',
          danger: true,
          disabled: loggingOut,
        },
      ];

  const onMenuClick = (key: string) => {
    if (key === 'account') navigate('/buyer/account');
    if (key === 'switch-store') navigate('/ops/stores');
    if (key === 'logout') void logout();
  };

  return (
    <header className="topbar">
      <button
        type="button"
        className="tb-icon sf-menu-btn"
        aria-label="打开导航"
        onClick={onOpenMobileNav}
      >
        <MenuOutlined />
      </button>

      <nav className="crumbs" aria-label="面包屑">
        <span>{isBuyer ? '买家端' : '运营端'}</span>
        {trail.map((part) => (
          <span className="row gap6" key={part}>
            <span className="sep">/</span>
            <b>{part}</b>
          </span>
        ))}
      </nav>

      <div className="tb-spacer" />

      <MockBadge />

      {isBuyer && buyerAction}

      <Dropdown
        trigger={['click']}
        menu={{
          items,
          onClick: (info) => onMenuClick(info.key),
        }}
      >
        <button type="button" className="tb-user sf-user-btn">
          <div className={isBuyer ? 'avatar' : 'avatar dark'}>
            {displayName.charAt(0)}
          </div>
          <div>
            <div className="nm">{displayName}</div>
            <div className="rl">
              {roleLabel}
              {!isBuyer && currentStore ? ` · ${currentStore.code}` : ''}
            </div>
          </div>
          <DownOutlined />
        </button>
      </Dropdown>
    </header>
  );
}
