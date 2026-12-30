import {
  ArrowLeftOutlined,
  ArrowRightOutlined,
  EditOutlined,
  ReloadOutlined,
  RobotOutlined,
  SafetyCertificateOutlined,
} from '@ant-design/icons';
import {
  Alert,
  App as AntdApp,
  Button,
  Input,
  InputNumber,
  Modal,
  Skeleton,
  Select,
} from 'antd';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { ApiError, isMockMode } from '../../api/client';
import {
  inventoryApi,
  procurementApi,
} from '../../api/opsProcurement';
import type {
  ConfirmPlanResult,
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
  formatDate,
  formatDateTime,
  getRiskPresentation,
  getRiskTypeLabel,
} from './workbenchUtils';
import {
  describeProcurementError,
  formatMoney,
  formatQuantity,
  getCurrentVersion,
  getPlanStatus,
  getVersionStatus,
} from './procurementUtils';

type LoadStatus = 'loading' | 'ready' | 'error' | 'denied';

interface AdjustLineState {
  lineId: string;
  productTitle: string;
  sku: string;
  supplierName: string;
  quoteNo?: string;
  quantity: number;
  moq: number;
  cartonQty: number;
  unitPrice: string;
  currency: string;
}

export function OpsPurchaseDetailPage() {
  const { planId } = useParams<{ planId: string }>();
  const { employee } = useAuth();
  const { message } = AntdApp.useApp();
  const navigate = useNavigate();
  const token = employee?.token;
  const [status, setStatus] = useState<LoadStatus>('loading');
  const [plan, setPlan] = useState<PurchasePlanDetail | null>(null);
  const [error, setErrorMessage] = useState('');
  const [pageError, setPageError] = useState('');
  const [selectedVersionId, setSelectedVersionId] = useState<string>('');
  const [sourceAlert, setSourceAlert] = useState<ReplenishmentAlert | null>(
    null,
  );
  const [relatedOrder, setRelatedOrder] = useState<PurchaseOrder | null>(null);
  const requestRef = useRef(0);
  const lastCurrentVersion = useRef('');

  const [adjustOpen, setAdjustOpen] = useState(false);
  const [adjustLines, setAdjustLines] = useState<AdjustLineState[]>([]);
  const [adjustReason, setAdjustReason] = useState('');
  const [adjustError, setAdjustError] = useState('');
  const [adjusting, setAdjusting] = useState(false);

  const [submitOpen, setSubmitOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState('');

  const [confirmSnapshot, setConfirmSnapshot] = useState<PurchasePlanVersion>();
  const store = employee && getCurrentStore(employee.profile);

  const currentVersion = plan ? getCurrentVersion(plan, plan.versions) : null;
  const selectedVersion = useMemo(() => {
    if (!plan) return null;
    return (
      plan.versions.find((version) => version.id === selectedVersionId) ??
      currentVersion ??
      plan.versions[0] ??
      null
    );
  }, [currentVersion, plan, selectedVersionId]);

  const loadContext = useCallback(
    async (detail: PurchasePlanDetail) => {
      if (!token) return;
      const version = getCurrentVersion(detail, detail.versions);
      const [alertsResult, ordersResult] = await Promise.allSettled([
        inventoryApi.listAlerts(token),
        procurementApi.listPurchaseOrders(token),
      ]);
      if (alertsResult.status === 'fulfilled') {
        setSourceAlert(
          detail.source_alert_id
            ? alertsResult.value.items.find(
                (alert) => alert.id === detail.source_alert_id,
              ) ?? null
            : null,
        );
      } else {
        setSourceAlert(null);
      }
      if (ordersResult.status === 'fulfilled' && version) {
        setRelatedOrder(
          ordersResult.value.items.find(
            (order) => order.plan_version_id === version.id,
          ) ?? null,
        );
      } else {
        setRelatedOrder(null);
      }
    },
    [token],
  );

  const loadPlan = useCallback(
    async (
      mode: 'initial' | 'refresh' = 'initial',
      preferredVersionId?: string,
    ) => {
      if (!token || !planId) return;
      const requestId = requestRef.current + 1;
      requestRef.current = requestId;
      if (mode === 'initial') setStatus('loading');
      setPageError('');
      try {
        const detail = await procurementApi.getPlanDetail(token, planId);
        if (requestRef.current !== requestId) return;
        if (detail?.id !== planId || !Array.isArray(detail.versions)) {
          throw new ApiError(200, 'INVALID_RESPONSE', '接口未返回当前采购方案的明细。');
        }
        setPlan(detail);
        const currentId =
          detail.current_version?.id ??
          detail.versions.find(
            (version) => version.version_no === detail.current_version_no,
          )?.id ??
          detail.versions[0]?.id ??
          '';
        const previousCurrent = lastCurrentVersion.current;
        lastCurrentVersion.current = currentId;
        setSelectedVersionId((previous) => {
          if (
            preferredVersionId &&
            detail.versions.some(
              (version) => version.id === preferredVersionId,
            )
          ) {
            return preferredVersionId;
          }
          if (
            previous && previous !== previousCurrent &&
            detail.versions.some((version) => version.id === previous)
          ) {
            return previous;
          }
          return currentId;
        });
        setStatus('ready');
        void loadContext(detail);
        return true;
      } catch (caught) {
        if (requestRef.current !== requestId) return;
        if (caught instanceof ApiError && caught.status === 401) return;
        setPlan(null);
        if (caught instanceof ApiError && caught.status === 403) {
          setStatus('denied');
          setErrorMessage(caught.message);
        } else {
          setStatus('error');
          setErrorMessage(
            caught instanceof ApiError
              ? caught.message
              : '采购方案加载失败，请稍后重试',
          );
        }
      }
    },
    [loadContext, planId, token],
  );

  useEffect(() => {
    setConfirmSnapshot(undefined);
    void loadPlan('initial');
    return () => {
      requestRef.current += 1;
    };
  }, [loadPlan]);

  const openAdjust = () => {
    if (!currentVersion) return;
    setAdjustLines(
      currentVersion.lines.map((line) => ({
        lineId: line.id ?? `${line.product_id}_${line.supplier_quote_id}`,
        productTitle: line.product?.title ?? line.product_id,
        sku: line.product?.internal_sku ?? line.product_id,
        supplierName: line.supplier?.name ?? line.supplier_id,
        quoteNo: line.quote_no,
        quantity: line.quantity,
        moq: line.moq,
        cartonQty: line.carton_qty,
        unitPrice: line.unit_price.amount,
        currency: line.currency ?? line.unit_price.currency,
      })),
    );
    setAdjustReason('');
    setAdjustError('');
    setAdjustOpen(true);
  };

  const submitAdjust = async () => {
    if (!token || !plan || !currentVersion || adjusting) return;
    if (!adjustReason.trim()) {
      setAdjustError('请填写调整原因');
      return;
    }
    if (
      adjustLines.some(
        (line) => !Number.isInteger(line.quantity) || line.quantity <= 0,
      )
    ) {
      setAdjustError('采购数量必须为正整数');
      return;
    }
    setAdjusting(true);
    setAdjustError('');
    try {
      const sourceLines = new Map(
        currentVersion.lines.map((line) => [
          line.id ?? `${line.product_id}_${line.supplier_quote_id}`,
          line,
        ]),
      );
      const lines = adjustLines.map((line) => {
        const source = sourceLines.get(line.lineId);
        return {
          product_id: source?.product_id ?? '',
          supplier_id: source?.supplier_id ?? '',
          supplier_quote_id: source?.supplier_quote_id ?? '',
          quantity: line.quantity,
        };
      });
      if (currentVersion.status === 'draft') {
        await procurementApi.updatePlanVersion(token, currentVersion.id, {
          lines,
          parameter_snapshot: currentVersion.parameter_snapshot,
          expected_version_no: currentVersion.version_no,
          reason: adjustReason.trim(),
        });
        message.success('方案草稿已更新');
        setAdjustOpen(false);
        await loadPlan('refresh');
        return;
      }
      const version = await procurementApi.createPlanVersion(token, plan.id, {
        lines,
        parameter_snapshot: currentVersion.parameter_snapshot,
        reason: adjustReason.trim(),
      });
      message.success(`已生成新方案版本 v${version.version_no}`);
      setAdjustOpen(false);
      await loadPlan('refresh', version.id);
    } catch (caught) {
      if (caught instanceof ApiError && caught.status === 401) return;
      setAdjustError(describeProcurementError(caught));
    } finally {
      setAdjusting(false);
    }
  };

  const submitForConfirmation = async () => {
    if (!token || !currentVersion || submitting) return;
    setSubmitting(true);
    setSubmitError('');
    try {
      await procurementApi.submitPlanVersion(token, currentVersion.id, {
        expected_version_no: currentVersion.version_no,
      });
      message.success('方案已提交，等待运营确认');
      setSubmitOpen(false);
      await loadPlan('refresh');
    } catch (caught) {
      if (caught instanceof ApiError && caught.status === 401) return;
      setSubmitError(describeProcurementError(caught));
      if (
        caught instanceof ApiError &&
        caught.code === 'VERSION_CONFLICT'
      ) {
        await loadPlan('refresh');
      }
    } finally {
      setSubmitting(false);
    }
  };

  const openConfirm = () => {
    if (canConfirm && currentVersion) setConfirmSnapshot(currentVersion);
  };

  const confirmed = async (result: ConfirmPlanResult) => {
    message.success('采购单已生成');
    navigate(`/ops/purchase-orders/${encodeURIComponent(result.purchase_order_id)}?execution_id=${encodeURIComponent(result.execution_id)}`);
  };

  if (!employee) return null;

  const quoteInvalid =
    currentVersion?.lines.some(
      (line) =>
        Boolean(line.quote_status) && line.quote_status !== 'active',
    ) ?? false;
  const actions = plan?.allowed_actions;
  const canAdjustDraft = currentVersion?.status === 'draft' && (actions?.includes('edit') ?? isMockMode);
  const canCreateVersion = currentVersion &&
    ['pending_confirmation', 'confirmed', 'failed'].includes(currentVersion.status) &&
    (actions?.includes('create_version') ?? isMockMode);
  const canAdjust = Boolean(canAdjustDraft || canCreateVersion);
  const quoteRequired = currentVersion?.parameter_snapshot?.quote_required === true;
  const canSubmit = currentVersion?.status === 'draft' && currentVersion.lines.length > 0 &&
    !quoteInvalid && !quoteRequired && (actions?.includes('submit') ?? isMockMode);
  const supportsConfirmation = isMockMode || Boolean(actions?.includes('confirm'));
  const canConfirm = currentVersion?.status === 'pending_confirmation' && !quoteInvalid && supportsConfirmation;
  const purchaseQuantity = currentVersion?.lines.reduce((total, line) => total + line.quantity, 0) ?? 0;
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

  return (
    <PageContainer
      title={plan?.title ?? '补货方案详情'}
      actions={
        <>
          <Link className="btn" to="/ops/purchase">
            <ArrowLeftOutlined />
            返回方案列表
          </Link>
          <Button
            icon={<ReloadOutlined />}
            onClick={() => void loadPlan('refresh')}
          >
            刷新
          </Button>
          {canAdjust && !quoteRequired ? (
            <Button icon={<EditOutlined />} onClick={openAdjust}>
              {canAdjustDraft ? '调整草稿' : '调整并生成新版本'}
            </Button>
          ) : null}
          {canConfirm ? (
            <Button type="primary" onClick={openConfirm}>
              核对方案
            </Button>
          ) : null}
          {relatedOrder ? (
            <Link
              className="btn"
              to={`/ops/purchase-orders/${relatedOrder.id}`}
            >
              查看采购单 <ArrowRightOutlined />
            </Link>
          ) : null}
        </>
      }
    >
      {quoteRequired && <Alert className="mb14" type="warning" showIcon title="草稿待补供应商报价"
        description="补齐有效报价后，方案可按起订量和装箱规格计算采购数量与金额。" />}
      {planId && token && store && <OpsPurchaseConfirmationDialog
        key={`${employee.profile.id}:${store.id}:${planId}`}
        scope={`${employee.profile.id}.${store.id}.${planId}`} token={token}
        version={confirmSnapshot} currentVersion={currentVersion} canConfirm={canConfirm}
        supportsConfirmation={supportsConfirmation}
        sourceAlert={sourceAlert} onClose={() => setConfirmSnapshot(undefined)} onConfirmed={confirmed}
        refresh={async () => Boolean(await loadPlan('refresh'))} />}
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
            title="无采购方案权限"
            description={`${error}采购方案只对授权店铺的运营开放。`}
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
            title="采购方案加载失败"
            description={`${error || '方案不存在'}。请返回列表选择有效方案。`}
            action={
              <Link className="btn" to="/ops/purchase">
                返回方案列表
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
              title={pageError}
              className="mb14"
              action={
                <Button size="small" onClick={() => void loadPlan('refresh')}>
                  刷新
                </Button>
              }
            />
          ) : null}

          {quoteInvalid ? (
            <Alert
              type="warning"
              showIcon
              className="mb14"
              title="当前版本存在失效报价，不能提交或确认"
              description="请维护有效供应商报价，或基于当前方案生成新版本并重新提交确认。页面不会使用过期报价计算金额。"
            />
          ) : null}

          <div className="sf-plan-detail">
            <section className="card">
              <div className="card-head row-between wrap">
                <div className="row wrap gap8">
                  <b>方案概览</b>
                  {plan.status && <span className={getPlanStatus(plan.status).className}>{getPlanStatus(plan.status).label}</span>}
                </div>
                <div className="row wrap gap8">
                  {currentVersion && <span className="f12 dim">当前版本 v{currentVersion.version_no}</span>}
                  {currentVersion?.status === 'draft' && <Button type="primary" disabled={!canSubmit}
                    onClick={() => { setSubmitError(''); setSubmitOpen(true); }}>提交待确认</Button>}
                </div>
              </div>
              {currentVersion?.status === 'draft' && plan.submit_blocker && <Alert type="warning" showIcon title={plan.submit_blocker} />}
              <dl className="sf-plan-facts">
                <div className="sf-plan-amount"><dt>采购金额</dt><dd>{quoteRequired ? '待报价' : formatMoney(currentVersion?.total)}</dd></div>
                <div><dt>采购数量</dt><dd>{purchaseQuantity ? formatQuantity(purchaseQuantity) + ' 件' : '—'}</dd></div>
                <div><dt>供应商</dt><dd>{suppliers.join('、') || '—'}</dd></div>
                <div><dt>最后更新</dt><dd>{formatDateTime(plan.updated_at)}</dd></div>
              </dl>
              {plan.source_alert_id && <div className="sf-plan-alert-link">
                <div className="row wrap gap8">
                  <SafetyCertificateOutlined />
                  <span>{risk && sourceAlert ? risk.label + ' · ' + getRiskTypeLabel(sourceAlert.risk_type) : '补货预警'}</span>
                  {sourceAlert?.latest_order_date && <span className="dim">最迟下单 {formatDate(sourceAlert.latest_order_date)}</span>}
                </div>
              </div>}
            </section>

            <section className="card">
              <div className="card-head row-between wrap">
                <div className="row wrap gap8">
                  <b>采购明细</b>
                  {selectedVersion && <span className={getVersionStatus(selectedVersion.status).className}>
                    {getVersionStatus(selectedVersion.status).label}
                  </span>}
                </div>
                {!!plan.versions.length && <Select aria-label="查看方案版本" className="sf-plan-version-select"
                  value={selectedVersion?.id} onChange={setSelectedVersionId}
                  options={plan.versions.map((version) => ({
                    value: version.id,
                    label: '版本 v' + version.version_no + (version.id === currentVersion?.id ? ' · 当前' : ''),
                  }))} />}
              </div>
              <div className="card-body">
                {selectedVersion && <div className="sf-plan-version-meta">
                  <span>创建于 {formatDateTime(selectedVersion.created_at)}</span>
                  {selectedVersion.reason && <span>{selectedVersion.reason}</span>}
                </div>}
                {selectedVersion?.lines.length ? <div className="sf-plan-lines">
                  {selectedVersion.lines.map((line) => <QuotedPlanLine key={line.id ?? line.product_id + '_' + line.supplier_quote_id} line={line} />)}
                </div> : <StateFeedback kind="empty" compact
                  title={selectedVersion?.parameter_snapshot.quote_required === true ? '该版本待补供应商报价' : '该版本暂无明细'} />}
              </div>
            </section>

            <section className="card">
              <div className="card-head row-between wrap">
                <b>计算依据</b>
                <Link className="btn btn-outline-brand" to={'/ops/agent?plan_id=' + encodeURIComponent(plan.id)}>
                  <RobotOutlined /> AI 采购助手
                </Link>
              </div>
              <div className="card-body"><PlanCalculationSnapshot snapshot={selectedVersion?.parameter_snapshot} /></div>
            </section>
          </div>
        </>
      )}

      <Modal
        open={adjustOpen}
        title={canAdjustDraft ? '调整方案草稿' : '调整方案并生成新版本'}
        width={680}
        okText={canAdjustDraft ? '保存草稿' : '生成新版本'}
        cancelText="取消"
        confirmLoading={adjusting}
        onOk={() => void submitAdjust()}
        onCancel={() => {
          if (!adjusting) setAdjustOpen(false);
        }}
        destroyOnHidden
      >
        {adjustError ? (
          <Alert
            type="error"
            showIcon
            title={adjustError}
            className="mb12"
          />
        ) : null}
        <div className="alert info">
          <div>
            <b>服务端会按报价的 MOQ 和装箱数量重新取整并计算金额</b>
            <div className="sf-page-note-desc">
              {canAdjustDraft
                ? '保存时携带 expected_version_no；若草稿已被他人更新，服务端返回版本冲突，页面不会覆盖。草稿保存后仍需手动提交待确认。'
                : '这里只填写期望数量，不直接修改最终采购数量或金额。生成的新版本状态为草稿，旧版本标记为已替代。'}
            </div>
          </div>
        </div>
        <div className="sf-adjust-lines">
          {adjustLines.map((line, index) => (
            <div className="sf-adjust-row" key={line.lineId}>
              <div>
                <b>{line.sku}</b>
                <div className="f11 dim">{line.productTitle}</div>
                <div className="f11 dim">
                  {line.supplierName} · {line.quoteNo || '报价单未返回'} · MOQ{' '}
                  {line.moq} / 箱 {line.cartonQty}
                </div>
              </div>
              <InputNumber
                min={1}
                precision={0}
                value={line.quantity}
                onChange={(value) => {
                  setAdjustLines((current) =>
                    current.map((item, itemIndex) =>
                      itemIndex === index
                        ? { ...item, quantity: Number(value ?? 0) }
                        : item,
                    ),
                  );
                }}
              />
            </div>
          ))}
        </div>
        <div className="field mt14">
          <label className="label">
            调整原因<span className="req">*</span>
          </label>
          <Input.TextArea
            rows={3}
            value={adjustReason}
            onChange={(event) => setAdjustReason(event.target.value)}
            maxLength={300}
            showCount
            placeholder="说明调整依据；新版本会保留旧版本和审计记录"
          />
        </div>
      </Modal>

      <Modal
        open={submitOpen}
        title="提交补货方案待确认"
        okText="提交待确认"
        cancelText="取消"
        confirmLoading={submitting}
        onOk={() => void submitForConfirmation()}
        onCancel={() => {
          if (!submitting) setSubmitOpen(false);
        }}
        destroyOnHidden
      >
        {submitError ? (
          <Alert
            type="error"
            showIcon
            title={submitError}
            className="mb12"
          />
        ) : null}
        {currentVersion ? (
          <>
            <div className="sf-confirm-card">
              <div className="kv">
                <span>方案版本</span>
                <b>
                  v{currentVersion.version_no} ·{' '}
                  {currentVersion.id}
                </b>
              </div>
              <div className="kv">
                <span>金额</span>
                <b>{formatMoney(currentVersion.total)}</b>
              </div>
              <div className="kv">
                <span>供应商</span>
                <b>{suppliers.join('、') || '未返回'}</b>
              </div>
            </div>
            <Alert
              type="warning"
              showIcon
              className="mt12"
              title="提交后进入待确认状态"
              description="提交本身不执行采购。确认前可以继续基于当前版本重新提交；关键参数变化会生成新版本。"
            />
          </>
        ) : null}
      </Modal>

    </PageContainer>
  );
}
