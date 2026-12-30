import type {
  DailySales,
  FbaInventorySnapshot,
  InventoryBalance,
  OpsProductSummary,
  ReplenishmentAlert,
  ReplenishmentRule,
} from '../../api/opsProcurementTypes';

export interface InventoryRow {
  id: string;
  product: OpsProductSummary;
  balance?: InventoryBalance;
  fbaSnapshots: FbaInventorySnapshot[];
  latestSale?: DailySales;
  alert?: ReplenishmentAlert;
  rule?: ReplenishmentRule;
}

const ACTIVE_ALERT_STATUSES = new Set([
  'open',
  'acknowledged',
  'deferred',
  'processing',
]);

const RISK_RANK: Record<string, number> = {
  urgent: 5,
  high: 4,
  medium: 3,
  observe: 2,
  watch: 2,
  none: 1,
};

function riskRank(level?: string): number {
  if (!level) return 0;
  return RISK_RANK[level] ?? 0;
}

export function isActiveReplenishmentAlert(alert: ReplenishmentAlert): boolean {
  return ACTIVE_ALERT_STATUSES.has(alert.status);
}

export function compareReplenishmentPriority(
  left?: ReplenishmentAlert,
  right?: ReplenishmentAlert,
): number {
  const severity = riskRank(right?.risk_level) - riskRank(left?.risk_level);
  if (severity) return severity;
  if (!left || !right) return Number(Boolean(right)) - Number(Boolean(left));

  const leftDate = left.latest_order_date || '9999-12-31';
  const rightDate = right.latest_order_date || '9999-12-31';
  return leftDate.localeCompare(rightDate);
}

export function mergeInventoryRows({
  products,
  balances,
  fbaSnapshots,
  dailySales,
  alerts,
  rules,
}: {
  products: OpsProductSummary[];
  balances: InventoryBalance[];
  fbaSnapshots: FbaInventorySnapshot[];
  dailySales: DailySales[];
  alerts: ReplenishmentAlert[];
  rules: ReplenishmentRule[];
}): InventoryRow[] {
  const balanceMap = new Map(
    balances.map((balance) => [balance.product_id, balance]),
  );
  const fbaMap = new Map<string, FbaInventorySnapshot[]>();
  for (const snapshot of fbaSnapshots) {
    const list = fbaMap.get(snapshot.product_id) ?? [];
    list.push(snapshot);
    fbaMap.set(snapshot.product_id, list);
  }
  const salesMap = new Map<string, DailySales>();
  for (const sale of dailySales) {
    const current = salesMap.get(sale.product_id);
    if (
      !current ||
      sale.stat_date > current.stat_date ||
      (sale.stat_date === current.stat_date &&
        sale.data_as_of > current.data_as_of)
    ) {
      salesMap.set(sale.product_id, sale);
    }
  }
  const alertMap = new Map<string, ReplenishmentAlert>();
  for (const alert of alerts) {
    if (!isActiveReplenishmentAlert(alert)) continue;
    const current = alertMap.get(alert.product.id);
    if (!current || compareReplenishmentPriority(alert, current) < 0) {
      alertMap.set(alert.product.id, alert);
    }
  }
  const ruleMap = new Map(rules.filter((rule) => rule.status === 'active' || !rule.status).map((rule) => [rule.product_id, rule]));

  return products.map((product) => ({
    id: product.id,
    product,
    balance: balanceMap.get(product.id),
    fbaSnapshots: (fbaMap.get(product.id) ?? []).sort((a, b) =>
      a.marketplace.localeCompare(b.marketplace),
    ),
    latestSale: salesMap.get(product.id),
    alert: alertMap.get(product.id),
    rule: ruleMap.get(product.id),
  }));
}

export function filterInventoryRows(
  rows: InventoryRow[],
  keyword: string,
  riskLevel: string,
): InventoryRow[] {
  const normalized = keyword.trim().toLowerCase();
  return rows.filter((row) => {
    if (normalized) {
      const haystack = `${row.product.internal_sku} ${row.product.title}`.toLowerCase();
      if (!haystack.includes(normalized)) return false;
    }
    if (riskLevel && row.alert?.risk_level !== riskLevel) return false;
    return true;
  }).sort((left, right) =>
    compareReplenishmentPriority(left.alert, right.alert) ||
    left.product.internal_sku.localeCompare(right.product.internal_sku) ||
    left.id.localeCompare(right.id),
  );
}

export function latestDataTime(row: InventoryRow): string | undefined {
  const candidates = [
    row.balance?.data_as_of,
    row.latestSale?.data_as_of,
    ...row.fbaSnapshots.map((snapshot) => snapshot.data_as_of),
  ].filter((value): value is string => Boolean(value));
  if (candidates.length === 0) return undefined;
  return candidates.sort().at(-1);
}

export function fbaSummary(row: InventoryRow): string {
  if (row.fbaSnapshots.length === 0) return '—';
  return row.fbaSnapshots
    .map((snapshot) => `${snapshot.marketplace} ${snapshot.fulfillable_qty}`)
    .join(' / ');
}

export function shipmentLineSummary(
  lines: Array<{ product?: { internal_sku: string }; quantity: number }> = [],
): string {
  if (lines.length === 0) return '明细未返回';
  return lines
    .map(
      (line) =>
        `${line.product?.internal_sku ?? '未知 SKU'} × ${line.quantity}`,
    )
    .join('；');
}
