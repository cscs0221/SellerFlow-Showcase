import { ApiError } from './client';
import { getMockOpsContext } from './mock';
import {
  MOCK_ALERTS,
  MOCK_CALCULATIONS,
  MOCK_DAILY_SALES,
  MOCK_EXECUTIONS,
  MOCK_FBA_SNAPSHOTS,
  MOCK_INVENTORY_BALANCES,
  MOCK_OPS_PRODUCTS,
  MOCK_OPS_PRODUCT_REFS,
  MOCK_ORDERS,
  MOCK_PLANS,
  MOCK_QUOTES,
  MOCK_RULES,
  MOCK_SHIPMENTS,
  MOCK_SUPPLIERS,
} from './mockProcurementData';
import type {
  AlertActionRequest,
  ConfirmPlanResult,
  ConfirmPlanVersionRequest,
  CreatePlanVersionRequest,
  DailySales,
  DailySalesFilters,
  Execution,
  FbaInventorySnapshot,
  InventoryBalance,
  Page,
  PurchaseOrder,
  PurchaseOrderDetail,
  PurchaseOrderLine,
  PurchasePlan,
  PurchasePlanDetail,
  PurchasePlanLine,
  PurchasePlanVersion,
  ReplenishmentAlert,
  ReplenishmentCalculation,
  ReplenishmentRule,
  ScanProgress,
  ScanStartResult,
  Shipment,
  SubmitPlanVersionRequest,
  SupplierQuoteView,
  UpdatePlanVersionRequest,
  UpdateRuleRequest,
} from './opsProcurementTypes';
import type { OpsProductSummary } from './opsProcurementTypes';
import type {
  LogisticsEvent, ReceiptRequest, ReceiptResult, ShipmentCreateRequest,
  ShipmentDetail, ShipmentQuantitiesRequest, ShipmentQuery, ShipmentTimeline,
} from './logisticsTypes';
import type { PurchaseReceipt } from './opsProcurementTypes';
import { mockShipmentTimelines, seedShipmentDetails } from './mockLogisticsData';

const STORAGE_KEY = 'sf.mock.procurement.v1';
const SUPPORTED_STORE_ID = 'store_us';

interface MockScan {
  startedAt: number;
  status: string;
}

interface IdempotencyEntry {
  fingerprint: string;
  result: unknown;
}

interface MockProcurementState {
  version: 1;
  alerts: ReplenishmentAlert[];
  rules: ReplenishmentRule[];
  plans: PurchasePlanDetail[];
  orders: PurchaseOrderDetail[];
  inventory: InventoryBalance[];
  fba: FbaInventorySnapshot[];
  shipmentEvents: Record<string, LogisticsEvent[]>;
  shipments: ShipmentDetail[];
  executions: Execution[];
  scans: Record<string, MockScan>;
  idempotency: Record<string, IdempotencyEntry>;
}

let memoryState: MockProcurementState | null = null;

function seedState(): MockProcurementState {
  return structuredClone({
    version: 1,
    alerts: MOCK_ALERTS,
    rules: MOCK_RULES,
    plans: MOCK_PLANS,
    orders: MOCK_ORDERS,
    inventory: MOCK_INVENTORY_BALANCES,
    fba: MOCK_FBA_SNAPSHOTS,
    shipmentEvents: {},
    shipments: seedShipmentDetails(MOCK_SHIPMENTS),
    executions: MOCK_EXECUTIONS,
    scans: {},
    idempotency: {},
  });
}

function readState(): MockProcurementState {
  if (memoryState) return memoryState;
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<MockProcurementState>;
      if (
        parsed.version === 1 &&
        Array.isArray(parsed.alerts) &&
        Array.isArray(parsed.plans)
      ) {
        memoryState = {
          version: 1,
          alerts: parsed.alerts,
          rules: parsed.rules ?? structuredClone(MOCK_RULES),
          plans: parsed.plans,
          orders: parsed.orders ?? structuredClone(MOCK_ORDERS),
          inventory: parsed.inventory ?? structuredClone(MOCK_INVENTORY_BALANCES),
          fba: parsed.fba ?? structuredClone(MOCK_FBA_SNAPSHOTS),
          shipmentEvents: parsed.shipmentEvents ?? {},
          shipments: parsed.shipments ?? seedShipmentDetails(MOCK_SHIPMENTS),
          executions: parsed.executions ?? structuredClone(MOCK_EXECUTIONS),
          scans: parsed.scans ?? {},
          idempotency: parsed.idempotency ?? {},
        };
        return memoryState;
      }
    }
  } catch {
    // 损坏时重置演示数据，不影响真实 API 模式。
  }
  memoryState = seedState();
  saveState(memoryState);
  return memoryState;
}

function loadState(): MockProcurementState {
  const state = readState();
  const now = Date.now();
  let changed = false;
  for (const execution of state.executions) {
    if (execution.source !== 'demo_supplier' || execution.status !== 'running' || execution.external_ref) continue;
    const order = state.orders.find((row) => row.execution_id === execution.id && row.id === execution.target_id);
    const startedAt = Date.parse(execution.updated_at);
    if (!order?.simulated || !order.plan_version_id || order.supplier_confirmation?.status !== 'pending' ||
        !Number.isFinite(startedAt) || now - startedAt < 1800) continue;

    const externalRef = `DEMO-${order.purchase_no}`;
    execution.status = 'succeeded';
    execution.external_ref = externalRef;
    execution.updated_at = new Date(now).toISOString();
    order.external_ref = externalRef;
    order.supplier_confirmation = {
      status: 'confirmed', confirmed_at: execution.updated_at, note: '模拟供应商已接单，等待实收登记',
    };
    const plan = state.plans.find((row) => row.versions.some((version) => version.id === order.plan_version_id));
    const version = plan?.versions.find((row) => row.id === order.plan_version_id);
    if (version?.status === 'executing') {
      version.status = 'executed';
      if (plan && plan.current_version_no === version.version_no) {
        plan.status = 'executed';
        plan.updated_at = execution.updated_at;
        updatePlanCurrentVersion(plan, version);
      }
    }
    changed = true;
  }
  if (changed) saveState(state);
  return state;
}

function saveState(state: MockProcurementState): void {
  memoryState = state;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // 存储不可用时保留内存状态。
  }
}

function delay(ms = 420): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function newId(prefix: string): string {
  const random =
    typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `${Date.now()}_${Math.random().toString(16).slice(2)}`;
  return `${prefix}_${random}`;
}

function pageOf<T>(items: T[]): Page<T> {
  return {
    items: items.map((item) => structuredClone(item)),
    page: 1,
    page_size: 100,
    total: items.length,
  };
}

function requireOps(token: string | undefined) {
  const context = getMockOpsContext(token);
  return context;
}

