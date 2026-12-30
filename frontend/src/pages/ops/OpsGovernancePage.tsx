import { ReloadOutlined, RobotOutlined } from '@ant-design/icons';
import { Button, Segmented, Table, Tag } from 'antd';
import { useCallback, useState } from 'react';
import { Link } from 'react-router-dom';
import { isMockMode } from '../../api/client';
import { governanceApi, type AnalyticsRange, type OperatorWorkload, type ShopAnalytics } from '../../api/governance';
import type { EmployeeStore } from '../../api/types';
import { useAuth } from '../../auth/AuthContext';
import { getCurrentStore } from '../../auth/permissions';
import { PageContainer } from '../../components/PageContainer';
import { StateFeedback } from '../../components/StateFeedback';
import { GovernanceFeedback, useGovernanceQuery } from './governanceCommon';
import { logisticsDate, logisticsSource } from './logisticsUtils';
import { formatMoney } from './procurementUtils';

const RANGES: { label: string; value: AnalyticsRange }[] = [
  { label: '今日', value: 'today' },
  { label: '近 7 天', value: '7d' },
  { label: '近 30 天', value: '30d' },
];

function OverviewMetrics({ data }: { data: ShopAnalytics }) {
  const metrics = data.metrics;
  const highlights = [
    { label: '新增订单', value: metrics.new_orders, detail: metrics.simulated_orders ? '含 ' + metrics.simulated_orders + ' 笔模拟订单' : '按创建日期统计' },
    { label: '已付款订单额', value: formatMoney(metrics.paid_order_amount), detail: metrics.simulated_paid_orders ? '含模拟支付 · 退款前' : '按订单创建日期 · 退款前' },
    { label: '在售商品', value: metrics.active_products, detail: typeof metrics.active_skus === 'number' ? '当前上架 · ' + metrics.active_skus + ' 个规格' : '当前上架' },
    { label: '补货预警', value: metrics.open_replenishment_alerts, detail: '当前未结案' },
    { label: '待跟进客服', value: metrics.pending_service_tickets, detail: '当前未结工单' },
    { label: '待跟进售后', value: metrics.pending_after_sales_tickets, detail: '当前未结工单' },
  ];
  return <dl className="sf-shop-overview-metrics">
    {highlights.map(({ label, value, detail }) => <div key={label}>
      <dt>{label}</dt>
      <dd>{typeof value === 'number' ? value.toLocaleString('zh-CN') : value}</dd>
      <small>{detail}</small>
    </div>)}
  </dl>;
}

function OperatorTable({ data, store, onPage }: {
  data: ShopAnalytics; store: EmployeeStore; onPage: (page: number) => void;
}) {
  const team = data.team;
  return <section className="card sf-shop-monitor-panel" aria-labelledby="operations-team-heading">
    <header className="card-head">
      <div>
        <h2 id="operations-team-heading">本店运营人员</h2>
        <p>按本店授权和当前负责的业务汇总待办</p>
      </div>
      <span className="dim">{team.total} 人</span>
    </header>
    <div className="sf-shop-team-content">
      {!!team.total ? <Table<OperatorWorkload> rowKey="id" dataSource={team.items} size="middle" scroll={{ x: 720 }}
        pagination={{ current: team.page, pageSize: team.page_size, total: team.total, onChange: onPage, showSizeChanger: false }}
        columns={[
          { title: '运营人员', key: 'operator', render: (_, operator) => <div className="sf-shop-operator">
            <b>{operator.display_name}</b>
            {operator.status === 'disabled' && <Tag color="default">账号停用</Tag>}
            {operator.username !== operator.display_name && <small>{operator.username}</small>}
          </div> },
          { title: '负责店铺', key: 'store', render: () => store.name },
          { title: '采购待办', dataIndex: 'pending_procurement', align: 'right', width: 100 },
          { title: '客服待办', dataIndex: 'pending_service', align: 'right', width: 100 },
          { title: '售后待办', dataIndex: 'pending_after_sales', align: 'right', width: 100 },
          { title: '合计', key: 'total', align: 'right', width: 70,
            render: (_, row) => <b>{row.pending_procurement + row.pending_service + row.pending_after_sales}</b> },
        ]}
      /> : <StateFeedback kind="empty" compact title="本店暂无已授权的运营人员" />}
    </div>
  </section>;
}

