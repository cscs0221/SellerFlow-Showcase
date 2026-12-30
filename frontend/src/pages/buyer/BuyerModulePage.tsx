import { useLocation } from 'react-router-dom';
import { getBuyerPageMeta } from '../../config/nav';
import { ModulePlaceholder } from '../../components/ModulePlaceholder';

export function BuyerModulePage() {
  const { pathname } = useLocation();
  const meta = getBuyerPageMeta(pathname);

  return (
    <ModulePlaceholder
      portal="buyer"
      title={meta?.title ?? '买家端'}
      description={
        meta?.description ??
        '该页面属于买家端受保护路由，仅登录买家账号后可访问。'
      }
      backPath="/buyer/home"
      backLabel="返回商品首页"
    />
  );
}