function requirePurchasingRole(token: string | undefined) {
  const context = requireOps(token);
  if (context.role !== 'operations') {
    throw new ApiError(403, 'FORBIDDEN', '店铺管理员只读，不能执行采购操作');
  }
  if (context.store.id !== SUPPORTED_STORE_ID) {
    throw new ApiError(404, 'NOT_FOUND', '当前演示店铺暂无采购数据');
  }
  return context;
}

function fingerprintKey(scope: string, key?: string): string {
  return `${scope}:${key ?? ''}`;
}

function replayIdempotent<T>(
  state: MockProcurementState,
  scope: string,
  key: string | undefined,
  payload: unknown,
): T | undefined {
  if (!key) return undefined;
  const record = state.idempotency[fingerprintKey(scope, key)];
  if (!record) return undefined;
  if (record.fingerprint !== JSON.stringify(payload)) {
    throw new ApiError(
      409,
      'IDEMPOTENCY_CONFLICT',
      '幂等键已用于不同请求，请刷新后重试',
    );
  }
  return structuredClone(record.result) as T;
}

function rememberIdempotent(
  state: MockProcurementState,
  scope: string,
  key: string | undefined,
  payload: unknown,
  result: unknown,
): void {
  if (!key) return;
  state.idempotency[fingerprintKey(scope, key)] = {
    fingerprint: JSON.stringify(payload),
    result: structuredClone(result),
  };
}

function amountString(value: number): string {
  return value.toFixed(4);
}

function normalizeQuantity(quantity: number, moq: number, carton: number): number {
  if (!Number.isInteger(quantity) || quantity <= 0) {
    throw new ApiError(422, 'VALIDATION_ERROR', '采购数量必须为正整数');
  }
  return Math.max(moq, Math.ceil(quantity / carton) * carton);
}

function expectedAvailableDate(leadTimeDays: number): string {
  const date = new Date(Date.now() + leadTimeDays * 24 * 60 * 60 * 1000);
  return date.toISOString().slice(0, 10);
}

const PRODUCT_QUOTE: Record<string, string> = {
  ops_sp200f: 'q_guanghe_sp200f',
  ops_bat100: 'q_hengli_bat100',
  ops_mppt20: 'q_wosen_mppt20',
  ops_inv1000: 'q_guanghe_inv1000',
  ops_cbl10: 'q_hengli_cbl10',
  ops_sp300p: 'q_guanghe_sp300p',
};

function buildLineFromQuote(
  productId: string,
  quoteId: string,
  requestedQty: number,
): PurchasePlanLine {
  const quote = MOCK_QUOTES[quoteId];
  if (!quote) {
    throw new ApiError(422, 'VALIDATION_ERROR', '报价不存在');
  }
  if (quote.status !== 'active') {
    throw new ApiError(409, 'STATE_CONFLICT', '报价已失效，请重新询价');
  }
  const quantity = normalizeQuantity(
    requestedQty,
    quote.moq,
    quote.carton_qty,
  );
  const unitPrice = Number(quote.unit_price);
  return {
    id: newId('plan_line'),
    product_id: productId,
    product: MOCK_OPS_PRODUCT_REFS[productId],
    supplier_id: quote.supplier.id,
    supplier: MOCK_SUPPLIERS[quote.supplier.id],
    supplier_quote_id: quote.id,
    quote_no: quote.quote_no,
    quantity,
    unit_price: {
      amount: quote.unit_price,
      currency: quote.currency,
    },
    amount: {
      amount: amountString(quantity * unitPrice),
      currency: quote.currency,
    },
    currency: quote.currency,
    moq: quote.moq,
    carton_qty: quote.carton_qty,
    lead_time_days: quote.lead_time_days,
    quote_valid_to: quote.valid_to,
    quote_status: quote.status,
    expected_available_date: expectedAvailableDate(quote.lead_time_days),
  };
}

function planToSummary(plan: PurchasePlanDetail): PurchasePlan {
  return {
    ...structuredClone(plan),
    versions: undefined,
  } as PurchasePlan;
}

function updatePlanCurrentVersion(
  plan: PurchasePlanDetail,
  version: PurchasePlanVersion,
): void {
  plan.current_version = version;
  plan.current_version_no = version.version_no;
}

export async function mockOpsProducts(
  token: string | undefined,
  query?: { page?: number; page_size?: number; keyword?: string },
): Promise<Page<OpsProductSummary>> {
  await delay(260);
  const context = requireOps(token);
  const products = context.store.id === SUPPORTED_STORE_ID ? MOCK_OPS_PRODUCTS.map((product) => ({
    ...product,
    available_qty: loadState().fba.find((row) => row.product_id === product.id && row.marketplace === 'US')?.fulfillable_qty ??
      product.available_qty,
  })) : [];
  if (!query) return pageOf(products);
  const { page = 1, page_size: pageSize = 20 } = query;
  const keyword = query.keyword?.trim().toLowerCase();
  const filtered = keyword ? products.filter((item) =>
    [item.title, item.internal_sku].some((value) => value.toLowerCase().includes(keyword))) : products;
  return { items: filtered.slice((page - 1) * pageSize, page * pageSize), page, page_size: pageSize, total: filtered.length };
}

export async function mockGetInventoryBalances(
  token: string | undefined,
): Promise<Page<InventoryBalance>> {
  await delay(300);
  const context = requireOps(token);
  return context.store.id === SUPPORTED_STORE_ID
    ? pageOf(loadState().inventory)
    : pageOf([]);
}

export async function mockGetFbaSnapshots(
  token: string | undefined,
): Promise<Page<FbaInventorySnapshot>> {
  await delay(300);
  const context = requireOps(token);
  return context.store.id === SUPPORTED_STORE_ID
    ? pageOf(loadState().fba)
    : pageOf([]);
}

export async function mockGetDailySales(
  token: string | undefined,
  filters: DailySalesFilters = {},
): Promise<Page<DailySales>> {
  await delay(300);
  const context = requireOps(token);
  const rows = context.store.id === SUPPORTED_STORE_ID ? MOCK_DAILY_SALES : [];
  return paged(rows.filter((sale) =>
    (!filters.product_id || sale.product_id === filters.product_id) &&
    (!filters.from || sale.stat_date >= filters.from) &&
    (!filters.to || sale.stat_date <= filters.to)),
  filters.page, filters.page_size ?? 100);
}

function paged<T>(items: T[], page = 1, pageSize = 20): Page<T> {
  return {
    items: structuredClone(items.slice((page - 1) * pageSize, page * pageSize)),
    page, page_size: pageSize, total: items.length,
  };
}

