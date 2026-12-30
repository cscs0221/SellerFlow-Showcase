import {
  ArrowRightOutlined,
  CheckSquareOutlined,
  ReloadOutlined,
} from '@ant-design/icons';
import { Button, Pagination, Select } from 'antd';
import { useCallback, useEffect, useRef, useState, type Ref } from 'react';
import { Link, Navigate, useLocation, useSearchParams } from 'react-router-dom';
import { ApiError, isMockMode } from '../../api/client';
import { employeeRequest } from '../../api/employeeRequest';
import { opsWorkbenchApi } from '../../api/home';
import type { WorkbenchData, WorkbenchModule } from '../../api/homeTypes';
import type { EmployeeStore } from '../../api/types';
import { useAuth } from '../../auth/AuthContext';
import { getCurrentStore } from '../../auth/permissions';
import { PageContainer } from '../../components/PageContainer';
import { StateFeedback } from '../../components/StateFeedback';
import { LogisticsFeedback, useLogisticsQuery } from './LogisticsCommon';
import { OpsWorkbenchSales } from './OpsWorkbenchSales';
import { formatKnowledgeTime } from './knowledgeUtils';
import { loadWorkbenchSales } from './workbenchSales';
import {
  buildAlertLink,
  buildTodoLink,
  buildTodoListLink,
  getAlertStatusLabel,
  getRiskPresentation,
  getRiskTypeLabel,
  getTodoPriorityLabel,
  getTodoStatusLabel,
  TODO_MODULE_LABELS,
} from './workbenchUtils';

const TASKS_PAGE_SIZE = 6;
const TASKS_HASH = '#operations-tasks';
const MODULES = ['products', 'purchase', 'logistics', 'service', 'after_sales'] as const;

export function LegacyWorkbenchAlertsRedirect() {
  return <Navigate to={`/ops/workbench${TASKS_HASH}`} replace />;
}

export function LegacyWorkbenchConfirmationsRedirect() {
  const [params] = useSearchParams();
  const stage = params.get('stage') ?? '';
  const next = new URLSearchParams();
  const keyword = params.get('q');
  if (keyword) next.set('q', keyword);
  if (params.get('tab') === 'after_sales') {
    const status: Record<string, string> = { pending: 'waiting_confirmation', resolved: 'resolved', closed: 'closed' };
    if (Object.hasOwn(status, stage)) next.set('status', status[stage]);
    if (stage === 'recheck') next.set('view', 'recheck');
    return <Navigate to={{ pathname: '/ops/after-sales', search: next.toString() }} replace />;
  }
  const status: Record<string, string> = {
    pending: 'pending_confirmation', waiting_execution: 'confirmed', executing: 'executing',
    succeeded: 'executed', failed: 'failed', recheck: 'unknown', cancelled: 'cancelled',
  };
  if (Object.hasOwn(status, stage)) next.set('status', status[stage]);
  return <Navigate to={{ pathname: '/ops/purchase', search: next.toString() }} replace />;
}

export function OpsWorkbenchPage() {
  const { employee } = useAuth();
  const store = employee && getCurrentStore(employee.profile);
  if (!employee || !store) return null;
  return <Workbench key={`${employee.token}:${store.id}`} token={employee.token} store={store} />;
}

