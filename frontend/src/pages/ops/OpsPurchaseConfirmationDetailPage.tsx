import {
  ArrowLeftOutlined,
  ArrowRightOutlined,
  ReloadOutlined,
} from '@ant-design/icons';
import {
  Alert,
  App as AntdApp,
  Button,
  Skeleton,
  Timeline,
} from 'antd';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Link, useParams } from 'react-router-dom';
import { ApiError, isMockMode } from '../../api/client';
import {
  inventoryApi,
  procurementApi,
} from '../../api/opsProcurement';
import type {
  ConfirmPlanResult,
  Execution,
  PurchaseOrder,
  PurchasePlanDetail,
  PurchasePlanVersion,
  ReplenishmentAlert,
} from '../../api/opsProcurementTypes';
import { useAuth } from '../../auth/AuthContext';
import { getCurrentStore } from '../../auth/permissions';
import { PlanCalculationSnapshot, QuotedPlanLine } from './PurchasePlanMaterials';
import { OpsPurchaseConfirmationDialog } from './OpsPurchaseConfirmationDialog';
import { PageContainer } from '../../components/PageContainer';
import { StateFeedback } from '../../components/StateFeedback';
import {
  getConfirmationStagePresentation,
  getPurchaseStage,
} from './confirmationUtils';
import {
  formatMoney,
  formatQuantity,
  getCurrentVersion,
  getExecutionStatus,
  isPurchaseOrderExecution,
  getVersionStatus,
} from './procurementUtils';
import {
  formatDate,
  formatDateTime,
  getRiskPresentation,
  getRiskTypeLabel,
} from './workbenchUtils';

type LoadStatus = 'loading' | 'ready' | 'error' | 'denied';