export async function mockGetShipments(
  token: string | undefined,
  filters: ShipmentQuery = {},
): Promise<Page<Shipment>> {
  await delay(250);
  const { store } = requireOps(token);
  const keyword = filters.keyword?.trim().toLowerCase();
  const items = store.id !== SUPPORTED_STORE_ID ? [] : loadState().shipments
    .filter((shipment) => !filters.status || shipment.status === filters.status)
    .filter((shipment) => !keyword || [
      shipment.id, shipment.shipment_no, shipment.external_ref, shipment.channel, shipment.route,
      ...(shipment.lines ?? []).flatMap((line) => [line.product?.internal_sku, line.batch_no]),
    ].some((value) => value?.toLowerCase().includes(keyword)));
  return paged(items.map(withShipmentQuantities), filters.page, filters.page_size ?? 100);
}

export async function mockGetRules(
  token: string | undefined,
): Promise<Page<ReplenishmentRule>> {
  await delay(260);
  const context = requireOps(token);
  if (context.store.id !== SUPPORTED_STORE_ID) return pageOf([]);
  const state = loadState();
  return pageOf(state.rules);
}

export async function mockUpdateRule(
  token: string | undefined,
  productId: string,
  payload: UpdateRuleRequest,
  idempotencyKey?: string,
): Promise<ReplenishmentRule> {
  await delay();
  requirePurchasingRole(token);
  const state = loadState();
  const replay = replayIdempotent<ReplenishmentRule>(
    state,
    'rule-update',
    idempotencyKey,
    payload,
  );
  if (replay) return replay;
  const rule = state.rules.find((item) => item.product_id === productId);
  if (!rule) {
    throw new ApiError(404, 'NOT_FOUND', '补货参数不存在');
  }
  if (rule.version !== payload.expected_version) {
    throw new ApiError(
      409,
      'VERSION_CONFLICT',
      '补货参数已被更新，请刷新后按最新版本重试',
    );
  }
  if (payload.lead_time_days <= 0 || payload.scan_interval_hours <= 0) {
    throw new ApiError(422, 'VALIDATION_ERROR', '补货周期和扫描频率必须大于 0');
  }
  if (
    payload.safety_days !== undefined &&
    payload.safety_stock_qty !== undefined
  ) {
    throw new ApiError(
      422,
      'VALIDATION_ERROR',
      '安全天数与安全库存数量只能选择一个口径',
    );
  }
  if (!payload.reason.trim()) {
    throw new ApiError(422, 'VALIDATION_ERROR', '请填写调整原因');
  }
  rule.lead_time_mode = payload.lead_time_mode ?? rule.lead_time_mode ?? 'auto';
  rule.lead_time_days = payload.lead_time_days;
  rule.planning_days = payload.planning_days;
  rule.safety_days = payload.safety_days;
  rule.safety_stock_qty = payload.safety_stock_qty;
  rule.warning_window_days = payload.warning_window_days;
  rule.scan_interval_hours = payload.scan_interval_hours;
  rule.version += 1;
  rememberIdempotent(
    state,
    'rule-update',
    idempotencyKey,
    payload,
    rule,
  );
  saveState(state);
  return structuredClone(rule);
}

export async function mockStartScan(
  token: string | undefined,
  idempotencyKey?: string,
): Promise<ScanStartResult> {
  await delay(260);
  requirePurchasingRole(token);
  const state = loadState();
  const payload = { scope: 'all' };
  const replay = replayIdempotent<ScanStartResult>(
    state,
    'scan',
    idempotencyKey,
    payload,
  );
  if (replay) return replay;
  const batchId = newId('scan');
  state.scans[batchId] = { startedAt: Date.now(), status: 'queued' };
  const result: ScanStartResult = { batch_id: batchId, status: 'queued' };
  rememberIdempotent(state, 'scan', idempotencyKey, payload, result);
  saveState(state);
  return result;
}

export async function mockScanProgress(
  token: string | undefined,
  batchId: string,
): Promise<ScanProgress> {
  await delay(180);
  requireOps(token);
  const state = loadState();
  const scan = state.scans[batchId];
  if (!scan) {
    throw new ApiError(404, 'NOT_FOUND', '扫描批次不存在');
  }
  const elapsed = Date.now() - scan.startedAt;
  if (elapsed < 500) {
    return { batch_id: batchId, status: 'queued', processed: 0, failed: 0 };
  }
  if (elapsed < 1800) {
    return {
      batch_id: batchId,
      status: 'running',
      processed: 3,
      failed: 0,
      data_as_of: new Date().toISOString(),
    };
  }
  scan.status = 'succeeded';
  saveState(state);
  return {
    batch_id: batchId,
    status: 'succeeded',
    processed: 6,
    failed: 0,
    data_as_of: new Date().toISOString(),
  };
}

export async function mockListCalculations(
  token: string | undefined,
  productId: string,
  limit = 5,
): Promise<Page<ReplenishmentCalculation>> {
  await delay(260);
  const context = requireOps(token);
  if (context.store.id !== SUPPORTED_STORE_ID) return pageOf([]);
  return pageOf(
    MOCK_CALCULATIONS.filter(
      (calculation) => calculation.product_id === productId,
    ).slice(0, limit),
  );
}

export async function mockListAlerts(
  token: string | undefined,
  filters: { status?: string; risk_level?: string; page?: number } = {},
): Promise<Page<ReplenishmentAlert>> {
  await delay(300);
  const context = requireOps(token);
  if (context.store.id !== SUPPORTED_STORE_ID) return pageOf([]);
  const state = loadState();
  const items = state.alerts.filter((alert) => {
    if (filters.status && alert.status !== filters.status) return false;
    if (filters.risk_level && alert.risk_level !== filters.risk_level) {
      return false;
    }
    return true;
  });
  return pageOf(items);
}

export async function mockDeleteResolvedAlert(token: string, alertId: string) {
  await delay();
  requirePurchasingRole(token);
  const state = loadState();
  const alert = state.alerts.find((item) => item.id === alertId);
  if (alert && alert.status !== 'resolved') {
    throw new ApiError(409, 'STATE_CONFLICT', '仅能删除已解决的补货预警');
  }
  state.alerts = state.alerts.filter((item) => item.id !== alertId);
  saveState(state);
  return { deleted: true };
}

export async function mockAlertAction(
  token: string | undefined,
  alertId: string,
  payload: AlertActionRequest,
  idempotencyKey?: string,
): Promise<ReplenishmentAlert> {
  await delay();
  requirePurchasingRole(token);
  const state = loadState();
  const replay = replayIdempotent<ReplenishmentAlert>(
    state,
    'alert-action',
    idempotencyKey,
    { alertId, payload },
  );
  if (replay) return replay;
  const alert = state.alerts.find((item) => item.id === alertId);
  if (!alert) {
    throw new ApiError(404, 'NOT_FOUND', '预警不存在');
  }
  if (!['open', 'acknowledged'].includes(alert.status)) {
    throw new ApiError(409, 'STATE_CONFLICT', '当前预警状态不允许该操作');
  }
  if (payload.action === 'acknowledge') {
    alert.status = 'acknowledged';
  } else if (payload.action === 'defer') {
    if (!payload.reason?.trim()) {
      throw new ApiError(422, 'VALIDATION_ERROR', '延后必须填写原因');
    }
    if (
      !payload.defer_until ||
      new Date(payload.defer_until).getTime() <= Date.now()
    ) {
      throw new ApiError(422, 'VALIDATION_ERROR', '延后提醒时间必须晚于当前时间');
    }
    alert.status = 'deferred';
    alert.defer_until = payload.defer_until;
  } else {
    throw new ApiError(422, 'VALIDATION_ERROR', '不支持的预警操作');
  }
  rememberIdempotent(
    state,
    'alert-action',
    idempotencyKey,
    { alertId, payload },
    alert,
  );
  saveState(state);
  return structuredClone(alert);
}

