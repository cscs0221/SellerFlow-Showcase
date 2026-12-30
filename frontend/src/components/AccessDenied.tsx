import { ArrowLeftOutlined } from '@ant-design/icons';
import { Link } from 'react-router-dom';
import { useAuth } from '../auth/AuthContext';
import {
  defaultOpsPath,
  getActiveStores,
  ROLE_LABELS,
} from '../auth/permissions';
import { PageContainer } from './PageContainer';
import { StateFeedback } from './StateFeedback';

export function AccessDenied() {
  const { employee } = useAuth();
  const role = employee?.profile.role;
  const backPath = employee
    ? defaultOpsPath(role ?? 'operations', getActiveStores(employee.profile).length > 0)
    : '/ops/login';

  return (
    <PageContainer
      title="访问受限"
      description="当前固定角色不能访问该页面。页面内不提供角色切换，权限最终以服务端校验为准。"
    >
      <div className="card">
        <StateFeedback
          kind="denied"
          title="你没有该页面的访问权限"
          description={
            role
              ? `当前账号的固定角色是“${ROLE_LABELS[role]}”，该页面不属于此角色的授权范围。如工作职责变化，请联系店铺管理员创建对应角色的独立账号并完成交接。`
              : '当前登录信息不完整，请重新登录后再试。'
          }
          action={
            <Link className="btn" to={backPath}>
              <ArrowLeftOutlined />
              返回我的工作台
            </Link>
          }
        />
      </div>
    </PageContainer>
  );
}
