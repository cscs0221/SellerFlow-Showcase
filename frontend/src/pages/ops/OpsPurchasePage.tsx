import type { ReactNode } from 'react';
import {
  ReloadOutlined,
  SearchOutlined,
} from '@ant-design/icons';
import {
  App as AntdApp,
  Button,
  Popconfirm,
  Input,
  Select,
  Skeleton,
  Table,
  type TableColumnsType,
} from 'antd';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { ApiError, isMockMode } from '../../api/client';
import { procurementApi } from '../../api/opsProcurement';
import type { PurchasePlan } from '../../api/opsProcurementTypes';
import { useAuth } from '../../auth/AuthContext';
import { getCurrentStore } from '../../auth/permissions';
import { PageContainer } from '../../components/PageContainer';
import { StateFeedback } from '../../components/StateFeedback';
import { formatDateTime } from './workbenchUtils';
import { buildPurchaseConfirmationPath } from './confirmationUtils';
import {
  formatMoney,
  getCurrentVersion,
  getPlanStatus,
} from './procurementUtils';

type LoadStatus = 'loading' | 'ready' | 'error' | 'denied';

const PLAN_STATUS_OPTIONS = [
  { value: '', label: '全部状态' },
  { value: 'draft', label: '草稿' },
  { value: 'pending_confirmation', label: '待确认' },
  { value: 'confirmed', label: '已确认' },
  { value: 'executing', label: '执行中' },
  { value: 'executed', label: '已执行' },
  { value: 'failed', label: '失败' },
  { value: 'unknown', label: '结果未知' },
  { value: 'cancelled', label: '已取消' },
  { value: 'superseded', label: '已替代' },
];