export async function mockCreatePlanFromAlert(
  token: string | undefined,
  alertId: string,
  note?: string,
  idempotencyKey?: string,
): Promise<PurchasePlan> {
  await delay();
  const context = requirePurchasingRole(token);
  const state = loadState();
  const payload = { alertId, note };
  const replay = replayIdempotent<PurchasePlan>(
    state,
    'alert-plan',
    idempotencyKey,
    payload,
  );
  if (replay) return replay;
  const alert = state.alerts.find((item) => item.id === alertId);
  if (!alert) {
    throw new ApiError(404, 'NOT_FOUND', '预警不存在');
  }
  if (alert.status === 'processing') {
    throw new ApiError(409, 'STATE_CONFLICT', '该预警已在补货方案处理中');
  }
  if (!['open', 'acknowledged', 'deferred'].includes(alert.status)) {
    throw new ApiError(409, 'STATE_CONFLICT', '当前预警状态不能创建方案');
  }
  const existing = state.plans.find(
    (plan) =>
      plan.source_alert_id === alertId &&
      !['cancelled', 'superseded'].includes(plan.status),
  );
  if (existing) {
    throw new ApiError(409, 'STATE_CONFLICT', '该预警已关联补货方案');
  }
  const quoteId = PRODUCT_QUOTE[alert.product.id];
  if (!quoteId) {
    throw new ApiError(409, 'STATE_CONFLICT', '该商品没有有效供应商报价');
  }
  const quote = MOCK_QUOTES[quoteId];
  if (!quote || quote.status !== 'active') {
    throw new ApiError(409, 'STATE_CONFLICT', '该商品报价已失效，请重新询价');
  }
  const line = buildLineFromQuote(
    alert.product.id,
    quoteId,
    alert.suggested_qty ?? quote.moq,
  );
  const planId = newId('plan');
  const version = {
    id: `${planId}_v1`,
    plan_id: planId,
    version_no: 1,
    status: 'draft',
    total: {
      amount: line.amount.amount,
      currency: line.amount.currency,
    },
    currency: line.currency,
    lines: [line],
    parameter_snapshot: {
      source_alert_id: alert.id,
      suggested_qty: alert.suggested_qty,
      data_as_of: alert.data_as_of,
    },
    created_at: new Date().toISOString(),
    created_by: context.displayName,
    reason: note || '从补货预警生成的草稿',
  } satisfies PurchasePlanVersion;
  const plan: PurchasePlanDetail = {
    id: planId,
    store: undefined,
    title: `${alert.product.internal_sku} 补货方案`,
    status: 'draft',
    current_version_no: 1,
    current_version: version,
    source_alert_id: alert.id,
    created_by: context.displayName,
    updated_at: new Date().toISOString(),
    versions: [version],
  };
  state.plans.unshift(plan);
  alert.status = 'processing';
  const result = planToSummary(plan);
  rememberIdempotent(state, 'alert-plan', idempotencyKey, payload, result);
  saveState(state);
  return structuredClone(result);
}

export async function mockListPlans(
  token: string | undefined,
  filters: { status?: string; page?: number; page_size?: number } = {},
): Promise<Page<PurchasePlan>> {
  await delay(320);
  const context = requireOps(token);
  if (context.store.id !== SUPPORTED_STORE_ID) return pageOf([]);
  const state = loadState();
  const plans = state.plans
    .filter((plan) => !filters.status || plan.status === filters.status)
    .map(planToSummary);
  return paged(plans, filters.page, filters.page_size ?? 100);
}

export async function mockDeletePlan(token: string, planId: string) {
  await delay();
  requirePurchasingRole(token);
  const state = loadState();
  const plan = state.plans.find((item) => item.id === planId);
  if (!plan) return { deleted: true };
  if (!['draft', 'pending_confirmation'].includes(plan.status) ||
      state.orders.some((order) => plan.versions.some((version) => version.id === order.plan_version_id))) {
    throw new ApiError(409, 'STATE_CONFLICT', '只能删除尚未确认且没有采购单的方案。');
  }
  const alert = state.alerts.find((item) => item.id === plan.source_alert_id);
  if (alert?.status === 'processing') alert.status = 'open';
  state.plans = state.plans.filter((item) => item.id !== planId);
  saveState(state);
  return { deleted: true };
}

export async function mockGetPlanDetail(
  token: string | undefined,
  planId: string,
): Promise<PurchasePlanDetail> {
  await delay(280);
  const context = requireOps(token);
  if (context.store.id !== SUPPORTED_STORE_ID) {
    throw new ApiError(404, 'NOT_FOUND', '采购方案不存在');
  }
  const state = loadState();
  const plan = state.plans.find((item) => item.id === planId);
  if (!plan) {
    throw new ApiError(404, 'NOT_FOUND', '采购方案不存在');
  }
  return structuredClone(plan);
}