function Workbench({ token, store }: { token: string; store: EmployeeStore }) {
  const { hash } = useLocation();
  const taskPanel = useRef<HTMLElement>(null);
  const sales = useLogisticsQuery(useCallback(() => loadWorkbenchSales(token, store.timezone), [token, store.timezone]));
  const overview = useLogisticsQuery(useCallback(async () => {
    const result = await opsWorkbenchApi.getWorkbench(token);
    if (!Array.isArray(result?.todos) || !Array.isArray(result.alerts)) {
      throw new ApiError(200, 'INVALID_RESPONSE', '工作台数据未完整返回。');
    }
    return result;
  }, [token]));
  const monitoring = useLogisticsQuery(useCallback(() => isMockMode ? Promise.resolve(null) :
    employeeRequest<MonitoringStatus>('/ops/monitoring', token), [token]), 60_000);
  const busy = sales.loading || overview.loading;

  useEffect(() => {
    if (hash === TASKS_HASH) taskPanel.current?.scrollIntoView({ block: 'start' });
  }, [hash]);

  return <PageContainer title="运营工作台" description={`${store.name} · 查看商品销量和待处理业务`}
    actions={<Button icon={<ReloadOutlined />} loading={busy} onClick={() => {
      void Promise.all([sales.refresh(), overview.refresh(), monitoring.refresh()]);
    }}>刷新数据</Button>}>
    {monitoring.data && <section className="card sf-monitor-status" aria-label="主动监控">
      <div className="card-head"><b>主动监控</b></div>
      <div className="card-body">
        <p>{monitoring.data.last_scan
          ? '上次库存扫描 ' + formatKnowledgeTime(monitoring.data.last_scan.data_as_of, store.timezone) +
            ' · 已检查 ' + monitoring.data.last_scan.processed + ' 个 SKU' + (monitoring.data.last_scan.incomplete
              ? ' · ' + monitoring.data.last_scan.incomplete + ' 个待补充或更新数据' : '')
          : '当前店铺暂无自动库存扫描记录'}</p>
        {monitoring.data.shipments.length > 0 ? <ul>{monitoring.data.shipments.slice(0, 5).map((shipment) =>
          <li key={shipment.id}><Link to={'/ops/logistics/' + shipment.id}>{shipment.number}</Link>
            <span>{shipment.reasons.join('、')}</span></li>)}</ul> : <p>当前未发现待核对货件</p>}
        {monitoring.data.shipments.length > 5 && <Link to="/ops/logistics">查看全部货件</Link>}
      </div>
    </section>}
    <div className="sf-dashboard-grid">
      <OpsWorkbenchSales query={sales} store={store} />
      <WorkbenchTasks data={overview.data} query={overview} store={store} panelRef={taskPanel} />
    </div>
  </PageContainer>;
}

interface MonitoringStatus {
  shipments: Array<{ id: string; number: string; reasons: string[] }>;
  last_scan: { data_as_of: string; processed: number; incomplete: number } | null;
}

type TaskKind = WorkbenchModule | 'alerts';
type TaskFilter = TaskKind | '';
const TASK_LABELS = { ...TODO_MODULE_LABELS, alerts: '补货预警' };
const TASK_DESTINATIONS: Record<TaskKind, string> = {
  products: '商品管理', purchase: '采购管理', logistics: '物流与入仓',
  service: '客服工作台', after_sales: '售后处理', alerts: '补货预警',
};

function getTasks(data?: WorkbenchData) {
  if (!data) return [];
  const todoAlerts = new Set(data.todos.filter((todo) => todo.target_type === 'replenishment_alert').map((todo) => todo.target_id));
  const todos = data.todos.map((todo) => ({
    id: `todo:${todo.id}`,
    kind: Object.hasOwn(TODO_MODULE_LABELS, todo.module) ? todo.module : undefined,
    title: todo.title,
    details: todo.subtitle,
    status: getTodoStatusLabel(todo.status),
    priority: getTodoPriorityLabel(todo.priority),
    simulated: todo.simulated,
    to: Object.hasOwn(TODO_MODULE_LABELS, todo.module) ? buildTodoLink(todo) : undefined,
  }));
  const alerts = data.alerts.filter((alert) => !todoAlerts.has(alert.id)).map((alert) => ({
    id: `alert:${alert.id}`, kind: 'alerts' as const,
    title: alert.product.title,
    details: [alert.product.internal_sku, getRiskTypeLabel(alert.risk_type)].filter(Boolean).join(' · '),
    status: getAlertStatusLabel(alert.status),
    priority: getRiskPresentation(alert.risk_level),
    simulated: alert.simulated,
    to: buildAlertLink(alert),
  }));
  const urgency = (item: typeof todos[number] | typeof alerts[number]) =>
    item.priority.className === 'tag bad' ? 0 : item.priority.className === 'tag warn' ? 1 : 2;
  return [...todos, ...alerts].sort((a, b) => urgency(a) - urgency(b));
}

