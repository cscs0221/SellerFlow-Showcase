import { ArrowRightOutlined, BarChartOutlined } from '@ant-design/icons';
import { Pagination, Select } from 'antd';
import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import type { EmployeeStore } from '../../api/types';
import { StateFeedback } from '../../components/StateFeedback';
import { LogisticsFeedback, type useLogisticsQuery } from './LogisticsCommon';
import { formatKnowledgeTime } from './knowledgeUtils';
import { logisticsSource } from './logisticsUtils';
import { type loadWorkbenchSales, shopSalesDays, summarizeShopSales } from './workbenchSales';

const SALES_PAGE_SIZE = 6;
const number = new Intl.NumberFormat('zh-CN');

type SalesQuery = ReturnType<typeof useLogisticsQuery<Awaited<ReturnType<typeof loadWorkbenchSales>>>>;

export function OpsWorkbenchSales({ query, store }: { query: SalesQuery; store: EmployeeStore }) {
  const [selectedDay, setSelectedDay] = useState('');
  const [page, setPage] = useState(1);
  const days = useMemo(() => query.data && shopSalesDays(query.data.items, store.id, query.data.from, query.data.to),
  [query.data, store.id]);
  const date = days?.has(selectedDay) ? selectedDay : days?.keys().next().value;
  const summary = date ? summarizeShopSales(days?.get(date)?.values() ?? []) : undefined;
  const currentPage = summary ? Math.min(page, Math.ceil(summary.products.length / SALES_PAGE_SIZE)) : 1;

  return <section className="card sf-dashboard-panel" aria-labelledby="workbench-sales-title" aria-busy={query.loading}>
    <header className="sf-dashboard-panel-head">
      <div className="sf-dashboard-heading">
        <span className="sf-ops-panel-icon"><BarChartOutlined /></span>
        <div><h2 id="workbench-sales-title">商品销售</h2><p>本店最近 7 天的日销量</p></div>
      </div>
      {date && <Select aria-label="销量统计日" value={date} onChange={(value) => { setSelectedDay(value); setPage(1); }}
        options={[...(days?.keys() ?? [])].map((value) => ({ value, label: value }))} />}
    </header>
    {!query.data ? <LogisticsFeedback query={query} title="商品销量" /> :
      !summary ? <StateFeedback compact kind="empty" title="最近 7 天暂无销量记录"
        description={`${query.data.from} 至 ${query.data.to}`}
        action={<Link className="link" to="/ops/products">查看本店商品</Link>} /> : <>
        <dl className="sf-dashboard-sales-kpis">
          <div><dt>商品销量</dt><dd>{number.format(summary.units)} <small>件</small></dd></div>
          <div><dt>有销量商品</dt><dd>{number.format(summary.products.filter((item) => item.units > 0).length)} <small>款</small></dd></div>
          <div><dt>记录覆盖站点</dt><dd>{number.format(summary.sites)} <small>个</small></dd></div>
        </dl>
        <div className="sf-dashboard-sales-list">
          <div className="sf-dashboard-sales-labels"><span>商品</span><span>销量（件）</span></div>
          {summary.products.slice((currentPage - 1) * SALES_PAGE_SIZE, currentPage * SALES_PAGE_SIZE).map((item) =>
            <Link className="sf-dashboard-sale" key={item.id} to={`/ops/products?product_id=${encodeURIComponent(item.id)}`}>
              <div><b>{item.title}</b><small>{[item.sku, ...item.sites].filter(Boolean).join(' · ')}</small></div>
              <div className="sf-dashboard-sale-qty">
                <span aria-hidden="true" className="sf-dashboard-bar">
                  <span style={{ width: `${summary.products[0].units ? item.units / summary.products[0].units * 100 : 0}%` }} />
                </span>
                <b>{number.format(item.units)}</b><ArrowRightOutlined aria-hidden="true" />
              </div>
            </Link>)}
        </div>
        {summary.products.length > SALES_PAGE_SIZE && <Pagination className="sf-dashboard-pagination" size="small"
          current={currentPage} pageSize={SALES_PAGE_SIZE} total={summary.products.length} showSizeChanger={false} onChange={setPage} />}
        <footer className="sf-dashboard-panel-foot">
          <span>{summary.sources.length ? summary.sources.map(logisticsSource).join(' / ') : '来源未返回'}
            {summary.updated && ` · 数据截至 ${formatKnowledgeTime(summary.updated, store.timezone)}`}</span>
          <Link className="sf-ops-item-link" to="/ops/products">商品管理 <ArrowRightOutlined /></Link>
        </footer>
      </>}
  </section>;
}