export async function mockCreatePlanVersion(
  token: string | undefined,
  planId: string,
  payload: CreatePlanVersionRequest,
  idempotencyKey?: string,
): Promise<PurchasePlanVersion> {
  await delay();
  const context = requirePurchasingRole(token);
  const state = loadState();
  const replay = replayIdempotent<PurchasePlanVersion>(
    state,
    'plan-version',
    idempotencyKey,
    { planId, payload },
  );
  if (replay) return replay;
  const plan = state.plans.find((item) => item.id === planId);
  if (!plan) {
    throw new ApiError(404, 'NOT_FOUND', '采购方案不存在');
  }
  const current = plan.versions.find(
    (version) => version.version_no === plan.current_version_no,
  );
  if (!current) {
    throw new ApiError(409, 'STATE_CONFLICT', '当前方案版本不存在');
  }
  if (['executing', 'executed', 'unknown'].includes(current.status)) {
    throw new ApiError(
      409,
      'STATE_CONFLICT',
      '方案已进入执行，不能直接生成新版本',
    );
  }
  if (!payload.lines.length) {
    throw new ApiError(422, 'VALIDATION_ERROR', '方案至少需要一行明细');
  }
  const lines = payload.lines.map((line) => {
    const existing = current.lines.find(
      (item) =>
        item.product_id === line.product_id &&
        item.supplier_id === line.supplier_id &&
        item.supplier_quote_id === line.supplier_quote_id,
    );
    if (!existing) {
      throw new ApiError(
        422,
        'VALIDATION_ERROR',
        '调整行必须来自当前方案的有效明细',
      );
    }
    return buildLineFromQuote(
      line.product_id,
      line.supplier_quote_id,
      line.quantity,
    );
  });
  const versionNo =
    Math.max(...plan.versions.map((version) => version.version_no)) + 1;
  const newVersion: PurchasePlanVersion = {
    id: `${plan.id}_v${versionNo}`,
    plan_id: plan.id,
    version_no: versionNo,
    status: 'draft',
    total: {
      amount: amountString(
        lines.reduce((sum, line) => sum + Number(line.amount.amount), 0),
      ),
      currency: lines[0].currency ?? 'CNY',
    },
    currency: lines[0].currency ?? 'CNY',
    lines,
    parameter_snapshot:
      payload.parameter_snapshot ?? current.parameter_snapshot,
    calculation_id: current.calculation_id,
    created_at: new Date().toISOString(),
    created_by: context.displayName,
    reason: payload.reason,
  };
  current.status = 'superseded';
  plan.versions.push(newVersion);
  updatePlanCurrentVersion(plan, newVersion);
  plan.status = 'draft';
  plan.updated_at = newVersion.created_at;
  rememberIdempotent(
    state,
    'plan-version',
    idempotencyKey,
    { planId, payload },
    newVersion,
  );
  saveState(state);
  return structuredClone(newVersion);
}

export async function mockUpdatePlanVersion(
  token: string | undefined,
  versionId: string,
  payload: UpdatePlanVersionRequest,
  idempotencyKey?: string,
): Promise<PurchasePlanVersion> {
  await delay();
  requirePurchasingRole(token);
  const state = loadState();
  const replay = replayIdempotent<PurchasePlanVersion>(
    state,
    'plan-draft-edit',
    idempotencyKey,
    { versionId, payload },
  );
  if (replay) return replay;
  const plan = state.plans.find((item) =>
    item.versions.some((version) => version.id === versionId),
  );
  if (!plan) {
    throw new ApiError(404, 'NOT_FOUND', '采购方案版本不存在');
  }
  const version = plan.versions.find((item) => item.id === versionId);
  if (!version) {
    throw new ApiError(404, 'NOT_FOUND', '采购方案版本不存在');
  }
  if (version.version_no !== payload.expected_version_no) {
    throw new ApiError(
      409,
      'VERSION_CONFLICT',
      '方案草稿版本已变化，请刷新后重试',
    );
  }
  if (version.status !== 'draft') {
    throw new ApiError(409, 'STATE_CONFLICT', '只有草稿版本可以编辑');
  }
  if (payload.lines?.length) {
    version.lines = payload.lines.map((line) => {
      const existing = version.lines.find(
        (item) =>
          item.product_id === line.product_id &&
          item.supplier_quote_id === line.supplier_quote_id,
      );
      if (!existing) {
        throw new ApiError(422, 'VALIDATION_ERROR', '调整行不属于当前草稿');
      }
      return buildLineFromQuote(
        line.product_id,
        line.supplier_quote_id,
        line.quantity,
      );
    });
    version.total = {
      amount: amountString(
        version.lines.reduce(
          (sum, line) => sum + Number(line.amount.amount),
          0,
        ),
      ),
      currency: version.lines[0]?.currency ?? version.currency ?? 'CNY',
    };
    version.currency = version.total.currency;
  }
  if (payload.parameter_snapshot) {
    version.parameter_snapshot = payload.parameter_snapshot;
  }
  version.reason = payload.reason ?? version.reason;
  plan.updated_at = new Date().toISOString();
  updatePlanCurrentVersion(plan, version);
  rememberIdempotent(
    state,
    'plan-draft-edit',
    idempotencyKey,
    { versionId, payload },
    version,
  );
  saveState(state);
  return structuredClone(version);
}

export async function mockSubmitPlanVersion(
  token: string | undefined,
  versionId: string,
  payload: SubmitPlanVersionRequest,
  idempotencyKey?: string,
): Promise<PurchasePlanVersion> {
  await delay();
  requirePurchasingRole(token);
  const state = loadState();
  const replay = replayIdempotent<PurchasePlanVersion>(
    state,
    'plan-submit',
    idempotencyKey,
    { versionId, payload },
  );
  if (replay) return replay;
  const plan = state.plans.find((item) =>
    item.versions.some((version) => version.id === versionId),
  );
  if (!plan) {
    throw new ApiError(404, 'NOT_FOUND', '采购方案版本不存在');
  }
  const version = plan.versions.find((item) => item.id === versionId);
  if (!version) {
    throw new ApiError(404, 'NOT_FOUND', '采购方案版本不存在');
  }
  if (version.version_no !== payload.expected_version_no) {
    throw new ApiError(
      409,
      'VERSION_CONFLICT',
      '方案版本已变化，请刷新后重新提交',
    );
  }
  if (version.status !== 'draft') {
    throw new ApiError(409, 'STATE_CONFLICT', '只有草稿版本可以提交');
  }
  version.status = 'pending_confirmation';
  plan.status = 'pending_confirmation';
  plan.updated_at = new Date().toISOString();
  updatePlanCurrentVersion(plan, version);
  rememberIdempotent(
    state,
    'plan-submit',
    idempotencyKey,
    { versionId, payload },
    version,
  );
  saveState(state);
  return structuredClone(version);
}

