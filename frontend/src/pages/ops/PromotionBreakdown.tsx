const groups = [
  ['hold', '暂缓促销'],
  ['check', '待核对'],
  ['candidate', '可进一步评估'],
] as const;

type Status = typeof groups[number][0];

export interface Promotion {
  counts: Record<Status, number>;
  conflicts: number;
  rows: {
    sku: string;
    title: string;
    status: Status;
    conflict: boolean;
    sales: string;
    inventory: string;
    logistics: string;
    action: string;
  }[];
}

export function PromotionBreakdown({ promotion }: { promotion: Promotion }) {
  if (!promotion.rows.length) return null;
  return <section className="sf-promotion" aria-label="促销选品">
    <header><b>按商品核对</b><small>仅供评估，未创建活动</small></header>
    {groups.map(([status, label]) => {
      const count = promotion.counts[status];
      if (!count) return null;
      const rows = promotion.rows.filter(row => row.status === status);
      return <details key={status}>
        <summary><b data-status={status}>{label} · {count} 个 SKU</b>
          <small>{rows.length < count ? '展示前 ' + rows.length + ' 个' : '查看依据'}</small>
        </summary>
        {rows.map(row => <article key={row.sku}>
          <div><b>{row.title}</b> <small>{row.sku}</small>
            {row.conflict && <strong>销量增长，供货有风险</strong>}
          </div>
          <dl>
            <dt>销量</dt><dd>{row.sales}</dd>
            <dt>库存</dt><dd>{row.inventory}</dd>
            <dt>物流</dt><dd>{row.logistics}</dd>
          </dl>
          <div>{row.action}</div>
        </article>)}
      </details>;
    })}
  </section>;
}
