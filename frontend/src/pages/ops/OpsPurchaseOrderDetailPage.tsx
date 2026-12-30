import {
  ArrowLeftOutlined,
  ReloadOutlined,
  RobotOutlined,
} from '@ant-design/icons';
import {
  Alert,
  App as AntdApp,
  Button,
  Input,
  Modal,
  Skeleton,
  Table,
  type TableColumnsType,
} from 'antd';
import {
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { ApiError, isMockMode } from '../../api/client';
import { procurementApi } from '../../api/opsProcurement';
import type {
  Execution,
  PurchaseOrderDetail,
  PurchaseOrderLine,
  PurchaseReceipt,
} from '../../api/opsProcurementTypes';
import { useAuth } from '../../auth/AuthContext';
import { PageContainer } from '../../components/PageContainer';
import { StateFeedback } from '../../components/StateFeedback';
import { formatDateTime } from './workbenchUtils';
import {
  describeProcurementError,
  formatMoney,
  formatQuantity,
  getExecutionStatus,
  isPurchaseOrderExecution,
  getOrderStatus,
  getSupplierConfirmationStatus,
} from './procurementUtils';

type LoadStatus = 'loading' | 'ready' | 'error' | 'denied';

function sourceLabel(source?: string): string {
  if (!source) return '来源未返回';
  if (source.includes('demo')) return '模拟供应商';
  return source;
}

export function OpsPurchaseOrderDetailPage() {
  const { orderId } = useParams<{ orderId: string }>();
  const { employee } = useAuth();
  const { message } = AntdApp.useApp();
  const [searchParams] = useSearchParams();
  const token = employee?.token;
  const [status, setStatus] = useState<LoadStatus>('loading');
  const [order, setOrder] = useState<PurchaseOrderDetail | null>(null);
  const [error, setErrorMessage] = useState('');
  const [execution, setExecution] = useState<Execution | null>(null);
  const [executionError, setExecutionError] = useState('');
  const [executionLoading, setExecutionLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const requestRef = useRef(0);
  const executionRequestRef = useRef(0);

  const [recheckOpen, setRecheckOpen] = useState(false);
  const [recheckReason, setRecheckReason] = useState('');
  const [recheckError, setRecheckError] = useState('');
  const [rechecking, setRechecking] = useState(false);

  const [cancelOpen, setCancelOpen] = useState(false);
  const [cancelReason, setCancelReason] = useState('');
  const [cancelError, setCancelError] = useState('');
  const [cancelling, setCancelling] = useState(false);

  const loadExecution = useCallback(
    async (executionId: string, targetOrderId: string) => {
      if (!token) return;
      const requestId = executionRequestRef.current + 1;
      executionRequestRef.current = requestId;
      setExecutionLoading(true);
      setExecutionError('');
      try {
        const result = await procurementApi.getExecution(
          token,
          executionId,
        );
        if (executionRequestRef.current !== requestId) return;
        if (!isPurchaseOrderExecution(result, targetOrderId, executionId)) {
          throw new ApiError(409, 'EXECUTION_TARGET_MISMATCH', '该执行记录与当前采购单不匹配。');
        }
        setExecution(result);
      } catch (caught) {
        if (executionRequestRef.current !== requestId) return;
        if (caught instanceof ApiError && caught.status === 401) return;
        setExecution(null);
        setExecutionError(
          caught instanceof ApiError
            ? caught.message
            : '执行记录加载失败',
        );
      } finally {
        if (executionRequestRef.current === requestId) {
          setExecutionLoading(false);
        }
      }
    },
    [token],
  );

  const loadOrder = useCallback(
    async (mode: 'initial' | 'refresh' = 'initial') => {
      if (!token || !orderId) return;
      const requestId = requestRef.current + 1;
      requestRef.current = requestId;
      if (mode === 'initial') setStatus('loading');
      else setRefreshing(true);
      setErrorMessage('');
      executionRequestRef.current += 1;
      setExecution(null);
      setExecutionLoading(false);
      setExecutionError('');
      try {
        const detail = await procurementApi.getPurchaseOrderDetail(
          token,
          orderId,
        );
        if (requestRef.current !== requestId) return;
        if (detail?.id !== orderId) throw new ApiError(200, 'INVALID_RESPONSE', '接口未返回当前采购单。');
        setOrder(detail);
        setStatus('ready');
        const queryExecutionId = searchParams.get('execution_id');
        const executionId = detail.execution_id || queryExecutionId;
        if (executionId) {
          void loadExecution(executionId, detail.id);
        } else {
          setExecution(null);
          setExecutionError('');
        }
      } catch (caught) {
        if (requestRef.current !== requestId) return;
        if (caught instanceof ApiError && caught.status === 401) return;
        setOrder(null);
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
    [loadExecution, orderId, searchParams, token],
  );

  useEffect(() => {
    void loadOrder('initial');
    return () => {
      requestRef.current += 1;
      executionRequestRef.current += 1;
    };
  }, [loadOrder]);

  const refreshExecution = () => {
    if (!order) return;
    const executionId = order.execution_id ?? execution?.id ?? searchParams.get('execution_id');
    if (executionId) void loadExecution(executionId, order.id);
  };

  const submitRecheck = async () => {
    if (!token || !order || !execution || rechecking || execution.status !== 'unknown' ||
        !isPurchaseOrderExecution(execution, order.id, order.execution_id)) return;
    if (!recheckReason.trim()) {
      setRecheckError('请填写核对依据');
      return;
    }
    setRechecking(true);
    setRecheckError('');
    try {
      const result = await procurementApi.recheckExecution(
        token,
        execution.id,
        recheckReason.trim(),
      );
      if (!isPurchaseOrderExecution(result, order.id, execution.id)) {
        throw new ApiError(409, 'EXECUTION_TARGET_MISMATCH', '核对回执与当前采购单不匹配。');
      }
      setExecution(result);
      setRecheckOpen(false);
      message.success('执行结果已核对并更新');
      await loadOrder('refresh');
    } catch (caught) {
      if (caught instanceof ApiError && caught.status === 401) return;
      setRecheckError(describeProcurementError(caught));
    } finally {
      setRechecking(false);
    }
  };

  const submitCancel = async () => {
    if (!token || !order || cancelling) return;
    if (!cancelReason.trim()) {
      setCancelError('请填写取消原因');
      return;
    }
    setCancelling(true);
    setCancelError('');
    try {
      const result = await procurementApi.cancelPurchaseOrder(token, order.id, cancelReason.trim());
      if (result?.id !== order.id || result.status !== 'cancelled') {
        throw new ApiError(200, 'INVALID_RESPONSE', '接口尚未确认采购单取消结果，请刷新核对。');
      }
      setCancelOpen(false);
      message.success('采购单已取消');
      await loadOrder('refresh');
    } catch (caught) {
      if (caught instanceof ApiError && caught.status === 401) return;
      setCancelError(describeProcurementError(caught));
    } finally {
      setCancelling(false);
    }
  };

  if (!employee) return null;

  const lineColumns: TableColumnsType<PurchaseOrderLine> = [
    {
      title: 'SKU / 商品',
      key: 'product',
      width: 200,
      render: (_, line) => (
        <div>
          <b>{line.product?.internal_sku || line.product_id}</b>
          <div className="f11 dim">{line.product?.title || '商品名未返回'}</div>
        </div>
      ),
    },
    {
      title: '采购数量',
      dataIndex: 'quantity',
      align: 'right',
      width: 90,
      render: (value: number) => `${formatQuantity(value)} 件`,
    },
    {
      title: '累计收货',
      dataIndex: 'received_qty',
      align: 'right',
      width: 90,
      render: (value: number) => `${formatQuantity(value)} 件`,
    },
    {
      title: '单价',
      key: 'unitPrice',
      align: 'right',
      width: 110,
      render: (_, line) => formatMoney(line.unit_price),
    },
    {
      title: '金额',
      key: 'amount',
      align: 'right',
      width: 130,
      render: (_, line) => <b>{formatMoney(line.amount)}</b>,
    },
  ];

  const receiptColumns: TableColumnsType<PurchaseReceipt> = [
    {
      title: '收货单号',
      dataIndex: 'receipt_no',
      render: (value: string, receipt) => (
        <b className="mono">{value || receipt.id}</b>
      ),
    },
    {
      title: '状态',
      dataIndex: 'status',
      render: (value?: string) => (
        <span className="tag gray">{value || '未返回'}</span>
      ),
    },
    {
      title: '收货时间',
      dataIndex: 'received_at',
      render: (value?: string) => formatDateTime(value),
    },
    {
      title: '来源',
      dataIndex: 'source',
      render: (value?: string) => (
        <span className="f11 dim">{value || '未返回'}</span>
      ),
    },
  ];

  const orderStatus = order ? getOrderStatus(order.status) : null;
  const supplierConfirmation = order?.supplier_confirmation
    ? getSupplierConfirmationStatus(order.supplier_confirmation)
    : null;
  const executionStatus = execution
    ? getExecutionStatus(execution.status)
    : null;
  const canCancel = order?.allowed_actions?.includes('cancel') ?? (isMockMode && order?.status === 'confirmed');
  const executionUnknown = execution?.status === 'unknown';
  const canRecheck = isMockMode && executionUnknown;
  const orderUnknown = order?.status === 'unknown';
  const orderedQuantity = order?.lines.reduce((total, line) => total + line.quantity, 0);
  const receivedQuantity = order?.lines.reduce((total, line) => total + line.received_qty, 0);

  return (
    <PageContainer
      title="采购单详情"
      description={order && <span className="sf-procurement-order-number">{order.purchase_no}</span>}
      actions={
        <>
          <Link className="btn" to="/ops/purchase-orders"><ArrowLeftOutlined /> 返回列表</Link>
          <Button icon={<ReloadOutlined />} loading={refreshing} onClick={() => void loadOrder('refresh')}>刷新</Button>
          {order && orderId && <Link className="btn btn-primary"
            to={`/ops/purchase-orders/${encodeURIComponent(orderId)}/receipts`}>采购收货</Link>}
        </>
      }
    >
      {status === 'loading' ? (
        <div className="card">
          <div className="card-body">
            <Skeleton active paragraph={{ rows: 9 }} />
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
      ) : status === 'error' || !order ? (
        <div className="card">
          <StateFeedback
            kind="error"
            title="采购单加载失败"
            description={`${error || '采购单不存在'}。请返回列表选择有效采购单。`}
            action={
              <Link className="btn" to="/ops/purchase-orders">
                返回采购单列表
              </Link>
            }
          />
        </div>
      ) : (
        <>
          {orderUnknown || executionUnknown ? (
            <Alert
              type="error"
              showIcon
              className="mb14"
              title="执行结果待核对"
              description="请先核对供应商回执，再决定是否继续处理。"
              action={!canRecheck && <Button size="small" onClick={() => void loadOrder('refresh')}>刷新提交记录</Button>}
            />
          ) : null}

          <div className="sf-procurement-order">
            <section className="card" aria-label="采购概况">
              <div className="card-head row-between wrap">
                <div className="row gap8 wrap"><b>采购概况</b>
                  {orderStatus && <span className={orderStatus.className}>{orderStatus.label}</span>}
                </div>
                {canCancel && <Button size="small" type="text" danger onClick={() => {
                  setCancelReason('');
                  setCancelError('');
                  setCancelOpen(true);
                }}>取消采购单</Button>}
              </div>
              <div className="card-body">
                <dl className="sf-procurement-order-summary">
                  <div><dt>采购金额</dt><dd className="sf-procurement-order-money">{formatMoney(order.total)}</dd></div>
                  <div><dt>供应商</dt><dd>{order.supplier.name}</dd>
                    {supplierConfirmation && <small>{supplierConfirmation.label}</small>}
                  </div>
                  <div><dt>累计收货</dt>
                    <dd>{formatQuantity(receivedQuantity)} / {formatQuantity(orderedQuantity)} 件</dd>
                  </div>
                  <div><dt>创建时间</dt><dd>{formatDateTime(order.created_at)}</dd></div>
                </dl>
                {order.supplier_confirmation?.note && <p className="sf-procurement-order-note">{order.supplier_confirmation.note}</p>}
              </div>
            </section>

            <section className="card" aria-label="采购明细">
              <div className="card-head row-between"><b>采购明细</b><span className="f12 dim">{order.lines.length} 项</span></div>
              {order.lines.length ? <div className="card-body tight">
                <Table<PurchaseOrderLine> rowKey="id" size="middle" columns={lineColumns}
                  dataSource={order.lines} pagination={false} scroll={{ x: 600 }} />
              </div> : <div className="card-body"><p className="sf-procurement-order-note">暂无采购明细</p></div>}
            </section>

            <div className="sf-procurement-order-activity">
              <section className="card" aria-label="收货记录">
                <div className="card-head row-between"><b>收货记录</b><span className="f12 dim">{order.receipts.length} 条</span></div>
                {order.receipts.length ? <div className="card-body tight">
                  <Table<PurchaseReceipt> rowKey="id" size="small" columns={receiptColumns}
                    dataSource={order.receipts} pagination={false} scroll={{ x: 460 }} />
                </div> : <div className="card-body"><p className="sf-procurement-order-note">暂无收货记录</p></div>}
              </section>

              <section className="card" aria-label="采购单提交记录">
                <div className="card-head row-between wrap">
                  <b>采购单提交记录</b>
                  <Link className="link f12" to={`/ops/agent?order_id=${encodeURIComponent(order.id)}`}>
                    <RobotOutlined /> AI 采购助手
                  </Link>
                </div>
                <div className="card-body sf-procurement-execution">
                  {executionError && <Alert type="error" showIcon title={executionError}
                    action={<Button size="small" onClick={refreshExecution}>重试</Button>} />}
                  {execution && executionStatus ? <>
                    <div className="row gap8 wrap"><span className={executionStatus.className}>{executionStatus.label}</span>
                      <span className="f12 dim">更新于 {formatDateTime(execution.updated_at)}</span>
                    </div>
                    {execution.error_message && <Alert type="warning" showIcon
                      title={execution.error_code || '执行异常'} description={execution.error_message} />}
                    {canRecheck && <Button size="small" onClick={() => {
                      setRecheckReason('');
                      setRecheckError('');
                      setRecheckOpen(true);
                    }}>核对提交结果</Button>}
                  </> : !executionError && <p className="sf-procurement-order-note">{executionLoading ? '正在查询提交记录…' : '暂无提交记录'}</p>}
                  {(execution || order.confirmation_id || order.external_ref) &&
                    <details className="sf-procurement-order-refs">
                      <summary>查看单据凭证</summary>
                      <div className="sf-detail-list">
                        {order.confirmation_id && <div><span>确认 ID</span><b className="mono">{order.confirmation_id}</b></div>}
                        {execution && <div><span>执行 ID</span><b className="mono">{execution.id}</b></div>}
                        {execution?.request_id && <div><span>请求 ID</span><b className="mono">{execution.request_id}</b></div>}
                        {(execution?.external_ref || order.external_ref) && <div><span>外部单号</span><b>{execution?.external_ref || order.external_ref}</b></div>}
                        {execution?.source && <div><span>来源</span><b>{sourceLabel(execution.source)}</b></div>}
                        {(execution?.simulated || isMockMode) && <div><span>类型</span><b>模拟执行</b></div>}
                        {execution?.next_check_at && <div><span>下次核对</span><b>{formatDateTime(execution.next_check_at)}</b></div>}
                        {order.supplier_confirmation?.confirmed_at && <div><span>供应商确认时间</span>
                          <b>{formatDateTime(order.supplier_confirmation.confirmed_at)}</b></div>}
                      </div>
                    </details>}
                </div>
              </section>
            </div>
          </div>
        </>
      )}

      <Modal
        open={recheckOpen}
        title="核对执行结果"
        okText="执行核对"
        cancelText="取消"
        confirmLoading={rechecking}
        onOk={() => void submitRecheck()}
        onCancel={() => {
          if (!rechecking) setRecheckOpen(false);
        }}
        destroyOnHidden
      >
        {recheckError ? (
          <Alert
            type="error"
            showIcon
            title={recheckError}
            className="mb12"
          />
        ) : null}
        <Alert
          type="warning"
          showIcon
          title="结果未知，禁止盲目重试"
          description="请按幂等键、请求 ID 或采购单号查询外部系统，确认未成功后，才由服务端进入后续处理。"
        />
        <div className="field mt14">
          <label className="label">
            核对依据<span className="req">*</span>
          </label>
          <Input.TextArea
            rows={3}
            value={recheckReason}
            onChange={(event) => setRecheckReason(event.target.value)}
            maxLength={300}
            showCount
            placeholder="例如：已按请求 ID 在模拟供应商系统查询，确认回执状态"
          />
        </div>
        <div className="note-box">
          核对结果为成功时更新采购单与供应商确认；失败时保留失败原因。任何情况下都不会重复创建采购单。
        </div>
      </Modal>

      <Modal
        open={cancelOpen}
        title="取消采购单"
        okText="确认取消"
        cancelText="返回"
        okButtonProps={{ danger: true }}
        confirmLoading={cancelling}
        onOk={() => void submitCancel()}
        onCancel={() => {
          if (!cancelling) setCancelOpen(false);
        }}
        destroyOnHidden
      >
        {cancelError ? (
          <Alert
            type="error"
            showIcon
            title={cancelError}
            className="mb12"
          />
        ) : null}
        <div className="field">
          <label className="label">
            取消原因<span className="req">*</span>
          </label>
          <Input.TextArea
            rows={3}
            value={cancelReason}
            onChange={(event) => setCancelReason(event.target.value)}
            maxLength={300}
            showCount
            placeholder="说明取消原因；取消只适用于未执行、未收货的采购单"
          />
        </div>
        <div className="note-box">
          已执行或已收货的采购单不能取消，应进入收货或差异处理流程。
        </div>
      </Modal>
    </PageContainer>
  );
}