export function OpsPurchasePage({ navigation }: { navigation: ReactNode }) {
  const { employee } = useAuth();
  const { message } = AntdApp.useApp();
  const [deletingId, setDeletingId] = useState<string>();
  const token = employee?.token;
  const currentStore = employee
    ? getCurrentStore(employee.profile)
    : undefined;
  const [status, setStatus] = useState<LoadStatus>('loading');
  const [plans, setPlans] = useState<PurchasePlan[]>([]);
  const [error, setErrorMessage] = useState('');
  const [params, setParams] = useSearchParams();
  const keyword = params.get('q') ?? '';
  const statusParam = params.get('status') ?? '';
  const statusFilter = PLAN_STATUS_OPTIONS.some((entry) => entry.value === statusParam) ? statusParam : '';
  const [page, setPage] = useState(1);
  const [paging, setPaging] = useState({ total: 0, pageSize: 20 });
  const [refreshing, setRefreshing] = useState(false);
  const requestRef = useRef(0);

  function setFilter(key: 'q' | 'status', value: string) {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value);
    else next.delete(key);
    setParams(next, { replace: true });
  }

  const load = useCallback(
    async (mode: 'initial' | 'refresh' = 'initial') => {
      if (!token) return;
      const requestId = requestRef.current + 1;
      requestRef.current = requestId;
      if (mode === 'initial') setStatus('loading');
      else setRefreshing(true);
      setErrorMessage('');
      try {
        const result = await procurementApi.listPlans(token, {
          page, page_size: 20, status: statusFilter || undefined,
        });
        if (requestRef.current !== requestId) return;
        setPlans(result.items);
        setPaging({ total: result.total, pageSize: result.page_size });
        setStatus('ready');
      } catch (caught) {
        if (requestRef.current !== requestId) return;
        if (caught instanceof ApiError && caught.status === 401) return;
        setPlans([]);
        if (caught instanceof ApiError && caught.status === 403) {
          setStatus('denied');
          setErrorMessage(caught.message);
        } else {
          setStatus('error');
          setErrorMessage(
            caught instanceof ApiError
              ? caught.message
              : '补货方案加载失败，请稍后重试',
          );
        }
      } finally {
        if (requestRef.current === requestId) setRefreshing(false);
      }
    },
    [token, page, statusFilter],
  );

  useEffect(() => {
    void load('initial');
    return () => {
      requestRef.current += 1;
    };
  }, [load]);

  const filteredPlans = useMemo(() => {
    const normalized = keyword.trim().toLowerCase();
    return plans.filter((plan) => {
      if (statusFilter && plan.status !== statusFilter) return false;
      if (normalized) {
        const version = getCurrentVersion(plan);
        const haystack = [
          plan.title,
          plan.id,
          ...(version?.lines.map(
            (line) => `${line.product?.internal_sku} ${line.product?.title}`,
          ) ?? []),
        ]
          .join(' ')
          .toLowerCase();
        if (!haystack.includes(normalized)) return false;
      }
      return true;
    });
  }, [keyword, plans, statusFilter]);

  async function removePlan(plan: PurchasePlan) {
    if (!token || deletingId) return;
    setDeletingId(plan.id);
    try {
      await procurementApi.deletePlan(token, plan.id);
      message.success('采购方案已删除');
      if (plans.length === 1 && page > 1) setPage(page - 1);
      else await load('refresh');
    } catch (cause) {
      message.error(cause instanceof ApiError ? cause.message : '暂时无法删除采购方案，请重试。');
    } finally {
      setDeletingId(undefined);
    }
  }

  const columns: TableColumnsType<PurchasePlan> = [
    {
      title: '采购方案',
      key: 'plan',
      render: (_, plan) => {
        const versionNo = plan.current_version_no ?? getCurrentVersion(plan)?.version_no;
        return (
          <div className="sf-purchase-list-identity">
            <Link className="sf-table-link" to={'/ops/purchase/' + encodeURIComponent(plan.id)}>
              {plan.title}
            </Link>
            <div className="sf-purchase-list-meta">
              {versionNo != null && <span>v{versionNo}</span>}
              <span className="mono" title={'方案号 ' + plan.id}>{plan.id}</span>
            </div>
          </div>
        );
      },
    },
    {
      title: '状态',
      key: 'status',
      width: 100,
      render: (_, plan) => {
        const presentation = getPlanStatus(plan.status);
        return (
          <span className={presentation.className}>{presentation.label}</span>
        );
      },
    },
    {
      title: '金额',
      key: 'amount',
      width: 146,
      render: (_, plan) => {
        const amount = formatMoney(getCurrentVersion(plan)?.total);
        return <b className="sf-purchase-list-number" title={amount}>{amount}</b>;
      },
    },
    {
      title: '最后更新',
      key: 'updated',
      width: 165,
      render: (_, plan) => (
        <span className="sf-purchase-list-date">{formatDateTime(plan.updated_at)}</span>
      ),
    },
    {
      title: '操作',
      key: 'actions',
      width: 166,
      render: (_, plan) => {
        const pending = plan.status === 'pending_confirmation';
        const path = pending
          ? buildPurchaseConfirmationPath(plan.id)
          : '/ops/purchase/' + encodeURIComponent(plan.id);
        const canDelete = plan.allowed_actions?.includes('delete') ??
          (isMockMode && ['draft', 'pending_confirmation'].includes(plan.status));
        return (
          <div className="sf-purchase-list-actions">
            <Link className="btn btn-sm" to={path}>{pending ? '核对方案' : '查看方案'}</Link>
            {canDelete && (
              <Popconfirm title="删除这份采购方案？" description="方案将从列表移除。"
                okText="删除" cancelText="取消" okButtonProps={{ danger: true }}
                onConfirm={() => removePlan(plan)}>
                <Button size="small" danger loading={deletingId === plan.id} disabled={Boolean(deletingId)}>删除</Button>
              </Popconfirm>
            )}
          </div>
        );
      },
    },
  ];

  if (!employee) return null;

  return (
    <PageContainer
      navigation={navigation}
      title="采购管理"
      description={`${
        currentStore?.name || '当前店铺'
      } · 核对待确认的方案，确认后生成采购单。`}
      actions={
        <>
          <Link className="btn" to="/ops/replenishment">
            从预警生成方案
          </Link>
          <Button
            type="primary"
            icon={<ReloadOutlined />}
            loading={refreshing}
            onClick={() => void load('refresh')}
          >
            刷新
          </Button>
        </>
      }
    >
      {status === 'loading' ? (
        <div className="card">
          <div className="card-body">
            <Skeleton active paragraph={{ rows: 6 }} />
          </div>
        </div>
      ) : status === 'denied' ? (
        <div className="card">
          <StateFeedback
            kind="denied"
            title="无采购方案权限"
            description={`${error}方案与采购确认仅对授权店铺的运营开放。`}
            action={
              <Link className="btn" to="/ops/stores">
                返回选择店铺
              </Link>
            }
          />
        </div>
      ) : status === 'error' ? (
        <div className="card">
          <StateFeedback
            kind="error"
            title="采购方案加载失败"
            description={`${error}。页面不展示缓存方案，请重试。`}
            action={
              <Button
                type="primary"
                icon={<ReloadOutlined />}
                onClick={() => void load('initial')}
              >
                重新加载
              </Button>
            }
          />
        </div>
      ) : (
        <div className="card sf-purchase-list">
          <div className="sf-purchase-list-toolbar">
            <Input
              allowClear
              prefix={<SearchOutlined />}
              value={keyword}
              onChange={(event) => setFilter('q', event.target.value)}
              placeholder="本页方案号 / SKU / 标题"
              aria-label="筛选本页补货方案"
              className="sf-purchase-list-search"
            />
            <Select
              aria-label="方案状态"
              className="sf-purchase-list-filter"
              value={statusFilter}
              onChange={(value) => { setFilter('status', value); setPage(1); }}
              options={PLAN_STATUS_OPTIONS}
            />
            <span className="sf-purchase-list-count">
              本页 {filteredPlans.length}{filteredPlans.length !== plans.length && ' / ' + plans.length} 个方案
            </span>
          </div>
          <Table<PurchasePlan>
            rowKey="id"
            size="small"
            tableLayout="fixed"
            columns={columns}
            dataSource={filteredPlans}
            pagination={{ current: page, pageSize: paging.pageSize, total: paging.total,
              showSizeChanger: false, hideOnSinglePage: true, onChange: setPage }}
            scroll={{ x: 780 }}
            locale={{
              emptyText: (
                <StateFeedback
                  kind="empty"
                  compact
                  title="暂无补货方案"
                  description="当前筛选条件下没有方案。可从补货预警生成方案草稿。"
                  action={
                    <Link className="btn" to="/ops/replenishment">
                      去补货预警
                    </Link>
                  }
                />
              ),
            }}
          />
        </div>
      )}
    </PageContainer>
  );
}