function SalesTrend({ series }: { series: ShopAnalytics['series'] }) {
  const sources = [...new Set(series.flatMap((entry) => entry.sources))];
  const hasRecords = series.some((entry) => entry.units_sold !== null);
  const peak = Math.max(1, ...series.map((entry) => entry.units_sold ?? 0));
  const units = series.reduce((total, entry) => total + (entry.units_sold ?? 0), 0);
  return <section className="card sf-shop-monitor-panel" aria-labelledby="shop-sales-heading">
    <header className="card-head">
      <div>
        <h2 id="shop-sales-heading">商品销量趋势</h2>
        {hasRecords && <p>已记录 {units.toLocaleString('zh-CN')} 件 · {sources.map(logisticsSource).join(' / ')}</p>}
      </div>
    </header>
    {hasRecords ? <div className="sf-shop-trend">
      <ul aria-label="每日销量">
        {series.map(({ date, units_sold: quantity }) => {
          const label = date + ' · ' + (quantity === null ? '无记录' : quantity.toLocaleString('zh-CN') + ' 件');
          return <li key={date} title={label} aria-label={label}>
            <span aria-hidden="true" className={quantity === null ? 'is-missing' : undefined}
              style={{ height: 'max(3px, ' + ((quantity ?? 0) / peak * 100) + '%)' }} />
          </li>;
        })}
      </ul>
      <div className="sf-shop-trend-axis">
        <span>{series[0]?.date}</span>
        {series.length > 1 && <span>{series.at(-1)?.date}</span>}
      </div>
    </div> : <div className="sf-shop-trend-empty">所选日期范围暂无销量记录</div>}
  </section>;
}

function ShopMonitoring({ store, token }: { store: EmployeeStore; token: string }) {
  const [range, setRange] = useState<AnalyticsRange>('7d');
  const [page, setPage] = useState(1);
  const [revision, setRevision] = useState(0);
  const reload = () => setRevision((current) => current + 1);
  const load = useCallback(() => governanceApi.analytics(token, range, page), [token, range, page]);
  const resource = useGovernanceQuery(load, revision);
  const data = resource?.data?.store_id === store.id ? resource.data : undefined;

  return <div className="sf-shop-monitor">
    <section className="card sf-shop-monitor-panel" aria-labelledby="shop-metrics-heading">
      <header className="card-head">
        <div>
          <h2 id="shop-metrics-heading">店铺经营概览</h2>
          {data && <p>{data.start_date}{data.start_date !== data.end_date && ' 至 ' + data.end_date} · 店铺当地时间</p>}
        </div>
        <div className="sf-shop-monitor-actions">
          <Segmented<AnalyticsRange> aria-label="统计范围" value={range} options={RANGES}
            onChange={(value) => { setRange(value); setPage(1); }} />
          <Button aria-label="刷新经营数据" title="刷新经营数据" icon={<ReloadOutlined />}
            loading={!resource} onClick={reload} />
        </div>
      </header>
      {data ? <>
        <OverviewMetrics data={data} />
        <footer className="sf-shop-monitor-meta">SellerFlow 业务记录 · 更新于 {logisticsDate(data.data_as_of, store.timezone)}</footer>
      </> : <GovernanceFeedback resource={resource} empty="当前店铺暂无经营数据" reload={reload} />}
    </section>
    {data && <>
      <OperatorTable data={data} store={store} onPage={setPage} />
      <SalesTrend series={data.series} />
    </>}
  </div>;
}

export function OpsGovernancePage() {
  const { employee } = useAuth();
  const store = employee && getCurrentStore(employee.profile);
  if (!employee || !store) return null;

  return <PageContainer title="经营监控" description={store.name + ' · 查看本店经营数据和运营人员的待办情况'}
    actions={<Link className="btn btn-sm" to="/ops/governance/advice"><RobotOutlined /> AI 管理助手</Link>}>
    {isMockMode ? <section className="card"><StateFeedback kind="empty" title="经营监控需要连接本地 API" /></section>
      : <ShopMonitoring key={employee.token + ':' + store.id} token={employee.token} store={store} />}
  </PageContainer>;
}
