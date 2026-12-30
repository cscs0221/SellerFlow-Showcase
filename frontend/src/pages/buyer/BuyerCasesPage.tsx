import { Button, Pagination, Select } from 'antd';
import { useCallback } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { buyerOrdersApi } from '../../api/buyerOrders';
import type { BuyerCase } from '../../api/buyerOrderTypes';
import { useAuth } from '../../auth/AuthContext';
import { PageContainer } from '../../components/PageContainer';
import { StateFeedback } from '../../components/StateFeedback';
import { BuyerOrderFeedback, OrderStatus, OrderTimestamp, RecordSource, useBuyerOrderResource } from './BuyerOrderCommon';
import { casePath, issueLabels, labelOf, ticketLabels } from './buyerOrderUtils';

export function BuyerCasesPage() {
  const { buyer } = useAuth();
  if (!buyer) return null;
  return <Cases key={buyer.token} token={buyer.token} />;
}

function Cases({ token }: { token: string }) {
  const [params, setParams] = useSearchParams();
  const status = params.get('status') ?? '';
  const page = Math.max(1, Number.parseInt(params.get('page') ?? '', 10) || 1);
  const resource = useBuyerOrderResource(useCallback((signal) => buyerOrdersApi.listCases(token, {
    status: status || undefined, page,
  }, signal), [token, status, page]), '售后记录');
  const groups = new Map<string, BuyerCase[]>();
  for (const record of resource.data?.items ?? []) {
    const key = record.store?.id ?? record.id;
    groups.set(key, [...(groups.get(key) ?? []), record]);
  }
  return <PageContainer title="售后进度" description="查看各店铺的申请、处理记录和渠道结果。"
    actions={<Link className="btn" to="/buyer/orders">查看我的订单</Link>}>
    <div className="sf-order-toolbar">
      <Select aria-label="工单状态" value={status} onChange={(value) => setParams(value ? { status: value } : {})}
        options={[{ value: '', label: '全部状态' }, ...Object.entries(ticketLabels).map(([value, label]) => ({ value, label }))]} />
      <Button loading={resource.loading} onClick={() => void resource.refresh()}>刷新售后记录</Button>
    </div>
    {!resource.data ? <BuyerOrderFeedback resource={resource} label="售后列表" />
      : groups.size ? <div className="msg-groups">{[...groups.entries()].map(([id, records]) => <section className="msg-store" key={id}>
        <div className="msg-store-head"><b>{records[0].store?.name ?? '店铺未返回'}</b></div>
        {records.map((record) => <Link className="msg-row" key={record.id} to={casePath(record.id)}>
          <div className="msg-main">
            <div className="msg-title">{record.ticket_no}<OrderStatus value={record.status} labels={ticketLabels} />
              <RecordSource simulated={record.simulated} label="模拟工单" /></div>
            <div className="msg-sub">{record.order_no ?? record.order_id} · {
              record.items?.map((item) => `${item.product?.title ?? item.title ?? '订单商品'} · ${labelOf(issueLabels, item.issue_type)}`).join('；') || '商品明细见工单'
            }</div>
            {record.buyer_visible_summary && <div className="msg-sub">{record.buyer_visible_summary}</div>}
          </div>
          <div className="msg-side"><div className="msg-time"><OrderTimestamp time={record.updated_at} /></div></div>
        </Link>)}
      </section>)}</div> : <div className="card"><StateFeedback kind="empty" title={status ? '暂无匹配的工单' : '暂无售后记录'}
        description="如需申请售后，请从本人店铺订单进入。"
        action={<Link className="btn" to={status ? '/buyer/after-sales' : '/buyer/orders'}>{status ? '查看全部工单' : '查看我的订单'}</Link>} /></div>}
    {resource.data && resource.data.total > resource.data.page_size && <Pagination className="mt12" current={page}
      pageSize={resource.data.page_size} total={resource.data.total} showSizeChanger={false} onChange={(value) =>
        setParams(status ? { status, page: String(value) } : { page: String(value) })} />}
  </PageContainer>;
}
