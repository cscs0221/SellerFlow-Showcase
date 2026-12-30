import type { ReactNode } from 'react';
import {
  ReloadOutlined,
  SearchOutlined,
} from '@ant-design/icons';
import {
  Button,
  Input,
  Select,
  Skeleton,
  Table,
  type TableColumnsType,
} from 'antd';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { ApiError } from '../../api/client';
import { procurementApi } from '../../api/opsProcurement';
import type { PurchaseOrder } from '../../api/opsProcurementTypes';
import { useAuth } from '../../auth/AuthContext';
import { getCurrentStore } from '../../auth/permissions';
import { PageContainer } from '../../components/PageContainer';
import { StateFeedback } from '../../components/StateFeedback';
import { formatDateTime } from './workbenchUtils';
import {
  formatMoney,
  getOrderStatus,
  getSupplierConfirmationStatus,
} from './procurementUtils';

type LoadStatus = 'loading' | 'ready' | 'error' | 'denied';

export function OpsPurchaseOrdersPage({ navigation }: { navigation: ReactNode }) {
  const { employee } = useAuth();
  const token = employee?.token;
  const currentStore = employee
    ? getCurrentStore(employee.profile)
    : undefined;
  const [status, setStatus] = useState<LoadStatus>('loading');
  const [orders, setOrders] = useState<PurchaseOrder[]>([]);
  const [error, setErrorMessage] = useState('');
  const [keyword, setKeyword] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [page, setPage] = useState(1);
  const [paging, setPaging] = useState({ total: 0, pageSize: 20 });
  const [refreshing, setRefreshing] = useState(false);
  const requestRef = useRef(0);

  const load = useCallback(
    async (mode: 'initial' | 'refresh' = 'initial') => {
      if (!token) return;
      const requestId = requestRef.current + 1;
      requestRef.current = requestId;
      if (mode === 'initial') setStatus('loading');
      else setRefreshing(true);
      setErrorMessage('');
      try {
        const result = await procurementApi.listPurchaseOrders(token, {
          page, page_size: 20, status: statusFilter || undefined,
        });
        if (requestRef.current !== requestId) return;
        setOrders(result.items);
        setPaging({ total: result.total, pageSize: result.page_size });
        setStatus('ready');
      } catch (caught) {
        if (requestRef.current !== requestId) return;
        if (caught instanceof ApiError && caught.status === 401) return;
        setOrders([]);
        if (caught instanceof ApiError && caught.status === 403) {
          setStatus('denied');
          setErrorMessage(caught.message);
        } else {
          setStatus('error');
          setErrorMessage(
            caught instanceof ApiError
              ? caught.message
              : '采购单加载失败，请稍后重试',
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

  const filteredOrders = useMemo(() => {
    const normalized = keyword.trim().toLowerCase();
    return orders.filter((order) => {
      if (statusFilter && order.status !== statusFilter) return false;
      if (normalized) {
        const haystack = [
          order.purchase_no,
          order.supplier.name,
          order.external_ref ?? '',
        ]
          .join(' ')
          .toLowerCase();
        if (!haystack.includes(normalized)) return false;
      }
      return true;
    });
  }, [keyword, orders, statusFilter]);

  const columns: TableColumnsType<PurchaseOrder> = [
    {
      title: '采购单',
      key: 'order',
      render: (_, order) => (
        <div className="sf-purchase-list-identity">
          <Link
            className="sf-table-link mono"
            to={`/ops/purchase-orders/${order.id}`}
          >
            {order.purchase_no}
          </Link>
        </div>
      ),
    },
    {
      title: '供应商',
      key: 'supplier',
      width: 144,
      render: (_, order) => (
        <div>
          <div>{order.supplier.name}</div>
          {order.external_ref && <small className="sf-purchase-list-date">外部单号 {order.external_ref}</small>}
        </div>
      ),
    },
    {
      title: '采购状态',
      key: 'status',
      width: 96,
      render: (_, order) => {
        const presentation = getOrderStatus(order.status);
        return (
          <span className={presentation.className}>
            {presentation.label}
          </span>
        );
      },
    },
    {
      title: '供应商确认',
      key: 'supplierConfirmation',
      width: 122,
      render: (_, order) => {
        const presentation = getSupplierConfirmationStatus(
          order.supplier_confirmation,
        );
        return (
          <div>
            <span className={presentation.className}>{presentation.label}</span>
            {order.supplier_confirmation?.confirmed_at ? (
              <div className="f11 dim">
                {formatDateTime(order.supplier_confirmation.confirmed_at)}
              </div>
            ) : null}
          </div>
        );
      },
    },
    {
      title: '金额',
      key: 'total',
      width: 146,
      render: (_, order) => {
        const amount = formatMoney(order.total);
        return <b className="sf-purchase-list-number" title={amount}>{amount}</b>;
      },
    },
    {
      title: '创建时间',
      dataIndex: 'created_at',
      width: 138,
      render: (value?: string) => (
        <span className="sf-purchase-list-date">{formatDateTime(value)}</span>
      ),
    },
    {
      title: '操作',
      key: 'actions',
      width: 130,
      render: (_, order) => (
        <div className="sf-purchase-list-actions">
          <Link className="btn btn-sm" to={`/ops/purchase-orders/${encodeURIComponent(order.id)}`}>
            查看
          </Link>
          <Link className="btn btn-sm" to={`/ops/purchase-orders/${encodeURIComponent(order.id)}/receipts`}>收货</Link>
        </div>
      ),
    },
  ];

  if (!employee) return null;

  return (
    <PageContainer
      navigation={navigation}
      title="采购管理"
      description={`${
        currentStore?.name || '当前店铺'
      } · 查看已生成的采购单、供应商确认和收货进度。`}
      actions={
        <>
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
            title="无采购单权限"
            description={`${error}采购单与执行记录仅对授权店铺的运营开放。`}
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
            title="采购单加载失败"
            description={`${error}。页面不展示缓存执行状态，请重试。`}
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
              onChange={(event) => setKeyword(event.target.value)}
              placeholder="本页采购单号 / 供应商 / 外部单号"
              aria-label="筛选本页采购单"
              className="sf-purchase-list-search"
            />
            <Select
              aria-label="采购状态"
              className="sf-purchase-list-filter"
              value={statusFilter}
              onChange={(value) => { setStatusFilter(value); setPage(1); }}
              options={[
                { value: '', label: '全部状态' },
                { value: 'confirmed', label: '已确认' },
                { value: 'executing', label: '执行中' },
                { value: 'partially_received', label: '部分收货' },
                { value: 'received', label: '已收货' },
                { value: 'failed', label: '失败' },
                { value: 'unknown', label: '结果未知' },
                { value: 'cancelled', label: '已取消' },
              ]}
            />
            <span className="sf-purchase-list-count">
              本页 {filteredOrders.length}{filteredOrders.length !== orders.length && ' / ' + orders.length} 张采购单
            </span>
          </div>
          <Table<PurchaseOrder>
            rowKey="id"
            size="small"
            tableLayout="fixed"
            columns={columns}
            dataSource={filteredOrders}
            pagination={{ current: page, pageSize: paging.pageSize, total: paging.total,
              showSizeChanger: false, hideOnSinglePage: true, onChange: setPage }}
            scroll={{ x: 970 }}
            locale={{
              emptyText: (
                <StateFeedback
                  kind="empty"
                  compact
                  title="暂无采购单"
                  description="当前筛选条件下没有采购单。完成方案确认后会在这里生成。"
                  action={
                    <Link className="btn" to="/ops/purchase">
                      查看补货方案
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