function WorkbenchTasks({ data, query, store, panelRef }: {
  data?: WorkbenchData;
  query: Parameters<typeof LogisticsFeedback>[0]['query'];
  store: EmployeeStore;
  panelRef: Ref<HTMLElement>;
}) {
  const [filter, setFilter] = useState<TaskFilter>('');
  const [page, setPage] = useState(1);
  const tasks = getTasks(data);
  const filtered = filter ? tasks.filter((task) => task.kind === filter) : tasks;
  const currentPage = Math.min(page, Math.max(1, Math.ceil(filtered.length / TASKS_PAGE_SIZE)));
  const modulePath = !filter ? undefined : filter === 'alerts' ? '/ops/inventory?tab=alerts' : buildTodoListLink(filter);

  return <section ref={panelRef} id="operations-tasks" className="card sf-dashboard-panel sf-dashboard-tasks"
    aria-labelledby="workbench-tasks-title" aria-busy={query.loading}>
    <header className="sf-dashboard-panel-head">
      <div className="sf-dashboard-heading">
        <span className="sf-ops-panel-icon"><CheckSquareOutlined /></span>
        <div><h2 id="workbench-tasks-title">业务待办</h2><p>{data ? `当前 ${tasks.length} 项待办与预警` : '按业务筛选待处理事项'}</p></div>
      </div>
      {data && <Select<TaskFilter> aria-label="待办业务" value={filter} onChange={(value) => { setFilter(value); setPage(1); }}
        options={[{ value: '', label: '全部业务' }, ...[...MODULES, 'alerts' as const].map((kind) =>
          ({ value: kind, label: TASK_LABELS[kind] }))]} />}
    </header>
    {!data ? <LogisticsFeedback query={query} title="业务待办" /> :
      !filtered.length ? <StateFeedback compact kind="empty" title={filter ? `暂无${TASK_LABELS[filter]}待办` : '当前没有待处理事项'} /> :
        <ul className="sf-dashboard-task-list">
          {filtered.slice((currentPage - 1) * TASKS_PAGE_SIZE, currentPage * TASKS_PAGE_SIZE).map((task) => {
            const content = <>
              <div className="sf-dashboard-task-copy">
                <b>{task.title}</b>
                <small>{[task.kind && TASK_LABELS[task.kind], task.status].filter(Boolean).join(' · ')}</small>
                {task.details && <span>{task.details}</span>}
              </div>
              <div className="sf-dashboard-task-status">
                <span className={task.priority.className}>{task.priority.label}</span>
                {task.simulated && !data.simulated && !isMockMode && <span className="tag sand">模拟</span>}
                {task.to && <ArrowRightOutlined aria-hidden="true" />}
              </div>
            </>;
            return <li key={task.id}>{task.to ?
              <Link className="sf-dashboard-task" to={task.to}>{content}</Link> :
              <div className="sf-dashboard-task">{content}</div>}</li>;
          })}
        </ul>}
    {data && <>
      {filtered.length > TASKS_PAGE_SIZE && <Pagination className="sf-dashboard-pagination" size="small" current={currentPage}
        total={filtered.length} pageSize={TASKS_PAGE_SIZE} showSizeChanger={false} onChange={setPage} />}
      <footer className="sf-dashboard-panel-foot">
        <span>{data.simulated || isMockMode ? '模拟数据 · ' : ''}更新于 {formatKnowledgeTime(data.data_as_of, store.timezone)}</span>
        {modulePath && filter && <Link className="sf-ops-item-link" to={modulePath}>进入{TASK_DESTINATIONS[filter]} <ArrowRightOutlined /></Link>}
      </footer>
    </>}
  </section>;
}
