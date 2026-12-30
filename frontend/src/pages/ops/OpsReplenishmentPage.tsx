import type { ReactNode } from 'react';
import {
  AlertOutlined,
  DatabaseOutlined,
  ReloadOutlined,
  SearchOutlined,
} from '@ant-design/icons';
import {
  Alert,
  App as AntdApp,
  Button,
  Drawer,
  Form,
  Input,
  Modal,
  Popconfirm,
  Select,
  Skeleton,
  Table,
  type TableColumnsType,
} from 'antd';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { ApiError, isMockMode } from '../../api/client';
import { inventoryApi } from '../../api/opsProcurement';
import type {
  AlertActionRequest,
  ReplenishmentAlert,
  ReplenishmentCalculation,
} from '../../api/opsProcurementTypes';
import { useAuth } from '../../auth/AuthContext';
import { getCurrentStore } from '../../auth/permissions';
import { PageContainer } from '../../components/PageContainer';
import { StateFeedback } from '../../components/StateFeedback';
import {
  compareReplenishmentPriority,
  isActiveReplenishmentAlert,
} from './inventoryUtils';
import {
  formatDate,
  formatDateTime,
  getAlertStatusLabel,
  getRiskPresentation,
  getRiskTypeLabel,
} from './workbenchUtils';
import {
  calculationRows,
  formatQuantity,
} from './procurementUtils';

type LoadStatus = 'loading' | 'ready' | 'error' | 'denied';

interface ActionFormValues {
  reason?: string;
  deferUntil?: string;
}

function alertRiskLabel(alert: ReplenishmentAlert): string {
  if (alert.risk_type === 'data_quality' && alert.status === 'resolved') return '数据已恢复';
  return getRiskTypeLabel(alert.risk_type);
}

function getSourceLabel(source?: string): string {
  if (!source) return '服务端数据';
  if (source === 'demo') return '模拟数据';
  if (source === 'imported') return '导入数据';
  if (source === 'platform') return '平台数据';
  return source;
}