export async function mockConfirmPlanVersion(
  token: string | undefined,
  versionId: string,
  payload: ConfirmPlanVersionRequest,
): Promise<ConfirmPlanResult> {
  await delay(600);
  requirePurchasingRole(token);
  const state = loadState();
  const replay = replayIdempotent<ConfirmPlanResult>(
    state,
    'plan-confirm',
    payload.idempotency_key,
    { versionId, payload },
  );
  if (replay) return replay;
  const plan = state.plans.find((item) =>
    item.versions.some((version) => version.id === versionId),
  );
  if (!plan) {
    throw new ApiError(404, 'NOT_FOUND', '采购方案版本不存在');
  }
  const version = plan.versions.find((item) => item.id === versionId);
  if (!version) {
    throw new ApiError(404, 'NOT_FOUND', '采购方案版本不存在');
  }
  if (version.version_no !== payload.expected_version_no) {
    throw new ApiError(
      409,
      'VERSION_CONFLICT',
      '方案版本已变化，旧确认失效，请刷新后使用最新版本',
    );
  }
  if (version.status !== 'pending_confirmation') {
    throw new ApiError(
      409,
      'STATE_CONFLICT',
      '只有待确认版本可以执行确认',
    );
  }
  const line = version.lines[0];
  if (!line?.supplier) {
    throw new ApiError(409, 'STATE_CONFLICT', '方案缺少供应商明细');
  }
  const orderId = newId('po');
  const executionId = newId('ex');
  const purchaseNo = `SF-PO-2026-${String(
    1000 + state.orders.length + 1,
  ).slice(-4)}`;
  const orderLines: PurchaseOrderLine[] = version.lines.map((item) => ({
    id: newId('pol'),
    product_id: item.product_id,
    product: item.product,
    supplier_quote_id: item.supplier_quote_id,
    quantity: item.quantity,
    received_qty: 0,
    unit_price: item.unit_price,
    amount: item.amount,
    currency: item.currency,
  }));
  const order: PurchaseOrderDetail = {
    id: orderId,
    purchase_no: purchaseNo,
    supplier: line.supplier,
    status: 'executing',
    total: version.total,
    confirmation_id: newId('cf'),
    created_at: new Date().toISOString(),
    plan_version_id: version.id,
    execution_id: executionId,
    supplier_confirmation: {
      status: 'pending',
      note: '已提交模拟供应商，等待回执',
    },
    simulated: true,
    lines: orderLines,
    receipts: [],
  };
  const execution: Execution = {
    id: executionId,
    action_type: 'purchase_execute',
    target_type: 'purchase_order',
    target_id: orderId,
    status: 'running',
    request_id: newId('req'),
    updated_at: new Date().toISOString(),
    simulated: true,
    source: 'demo_supplier',
  };
  version.status = 'executing';
  plan.status = 'confirmed';
  plan.updated_at = new Date().toISOString();
  updatePlanCurrentVersion(plan, version);
  state.orders.unshift(order);
  state.executions.unshift(execution);
  const result: ConfirmPlanResult = {
    confirmation_id: order.confirmation_id ?? newId('cf'),
    purchase_order_id: orderId,
    purchase_no: purchaseNo,
    execution_id: executionId,
    status: 'executing',
  };
  rememberIdempotent(
    state,
    'plan-confirm',
    payload.idempotency_key,
    { versionId, payload },
    result,
  );
  saveState(state);
  return structuredClone(result);
}

export async function mockListPurchaseOrders(
  token: string | undefined,
  filters: { status?: string; page?: number; page_size?: number } = {},
): Promise<Page<PurchaseOrder>> {
  await delay(300);
  const context = requireOps(token);
  if (context.store.id !== SUPPORTED_STORE_ID) return pageOf([]);
  const state = loadState();
  const items = state.orders
    .filter((order) => !filters.status || order.status === filters.status)
    .map(({ lines, receipts: _receipts, ...order }) => ({
      ...order,
      outstanding_qty: order.status === 'received' ? 0 :
        order.status === 'partially_received' ||
        (order.status === 'executing' && order.supplier_confirmation?.status === 'confirmed')
          ? lines.reduce((total, line) => total + Math.max(0, line.quantity - line.received_qty), 0)
          : undefined,
    }));
  return paged(items, filters.page, filters.page_size ?? 100);
}

export async function mockGetPurchaseOrderDetail(
  token: string | undefined,
  orderId: string,
): Promise<PurchaseOrderDetail> {
  await delay(280);
  const context = requireOps(token);
  if (context.store.id !== SUPPORTED_STORE_ID) {
    throw new ApiError(404, 'NOT_FOUND', '采购单不存在');
  }
  const state = loadState();
  const order = state.orders.find((item) => item.id === orderId);
  if (!order) {
    throw new ApiError(404, 'NOT_FOUND', '采购单不存在');
  }
  const projected = structuredClone(order);
  for (const receipt of projected.receipts) {
    for (const line of receipt.lines ?? []) {
      if (!line.id) continue;
      const shipped = state.shipments.flatMap((shipment) => shipment.lines ?? [])
        .filter((item) => item.purchase_receipt_line_id === line.id)
        .reduce((total, item) => total + item.quantity, 0);
      line.available_to_ship_qty = Math.max(0, line.quantity - shipped);
    }
  }
  return projected;
}

export async function mockCancelPurchaseOrder(
  token: string | undefined,
  orderId: string,
  reason: string,
  idempotencyKey?: string,
): Promise<PurchaseOrder> {
  await delay();
  requirePurchasingRole(token);
  const state = loadState();
  const replay = replayIdempotent<PurchaseOrder>(
    state,
    'po-cancel',
    idempotencyKey,
    { orderId, reason },
  );
  if (replay) return replay;
  if (!reason.trim()) {
    throw new ApiError(422, 'VALIDATION_ERROR', '取消原因不能为空');
  }
  const order = state.orders.find((item) => item.id === orderId);
  if (!order) {
    throw new ApiError(404, 'NOT_FOUND', '采购单不存在');
  }
  if (order.status !== 'confirmed' || order.receipts.length > 0) {
    throw new ApiError(
      409,
      'STATE_CONFLICT',
      '采购单已执行或已收货，不能取消',
    );
  }
  order.status = 'cancelled';
  if (order.execution_id) {
    const execution = state.executions.find(
      (item) => item.id === order.execution_id,
    );
    if (execution && ['pending', 'running'].includes(execution.status)) {
      execution.status = 'cancelled';
      execution.updated_at = new Date().toISOString();
    }
  }
  const { lines: _lines, receipts: _receipts, ...summary } = order;
  rememberIdempotent(
    state,
    'po-cancel',
    idempotencyKey,
    { orderId, reason },
    summary,
  );
  saveState(state);
  return structuredClone(summary);
}

export async function mockGetExecution(
  token: string | undefined,
  executionId: string,
): Promise<Execution> {
  await delay(260);
  const context = requireOps(token);
  if (context.store.id !== SUPPORTED_STORE_ID) {
    throw new ApiError(404, 'NOT_FOUND', '执行记录不存在');
  }
  const state = loadState();
  const execution = state.executions.find((item) => item.id === executionId);
  if (!execution) {
    throw new ApiError(404, 'NOT_FOUND', '执行记录不存在');
  }
  return structuredClone(execution);
}

export async function mockRecheckExecution(
  token: string | undefined,
  executionId: string,
  reason: string,
  idempotencyKey?: string,
): Promise<Execution> {
  await delay(650);
  requirePurchasingRole(token);
  const state = loadState();
  const replay = replayIdempotent<Execution>(
    state,
    'execution-recheck',
    idempotencyKey,
    { executionId, reason },
  );
  if (replay) return replay;
  if (!reason.trim()) {
    throw new ApiError(422, 'VALIDATION_ERROR', '核对原因不能为空');
  }
  const execution = state.executions.find((item) => item.id === executionId);
  if (!execution) {
    throw new ApiError(404, 'NOT_FOUND', '执行记录不存在');
  }
  if (execution.status !== 'unknown') {
    throw new ApiError(409, 'STATE_CONFLICT', '只有结果未知的执行可以核对');
  }
  execution.status = 'succeeded';
  execution.external_ref = 'SUP-RECHECK-2026-0061';
  execution.updated_at = new Date().toISOString();
  execution.error_code = undefined;
  execution.error_message = undefined;
  const order = state.orders.find((item) => item.id === execution.target_id);
  if (order) {
    order.status = 'executing';
    order.external_ref = execution.external_ref;
    order.supplier_confirmation = {
      status: 'confirmed',
      confirmed_at: new Date().toISOString(),
      note: '核对后确认供应商已接受采购单（模拟）',
    };
  }
  rememberIdempotent(
    state,
    'execution-recheck',
    idempotencyKey,
    { executionId, reason },
    execution,
  );
  saveState(state);
  return structuredClone(execution);
}

