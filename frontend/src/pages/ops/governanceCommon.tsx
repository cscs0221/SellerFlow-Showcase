import { Button } from 'antd';
import { useEffect, useState } from 'react';
import { ApiError } from '../../api/client';
import { StateFeedback } from '../../components/StateFeedback';

export const securityLabels: Record<string, string> = {
  login_failed: '登录失败',
  login_locked: '连续登录失败锁定',
  disabled_employee_login: '停用账号登录尝试',
  cross_store_denied: '跨店访问被拒绝',
  role_access_denied: '角色权限不足',
  employee_created: '创建员工',
  store_access_granted: '店铺授权启用',
  store_access_revoked: '店铺授权停用',
  employee_handover: '待办交接与授权停用',
  purchase_plan: '采购确认',
  after_sales_exception: '超出规则的售后处理确认',
  over_receipt: '超收确认',
  sensitive_logistics_correction: '敏感物流纠错确认',
  audit_alert: '审计告警',
  data_quality: '数据质量异常',
  policy_changed: '关键规则变更',
  agent_access_denied: 'Agent 越权请求被拒绝',
  suspicious_login: '异常登录来源',
};

export function governanceMessage(cause: unknown) {
  return cause instanceof ApiError ? cause.message : '暂时无法连接服务，请重试。';
}

export function useGovernanceQuery<T>(load: () => Promise<T>, revision: number) {
  const [state, setState] = useState<{ load: typeof load; revision: number; data?: T; error?: string }>();
  useEffect(() => {
    let current = true;
    void load().then(data => {
      if (current) setState({ load, revision, data });
    }).catch((cause: unknown) => {
      if (current) setState({ load, revision, error: governanceMessage(cause) });
    });
    return () => { current = false; };
  }, [load, revision]);
  return state?.load === load && state.revision === revision ? state : undefined;
}

export function GovernanceFeedback({ resource, empty, reload }: {
  resource: { error?: string } | undefined;
  empty: string;
  reload: () => void;
}) {
  if (!resource) return <StateFeedback kind="loading" title="正在读取记录" />;
  if (resource.error) return <StateFeedback kind="error" title="加载失败"
    description={resource.error} action={<Button onClick={reload}>重试</Button>} />;
  return <StateFeedback kind="empty" title={empty} />;
}
