import { useLocation } from 'react-router-dom';
import { useAuth } from '../../auth/AuthContext';
import { getOpsPageMeta } from '../../config/nav';
import { ModulePlaceholder } from '../../components/ModulePlaceholder';

export function OpsModulePage() {
  const { pathname } = useLocation();
  const { employee } = useAuth();
  const meta = getOpsPageMeta(pathname);
  const isAdmin = employee?.profile.role === 'store_admin';

  return (
    <ModulePlaceholder
      portal="employee"
      title={meta?.title ?? '运营端'}
      description={
        meta?.description ??
        '该页面属于运营端受保护路由，仅授权员工与店铺可访问。'
      }
      backPath={isAdmin ? '/ops/governance' : '/ops/workbench'}
      backLabel={isAdmin ? '返回治理台' : '返回运营工作台'}
    />
  );
}
