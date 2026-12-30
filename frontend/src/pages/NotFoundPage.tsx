import { ArrowLeftOutlined } from '@ant-design/icons';
import { Link } from 'react-router-dom';
import { useAuth } from '../auth/AuthContext';
import { getActiveStores } from '../auth/permissions';
import { usePageTitle } from '../components/usePageTitle';

export function NotFoundPage() {
  usePageTitle('页面不存在 · SellerFlow');
  const { buyer, employee } = useAuth();

  const target = employee
    ? getActiveStores(employee.profile).length > 0
      ? employee.profile.role === 'store_admin'
        ? '/ops/governance'
        : '/ops/workbench'
      : '/ops/stores'
    : buyer
      ? '/buyer/home'
      : '/buyer/login';
  const label = employee
    ? '返回运营端'
    : buyer
      ? '返回买家首页'
      : '前往买家登录';

  return (
    <div className="auth-page">
      <main className="sf-notfound">
        <div className="sf-notfound-code">404</div>
        <h1>页面不存在</h1>
        <p>你访问的地址不存在或已被移除。请从已授权的入口继续。</p>
        <Link className="btn btn-primary" to={target}>
          <ArrowLeftOutlined />
          {label}
        </Link>
      </main>
    </div>
  );
}
