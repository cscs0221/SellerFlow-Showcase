import { Alert, Button, Input, Select, Table } from 'antd';
import { useCallback } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { logisticsApi } from '../../api/logistics';
import type { Shipment } from '../../api/opsProcurementTypes';
import { useAuth } from '../../auth/AuthContext';
import { getCurrentStore } from '../../auth/permissions';
import { PageContainer } from '../../components/PageContainer';
import { LogisticsCard, LogisticsFeedback, useLogisticsQuery } from './LogisticsCommon';
import { logisticsDate, logisticsQty, logisticsSource, SHIPMENT_STATUSES, TRANSIT_STATUSES, shipmentStage } from './logisticsUtils';

export function OpsLogisticsPage() {
  const { employee } = useAuth();
  const store = employee && getCurrentStore(employee.profile);
  const token = employee?.token ?? '';
  const [params, setParams] = useSearchParams();
  const keyword = params.get('keyword') ?? '';
  const status = params.get('status') ?? '';
  const page = Math.max(1, Number.parseInt(params.get('page') ?? '', 10) || 1);
  const targetId = params.get('target_id');
  const targetType = params.get('target_type');
  const query = useLogisticsQuery(useCallback(
    () => logisticsApi.listShipments(token, { keyword: keyword || undefined, status: status || undefined, page }),
    [token, store?.id, keyword, status, page]));
  const date = (value?: string) => logisticsDate(value, store?.timezone);
  const rows = query.data?.items ?? [];
  const delayed = rows.find((row) => row.delayed);
  const summaries = [
    { label: '本页在途货件', value: rows.filter((row) => TRANSIT_STATUSES.includes(row.status)).length },
    { label: '本页待发运货件', value: rows.filter((row) => row.status === 'created').length },
    { label: '本页有接收记录', value: rows.filter((row) => (row.fba_received_qty ?? 0) > 0).length },
  ];

  function setFilter(name: string, value: string) {
    setParams((current) => {
      const next = new URLSearchParams(current);
      if (name !== 'page') next.delete('page');
      if (value) next.set(name, value);
      else next.delete(name);
      return next;
    });
  }

  return <PageContainer title="物流与入仓"
    description={`${store?.name ?? '当前店铺'} · 运营登记发运计划、实际发运和 FBA 接收`}
    actions={<>
      <Button loading={query.loading} onClick={() => void query.refresh()}>刷新</Button>
      <Link className="btn btn-primary" to="/ops/logistics/new">创建发运计划</Link>
    </>}>
    {targetId && targetType === 'shipment' && <Alert className="mb14" type="info" showIcon
      title={<Link to={`/ops/logistics/${encodeURIComponent(targetId)}`}>打开工作台关联货件</Link>} />}
    {!!rows.length && <div className="grid g3 sf-logistics-kpis">
      {summaries.map((summary) => <div className="kpi" key={summary.label}>
        <div className="k-lab">{summary.label}</div><div className="k-val">{logisticsQty(summary.value)}</div>
      </div>)}
    </div>}
    {delayed && <Alert className="mb14" type="warning" showIcon title="存在延期货件"
      description={<Link to={`/ops/logistics/${encodeURIComponent(delayed.id)}`}>{delayed.shipment_no} · 查看延期原因和时间变化</Link>} />}
    <LogisticsCard title="货件列表" extra={<div className="row gap8 wrap sf-logistics-filters">
      <Input.Search aria-label="搜索货件" key={keyword} defaultValue={keyword} allowClear placeholder="搜索货件号 / SKU / 批次"
        onSearch={(value) => setFilter('keyword', value.trim())} />
      <Select aria-label="货件状态" value={status} onChange={(value) => setFilter('status', value)}
        options={[{ value: '', label: '全部状态' }, ...Object.entries(SHIPMENT_STATUSES).map(
          ([value, label]) => ({ value, label }))]} />
    </div>}>
      {query.data ? <Table<Shipment> rowKey="id" size="small" dataSource={rows} loading={query.loading} scroll={{ x: 1110 }}
        pagination={{ current: page, pageSize: query.data.page_size, total: query.data.total,
          showSizeChanger: false, onChange: (nextPage) => setFilter('page', String(nextPage)) }}
        columns={[
          { title: '货件 / 路线', render: (_, row) => <><Link className="link mono" to={`/ops/logistics/${encodeURIComponent(row.id)}`}>{row.shipment_no}</Link>
            <div className="f11 dim">{[row.marketplace, row.channel, row.route].filter(Boolean).join(' · ') || '未知'}</div>
            {row.lines?.length === 1 && row.lines[0].batch_no && <div className="f11 dim">批次 {row.lines[0].batch_no}</div>}</> },
          { title: '计划 / 已发 / 接收', align: 'right', render: (_, row) =>
            [row.planned_qty, row.shipped_qty, row.fba_received_qty].map(logisticsQty).join(' / ') },
          { title: '阶段', render: (_, row) => <div className="row gap4 wrap">
            <span className="tag info">{shipmentStage(row)}</span>
            {row.delayed && <span className="tag warn">延期</span>}
            {row.simulated && row.source !== 'demo' && <span className="tag gray">模拟数据</span>}
          </div> },
          { title: '预计可用', render: (_, row) => date(row.eta_date) },
          { title: '来源 / 更新', render: (_, row) => <>{logisticsSource(row.source)}<div className="f11 dim">{date(row.data_as_of)}</div></> },
          { title: '操作', render: (_, row) => row.can_edit_quantities && employee?.profile.role === 'operations'
            ? <Link className="btn btn-sm" to={`/ops/logistics/${encodeURIComponent(row.id)}?edit=1`}>更新数量</Link> : '—' },
        ]} locale={{ emptyText: keyword || status ? '没有符合筛选的货件' : '当前店铺暂无货件' }} />
        : <LogisticsFeedback query={query} title="货件列表" />}
    </LogisticsCard>
  </PageContainer>;
}
