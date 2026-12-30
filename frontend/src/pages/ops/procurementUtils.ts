import { ApiError } from '../../api/client';
import type { Money } from '../../api/homeTypes';
import type {
  Execution,
  PurchaseOrder,
  PurchasePlan,
  PurchasePlanVersion,
  ReplenishmentCalculation,
  ReplenishmentRule,
  SupplierConfirmation,
} from '../../api/opsProcurementTypes';

export interface StatusPresentation {
  label: string;
  className: string;
}

export function formatMoney(money?: Money | null): string {
  if (!money) return '—';
  const amount = Number(money.amount);
  if (!Number.isFinite(amount)) return `${money.currency} ${money.amount}`;
  try {
    return new Intl.NumberFormat('zh-CN', {
      style: 'currency',
      currency: money.currency,
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(amount);
  } catch {
    return `${money.currency} ${money.amount}`;
  }
}

export function isPurchaseOrderExecution(execution: Execution | null | undefined, orderId: string, executionId?: string) {
  return Boolean(execution && execution.target_type === 'purchase_order' && execution.target_id === orderId &&
    (!executionId || execution.id === executionId));
}

export function describeProcurementError(error: unknown): string {
  if (!(error instanceof ApiError)) return '请求未完成，请稍后重试';
  if (error.code === 'VERSION_CONFLICT') {
    return '方案版本已变化或确认已失效。请刷新后基于最新版本重新提交。';
  }
  if (error.code === 'IDEMPOTENCY_CONFLICT') {
    return '同一幂等键被用于不同请求。请刷新后重新发起。';
  }
  if (error.code === 'STATE_CONFLICT') {
    return `${error.message}。请刷新当前状态后重试。`;
  }
  if (error.code === 'CONFIRMATION_REQUIRED') {
    return '缺少高风险操作确认。请重新打开确认卡并完成二次确认。';
  }
  if (error.status === 0) {
    return `${error.message}。请求未确认成功，请先刷新方案或执行状态，避免重复提交。`;
  }
  return error.message;
}

function formatSnapshotDate(key: string, value: string): string {
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value.replaceAll('-', '/');
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  if (key === 'data_as_of' || key.includes('_at')) {
    return date.toLocaleString('zh-CN', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
  }
  return date.toLocaleDateString('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
}

export function formatQuantity(value?: number): string {
  return typeof value === 'number'
    ? new Intl.NumberFormat('zh-CN').format(value)
    : '—';
}

export function getPlanStatus(status: string): StatusPresentation {
  switch (status) {
    case 'draft':
      return { label: '草稿', className: 'tag gray' };
    case 'pending_confirmation':
      return { label: '待确认', className: 'tag warn' };
    case 'confirmed':
      return { label: '已确认', className: 'tag info' };
    case 'executing':
      return { label: '执行中', className: 'tag info' };
    case 'executed':
      return { label: '已执行', className: 'tag ok' };
    case 'failed':
      return { label: '执行失败', className: 'tag bad' };
    case 'unknown':
      return { label: '结果未知', className: 'tag bad' };
    case 'cancelled':
      return { label: '已取消', className: 'tag gray' };
    case 'superseded':
      return { label: '已替代', className: 'tag gray' };
    default:
      return { label: status || '状态未知', className: 'tag gray' };
  }
}

export function getVersionStatus(status: string): StatusPresentation {
  return getPlanStatus(status);
}

export function getOrderStatus(status: string): StatusPresentation {
  switch (status) {
    case 'confirmed':
      return { label: '已确认', className: 'tag info' };
    case 'executing':
      return { label: '执行中', className: 'tag info' };
    case 'partially_received':
      return { label: '部分收货', className: 'tag warn' };
    case 'received':
      return { label: '已收货', className: 'tag ok' };
    case 'failed':
      return { label: '执行失败', className: 'tag bad' };
    case 'unknown':
      return { label: '结果未知', className: 'tag bad' };
    case 'cancelled':
      return { label: '已取消', className: 'tag gray' };
    default:
      return { label: status || '状态未知', className: 'tag gray' };
  }
}

export function getExecutionStatus(status: string): StatusPresentation {
  switch (status) {
    case 'pending':
      return { label: '待提交给供应商', className: 'tag gray' };
    case 'running':
    case 'executing':
      return { label: '提交中', className: 'tag info' };
    case 'succeeded':
      return { label: '提交成功', className: 'tag ok' };
    case 'failed':
      return { label: '提交失败', className: 'tag bad' };
    case 'unknown':
      return { label: '结果未知', className: 'tag bad' };
    case 'cancelled':
      return { label: '已取消', className: 'tag gray' };
    default:
      return { label: status || '状态未知', className: 'tag gray' };
  }
}

export function getSupplierConfirmationStatus(
  confirmation?: SupplierConfirmation,
): StatusPresentation {
  if (!confirmation) {
    return { label: '接口未返回', className: 'tag gray' };
  }
  switch (confirmation.status) {
    case 'confirmed':
      return { label: '供应商已确认', className: 'tag ok' };
    case 'pending':
      return { label: '等待供应商确认', className: 'tag warn' };
    case 'failed':
      return { label: '供应商确认失败', className: 'tag bad' };
    default:
      return {
        label: confirmation.status || '供应商状态未知',
        className: 'tag gray',
      };
  }
}

export function formatSupplierConfirmation(
  confirmation?: SupplierConfirmation,
): string {
  if (!confirmation) return '接口未返回供应商回执';
  return confirmation.note || getSupplierConfirmationStatus(confirmation).label;
}

export function getSafetyBasis(rule: ReplenishmentRule): string {
  if (typeof rule.safety_stock_qty === 'number') {
    return `安全库存 ${rule.safety_stock_qty} 件`;
  }
  if (typeof rule.safety_days === 'number') {
    return `安全天数 ${rule.safety_days} 天`;
  }
  return '未配置安全口径';
}

export function buildPlanPath(planId: string): string {
  return `/ops/purchase/${encodeURIComponent(planId)}`;
}

export function buildOrderPath(orderId: string): string {
  return `/ops/purchase-orders/${encodeURIComponent(orderId)}`;
}

export function getCurrentVersion(
  plan: Pick<PurchasePlan, 'current_version' | 'current_version_no'>,
  versions?: PurchasePlanVersion[],
): PurchasePlanVersion | undefined {
  if (plan.current_version) return plan.current_version;
  if (!versions) return undefined;
  return versions.find(
    (version) => version.version_no === plan.current_version_no,
  );
}

export function isPlanActionable(plan: Pick<PurchasePlan, 'status'>): boolean {
  return [
    'draft',
    'pending_confirmation',
    'confirmed',
    'failed',
    'unknown',
  ].includes(plan.status);
}

export function isOrderCancellable(order: Pick<PurchaseOrder, 'status'>): boolean {
  return order.status === 'confirmed';
}

export function isExecutionUnknown(execution?: Execution | null): boolean {
  return execution?.status === 'unknown';
}

const SNAPSHOT_LABELS: Record<string, string> = {
  daily_sales_avg: '日均有效销量',
  average_daily_sales: '日均有效销量',
  domestic_available_qty: '国内可调拨库存',
  fba_fulfillable_qty: 'FBA 可履约库存',
  fba_source: 'FBA 库存来源',
  domestic_source: '国内库存来源',
  sales_sources: '销量来源',
  supply_events: '预计供给',
  domestic_available_date: '国内库存预计海外可售',
  horizon_end_date: '本次预计缺口计算至',
  new_purchase_available_date: '今天采购预计海外可售',
  configured_lead_time_days: '配置补货周期',
  lead_time_source: '补货周期依据',
  procurement_timing: '采购到国内仓',
  transport_timing: '国内发运到海外可售',
  missing_inputs: '缺少的数据',
  data_quality: '数据状态',
  marketplace: '站点',
  rule_version: '补货规则版本',
  quantity_gap: '预计缺口',
  sales_sample_days: '销量记录天数',
  projected_available_qty: '预计可用库存',
  quote_required: '待补供应商报价',
  formula_version: '计算公式版本',
  sales_window_days: '销量回看天数',
  valid_sample_days: '有效样本天数',
  available_qty: '可用库存',
  incoming_qty: '在途供给',
  incoming_eta: '在途 ETA',
  lead_time_days: '补货周期',
  planning_days: '计划周期',
  safety_days: '安全天数',
  safety_stock_qty: '安全库存数量',
  moq: '起订量',
  carton_qty: '装箱数量',
  quote_unit_price: '报价单价',
  quote_currency: '报价币种',
  target_qty: '目标库存',
  net_gap_qty: '总量缺口',
  rounded_suggested_qty: '整箱建议量',
  risk_date: '风险日期',
  latest_order_date: '最迟下单日期',
  risk_level: '风险等级',
  rounding: '取整说明',
  data_as_of: '数据截至时间',
};

const STOCK_AND_SALES_SOURCES: Record<string, string> = {
  demo: '预置数据', imported: '导入记录', platform: '平台数据', ledger: '库存台账',
};

const MEASURED_QUANTITIES = new Set([
  'safety_stock_qty', 'average_daily_sales', 'daily_sales_avg', 'projected_available_qty',
]);
const quantityDisplay = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 3 });

function formatSnapshotValue(value: unknown): string {
  if (value === null || value === undefined || value === '') return '—';
  if (typeof value === 'string' || typeof value === 'number') {
    return String(value);
  }
  if (typeof value === 'boolean') return value ? '是' : '否';
  return JSON.stringify(value);
}

export function snapshotToRows(
  snapshot: Record<string, unknown> | undefined,
): Array<{ key: string; label: string; value: string }> {
  if (!snapshot) return [];
  return Object.entries(snapshot).map(([key, value]) => {
    let displayValue = formatSnapshotValue(value);
    if (MEASURED_QUANTITIES.has(key) && /^-?\d+(?:\.\d+)?$/.test(displayValue) && Number.isFinite(Number(displayValue))) {
      displayValue = quantityDisplay.format(Number(displayValue));
    } else if (key === 'data_quality') {
      displayValue = ({ incomplete: '待补充', ready: '已齐全' }[displayValue] ?? displayValue);
    } else if (key === 'fba_source' || key === 'domestic_source') {
      displayValue = STOCK_AND_SALES_SOURCES[displayValue] ?? displayValue;
    } else if (key === 'sales_sources' && Array.isArray(value)) {
      displayValue = value.map((source) => STOCK_AND_SALES_SOURCES[String(source)] ?? String(source)).join('、') || '—';
    } else if (key === 'missing_inputs' && Array.isArray(value)) {
      displayValue = value.join('、') || '无';
    } else if (key === 'lead_time_source') {
      displayValue = ({
        historical: '采购最长用时 + 最慢运输方式用时',
        fallback: '历史样本不足，采用配置值',
        manual: '手工指定',
      } as Record<string, string>)[displayValue] ?? displayValue;
    } else if (key === 'procurement_timing' && value && typeof value === 'object' && 'days' in value && 'samples' in value) {
      displayValue = `最长 ${value.days} 天 · ${value.samples} 笔采购`;
    } else if (key === 'transport_timing' && Array.isArray(value)) {
      displayValue = value.map(({ channel, days, samples }) => `${channel}最长 ${days} 天（${samples} 票）`).join('、');
    } else if (['lead_time_days', 'planning_days', 'configured_lead_time_days'].includes(key) && typeof value === 'number') {
      displayValue = `${value} 天`;
    } else if (key === 'supply_events' && Array.isArray(value)) {
      const sources: Record<string, string> = {
        domestic_available: '国内可调拨', shipment_in_transit: '发运在途', purchase_pending: '采购未收',
      };
      const reasons: Record<string, string> = {
        outside_horizon: '晚于计算范围，未计入', missing_date: '待填预计日期，未计入', expired: '日期或记录已过期，未计入',
      };
      displayValue = value.map(({ available_date, quantity, source, basis }) =>
        [sources[source], available_date ? formatSnapshotDate('available_date', available_date) : undefined,
          formatQuantity(quantity) + ' 件', reasons[basis]].filter(Boolean).join(' · ')).join('，') || '—';
    } else if (key === 'risk_level') {
      displayValue =
        {
          urgent: '紧急',
          high: '高',
          medium: '中',
          observe: '观察',
          watch: '观察',
          none: '正常',
        }[displayValue] ?? displayValue;
    } else if (
      typeof value === 'string' &&
      (key.endsWith('_date') || key === 'data_as_of')
    ) {
      displayValue = formatSnapshotDate(key, value);
    }
    return {
      key,
      label: SNAPSHOT_LABELS[key] ?? key,
      value: displayValue,
    };
  });
}

export function calculationRows(
  calculation: ReplenishmentCalculation | null,
): Array<{ key: string; label: string; value: string }> {
  if (!calculation) return [];
  const keys = new Set([
    ...Object.keys(calculation.inputs_snapshot ?? {}),
    ...Object.keys(calculation.result_snapshot ?? {}),
  ]);
  const merged: Record<string, unknown> = {};
  for (const key of keys) {
    merged[key] =
      calculation.result_snapshot?.[key] ??
      calculation.inputs_snapshot?.[key];
  }
  return snapshotToRows(merged);
}

export function getVersionLinesLabel(version?: PurchasePlanVersion): string {
  if (!version) return '暂无版本';
  return `v${version.version_no} · ${version.lines.length} 行 · ${formatMoney(
    version.total,
  )}`;
}
