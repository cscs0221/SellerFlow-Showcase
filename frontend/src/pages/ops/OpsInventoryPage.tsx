import { OpsReplenishmentInputsDialog, type InputMode } from './OpsReplenishmentInputsDialog';
import type { ReactNode } from 'react';
import {
  AlertOutlined,
  DatabaseOutlined,
  EditOutlined,
  EyeOutlined,
  ReloadOutlined,
  SearchOutlined,
  SyncOutlined,
} from '@ant-design/icons';
import {
  Alert,
  App as AntdApp,
  Button,
  Drawer,
  Form,
  Input,
  InputNumber,
  Modal,
  Radio,
  Select,
  Skeleton,
  Table,
  Tabs,
  type TableColumnsType,
} from 'antd';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { ApiError, isMockMode } from '../../api/client';
import { inventoryApi } from '../../api/opsProcurement';
import type {
  DailySales,
  FbaInventorySnapshot,
  InventoryBalance,
  ReplenishmentAlert,
  ReplenishmentCalculation,
  ReplenishmentRule,
  ScanProgress,
  UpdateRuleRequest,
} from '../../api/opsProcurementTypes';
import type { OpsProductSummary } from '../../api/opsProcurementTypes';
import { useAuth } from '../../auth/AuthContext';
import { getCurrentStore } from '../../auth/permissions';
import { getOpsPageMeta } from '../../config/nav';
import { PageContainer } from '../../components/PageContainer';
import { logisticsSource } from './logisticsUtils';
import { StateFeedback } from '../../components/StateFeedback';
import {
  fbaSummary,
  filterInventoryRows,
  isActiveReplenishmentAlert,
  latestDataTime,
  mergeInventoryRows,
  type InventoryRow,
} from './inventoryUtils';
import {
  formatDateTime,
  getAlertStatusLabel,
  getRiskPresentation,
} from './workbenchUtils';
import {
  calculationRows,
  formatQuantity,
  getSafetyBasis,
} from './procurementUtils';

type LoadStatus = 'loading' | 'ready' | 'error' | 'denied';

interface InventoryData {
  products: OpsProductSummary[];
  balances: InventoryBalance[];
  fbaSnapshots: FbaInventorySnapshot[];
  dailySales: DailySales[];
  rules: ReplenishmentRule[];
  alerts: ReplenishmentAlert[];
}

interface RuleFormValues {
  lead_time_mode: 'auto' | 'manual';
  lead_time_days: number;
  planning_days: number;
  safety_days?: number;
  safety_stock_qty?: number;
  warning_window_days: number;
  scan_interval_hours: number;
  reason: string;
}

function errorMessage(error: unknown): string {
  return error instanceof ApiError
    ? error.message
    : '请求未完成，请稍后重试';
}

function AnalysisInputs({ row }: { row: InventoryRow }) {
  return <section className="card mb14" aria-label="补货所需数据">
    <header className="card-head"><b>补货所需数据</b></header>
    <div className="card-body sf-kv-grid">
      <div className="sf-kv-row">
        <span>FBA 可履约</span>
        <div>
          {row.fbaSnapshots.length ? row.fbaSnapshots.map((snapshot) => <div key={snapshot.marketplace}>
            <b>{snapshot.marketplace} · {formatQuantity(snapshot.fulfillable_qty)} 件</b>
            <div className="f11 dim">{logisticsSource(snapshot.source)} · {formatDateTime(snapshot.data_as_of)}</div>
          </div>) : <b>暂无库存快照</b>}
        </div>
      </div>
      <div className="sf-kv-row">
        <span>国内可调拨 <small className="dim">国内仓在库减去已占用</small></span>
        <div>
          <b>{row.balance ? formatQuantity(row.balance.available_qty) + ' 件' : '暂无库存记录'}</b>
          {!!row.balance?.available_qty && <div className="f11 dim">
            预计海外可售 {row.balance.expected_available_date ?? '待填写'}
          </div>}
        </div>
      </div>
      <div className="sf-kv-row">
        <span>最近日销量</span>
        <b>{row.latestSale ? formatQuantity(row.latestSale.units_sold) + ' 件 · ' + row.latestSale.stat_date : '暂无销量记录'}</b>
      </div>
      <div className="sf-kv-row">
        <span>补货规则</span>
        <b>{row.rule ? (row.rule.status === 'active' ? '已配置' : '已停用') + ' · v' + row.rule.version : '暂无规则'}</b>
      </div>
    </div>
  </section>;
}

