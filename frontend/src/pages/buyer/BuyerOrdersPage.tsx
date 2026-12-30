import { InboxOutlined, ShopOutlined } from '@ant-design/icons';
import { Button, Pagination, Select } from 'antd';
import { useCallback } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { buyerOrdersApi } from '../../api/buyerOrders';
import type { BuyerOrderSummary } from '../../api/buyerOrderTypes';
import { useAuth } from '../../auth/AuthContext';
import { PageContainer } from '../../components/PageContainer';
import { StateFeedback } from '../../components/StateFeedback';
import { BuyerOrderFeedback, OrderStatus, OrderTimestamp, RecordSource, useBuyerOrderResource } from './BuyerOrderCommon';
import { safeProductImage } from './buyerChatUtils';
import { orderLabels, orderMoney, orderPath } from './buyerOrderUtils';

export function BuyerOrdersPage() {
  const { buyer } = useAuth();
  if (!buyer) return null;
  return <Orders key={buyer.token} token={buyer.token} />;
}

function Orders({ token }: { token: string }) {
  const [params, setParams] = useSearchParams();
  const status = params.get('status') ?? '';
  const checkout = params.get('checkout_id') ?? '';
  const page = Math.max(1, Number.parseInt(params.get('page') ?? '', 10) || 1);
  const resource = useBuyerOrderResource(useCallback((signal) => buyerOrdersApi.list(token, {
    status: status || undefined, checkout_id: checkout || undefined, page,
  }, signal), [token, status, checkout, page]), '订单');
  const groups = new Map<string, BuyerOrderSummary[]>();
  for (const record of resource.data?.items ?? []) {
    const key = record.checkout_id || record.id;
    groups.set(key, [...(groups.get(key) ?? []), record]);
  }

  return <PageContainer title="我的订单" description="同一结算单下的店铺订单分别发货、结算和售后。"
    actions={<Link className="btn" to="/buyer/after-sales">售后进度</Link>}>
    <div className="sf-order-toolbar">
      <Select aria-label="订单状态" value={status} onChange={(value) => setParams((current) => {
        const next = new URLSearchParams(current);
        if (value) next.set('status', value); else next.delete('status');
        next.delete('page');
        return next;
      })} options={[{ value: '', label: '全部状态' }, ...Object.entries(orderLabels).map(([value, label]) => ({ value, label }))]} />
      {checkout && <Button onClick={() => setParams(status ? { status } : {})}>清除结算单筛选</Button>}
      <Button loading={resource.loading} onClick={() => void resource.refresh()}>刷新订单</Button>
    </div>
    {!resource.data ? <BuyerOrderFeedback resource={resource} label="订单" />
      : groups.size ? [...groups.entries()].map(([id, items]) => <section className="settle-card" key={id}>
        <div className="settle-head">
          <div className="left"><b className="mono">结算单 {items[0].checkout_id || '未返回'}</b>
            <span className="f12 dim"><OrderTimestamp time={items[0].created_at} /></span></div>
        </div>
        <div className="settle-body">
          {items.map((record) => {
            const itemList = record.items ?? [];
            const picture = safeProductImage(itemList[0]?.product_snapshot?.image_url);
            return <article className="shop-order" key={record.id}>
              <div className="shop-order-head">
                <div className="who"><span className="mark"><ShopOutlined /></span><div><b>{record.store?.name ?? '店铺未返回'}</b>
                  <div><span>店铺订单 {record.order_no}</span></div></div></div>
                <div className="row gap6 wrap"><OrderStatus value={record.status} labels={orderLabels} />
                  <RecordSource simulated={record.simulated} label="模拟订单" /></div>
              </div>
              <div className="shop-order-main">
                <div className="thumb">{picture ? <img src={picture} alt="" referrerPolicy="no-referrer" loading="lazy" /> : <InboxOutlined />}</div>
                <div><div className="nm">{itemList.length ? itemList.map((item) => `${item.title} × ${item.quantity}`).join(' · ') : '商品明细见订单详情'}</div>
                  <div className="meta">下单时间 <OrderTimestamp time={record.created_at} /></div></div>
                <div className="amt"><b>{orderMoney(record.total)}</b><span>{record.item_count} 项商品</span></div>
              </div>
              <div className="shop-order-foot">
                <Link className="btn btn-sm" to={orderPath(record.id)}>查看订单详情</Link>
              </div>
            </article>;
          })}
        </div>
      </section>) : <div className="card"><StateFeedback kind="empty" title={status || checkout ? '暂无匹配的订单' : '暂无订单'}
        action={<Link className="btn" to={status || checkout ? '/buyer/orders' : '/buyer/home'}>{status || checkout ? '查看全部订单' : '逛逛商品'}</Link>} /></div>}
    {resource.data && resource.data.total > resource.data.page_size && <Pagination className="mt12" current={page}
      pageSize={resource.data.page_size} total={resource.data.total} showSizeChanger={false} onChange={(value) => {
        setParams((current) => { const next = new URLSearchParams(current); next.set('page', String(value)); return next; });
      }} />}
  </PageContainer>;
}
