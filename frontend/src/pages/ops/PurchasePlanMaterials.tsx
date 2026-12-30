import type { PurchasePlanLine } from '../../api/opsProcurementTypes';
import { StateFeedback } from '../../components/StateFeedback';
import { formatMoney, formatQuantity, snapshotToRows } from './procurementUtils';
import { formatDate } from './workbenchUtils';

export function QuotedPlanLine({ line }: { line: PurchasePlanLine }) {
  const quoteLabel = line.quote_no ?? (line.quote_version ? '报价 v' + line.quote_version : '');
  return <article className="sf-plan-line">
    <div className="sf-plan-line-head">
      <div>
        <h3>{line.product?.title ?? line.product?.internal_sku ?? '采购商品'}</h3>
        <div className="sf-plan-line-meta">
          <span>{line.product?.internal_sku ?? line.product_id}</span>
          <span>{line.supplier?.name ?? '供应商资料未返回'}</span>
          {quoteLabel && <span>{quoteLabel}</span>}
          {line.quote_source === 'demo' && <span className="tag gray">预置报价</span>}
          {line.quote_status && line.quote_status !== 'active' && <span className="tag bad">报价不可用</span>}
        </div>
      </div>
      <dl className="sf-plan-line-amount"><div><dt>小计</dt><dd>{formatMoney(line.amount)}</dd></div></dl>
    </div>
    <dl className="sf-plan-line-fields">
      <div><dt>采购数量</dt><dd>{formatQuantity(line.quantity)} 件</dd></div>
      <div><dt>报价单价</dt><dd>{formatMoney(line.unit_price)} / 件</dd></div>
      <div><dt>起订量 / 每箱</dt><dd>{formatQuantity(line.moq)} 件 / {formatQuantity(line.carton_qty)} 件</dd></div>
      <div><dt>采购交期</dt><dd>{line.lead_time_days == null ? '—' : line.lead_time_days + ' 天'}</dd></div>
      <div><dt>报价有效期</dt><dd>{formatDate(line.quote_valid_to)}</dd></div>
      {line.expected_available_date && <div><dt>预计可用日期</dt><dd>{formatDate(line.expected_available_date)}</dd></div>}
    </dl>
  </article>;
}

const SNAPSHOT_SECTIONS = [
  { title: '库存与销量', keys: [
    'quantity_gap', 'net_gap_qty', 'available_qty', 'fba_fulfillable_qty', 'domestic_available_qty', 'incoming_qty',
    'supply_events', 'horizon_end_date', 'sales_sample_days', 'sales_window_days', 'valid_sample_days', 'average_daily_sales',
    'daily_sales_avg', 'projected_available_qty',
  ] },
  { title: '补货参数', keys: [
    'safety_stock_qty', 'lead_time_days', 'planning_days', 'lead_time_source', 'procurement_timing',
    'transport_timing', 'new_purchase_available_date', 'safety_days', 'risk_date', 'latest_order_date', 'risk_level',
    'target_qty', 'moq', 'carton_qty', 'rounded_suggested_qty', 'rounding',
  ] },
];

export function PlanCalculationSnapshot({ snapshot }: { snapshot?: Record<string, unknown> }) {
  const rows = snapshotToRows(snapshot).filter((row) => row.key !== 'quote_required');
  if (!rows.length) return <StateFeedback kind="empty" compact title="暂无计算依据" />;
  const byKey = new Map(rows.map((row) => [row.key, row]));
  const sections = SNAPSHOT_SECTIONS.map(({ title, keys }) => ({
    title, fields: keys.flatMap((key) => {
      const row = byKey.get(key);
      return row ? [row] : [];
    }),
  }));
  const assigned = new Set(SNAPSHOT_SECTIONS.flatMap(({ keys }) => keys));
  const metadata = rows.filter((row) => !assigned.has(row.key));
  return <div className="sf-plan-evidence">
    {sections.some(({ fields }) => fields.length > 0) && <div className="sf-plan-snapshot">
      {sections.filter(({ fields }) => fields.length).map(({ title, fields }) => <section key={title}>
        <h3>{title}</h3>
        <SnapshotFields fields={fields} />
      </section>)}
    </div>}
    {!!metadata.length && <details className="sf-plan-evidence-meta">
      <summary>数据来源与版本</summary>
      <SnapshotFields fields={metadata} />
    </details>}
  </div>;
}

function SnapshotFields({ fields }: { fields: ReturnType<typeof snapshotToRows> }) {
  return <dl className="sf-plan-evidence-fields">
    {fields.map(({ key, label, value }) => <div key={key}><dt>{label}</dt><dd>{value}</dd></div>)}
  </dl>;
}