export function OpsInventoryPage({ navigation }: { navigation: ReactNode }) {
  const { employee } = useAuth();
  const { message } = AntdApp.useApp();
  const meta = getOpsPageMeta('/ops/inventory');
  const [params, setParams] = useSearchParams();
  const requestedTab = params.get('tab');
  const activeTab = requestedTab === 'rules' ? 'rules' : 'inventory';
  const token = employee?.token;
  const currentStore = employee
    ? getCurrentStore(employee.profile)
    : undefined;
  const [status, setStatus] = useState<LoadStatus>('loading');
  const [data, setData] = useState<InventoryData | null>(null);
  const [error, setErrorMessage] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const [keyword, setKeyword] = useState('');
  const [riskFilter, setRiskFilter] = useState('');
  const requestRef = useRef(0);
  const mountedRef = useRef(true);
  const scanRunningRef = useRef(false);

  const [scanOpen, setScanOpen] = useState(false);
  const [scanRunning, setScanRunning] = useState(false);
  const [scanError, setScanError] = useState('');
  const [scanProgress, setScanProgress] = useState<ScanProgress | null>(null);

  const [selectedRule, setSelectedRule] = useState<ReplenishmentRule | null>(
    null,
  );
  const [ruleSaving, setRuleSaving] = useState(false);
  const [ruleError, setRuleError] = useState('');
  const [safetyMode, setSafetyMode] = useState<'days' | 'qty'>('days');
  const [ruleForm] = Form.useForm<RuleFormValues>();
  const ruleLeadTimeMode = Form.useWatch('lead_time_mode', ruleForm);

  const [analysisOpen, setAnalysisOpen] = useState(false);
  const [analysisId, setAnalysisId] = useState<string>();
  const [inputMode, setInputMode] = useState<InputMode>();
  const [analysisLoading, setAnalysisLoading] = useState(false);
  const [analysisError, setAnalysisError] = useState('');
  const [analysisCalc, setAnalysisCalc] =
    useState<ReplenishmentCalculation | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      requestRef.current += 1;
    };
  }, []);

  const loadAll = useCallback(
    async (mode: 'initial' | 'refresh' = 'initial') => {
      if (!token) return;
      const requestId = requestRef.current + 1;
      requestRef.current = requestId;
      if (mode === 'initial') setStatus('loading');
      else setRefreshing(true);
      setErrorMessage('');
      try {
        const [
          products,
          balances,
          fbaSnapshots,
          dailySales,
          rules,
          alerts,
        ] = await Promise.all([
          inventoryApi.getProducts(token),
          inventoryApi.getBalances(token),
          inventoryApi.getFbaSnapshots(token),
          inventoryApi.getDailySales(token),
          inventoryApi.getRules(token),
          inventoryApi.listAlerts(token),
        ]);
        if (requestRef.current !== requestId) return;
        setData({
          products: products.items,
          balances: balances.items,
          fbaSnapshots: fbaSnapshots.items,
          dailySales: dailySales.items,
          rules: rules.items,
          alerts: alerts.items,
        });
        setStatus('ready');
      } catch (caught) {
        if (requestRef.current !== requestId) return;
        if (caught instanceof ApiError && caught.status === 401) return;
        setData(null);
        if (caught instanceof ApiError && caught.status === 403) {
          setStatus('denied');
          setErrorMessage(caught.message);
        } else {
          setStatus('error');
          setErrorMessage(errorMessage(caught));
        }
      } finally {
        if (requestRef.current === requestId) setRefreshing(false);
      }
    },
    [token],
  );

  useEffect(() => {
    void loadAll('initial');
  }, [loadAll]);

  const rows = useMemo<InventoryRow[]>(() => {
    if (!data) return [];
    return mergeInventoryRows({
      products: data.products,
      balances: data.balances,
      fbaSnapshots: data.fbaSnapshots,
      dailySales: data.dailySales,
      alerts: data.alerts,
      rules: data.rules,
    });
  }, [data]);

  const analysisRow = rows.find((row) => row.id === analysisId);

  const filteredRows = useMemo(
    () => filterInventoryRows(rows, keyword, riskFilter),
    [rows, keyword, riskFilter],
  );

  const activeAlerts = useMemo(
    () => (data?.alerts ?? []).filter(isActiveReplenishmentAlert),
    [data],
  );

  const openRuleEditor = (rule: ReplenishmentRule) => {
    setSelectedRule(rule);
    setRuleError('');
    const useQty = typeof rule.safety_stock_qty === 'number';
    setSafetyMode(useQty ? 'qty' : 'days');
    ruleForm.setFieldsValue({
      lead_time_mode: rule.lead_time_mode ?? 'auto',
      lead_time_days: rule.lead_time_days,
      planning_days: rule.planning_days,
      safety_days: rule.safety_days,
      safety_stock_qty: rule.safety_stock_qty,
      warning_window_days: rule.warning_window_days,
      scan_interval_hours: rule.scan_interval_hours,
      reason: '',
    });
  };

  const submitRule = async (values: RuleFormValues) => {
    if (!selectedRule || !token || ruleSaving) return;
    setRuleSaving(true);
    setRuleError('');
    const payload: UpdateRuleRequest = {
      lead_time_mode: values.lead_time_mode,
      lead_time_days: values.lead_time_days,
      planning_days: values.planning_days,
      safety_days:
        safetyMode === 'days' ? values.safety_days : undefined,
      safety_stock_qty:
        safetyMode === 'qty' ? values.safety_stock_qty : undefined,
      warning_window_days: values.warning_window_days,
      scan_interval_hours: values.scan_interval_hours,
      expected_version: selectedRule.version,
      reason: values.reason,
    };
    try {
      await inventoryApi.updateRule(
        token,
        selectedRule.product_id,
        payload,
      );
      message.success('补货参数已更新并重新计算');
      setSelectedRule(null);
      await loadAll('refresh');
      if (analysisOpen && analysisRow?.id === selectedRule.product_id) await openAnalysis(analysisRow);
    } catch (caught) {
      if (caught instanceof ApiError && caught.status === 401) return;
      if (
        caught instanceof ApiError &&
        caught.code === 'VERSION_CONFLICT'
      ) {
        setRuleError(
          '参数已被其他请求更新，当前修改基于旧版本。请关闭后刷新，再按最新版本调整。',
        );
      } else {
        setRuleError(errorMessage(caught));
      }
    } finally {
      setRuleSaving(false);
    }
  };

  const startScan = async (row?: InventoryRow) => {
    if (!token || scanRunningRef.current) return;
    scanRunningRef.current = true;
    setScanOpen(true);
    setScanRunning(true);
    setScanError('');
    setScanProgress(null);
    try {
      const started = await inventoryApi.startScan(token, row?.id);
      setScanProgress({
        batch_id: started.batch_id,
        status: started.status,
      });
      let latest: ScanProgress = {
        batch_id: started.batch_id,
        status: started.status,
      };
      for (let attempt = 0; attempt < 40; attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 500));
        latest = await inventoryApi.getScanProgress(
          token,
          started.batch_id,
        );
        if (!mountedRef.current) return;
        setScanProgress(latest);
        if (
          ['succeeded', 'partial_failed', 'failed'].includes(latest.status)
        ) {
          break;
        }
      }
      if (!mountedRef.current) return;
      if (latest.status === 'succeeded') {
        message.success(
          `扫描完成，已处理 ${latest.processed ?? 0} 个 SKU`,
        );
        await loadAll('refresh');
        if (row) await openAnalysis(row);
      } else if (latest.status === 'partial_failed') {
        message.warning(
          `扫描部分完成：成功 ${latest.processed ?? 0}，失败 ${latest.failed ?? 0}`,
        );
        await loadAll('refresh');
      } else if (latest.status === 'failed') {
        setScanError('扫描失败，未写入部分结果，请稍后重试。');
      } else {
        setScanError('扫描仍在处理中，可稍后刷新页面查看结果。');
      }
    } catch (caught) {
      if (caught instanceof ApiError && caught.status === 401) return;
      setScanError(errorMessage(caught));
    } finally {
      scanRunningRef.current = false;
      if (mountedRef.current) setScanRunning(false);
    }
  };

  const openAnalysis = useCallback(async (row: InventoryRow) => {
    if (!token) return;
    setAnalysisId(row.id);
    setAnalysisOpen(true);
    setAnalysisLoading(true);
    setAnalysisError('');
    setAnalysisCalc(null);
    try {
      const page = await inventoryApi.getCalculations(token, row.id, 5);
      setAnalysisCalc(page.items[0] ?? null);
    } catch (caught) {
      if (caught instanceof ApiError && caught.status === 401) return;
      setAnalysisError(errorMessage(caught));
    } finally {
      setAnalysisLoading(false);
    }
  }, [token]);

  const requestedProduct = params.get('product_id');
  useEffect(() => {
    if (!requestedProduct || analysisId === requestedProduct) return;
    const row = rows.find((entry) => entry.id === requestedProduct);
    if (row) void openAnalysis(row);
  }, [requestedProduct, analysisId, rows, openAnalysis]);

  function closeAnalysis() {
    setAnalysisOpen(false);
    if (requestedProduct) {
      const next = new URLSearchParams(params);
      next.delete('product_id');
      setParams(next, { replace: true });
    }
  }

  const analysisProblems = analysisCalc?.result_snapshot.missing_inputs;
  const analysisGap = analysisCalc?.result_snapshot.quantity_gap;

  if (!employee) return null;

  const description = `${
    currentStore?.name || '当前店铺'
  } · ${currentStore?.currency || '—'}。查看本店库存、销量和补货风险。`;

  const inventoryColumns: TableColumnsType<InventoryRow> = [
    {
      title: '商品',
      key: 'product',
      fixed: 'left',
      width: 215,
      render: (_, row) => (
        <div className="sf-inventory-cell">
          <b className="sf-inventory-item-title">{row.product.title}</b>
          <span className="sf-inventory-cell-note">{row.product.internal_sku}</span>
        </div>
      ),
    },
    {
      title: '国内可调拨',
      key: 'available',
      width: 120,
      render: (_, row) => (
        <div className="sf-inventory-cell">
          <b className="sf-inventory-count">
            {row.balance ? formatQuantity(row.balance.available_qty) : '—'}
          </b>
          <span className="sf-inventory-cell-note">
            {row.balance
              ? `在库 ${formatQuantity(row.balance.on_hand_qty)} · 预留 ${formatQuantity(row.balance.reserved_qty)}`
              : '未返回'}
          </span>
          {row.balance?.expected_available_date && <span className="sf-inventory-cell-note">
            预计海外可售 {row.balance.expected_available_date}
          </span>}
        </div>
      ),
    },
    {
      title: 'FBA 可履约',
      key: 'fba',
      width: 130,
      render: (_, row) => (
        <div>
          <b className="num">{fbaSummary(row)}</b>
          <div className="f11 dim">
            {row.fbaSnapshots[0]
              ? formatDateTime(row.fbaSnapshots[0].data_as_of)
              : '未返回'}
          </div>
        </div>
      ),
    },
    {
      title: '最近日销量',
      key: 'sales',
      width: 120,
      render: (_, row) =>
        row.latestSale ? (
          <div>
            <b className="num">{row.latestSale.units_sold}</b>
            <div className="f11 dim">{row.latestSale.stat_date}</div>
          </div>
        ) : (
          <span className="dim">—</span>
        ),
    },
    {
      title: '补货风险',
      key: 'risk',
      width: 170,
      render: (_, row) => {
        if (!row.alert) return <span className="tag gray">无活动预警</span>;
        const risk = getRiskPresentation(row.alert.risk_level);
        return (
          <div>
            <div className="row gap4 wrap">
              <span className={risk.className}>{risk.label}</span>
              <span className="tag gray">
                {getAlertStatusLabel(row.alert.status)}
              </span>
            </div>
            <div className="f11 dim mt4">
              最迟下单 {row.alert.latest_order_date || '未返回'}
            </div>
          </div>
        );
      },
    },
    {
      title: '数据时间',
      key: 'dataTime',
      width: 155,
      render: (_, row) => (
        <span className="f11 dim">{formatDateTime(latestDataTime(row))}</span>
      ),
    },
    {
      title: '操作',
      key: 'actions',
      width: 170,
      render: (_, row) => (
        <div className="row gap4 wrap">
          <Button
            type="link"
            size="small"
            icon={<EyeOutlined />}
            onClick={() => void openAnalysis(row)}
          >
            分析
          </Button>
        </div>
      ),
    },
  ];

  const ruleColumns: TableColumnsType<ReplenishmentRule> = [
    {
      title: '商品',
      key: 'product',
      width: 215,
      render: (_, rule) => (
        <div className="sf-inventory-cell">
          <b className="sf-inventory-item-title">{rule.product?.title || '商品名待返回'}</b>
          <span className="sf-inventory-cell-note">{rule.product?.internal_sku || rule.product_id}</span>
        </div>
      ),
    },
    {
      title: '补货周期',
      dataIndex: 'lead_time_days',
      render: (value: number, rule) => <div>
        <b>{rule.effective_lead_time_days ?? value} 天</b>
        <div className="f11 dim">{rule.lead_time_mode === 'manual' ? '手工指定' : `按历史用时 · 兜底 ${value} 天`}</div>
      </div>,
    },
    {
      title: '计划周期',
      dataIndex: 'planning_days',
      render: (value: number) => `${value} 天`,
    },
    {
      title: '安全口径',
      key: 'safety',
      render: (_, rule) => getSafetyBasis(rule),
    },
    {
      title: '预警窗口',
      dataIndex: 'warning_window_days',
      render: (value: number) => `${value} 天`,
    },
    {
      title: '扫描频率',
      dataIndex: 'scan_interval_hours',
      render: (value: number) => `每 ${value} 小时`,
    },
    {
      title: '版本',
      dataIndex: 'version',
      render: (value: number, rule) => (
        <span className="row gap6 wrap">
          <b>v{value}</b>
          {rule.status && <span className={rule.status === 'active' ? 'tag ok' : 'tag gray'}>
            {rule.status === 'active' ? '生效中' : rule.status}
          </span>}
        </span>
      ),
    },
    {
      title: '操作',
      key: 'actions',
      render: (_, rule) => (
        <Button
          size="small"
          icon={<EditOutlined />}
          onClick={() => openRuleEditor(rule)}
        >
          调整
        </Button>
      ),
    },
  ];

  return (
    <PageContainer
      navigation={navigation}
      title={meta?.title ?? '库存监控'}
      description={description}
      actions={
        <div className="sf-inventory-page-actions">
          <Button
            icon={<SyncOutlined />}
            onClick={() => void startScan()}
            loading={scanRunning}
            disabled={status !== 'ready'}
          >
            立即扫描
          </Button>
          <Button
            type="primary"
            icon={<ReloadOutlined />}
            onClick={() => void loadAll('refresh')}
            loading={refreshing}
          >
            刷新
          </Button>
        </div>
      }
    >
      {status === 'loading' ? (
        <div className="card">
          <div className="card-body">
            <Skeleton active paragraph={{ rows: 8 }} />
          </div>
        </div>
      ) : status === 'denied' ? (
        <div className="card">
          <StateFeedback
            kind="denied"
            title="无库存监控权限"
            description={`${error}库存与补货数据只对授权店铺的运营开放。`}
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
            title="库存数据加载失败"
            description={`${error}。页面不展示缓存库存或销量，请重试。`}
            action={
              <Button
                type="primary"
                icon={<ReloadOutlined />}
                onClick={() => void loadAll('initial')}
              >
                重新加载
              </Button>
            }
          />
        </div>
      ) : data ? (
        <>
          <div className="sf-inventory-summary">
            <span className="tag gray">
              本页 {data.products.length} 个 SKU
            </span>
            <span className="tag warn">
              活动预警 {activeAlerts.length} 条
            </span>
            <span className="tag gray">
              规则版本 {data.rules.length} 份
            </span>
            {isMockMode ? <span className="tag sand">Mock 演示数据</span> : null}
          </div>

          <div className="card sf-inventory-tabs">
            <Tabs
              activeKey={activeTab}
              tabBarGutter={18}
              onChange={(tab) => {
                const next = new URLSearchParams(params);
                if (tab === 'inventory') next.delete('tab');
                else next.set('tab', tab);
                setParams(next, { replace: true });
              }}
              items={[
                {
                  key: 'inventory',
                  label: '库存与销量',
                  children: (
                    <div className="sf-inventory-panel">
                      <div className="sf-inventory-toolbar sf-inventory-stock-toolbar">
                        <Input
                          allowClear
                          prefix={<SearchOutlined />}
                          value={keyword}
                          onChange={(event) => setKeyword(event.target.value)}
                          placeholder="SKU / 商品名称"
                          aria-label="筛选 SKU 或商品名称"
                          className="sf-inventory-search"
                        />
                        <Select
                          aria-label="风险等级"
                          value={riskFilter}
                          onChange={setRiskFilter}
                          style={{ width: 150 }}
                          options={[
                            { value: '', label: '全部风险等级' },
                            { value: 'urgent', label: '紧急' },
                            { value: 'high', label: '高' },
                            { value: 'medium', label: '中' },
                            { value: 'observe', label: '观察' },
                          ]}
                        />
                        <span className="sf-inventory-results">按紧急程度排序 · {filteredRows.length} 个 SKU</span>
                      </div>
                      <Table<InventoryRow>
                        rowKey="id"
                        className="sf-inventory-table"
                        size="small"
                        columns={inventoryColumns}
                        dataSource={filteredRows}
                        pagination={false}
                        scroll={{ x: 1100 }}
                        locale={{
                          emptyText: (
                            <StateFeedback
                              kind="empty"
                              compact
                              title="暂无匹配的库存数据"
                              description="当前筛选条件下没有 SKU。可清空搜索或检查服务端数据源。"
                            />
                          ),
                        }}
                      />
                    </div>
                  ),
                },
                {
                  key: 'rules',
                  label: '补货参数',
                  children: (
                    <div className="sf-inventory-panel">
                      <Alert
                        type="info"
                        showIcon
                        className="sf-inventory-alert"
                        title="调整补货参数时需填写原因"
                        description="提交时校验规则版本。保存后重新计算，遇到版本冲突请刷新后重试。"
                      />
                      <Table<ReplenishmentRule>
                        rowKey="product_id"
                        className="sf-inventory-table"
                        size="small"
                        columns={ruleColumns}
                        dataSource={data.rules}
                        pagination={false}
                        scroll={{ x: 900 }}
                        locale={{
                          emptyText: (
                            <StateFeedback
                              kind="empty"
                              compact
                              title="暂无补货参数"
                              description="当前店铺没有可展示的补货规则配置。"
                            />
                          ),
                        }}
                      />
                    </div>
                  ),
                },
              ]}
            />
          </div>

          <div className="sf-data-source-line">
            <DatabaseOutlined />
            <div>
              <b>数据来源与时效</b>
              <span>
                库存余额、FBA 快照、日销量和补货预警分别来自服务端接口；
                各阶段分别展示。有效供给和覆盖天数以服务端补货计算为准。
              </span>
              <span>
                最后刷新：{formatDateTime(new Date().toISOString())}。
                数据过期或样本不足以服务端字段和业务页提示为准。
              </span>
            </div>
          </div>
        </>
      ) : null}

      <Modal
        open={scanOpen}
        title="补货扫描"
        zIndex={1100}
        closable={!scanRunning}
        mask={{ closable: false }}
        footer={
          scanRunning
            ? null
            : [
                <Button
                  key="close"
                  onClick={() => setScanOpen(false)}
                >
                  关闭
                </Button>,
              ]
        }
        onCancel={() => {
          if (!scanRunning) setScanOpen(false);
        }}
      >
        {scanRunning ? (
          <div className="sf-scan-state">
            <SyncOutlined spin />
            <div>
              <b>正在扫描本店 SKU</b>
              <p>
                {scanProgress
                  ? `批次 ${scanProgress.batch_id} · 已处理 ${
                      scanProgress.processed ?? 0
                    }${scanProgress.failed ? ` · 失败 ${scanProgress.failed}` : ''}`
                  : '正在创建扫描批次…'}
              </p>
            </div>
          </div>
        ) : scanError ? (
          <Alert type="error" showIcon title={scanError} />
        ) : scanProgress?.status === 'partial_failed' ? (
          <Alert
            type="warning"
            showIcon
            title="扫描部分完成"
            description={`成功处理 ${scanProgress.processed ?? 0} 个 SKU，失败 ${
              scanProgress.failed ?? 0
            } 个；未使用不完整结果生成可执行采购结论。`}
          />
        ) : (
          <Alert
            type="success"
            showIcon
            title="扫描完成"
            description={`已处理 ${scanProgress?.processed ?? 0} 个 SKU${scanProgress?.incomplete
              ? `，其中 ${scanProgress.incomplete} 个需要补充数据` : ''}。扫描时间 ${
              scanProgress?.data_as_of
                ? formatDateTime(scanProgress.data_as_of)
                : '未返回'
            }。`}
          />
        )}
        <div className="f11 dim mt12">
          扫描失败不会写入部分结果；同一 SKU 重复扫描不会重复生成活动预警。
        </div>
      </Modal>

      <Modal
        open={Boolean(selectedRule)}
        zIndex={1110}
        title={
          selectedRule
            ? `调整补货参数 · ${selectedRule.product?.internal_sku || selectedRule.product_id}`
            : '调整补货参数'
        }
        okText="保存参数"
        cancelText="取消"
        confirmLoading={ruleSaving}
        onOk={() => ruleForm.submit()}
        onCancel={() => {
          if (!ruleSaving) setSelectedRule(null);
        }}
        destroyOnHidden
      >
        {ruleError ? (
          <Alert
            type="error"
            showIcon
            title={ruleError}
            className="mb12"
          />
        ) : null}
        <Form<RuleFormValues>
          form={ruleForm}
          layout="vertical"
          onFinish={(values) => void submitRule(values)}
        >
          <Form.Item name="lead_time_mode" label="补货周期口径">
            <Radio.Group options={[
              { value: 'auto', label: '按历史用时' },
              { value: 'manual', label: '手工指定' },
            ]} />
          </Form.Item>
          <div className="grid g2">
            <Form.Item
              name="lead_time_days"
              label="配置补货周期（天）"
              extra={ruleLeadTimeMode === 'manual' ? '设置本商品从采购确认到海外仓可售的总天数。'
                : '采购和运输的有效样本不足时使用这个天数。'}
              rules={[
                {
                  validator: async (_, value: number) => {
                    if (!value || value <= 0) {
                      throw new Error('补货周期必须大于 0');
                    }
                  },
                },
              ]}
            >
              <InputNumber min={1} max={365} className="w-full" />
            </Form.Item>
            <Form.Item
              name="planning_days"
              label="计划周期（天）"
              extra="补货到仓后希望库存还能覆盖的销售天数。"
              rules={[
                {
                  validator: async (_, value: number) => {
                    if (!value || value < 1) {
                      throw new Error('计划周期至少为 1 天');
                    }
                  },
                },
              ]}
            >
              <InputNumber min={1} max={365} className="w-full" />
            </Form.Item>
          </div>

          <Form.Item label="安全口径">
            <Radio.Group
              value={safetyMode}
              onChange={(event) => setSafetyMode(event.target.value)}
              options={[
                { label: '按安全天数', value: 'days' },
                { label: '按安全库存数量', value: 'qty' },
              ]}
            />
          </Form.Item>
          {safetyMode === 'days' ? (
            <Form.Item
              name="safety_days"
              label="安全天数"
              rules={[{ required: true, message: '请填写安全天数' }]}
            >
              <InputNumber min={0} max={180} className="w-full" />
            </Form.Item>
          ) : (
            <Form.Item
              name="safety_stock_qty"
              label="安全库存数量"
              rules={[{ required: true, message: '请填写安全库存数量' }]}
            >
              <InputNumber min={0} className="w-full" />
            </Form.Item>
          )}
          <div className="grid g2">
            <Form.Item
              name="warning_window_days"
              label="预警窗口（天）"
              rules={[{ required: true, message: '请填写预警窗口' }]}
            >
              <InputNumber min={0} max={90} className="w-full" />
            </Form.Item>
            <Form.Item
              name="scan_interval_hours"
              label="扫描频率（小时）"
              rules={[
                {
                  validator: async (_, value: number) => {
                    if (!value || value <= 0) {
                      throw new Error('扫描频率必须大于 0');
                    }
                  },
                },
              ]}
            >
              <InputNumber min={1} max={72} className="w-full" />
            </Form.Item>
          </div>
          <Form.Item
            name="reason"
            label="调整原因"
            rules={[{ required: true, message: '请填写调整原因' }]}
          >
            <Input.TextArea
              rows={3}
              placeholder="说明调整依据；保存后生成新参数版本并记录审计"
              maxLength={300}
              showCount
            />
          </Form.Item>
          <div className="note-box">
            当前规则版本 v{selectedRule?.version ?? '—'}。提交时携带该版本；
            版本冲突服务端会返回 409，页面不会覆盖他人修改。
          </div>
        </Form>
      </Modal>

      <Drawer
        size={720}
        open={analysisOpen}
        title={
          analysisRow
            ? `补货分析 · ${analysisRow.product.internal_sku}`
            : '补货分析'
        }
        onClose={closeAnalysis}
        destroyOnHidden
      >
        {analysisRow ? (
          <>
            <div className="sf-drawer-head">
              <b>{analysisRow.product.title}</b>
              {analysisRow.alert ? (
                <Link
                  className="btn btn-sm"
                  to={`/ops/replenishment?alert_id=${encodeURIComponent(
                    analysisRow.alert.id,
                  )}`}
                >
                  查看预警
                </Link>
              ) : null}
            </div>

            <AnalysisInputs row={analysisRow} />
            {(analysisRow.product.status === 'active' || isMockMode) && <div className="row gap8 mb14">
              <Button icon={<SyncOutlined />} loading={scanRunning} onClick={() => void startScan(analysisRow)}>扫描此商品</Button>
              {!isMockMode && <>
                <Button onClick={() => setInputMode('domestic')}>录入国内库存</Button>
                <Button onClick={() => setInputMode('sales')}>补录销量</Button>
              </>}
              {analysisRow.rule && <Button icon={<EditOutlined />}
                onClick={() => analysisRow.rule && openRuleEditor(analysisRow.rule)}>
                调整补货参数
              </Button>}
              {!analysisRow.rule && !isMockMode && <Button onClick={() => openRuleEditor({
                product_id: analysisRow.id, product: analysisRow.product, status: 'active',
                lead_time_days: 0, planning_days: 14, safety_days: 14, warning_window_days: 7,
                scan_interval_hours: 4, version: 0,
              })}>配置补货参数</Button>}
            </div>}
            {analysisLoading ? (
              <div className="card">
                <div className="card-body">
                  <Skeleton active paragraph={{ rows: 5 }} />
                </div>
              </div>
            ) : analysisError ? (
              <Alert
                type="error"
                showIcon
                title={analysisError}
                description="不展示缓存的计算结论，请重试或进入预警中心查看。"
              />
            ) : analysisCalc ? (
              <>
                {Array.isArray(analysisProblems) && analysisProblems.length > 0 && <Alert className="mb14" type="warning"
                  showIcon title="数据不足，暂无法计算补货量"
                  description={<ul>{analysisProblems.map((reason) => <li key={String(reason)}>{String(reason)}</li>)}</ul>} />}
                <div className="sf-calc-summary">
                  <div>
                    <span>风险等级</span>
                    <b>
                      {
                        Array.isArray(analysisProblems) && analysisProblems.length ? '待补充数据' : getRiskPresentation(analysisCalc.risk_level).label
                      }
                    </b>
                  </div>
                  <div>
                    <span>风险日期</span>
                    <b>{analysisCalc.risk_date || '未返回'}</b>
                  </div>
                  <div>
                    <span>最迟下单</span>
                    <b>{analysisCalc.latest_order_date || '未返回'}</b>
                  </div>
                  <div>
                    <span>{typeof analysisGap === 'number' ? '预计缺口' : '建议数量'}</span>
                    <b>
                      {typeof analysisGap === 'number' ? `${formatQuantity(analysisGap)} 件` : typeof analysisCalc.suggested_qty === 'number'
                        ? `${formatQuantity(analysisCalc.suggested_qty)} 件`
                        : '未返回'}
                    </b>
                  </div>
                </div>
                <div className="f11 dim mt8">
                  计算公式版本 {analysisCalc.formula_version} · 数据截至{' '}
                  {formatDateTime(analysisCalc.data_as_of)}
                </div>
                <div className="card mt14">
                  <div className="card-head">
                    <b>计算依据（服务端快照）</b>
                    <span className="tag gray">只读</span>
                  </div>
                  <div className="card-body">
                    <div className="sf-kv-grid">
                      {calculationRows(analysisCalc).map((row) => (
                        <div className="sf-kv-row" key={row.key}>
                          <span>{row.label}</span>
                          <b>{row.value}</b>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
                {analysisRow.rule ? (
                  <div className="alert neutral mt14">
                    <AlertOutlined />
                    <div>
                      <b>当前监控参数</b>
                      <div className="sf-page-note-desc">
                        补货周期 {analysisRow.rule.effective_lead_time_days ?? analysisRow.rule.lead_time_days} 天 · 计划周期{' '}
                        {analysisRow.rule.planning_days} 天 ·{' '}
                        {getSafetyBasis(analysisRow.rule)} · 预警窗口{' '}
                        {analysisRow.rule.warning_window_days} 天 · v
                        {analysisRow.rule.version}
                      </div>
                    </div>
                  </div>
                ) : null}
                <div className="row gap8 mt14">
                  {analysisRow.alert ? (
                    <Link
                      className="btn btn-primary"
                      to={`/ops/replenishment?alert_id=${encodeURIComponent(
                        analysisRow.alert.id,
                      )}`}
                    >
                      处理预警并生成方案
                    </Link>
                  ) : null}
                </div>
              </>
            ) : (
              <Alert type="info" showIcon title="暂无补货计算记录"
                description="执行扫描后可查看该商品的计算结果和所需数据。" />
            )}
          </>
        ) : null}
      </Drawer>
      {inputMode && token && analysisRow && <OpsReplenishmentInputsDialog key={inputMode + analysisRow.id}
        mode={inputMode} token={token} row={analysisRow} timezone={currentStore?.timezone}
        onClose={() => setInputMode(undefined)} onSaved={() => {
          setInputMode(undefined);
          message.success('补货数据已保存并重新计算');
          void Promise.all([loadAll('refresh'), openAnalysis(analysisRow)]);
        }} />}
    </PageContainer>
  );
}