export function OpsPurchaseConfirmationDetailPage() {
  const { planId } = useParams<{ planId: string }>();
  const { employee } = useAuth();
  const { message } = AntdApp.useApp();
  const token = employee?.token;
  const [status, setStatus] = useState<LoadStatus>('loading');
  const [plan, setPlan] = useState<PurchasePlanDetail | null>(null);
  const [sourceAlert, setSourceAlert] = useState<ReplenishmentAlert | null>(
    null,
  );
  const [relatedOrder, setRelatedOrder] = useState<PurchaseOrder | null>(null);
  const [execution, setExecution] = useState<Execution | null>(null);
  const [executionError, setExecutionError] = useState('');
  const [executionLoading, setExecutionLoading] = useState(false);
  const [ordersWarning, setOrdersWarning] = useState('');
  const [error, setErrorMessage] = useState('');
  const [pageError, setPageError] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const requestRef = useRef(0);
  const executionRequestRef = useRef(0);
  const [lastConfirmation, setLastConfirmation] =
    useState<ConfirmPlanResult | null>(null);

  const [confirmSnapshot, setConfirmSnapshot] = useState<PurchasePlanVersion>();
  const store = employee && getCurrentStore(employee.profile);

  const currentVersion = plan
    ? getCurrentVersion(plan, plan.versions)
    : undefined;
  const quoteInvalid =
    currentVersion?.lines.some(
      (line) => Boolean(line.quote_status) && line.quote_status !== 'active',
    ) ?? false;
  const canReview =
    Boolean(
      plan?.status === 'pending_confirmation' &&
        currentVersion &&
        currentVersion.status === 'pending_confirmation' &&
        !quoteInvalid,
    ) && !relatedOrder;
  const supportsConfirmation = isMockMode || Boolean(plan?.allowed_actions?.includes('confirm'));
  const canConfirm = canReview && supportsConfirmation;
  const stage = plan
    ? getPurchaseStage(plan, relatedOrder ?? undefined)
    : 'waiting_execution';
  const stagePresentation = getConfirmationStagePresentation(stage);
  const stageLabel = stage === 'waiting_execution'
    ? (relatedOrder || lastConfirmation ? '采购单已生成' : '已确认')
    : stagePresentation.label;
  const executionStatus = execution
    ? getExecutionStatus(execution.status)
    : null;

  const loadExecution = useCallback(
    async (executionId: string, targetOrderId: string) => {
      if (!token) return;
      const requestId = executionRequestRef.current + 1;
      executionRequestRef.current = requestId;
      setExecutionLoading(true);
      setExecutionError('');
      try {
        const result = await procurementApi.getExecution(token, executionId);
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
            : '执行记录加载失败，请刷新后重试',
        );
      } finally {
        if (executionRequestRef.current === requestId) {
          setExecutionLoading(false);
        }
      }
    },
    [token],
  );

  const load = useCallback(
    async (mode: 'initial' | 'refresh' = 'initial') => {
      if (!token || !planId) return;
      const requestId = requestRef.current + 1;
      requestRef.current = requestId;
      if (mode === 'initial') setStatus('loading');
      else setRefreshing(true);
      setPageError('');
      setOrdersWarning('');
      try {
        const detail = await procurementApi.getPlanDetail(token, planId);
        if (requestRef.current !== requestId) return;
        if (detail?.id !== planId || !Array.isArray(detail.versions)) {
          throw new ApiError(200, 'INVALID_RESPONSE', '接口未返回当前采购方案的明细。');
        }
        setPlan(detail);
        setStatus('ready');
        const version = getCurrentVersion(detail, detail.versions);
        const [ordersResult, alertsResult] = await Promise.allSettled([
          procurementApi.listPurchaseOrders(token),
          inventoryApi.listAlerts(token),
        ]);
        if (requestRef.current !== requestId) return;
        let order: PurchaseOrder | undefined;
        if (ordersResult.status === 'fulfilled') {
          order =
            (version &&
              ordersResult.value.items.find(
                (item) => item.plan_version_id === version.id,
              )) ??
            undefined;
          setRelatedOrder(order ?? null);
        } else {
          setRelatedOrder(null);
          const caught = ordersResult.reason;
          setOrdersWarning(
            caught instanceof ApiError
              ? `采购单执行状态未加载：${caught.message}`
              : '请刷新后重新查询采购单。',
          );
        }
        if (alertsResult.status === 'fulfilled') {
          setSourceAlert(
            detail.source_alert_id
              ? alertsResult.value.items.find(
                  (item) => item.id === detail.source_alert_id,
                ) ?? null
              : null,
          );
        } else {
          setSourceAlert(null);
        }
        if (order?.execution_id) {
          void loadExecution(order.execution_id, order.id);
        } else {
          setExecution(null);
          setExecutionError('');
        }
        return true;
      } catch (caught) {
        if (requestRef.current !== requestId) return;
        if (caught instanceof ApiError && caught.status === 401) return;
        setPlan(null);
        setRelatedOrder(null);
        if (caught instanceof ApiError && caught.status === 403) {
          setStatus('denied');
          setErrorMessage(caught.message);
        } else {
          setStatus('error');
          setErrorMessage(
            caught instanceof ApiError
              ? caught.message
              : '采购确认详情加载失败，请稍后重试',
          );
        }
      } finally {
        if (requestRef.current === requestId) setRefreshing(false);
      }
    },
    [loadExecution, planId, token],
  );

  useEffect(() => {
    setLastConfirmation(null);
    setConfirmSnapshot(undefined);
    void load('initial');
    return () => {
      requestRef.current += 1;
      executionRequestRef.current += 1;
    };
  }, [load, planId]);

  const openConfirm = () => {
    if (canReview && currentVersion) setConfirmSnapshot(currentVersion);
  };

  const confirmed = async (result: ConfirmPlanResult) => {
    message.success('采购单已生成');
    setLastConfirmation(result);
    await load('refresh');
  };

  const suppliers = currentVersion
    ? Array.from(
        new Set(
          currentVersion.lines
            .map((line) => line.supplier?.name)
            .filter((name): name is string => Boolean(name)),
        ),
      )
    : [];
  const risk = sourceAlert
    ? getRiskPresentation(sourceAlert.risk_level)
    : null;
  const historyItems = useMemo(() => {
    if (!plan) return [];
    const items = [...plan.versions]
      .sort((a, b) => a.version_no - b.version_no)
      .map((version) => ({
        color:
          version.status === 'pending_confirmation'
            ? 'orange'
            : version.status === 'superseded'
              ? 'gray'
              : 'blue',
        content: (
          <div>
            <b>方案版本 v{version.version_no}</b>
            <div className="f11 dim">
              {formatDateTime(version.created_at)} ·{' '}
              {getVersionStatus(version.status).label} ·{' '}
              {formatMoney(version.total)}
            </div>
            {version.reason ? (
              <div className="f11 dim">{version.reason}</div>
            ) : null}
          </div>
        ),
      }));
    if (relatedOrder) {
      items.push({
        color: 'green',
        content: (
          <div>
            <b>运营确认已记录，采购单已创建</b>
            <div className="f11 dim">
              {relatedOrder.purchase_no} ·{' '}
              {formatDateTime(relatedOrder.created_at)}
            </div>
          </div>
        ),
      });
    }
    if (execution) {
      items.push({
        color:
          execution.status === 'succeeded'
            ? 'green'
            : execution.status === 'failed' ||
                execution.status === 'unknown'
              ? 'red'
              : 'blue',
        content: (
          <div>
            <b>采购单提交 · {executionStatus?.label ?? execution.status}</b>
            <div className="f11 dim">
              {formatDateTime(execution.updated_at)}{execution.simulated ? ' · 模拟执行' : ''}
            </div>
          </div>
        ),
      });
    }
    if (canReview) {
      items.push({
        color: 'orange',
        content: (
          <div>
            <b>等待运营确认</b>
            <div className="f11 dim">当前版本 v{currentVersion?.version_no ?? '—'}</div>
          </div>
        ),
      });
    }
    return items;
  }, [
    canReview,
    currentVersion?.version_no,
    execution,
    executionStatus?.label,
    plan,
    relatedOrder,
  ]);

  if (!employee) return null;

  return (
    <PageContainer
      title={plan?.title ?? '采购确认详情'}
      description={currentVersion ? '当前版本 v' + currentVersion.version_no : undefined}
      actions={
        <>
          <Link className="btn" to="/ops/purchase?status=pending_confirmation">
            <ArrowLeftOutlined />
            返回采购管理
          </Link>
          <Button
            icon={<ReloadOutlined />}
            loading={refreshing}
            onClick={() => void load('refresh')}
          >
            刷新
          </Button>
          <Link className="btn" to={`/ops/purchase/${encodeURIComponent(planId ?? '')}`}>
            完整方案页
            <ArrowRightOutlined />
          </Link>
        </>
      }
    >
      {planId && token && store && <OpsPurchaseConfirmationDialog
        key={`${employee.profile.id}:${store.id}:${planId}`}
        scope={`${employee.profile.id}.${store.id}.${planId}`} token={token}
        version={confirmSnapshot} currentVersion={currentVersion} canConfirm={canConfirm}
        supportsConfirmation={supportsConfirmation} blocker={plan?.confirmation_blocker}
        sourceAlert={sourceAlert} onClose={() => setConfirmSnapshot(undefined)} onConfirmed={confirmed}
        refresh={async () => Boolean(await load('refresh'))} />}
      {status === 'loading' ? (
        <div className="card">
          <div className="card-body">
            <Skeleton active paragraph={{ rows: 10 }} />
          </div>
        </div>
      ) : status === 'denied' ? (
        <div className="card">
          <StateFeedback
            kind="denied"
            title="无采购确认权限"
            description={`${error}采购确认只对授权店铺的运营开放。`}
            action={
              <Link className="btn" to="/ops/stores">
                返回选择店铺
              </Link>
            }
          />
        </div>
      ) : status === 'error' || !plan ? (
        <div className="card">
          <StateFeedback
            kind="error"
            title="采购确认详情加载失败"
            description={`${error || '方案不存在'}。页面不展示缓存确认状态。`}
            action={
              <Link className="btn" to="/ops/purchase?status=pending_confirmation">
                返回采购管理
              </Link>
            }
          />
        </div>
      ) : (
        <>
          {pageError ? (
            <Alert
              type="error"
              showIcon
              className="mb14"
              title={pageError}
              action={
                <Button size="small" onClick={() => void load('refresh')}>
                  刷新
                </Button>
              }
            />
          ) : null}

          {stage === 'recheck' && <Alert type="warning" showIcon className="mb14"
            title="采购单提交结果未知，请先核对"
            action={relatedOrder && <Link className="btn btn-sm" to={'/ops/purchase-orders/' + relatedOrder.id}>查看采购单</Link>} />}
          {stage === 'failed' && <Alert type="error" showIcon className="mb14" title="采购单提交失败" />}
          {quoteInvalid ? (
            <Alert
              type="warning"
              showIcon
              className="mb14"
              title="当前版本存在失效报价，不能确认"
              description="页面不会使用过期报价计算金额。请维护有效报价，或从完整方案页生成新版本后重新提交确认。"
            />
          ) : null}

          {ordersWarning ? (
            <Alert
              type="warning"
              showIcon
              className="mb14"
              title="采购单执行状态未完整加载"
              description={ordersWarning}
            />
          ) : null}

          <div className="sf-purchase-review">
            <div className="sf-purchase-review-overview">
              <section className="card sf-purchase-review-lines" aria-label="采购明细">
                <div className="card-head row-between wrap">
                  <b>采购明细</b>
                  {currentVersion && <span className="f12 dim">v{currentVersion.version_no} · {currentVersion.lines.length} 项</span>}
                </div>
                <div className="card-body">
                  {currentVersion?.lines.length ? <div className="sf-plan-lines">
                    {currentVersion.lines.map((line) => <QuotedPlanLine key={line.id ?? line.product_id + '_' + line.supplier_quote_id} line={line} />)}
                  </div> : <StateFeedback kind="empty" compact title="本版本暂无采购明细" />}
                </div>
              </section>
              <section className="card sf-purchase-review-status" aria-label="采购确认状态">
                <div className="card-head row-between wrap">
                  <b>采购确认</b>
                  <span className={stagePresentation.className}>
                    {stageLabel}
                  </span>
                </div>
                <div className="card-body">
                  <div className="sf-plan-total">
                    <span>方案金额</span><b>{formatMoney(currentVersion?.total)}</b>
                  </div>
                  <dl className="sf-purchase-review-facts">
                    {!!suppliers.length && <div><dt>供应商</dt><dd>{suppliers.join('、')}</dd></div>}
                    {plan.updated_at && <div><dt>最后更新</dt><dd>{formatDateTime(plan.updated_at)}</dd></div>}
                    {(relatedOrder || lastConfirmation) && <div><dt>采购单</dt><dd>
                      <Link className="link" to={'/ops/purchase-orders/' + (relatedOrder?.id ?? lastConfirmation?.purchase_order_id)}>
                        {relatedOrder?.purchase_no ?? lastConfirmation?.purchase_no ?? '查看采购单'}
                      </Link>
                    </dd></div>}
                    {(executionStatus || executionLoading) && <div><dt>提交状态</dt><dd>
                      {executionLoading ? '查询中' : executionStatus?.label}
                    </dd></div>}
                  </dl>
                  {canReview && <Button type="primary" block onClick={openConfirm}>
                    核对方案
                  </Button>}
                  {executionError && <Alert type="warning" showIcon title="提交记录加载失败"
                    action={relatedOrder?.execution_id && <Button size="small"
                      onClick={() => void loadExecution(relatedOrder.execution_id as string, relatedOrder.id)}>重试</Button>} />}
                </div>
              </section>
            </div>

            <section className="card" aria-label="计算依据">
              <div className="card-head"><b>计算依据</b></div>
              <div className="card-body">
                {sourceAlert && risk && <dl className="sf-purchase-risk-strip">
                  <div><dt>当前补货风险</dt><dd>{risk.label} · {getRiskTypeLabel(sourceAlert.risk_type)}</dd></div>
                  {typeof sourceAlert.suggested_qty === 'number' && <div><dt>最新建议补货</dt><dd>{formatQuantity(sourceAlert.suggested_qty)} 件</dd></div>}
                  {sourceAlert.latest_order_date && <div><dt>最迟下单</dt><dd>{formatDate(sourceAlert.latest_order_date)}</dd></div>}
                  {sourceAlert.data_as_of && <div><dt>预警数据截至</dt><dd>{formatDateTime(sourceAlert.data_as_of)}</dd></div>}
                </dl>}
                <PlanCalculationSnapshot snapshot={currentVersion?.parameter_snapshot} />
              </div>
            </section>

            <section className="card" aria-label="方案版本与采购记录">
              <div className="card-head"><b>版本与采购记录</b></div>
              <div className="card-body">
                {historyItems.length ? <Timeline items={historyItems} /> : <StateFeedback kind="empty" compact title="暂无记录" />}
              </div>
            </section>
          </div>
        </>
      )}

    </PageContainer>
  );
}