/** 仅 Mock 使用：按商品返回报价，供方案详情演示供应商比较。 */
export async function mockListSupplierQuotes(
  token: string | undefined,
  productId: string,
): Promise<Page<SupplierQuoteView>> {
  await delay(220);
  requireOps(token);
  const quotes = Object.values(MOCK_QUOTES).filter((quote) => {
    if (productId === 'ops_sp200f') return quote.id.includes('sp200f');
    if (productId === 'ops_bat100') return quote.id.includes('bat100');
    if (productId === 'ops_mppt20') return quote.id.includes('mppt20');
    if (productId === 'ops_inv1000') return quote.id.includes('inv1000');
    if (productId === 'ops_cbl10') return quote.id.includes('cbl10');
    if (productId === 'ops_sp300p') return quote.id.includes('sp300p');
    return false;
  });
  return pageOf(quotes);
}

function findLogisticsOrder(state: MockProcurementState, id: string): PurchaseOrderDetail {
  const order = state.orders.find((item) => item.id === id);
  if (!order) throw new ApiError(404, 'NOT_FOUND', '采购单不存在');
  return order;
}

export async function mockListPurchaseReceipts(token: string, orderId: string, page: number) {
  await delay(200);
  requirePurchasingRole(token);
  return paged(findLogisticsOrder(loadState(), orderId).receipts, page);
}

export async function mockCreatePurchaseReceipt(
  token: string,
  orderId: string,
  body: ReceiptRequest & { idempotency_key: string },
): Promise<ReceiptResult> {
  await delay();
  const context = requirePurchasingRole(token);
  const state = structuredClone(loadState());
  const key = body.idempotency_key;
  const request = { orderId, body };
  const replay = replayIdempotent<ReceiptResult>(state, 'receipt', key, request);
  if (replay) return replay;
  const order = findLogisticsOrder(state, orderId);
  if (['received', 'cancelled', 'failed', 'unknown', 'closed'].includes(order.status)) {
    throw new ApiError(409, 'STATE_CONFLICT', '采购单当前状态不能登记收货');
  }
  const receipt: PurchaseReceipt = {
    id: newId('receipt'), receipt_no: newId('RC').slice(0, 32).toUpperCase(),
    status: 'posted', received_at: body.received_at, source: 'demo',
    created_by_employee_id: context.employeeId, lines: [],
  };
  const now = new Date().toISOString();
  const result: ReceiptResult = { receipt_id: receipt.id, status: 'posted', inventory_updated: true, lines: [] };
  for (const entry of body.lines) {
    const line = order.lines.find((item) => item.id === entry.purchase_order_line_id);
    if (!line || !Number.isSafeInteger(entry.quantity) || entry.quantity < 1 || !entry.batch_no) {
      throw new ApiError(422, 'VALIDATION_ERROR', '请填写有效的采购明细、批次和实收数量');
    }
    if ([...order.receipts.flatMap((item) => item.lines ?? []), ...(receipt.lines ?? [])].some(
      (item) => item.purchase_order_line_id === line.id && item.batch_no === entry.batch_no
    )) {
      throw new ApiError(409, 'DUPLICATE_ACTION', '该采购明细的收货批次已登记，请核对收货记录');
    }
    const overQty = Math.max(0, entry.quantity - Math.max(0, line.quantity - line.received_qty));
    if (overQty && !entry.over_receipt_reason?.trim()) {
      throw new ApiError(409, 'OVER_RECEIPT_REQUIRES_CONFIRMATION', '实收超过采购未收数量，需要运营确认');
    }
    if (overQty && !receipt.confirmation_id) receipt.confirmation_id = newId('cf_over_receipt');
    line.received_qty += entry.quantity;
    receipt.lines?.push({
      id: newId('rcl'), purchase_order_line_id: line.id, product_id: line.product_id,
      quantity: entry.quantity, batch_no: entry.batch_no, over_receipt_qty: overQty,
      discrepancy_type: overQty ? 'over' : undefined,
      note: overQty ? entry.over_receipt_reason : undefined, confirmation_id: overQty ? receipt.confirmation_id : undefined,
    });
    result.lines.push({
      purchase_order_line_id: line.id, received_qty: entry.quantity,
      cumulative_received_qty: line.received_qty, over_receipt_qty: overQty,
    });
    let balance = state.inventory.find((item) => item.product_id === line.product_id);
    if (!balance) {
      balance = { product_id: line.product_id, product: line.product, source: 'demo',
        data_as_of: now, available_qty: 0, on_hand_qty: 0, reserved_qty: 0 };
      state.inventory.push(balance);
    }
    balance.available_qty += entry.quantity;
    balance.on_hand_qty += entry.quantity;
    balance.data_as_of = now;
    balance.version = (balance.version ?? 0) + 1;
  }
  result.confirmation_id = receipt.confirmation_id;
  order.status = order.lines.every((line) => line.received_qty >= line.quantity) ? 'received' : 'partially_received';
  order.receipts.unshift(receipt);
  rememberIdempotent(state, 'receipt', key, request, result);
  saveState(state);
  return structuredClone(result);
}

function findShipment(token: string, id: string): ShipmentDetail {
  const { store } = requireOps(token);
  const shipment = store.id === SUPPORTED_STORE_ID ? loadState().shipments.find((item) => item.id === id) : undefined;
  if (!shipment) throw new ApiError(404, 'NOT_FOUND', '货件不存在');
  return shipment;
}

export async function mockGetShipmentDetail(token: string, id: string): Promise<ShipmentDetail> {
  await delay(230);
  return withShipmentQuantities(findShipment(token, id));
}

export async function mockGetShipmentTimeline(token: string, id: string): Promise<ShipmentTimeline> {
  await delay(280);
  const shipment = findShipment(token, id);
  const events: LogisticsEvent[] = shipment.status === 'shipped' ? [{
    id: shipment.id, event_type: 'shipped', occurred_at: shipment.data_as_of,
    quantity: shipment.shipped_qty, source: 'demo',
  }] : [];
  const timeline = structuredClone(mockShipmentTimelines[id] ?? { events, timeline: [], delay_reasons: [] });
  timeline.events = [...(timeline.events ?? []), ...(loadState().shipmentEvents[id] ?? [])];
  return timeline;
}