export function OpsReplenishmentPage({ navigation }: { navigation: ReactNode }) {
  const { employee } = useAuth();
  const { message } = AntdApp.useApp();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const token = employee?.token;
  const currentStore = employee
    ? getCurrentStore(employee.profile)
    : undefined;
  const [status, setStatus] = useState<LoadStatus>('loading');
  const [alerts, setAlerts] = useState<ReplenishmentAlert[]>([]);
  const [error, setErrorMessage] = useState('');
  const [keyword, setKeyword] = useState('');
  const [deletingId, setDeletingId] = useState<string>();
  const queryStatus = searchParams.get('status');
  const statusFilter = queryStatus === 'pending' ? 'open' : queryStatus || 'active';
  const riskFilter = searchParams.get('risk_level') ?? '';

  function setFilter(field: 'status' | 'risk_level', value: string) {
    const next = new URLSearchParams(searchParams);
    if (value && !(field === 'status' && value === 'active')) next.set(field, value);
    else next.delete(field);
    setSearchParams(next, { replace: true });
  }
  const [selectedAlert, setSelectedAlert] =
    useState<ReplenishmentAlert | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [calculation, setCalculation] =
    useState<ReplenishmentCalculation | null>(null);
  const [calculationLoading, setCalculationLoading] = useState(false);
  const [calculationError, setCalculationError] = useState('');
  const [actionMode, setActionMode] = useState<'confirm' | 'defer' | null>(
    null,
  );
  const [actionSubmitting, setActionSubmitting] = useState(false);
  const [actionError, setActionError] = useState('');
  const [creatingPlan, setCreatingPlan] = useState(false);
  const [planError, setPlanError] = useState('');
  const requestRef = useRef(0);
  const calcRequestRef = useRef(0);
  const mountedRef = useRef(true);
  const [actionForm] = Form.useForm<ActionFormValues>();

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      requestRef.current += 1;
      calcRequestRef.current += 1;
    };
  }, []);

  const loadAlerts = useCallback(
    async (mode: 'initial' | 'refresh' = 'initial') => {
      if (!token) return;
      const requestId = requestRef.current + 1;
      requestRef.current = requestId;
      if (mode === 'initial') setStatus('loading');
      setErrorMessage('');
      try {
        const page = await inventoryApi.listAlerts(token);
        if (requestRef.current !== requestId) return;
        setAlerts(page.items);
        setStatus('ready');
      } catch (caught) {
        if (requestRef.current !== requestId) return;
        if (caught instanceof ApiError && caught.status === 401) return;
        setAlerts([]);
        if (caught instanceof ApiError && caught.status === 403) {
          setStatus('denied');
          setErrorMessage(caught.message);
        } else {
          setStatus('error');
          setErrorMessage(
            caught instanceof ApiError
              ? caught.message
              : '补货预警加载失败，请稍后重试',
          );
        }
      }
    },
    [token],
  );

  useEffect(() => {
    void loadAlerts('initial');
  }, [loadAlerts]);

  const loadCalculation = useCallback(
    async (alert: ReplenishmentAlert) => {
      if (!token) return;
      const requestId = calcRequestRef.current + 1;
      calcRequestRef.current = requestId;
      setCalculationLoading(true);
      setCalculationError('');
      setCalculation(null);
      try {
        const page = await inventoryApi.getCalculations(
          token,
          alert.product.id,
          10,
        );
        if (calcRequestRef.current !== requestId) return;
        const matched = alert.latest_calculation_id
          ? page.items.find(
              (item) => item.id === alert.latest_calculation_id,
            )
          : undefined;
        const latest = isActiveReplenishmentAlert(alert) ? page.items[0] : undefined;
        setCalculation(matched ?? latest ?? null);
      } catch (caught) {
        if (calcRequestRef.current !== requestId) return;
        if (caught instanceof ApiError && caught.status === 401) return;
        setCalculationError(
          caught instanceof ApiError
            ? caught.message
            : '计算依据加载失败，请稍后重试',
        );
      } finally {
        if (calcRequestRef.current === requestId) {
          setCalculationLoading(false);
        }
      }
    },
    [token],
  );

  const openAlert = useCallback(
    (alert: ReplenishmentAlert) => {
      setSelectedAlert(alert);
      setDrawerOpen(true);
      setPlanError('');
      setActionError('');
      void loadCalculation(alert);
    },
    [loadCalculation],
  );

  useEffect(() => {
    if (status !== 'ready') return;
    const alertId = searchParams.get('alert_id');
    if (!alertId) return;
    const target = alerts.find((alert) => alert.id === alertId);
    if (target) openAlert(target);
  }, [alerts, openAlert, searchParams, status]);

  const activeAlerts = useMemo(() => alerts.filter(isActiveReplenishmentAlert), [alerts]);
  const filteredAlerts = useMemo(() => {
    const normalized = keyword.trim().toLowerCase();
    const candidates = statusFilter === 'active' ? activeAlerts : alerts;
    const matches = candidates.filter((alert) => {
      if (statusFilter !== 'active' && statusFilter !== 'all' && alert.status !== statusFilter) return false;
      if (riskFilter && alert.risk_level !== riskFilter) return false;
      if (normalized) {
        const haystack =
          `${alert.product.internal_sku} ${alert.product.title}`.toLowerCase();
        if (!haystack.includes(normalized)) return false;
      }
      return true;
    });
    return statusFilter === 'active' ? matches.sort(compareReplenishmentPriority) : matches;
  }, [activeAlerts, alerts, keyword, riskFilter, statusFilter]);

  const selectAlert = (alert: ReplenishmentAlert) => {
    openAlert(alert);
    const next = new URLSearchParams(searchParams);
    next.set('alert_id', alert.id);
    setSearchParams(next, { replace: true });
  };

  const closeDrawer = () => {
    setDrawerOpen(false);
    setSelectedAlert(null);
    setActionMode(null);
    setPlanError('');
    const next = new URLSearchParams(searchParams);
    next.delete('alert_id');
    setSearchParams(next, { replace: true });
  };

  async function removeAlert(alert: ReplenishmentAlert) {
    if (!token || deletingId) return;
    setDeletingId(alert.id);
    try {
      await inventoryApi.deleteResolvedAlert(token, alert.id);
      if (selectedAlert?.id === alert.id) closeDrawer();
      message.success('已删除预警');
      await loadAlerts('refresh');
    } catch (error) {
      message.error(error instanceof ApiError ? error.message : '暂时无法删除预警，请重试');
    } finally {
      setDeletingId(undefined);
    }
  }

  const openAction = (mode: 'confirm' | 'defer') => {
    setActionMode(mode);
    setActionError('');
  };

  const submitAction = async (values: ActionFormValues) => {
    if (!selectedAlert || !token || !actionMode || actionSubmitting) return;
    setActionSubmitting(true);
    setActionError('');
    const payload: AlertActionRequest =
      actionMode === 'confirm'
        ? { action: 'acknowledge', reason: values.reason?.trim() || undefined }
        : {
            action: 'defer',
            reason: values.reason?.trim() || undefined,
            defer_until: values.deferUntil
              ? new Date(values.deferUntil).toISOString()
              : undefined,
          };
    try {
      const updated = await inventoryApi.alertAction(
        token,
        selectedAlert.id,
        payload,
      );
      message.success(
        actionMode === 'confirm' ? '预警已确认' : '预警已延后',
      );
      setSelectedAlert(updated);
      setActionMode(null);
      await loadAlerts('refresh');
    } catch (caught) {
      if (caught instanceof ApiError && caught.status === 401) return;
      setActionError(
        caught instanceof ApiError
          ? caught.message
          : '预警处理失败，请稍后重试',
      );
    } finally {
      setActionSubmitting(false);
    }
  };

  const createPlan = async () => {
    if (!selectedAlert || !token || creatingPlan) return;
    setCreatingPlan(true);
    setPlanError('');
    try {
      const plan = await inventoryApi.createPlanFromAlert(
        token,
        selectedAlert.id,
        '从补货预警创建',
      );
      message.success('补货方案草稿已创建');
      navigate(`/ops/purchase/${encodeURIComponent(plan.id)}`);
    } catch (caught) {
      if (caught instanceof ApiError && caught.status === 401) return;
      setPlanError(
        caught instanceof ApiError
          ? caught.message
          : '创建补货方案失败，请稍后重试',
      );
    } finally {
      setCreatingPlan(false);
    }
  };

  if (!employee) return null;

  const description = `${
    currentStore?.name || '当前店铺'
  } · 补货预警。列表、计算依据和延后状态由服务端返回；确认只表示运营知悉并接手，不改变库存，也不等于采购执行成功。`;

  const columns: TableColumnsType<ReplenishmentAlert> = [
    {
      title: '商品',
      key: 'product',
      width: 230,
      render: (_, alert) => (
        <div className="sf-inventory-cell">
          <b className="sf-inventory-item-title">{alert.product.title}</b>
          <span className="sf-inventory-cell-note">{alert.product.internal_sku}</span>
        </div>
      ),
    },
    {
      title: '风险',
      key: 'risk',
      width: 160,
      render: (_, alert) => {
        const risk = getRiskPresentation(alert.risk_level);
        return (
          <div className="row gap4 wrap">
            <span className={risk.className}>{risk.label}</span>
            <span className="tag gray">
              {alertRiskLabel(alert)}
            </span>
          </div>
        );
      },
    },
    {
      title: '状态',
      key: 'status',
      width: 100,
      render: (_, alert) => (
        <span className="tag gray">
          {getAlertStatusLabel(alert.status)}
        </span>
      ),
    },
    {
      title: '建议采购',
      key: 'suggested',
      width: 120,
      render: (_, alert) =>
        typeof alert.suggested_qty === 'number'
          ? `${formatQuantity(alert.suggested_qty)} 件`
          : '未返回',
    },
    {
      title: '最迟下单',
      key: 'latestOrder',
      width: 120,
      render: (_, alert) => formatDate(alert.latest_order_date),
    },
    {
      title: '数据时间',
      key: 'dataAsOf',
      width: 165,
      render: (_, alert) => (
        <div className="sf-inventory-cell">
          <span>{formatDateTime(alert.data_as_of)}</span>
          <span className="sf-inventory-cell-note">
            {getSourceLabel(alert.simulated || isMockMode ? 'demo' : undefined)}
          </span>
        </div>
      ),
    },
    {
      title: '操作',
      key: 'actions',
      width: 138,
      render: (_, alert) => (
        <div className="row wrap">
          <Button type="link" size="small" onClick={() => selectAlert(alert)}>查看</Button>
          {alert.status === 'resolved' && <Popconfirm title="删除这条已解决预警？"
            okText="删除" cancelText="取消" okButtonProps={{ danger: true }} onConfirm={() => removeAlert(alert)}>
            <Button type="link" size="small" danger loading={deletingId === alert.id} disabled={!!deletingId}>删除</Button>
          </Popconfirm>}
        </div>
      ),
    },
  ];

  const canHandleSelected =
    selectedAlert &&
    ['open', 'acknowledged'].includes(selectedAlert.status);
  const missingInputs = calculation?.result_snapshot.missing_inputs;
  const incomplete = selectedAlert?.risk_type === 'data_quality' ||
    (Array.isArray(missingInputs) && missingInputs.length > 0);
  const selectedIsActive = selectedAlert && isActiveReplenishmentAlert(selectedAlert);
  const canCreatePlan = selectedAlert && !incomplete &&
    (selectedAlert.status === 'processing' && !isMockMode ||
     !!calculation && ['open', 'acknowledged', 'deferred'].includes(selectedAlert.status));

  return (
    <PageContainer
      navigation={navigation}
      title="库存监控"
      description={description}
      actions={
        <>
          <Button
            type="primary"
            icon={<ReloadOutlined />}
            loading={status === 'loading'}
            onClick={() => void loadAlerts('refresh')}
          >
            刷新
          </Button>
        </>
      }
    >
      {status === 'loading' ? (
        <div className="card">
          <div className="card-body">
            <Skeleton active paragraph={{ rows: 7 }} />
          </div>
        </div>
      ) : status === 'denied' ? (
        <div className="card">
          <StateFeedback
            kind="denied"
            title="无补货预警权限"
            description={`${error}补货预警只对授权店铺的运营开放。`}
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
            title="补货预警加载失败"
            description={`${error}。页面不展示缓存预警，请重试。`}
            action={
              <Button
                type="primary"
                icon={<ReloadOutlined />}
                onClick={() => void loadAlerts('initial')}
              >
                重新加载
              </Button>
            }
          />
        </div>
      ) : (
        <>
          <div className="sf-inventory-summary">
            <span className="tag gray">活动预警 {activeAlerts.length} 条</span>
            <span className="tag bad">
              紧急{' '}
              {
                activeAlerts.filter((alert) => alert.risk_level === 'urgent')
                  .length
              }{' '}
              条
            </span>
            <span className="tag warn">
              待处理{' '}
              {activeAlerts.filter((alert) => alert.status === 'open').length} 条
            </span>
            {isMockMode ? <span className="tag sand">Mock 演示数据</span> : null}
          </div>

          <div className="card sf-inventory-panel">
            <div className="sf-inventory-toolbar sf-inventory-stock-toolbar">
              <Input
                allowClear
                prefix={<SearchOutlined />}
                value={keyword}
                onChange={(event) => setKeyword(event.target.value)}
                placeholder="SKU / 商品名称"
                aria-label="筛选预警 SKU"
                className="sf-inventory-search"
              />
              <Select
                aria-label="预警状态"
                value={statusFilter}
                onChange={(value) => setFilter('status', value)}
                style={{ width: 150 }}
                options={[
                  { value: 'active', label: '活动预警' },
                  { value: 'all', label: '全部状态' },
                  { value: 'open', label: '待处理' },
                  { value: 'acknowledged', label: '已确认' },
                  { value: 'deferred', label: '已延后' },
                  { value: 'processing', label: '处理中' },
                  { value: 'resolved', label: '已解决' },
                  { value: 'expired', label: '已失效' },
                ]}
              />
              <Select
                value={riskFilter}
                onChange={(value) => setFilter('risk_level', value)}
                style={{ width: 140 }}
                options={[
                  { value: '', label: '全部风险' },
                  { value: 'urgent', label: '紧急' },
                  { value: 'high', label: '高' },
                  { value: 'medium', label: '中' },
                  { value: 'observe', label: '观察' },
                ]}
              />
              <span className="sf-inventory-results">{filteredAlerts.length} 条预警</span>
            </div>
            <Table<ReplenishmentAlert>
              rowKey="id"
              className="sf-inventory-table"
              size="small"
              columns={columns}
              dataSource={filteredAlerts}
              pagination={false}
              scroll={{ x: 1000 }}
              locale={{
                emptyText: (
                  <StateFeedback
                    kind="empty"
                    compact
                    title="暂无补货预警"
                    description="当前筛选条件下没有预警。可调整筛选条件继续查看。"
                  />
                ),
              }}
            />
          </div>

          <div className="sf-data-source-line">
            <DatabaseOutlined />
            <div>
              <b>数据来源与时效</b>
              <span>
                预警来自补货预警接口；建议数量、风险日期与最迟下单日期由服务端计算。
                数据过期、样本不足或报价无效时不会生成可执行采购结论。
              </span>
            </div>
          </div>
        </>
      )}

      <Drawer
        size={760}
        open={drawerOpen}
        onClose={closeDrawer}
        title={
          selectedAlert
            ? `补货预警 · ${selectedAlert.product.internal_sku}`
            : '补货预警'
        }
        destroyOnHidden
      >
        {selectedAlert ? (
          <>
            <div className="sf-drawer-head">
              <div>
                <div className="row gap6 wrap">
                  {(() => {
                    const risk = getRiskPresentation(
                      selectedAlert.risk_level,
                    );
                    return (
                      <span className={risk.className}>{risk.label}</span>
                    );
                  })()}
                  <span className="tag gray">
                    {getAlertStatusLabel(selectedAlert.status)}
                  </span>
                  <span className="tag gray">
                    {alertRiskLabel(selectedAlert)}
                  </span>
                </div>
                <b className="sf-drawer-title">{selectedAlert.product.title}</b>
                <div className="f11 dim">
                  预警数据时间 {formatDateTime(selectedAlert.data_as_of)} ·{' '}
                  {getSourceLabel(
                    selectedAlert.simulated || isMockMode ? 'demo' : undefined,
                  )}
                </div>
              </div>
              <Link
                className="btn btn-sm"
                to={`/ops/inventory`}
              >
                库存监控
              </Link>
            </div>

            <div className="sf-calc-summary">
              <div>
                <span>建议数量</span>
                <b>
                  {typeof selectedAlert.suggested_qty === 'number'
                    ? `${formatQuantity(selectedAlert.suggested_qty)} 件`
                    : '未返回'}
                </b>
              </div>
              <div>
                <span>最迟下单</span>
                <b>{formatDate(selectedAlert.latest_order_date)}</b>
              </div>
              <div>
                <span>首次出现</span>
                <b>{formatDateTime(selectedAlert.first_seen_at)}</b>
              </div>
              <div>
                <span>最后评估</span>
                <b>{formatDateTime(selectedAlert.last_evaluated_at)}</b>
              </div>
            </div>

            {selectedAlert.defer_until ? (
              <Alert
                type="warning"
                showIcon
                className="mt14"
                title={`已延后至 ${formatDateTime(selectedAlert.defer_until)}`}
              />
            ) : null}

            <div className="card mt14">
              <div className="card-head">
                <b>计算依据</b>
                <span className="tag gray">
                  {calculation
                    ? `公式 ${calculation.formula_version}`
                    : '服务端快照'}
                </span>
              </div>
              <div className="card-body">
                {calculationLoading ? (
                  <Skeleton active paragraph={{ rows: 5 }} />
                ) : calculationError ? (
                  <Alert
                    type="error"
                    showIcon
                    title={calculationError}
                  />
                ) : calculation ? (
                  <>
                    <div className="sf-kv-grid">
                      {calculationRows(calculation).filter((row) => row.key !== 'missing_inputs').map((row) => (
                        <div className="sf-kv-row" key={row.key}>
                          <span>{row.label}</span>
                          <b>{row.value}</b>
                        </div>
                      ))}
                    </div>
                    <div className="f11 dim mt8">
                      数据时间 {formatDateTime(calculation.data_as_of)}；
                      最后评估结果来自服务端快照，不由前端复算。
                    </div>
                  </>
                ) : (
                  <StateFeedback
                    kind="empty"
                    compact
                    title="暂无计算快照"
                    description="该预警暂无可查看的计算快照。"
                  />
                )}
              </div>
            </div>

            {planError ? (
              <Alert
                type="error"
                showIcon
                className="mt14"
                title={planError}
              />
            ) : null}

            {incomplete && <Alert className="mt14" type={selectedIsActive ? 'warning' : 'info'} showIcon
              title={selectedIsActive ? '请先补齐数据再生成补货方案' : '历史数据异常记录'}
              description={Array.isArray(missingInputs) && missingInputs.length > 0
                ? <ul>{missingInputs.map((detail) => <li key={String(detail)}>{String(detail)}</li>)}</ul> : undefined} />}
            <div className="sf-alert-actions">
              {incomplete && selectedIsActive && <Link className="btn btn-primary"
                to={'/ops/inventory?product_id=' + encodeURIComponent(selectedAlert.product.id)}>补齐库存与销量</Link>}
              {canHandleSelected ? (
                <>
                  <Button
                    onClick={() => openAction('confirm')}
                    disabled={actionSubmitting || creatingPlan}
                  >
                    确认
                  </Button>
                  <Button
                    onClick={() => openAction('defer')}
                    disabled={actionSubmitting || creatingPlan}
                  >
                    延后
                  </Button>
                </>
              ) : null}
              {canCreatePlan ? (
                <Button
                  type="primary"
                  loading={creatingPlan}
                  onClick={() => void createPlan()}
                >
                  {selectedAlert.status === 'processing' ? '查看补货方案' : '生成补货方案'}
                </Button>
              ) : null}
              {selectedAlert.status === 'processing' ? (
                <span className="alert-tip">
                  <AlertOutlined />
                  该预警已在补货方案处理中
                </span>
              ) : null}
            </div>

            <div className="note-box mt14">
              确认只表示知悉并接手处理，不改变库存；延后不等于解除，到期后自动回到待处理，风险升级会重新激活。
              采购执行必须进入方案详情完成运营确认。
            </div>
          </>
        ) : null}
      </Drawer>

      <Modal
        open={Boolean(actionMode)}
        title={
          actionMode === 'confirm' ? '确认补货预警' : '延后补货预警'
        }
        okText={actionMode === 'confirm' ? '确认' : '确认延后'}
        cancelText="取消"
        confirmLoading={actionSubmitting}
        onCancel={() => {
          if (!actionSubmitting) setActionMode(null);
        }}
        onOk={() => actionForm.submit()}
        destroyOnHidden
      >
        {actionError ? (
          <Alert
            type="error"
            showIcon
            title={actionError}
            className="mb12"
          />
        ) : null}
        <Form<ActionFormValues>
          form={actionForm}
          layout="vertical"
          preserve={false}
          onFinish={(values) => void submitAction(values)}
        >
          <Form.Item
            name="reason"
            label={actionMode === 'defer' ? '延后原因' : '处理说明'}
            rules={
              actionMode === 'defer'
                ? [{ required: true, message: '请填写延后原因' }]
                : []
            }
          >
            <Input.TextArea
              rows={3}
              maxLength={300}
              showCount
              placeholder={
                actionMode === 'defer'
                  ? '例如：等待供应商重新报价'
                  : '例如：已安排补货，计划今天提交方案'
              }
            />
          </Form.Item>
          {actionMode === 'defer' ? (
            <Form.Item
              name="deferUntil"
              label="提醒时间"
              rules={[
                { required: true, message: '请选择提醒时间' },
                {
                  validator: async (_, value: string) => {
                    if (!value) return;
                    if (new Date(value).getTime() <= Date.now()) {
                      throw new Error('提醒时间必须晚于当前时间');
                    }
                  },
                },
              ]}
            >
              <Input type="datetime-local" />
            </Form.Item>
          ) : null}
          <div className="note-box">
            {actionMode === 'defer'
              ? '延后到期后自动回到待处理；紧急风险升级时会重新激活，不因延后隐藏。'
              : '确认不改变库存，只表示已查看并接手。确认原因会写入操作审计。'}
          </div>
        </Form>
      </Modal>
    </PageContainer>
  );
}