function withShipmentQuantities(shipment: ShipmentDetail): ShipmentDetail {
  const copy = structuredClone(shipment);
  const lines = copy.lines ?? [];
  if (lines.length === 1 && lines[0].shipped_qty == null && copy.shipped_qty != null &&
      (copy.fba_received_qty ?? 0) <= copy.shipped_qty) {
    lines[0].shipped_qty = copy.shipped_qty;
    lines[0].received_qty = copy.fba_received_qty ?? 0;
  }
  copy.can_edit_quantities = lines.length > 0 && lines.every((line) =>
    line.id && line.shipped_qty != null && line.received_qty != null);
  return copy;
}

export async function mockCreateShipment(
  token: string, body: ShipmentCreateRequest, key: string,
): Promise<Shipment> {
  await delay();
  requirePurchasingRole(token);
  const state = structuredClone(loadState());
  const replay = replayIdempotent<Shipment>(state, 'shipment-create', key, body);
  if (replay) return replay;
  const shipment: ShipmentDetail = {
    id: newId('shipment'), shipment_no: newId('SF-SHP').slice(0, 32).toUpperCase(),
    store: MOCK_ORDERS[0].store, marketplace: 'US', status: 'created', channel: body.channel,
    route: body.route, eta_date: body.eta_date, source: 'demo', simulated: true, data_as_of: new Date().toISOString(),
    can_edit_quantities: true, lines: [], planned_qty: 0, fba_receipts: [], shipped_qty: 0,
    in_transit_qty: 0, fba_received_qty: 0, fulfillable_qty: 0, difference_qty: 0,
  };
  for (const entry of body.lines) {
    if (!Number.isSafeInteger(entry.quantity) || entry.quantity < 1 || !entry.batch_no) {
      throw new ApiError(422, 'VALIDATION_ERROR', '请填写有效的计划数量和批次');
    }
    const balance = state.inventory.find((item) => item.product_id === entry.product_id);
    if (!balance) throw new ApiError(404, 'NOT_FOUND', '国内库存不存在');
    shipment.lines?.push({ id: newId('shipline'), product: balance.product, ...entry, shipped_qty: 0, received_qty: 0 });
    shipment.planned_qty = (shipment.planned_qty ?? 0) + entry.quantity;
  }
  state.shipments.unshift(shipment);
  rememberIdempotent(state, 'shipment-create', key, body, shipment);
  saveState(state);
  return structuredClone(shipment);
}

export async function mockUpdateShipmentQuantities(
  token: string, id: string, body: ShipmentQuantitiesRequest, key: string,
): Promise<ShipmentDetail> {
  await delay();
  requirePurchasingRole(token);
  const state = structuredClone(loadState());
  const request = { id, body };
  const replay = replayIdempotent<ShipmentDetail>(state, 'shipment-quantities', key, request);
  if (replay) return replay;
  const index = state.shipments.findIndex((shipment) => shipment.id === id);
  if (index < 0) throw new ApiError(404, 'NOT_FOUND', '货件不存在');
  const shipment = withShipmentQuantities(state.shipments[index]);
  const lines = shipment.lines ?? [];
  if (shipment.data_as_of !== body.expected_updated_at || !shipment.can_edit_quantities ||
      body.lines.length !== lines.length || new Set(body.lines.map((line) => line.line_id)).size !== lines.length) {
    throw new ApiError(409, 'VERSION_CONFLICT', '货件已变化，请刷新后重试');
  }
  const now = new Date().toISOString();
  let planned = 0;
  let shipped = 0;
  let received = 0;
  for (const entry of body.lines) {
    const line = lines.find((item) => item.id === entry.line_id);
    if (!line || entry.planned_qty < 1 || ![entry.planned_qty, entry.shipped_qty, entry.received_qty].every(Number.isSafeInteger) ||
        entry.received_qty < 0 || entry.received_qty > entry.shipped_qty || entry.shipped_qty > entry.planned_qty) {
      throw new ApiError(422, 'VALIDATION_ERROR', '数量须满足接收 ≤ 已发 ≤ 计划');
    }
    const sentDelta = entry.shipped_qty - (line.shipped_qty ?? 0);
    if (sentDelta) {
      const balance = state.inventory.find((item) => item.product_id === line.product_id);
      if (!balance || balance.available_qty < sentDelta) {
        throw new ApiError(409, 'INSUFFICIENT_STOCK', '发运数量超过国内可调拨量', { available_qty: balance?.available_qty ?? 0 });
      }
      balance.available_qty -= sentDelta;
      balance.on_hand_qty -= sentDelta;
      balance.data_as_of = now;
      balance.version = (balance.version ?? 0) + 1;
    }
    const receivedDelta = entry.received_qty - (line.received_qty ?? 0);
    if (receivedDelta) {
      let snapshot = state.fba.find((item) => item.product_id === line.product_id && item.marketplace === 'US');
      if (!snapshot) {
        snapshot = { product_id: line.product_id, marketplace: 'US', fulfillable_qty: 0,
          reserved_qty: 0, inbound_qty: 0, data_as_of: now, source: 'demo' };
        state.fba.push(snapshot);
      }
      if (snapshot.fulfillable_qty + receivedDelta < 0) {
        throw new ApiError(409, 'STATE_CONFLICT', '调整后的 FBA 可售库存不足');
      }
      snapshot.fulfillable_qty += receivedDelta;
      snapshot.data_as_of = now;
    }
    line.quantity = entry.planned_qty;
    line.shipped_qty = entry.shipped_qty;
    line.received_qty = entry.received_qty;
    planned += entry.planned_qty;
    shipped += entry.shipped_qty;
    received += entry.received_qty;
  }
  Object.assign(shipment, {
    planned_qty: planned, shipped_qty: shipped, fba_received_qty: received, fulfillable_qty: received,
    in_transit_qty: shipped - received, eta_date: body.eta_date ?? shipment.eta_date, data_as_of: now,
    dispatched_on: shipped ? body.dispatched_on ?? shipment.dispatched_on ?? now.slice(0, 10) : null,
    available_on: received === planned ? body.available_on ?? shipment.available_on ?? now.slice(0, 10) : null,
    status: !shipped ? 'created' : shipped > received ? 'in_transit' : received === planned ? 'fulfillable' : 'fba_received',
  });
  state.shipments[index] = shipment;
  (state.shipmentEvents[id] ??= []).push({
    id: newId('update'), event_type: 'quantity_update', occurred_at: now, source: 'manual',
    details: { note: `计划 ${planned} 件，已发 ${shipped} 件，接收 ${received} 件` },
  });
  rememberIdempotent(state, 'shipment-quantities', key, request, shipment);
  saveState(state);
  return structuredClone(shipment);
}
