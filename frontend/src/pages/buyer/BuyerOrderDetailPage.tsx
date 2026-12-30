import { buyerCartApi } from '../../api/buyerCart';
import { ApiError, isMockMode } from '../../api/client';
import { newIdempotencyKey } from '../../api/idempotency';
import { Alert, Button, Input, Modal, Table } from 'antd';
import { useCallback, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { buyerOrdersApi } from '../../api/buyerOrders';
import type { BuyerOrder, BuyerOrderItem } from '../../api/buyerOrderTypes';
import { useAuth } from '../../auth/AuthContext';
import { PageContainer } from '../../components/PageContainer';
import { safeProductImage } from './buyerChatUtils';
import { StartBuyerConversation } from './BuyerConversationsPage';
import { BuyerOrderFeedback, OrderSection, OrderStatus, OrderTimestamp, RecordSource, useBuyerOrderResource } from './BuyerOrderCommon';
import { applicationLimit, applyPath, canApplyItem, itemGate, orderLabels, orderMoney } from './buyerOrderUtils';

export function useBuyerOrderDetail(token: string, orderId: string) {
  return useBuyerOrderResource(useCallback(async (signal) => {
    const result = await buyerOrdersApi.detail(token, orderId, signal);
    if (result?.id !== orderId || !result.store?.id || !Array.isArray(result.items)) {
      throw new ApiError(200, 'INVALID_RESPONSE', '订单响应不完整，暂时无法核对订单与店铺。');
    }
    return result;
  }, [token, orderId]));
}

function shippingText(address: BuyerOrder['shipping_address']) {
  if (typeof address === 'string') return address;
  if (!address) return undefined;
  return [address.recipient, address.phone, address.country, address.state, address.city,
    address.address_line1, address.address_line2, address.postal_code].filter(Boolean).join(' · ');
}

export function BuyerOrderDetailPage() {
  const { buyer } = useAuth();
  const { orderId } = useParams();
  if (!buyer || !orderId) return null;
  return <OrderDetails key={`${buyer.token}:${orderId}`} token={buyer.token} orderId={orderId} />;
}

function OrderDetails({ token, orderId }: { token: string; orderId: string }) {
  const resource = useBuyerOrderDetail(token, orderId);
  const order = resource.data;
  const anyEligible = order?.items.some((item) => canApplyItem(order, item.id));
  const [operation, setOperation] = useState<'pay' | 'cancel'>();
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [writeError, setWriteError] = useState('');
  const active = useRef(false);
  const attempt = useRef<{ body: string; key: string } | undefined>(undefined);

  async function confirm() {
    if (!order || !operation || active.current) return;
    const body = JSON.stringify([operation, reason.trim()]);
    if (attempt.current?.body !== body) attempt.current = { body, key: newIdempotencyKey(operation) };
    active.current = true;
    setBusy(true);
    setWriteError('');
    try {
      if (operation === 'pay') await buyerCartApi.pay(token, order.checkout_id, order.total.currency, attempt.current.key);
      else await buyerCartApi.cancel(token, order.id, reason.trim(), attempt.current.key);
      attempt.current = undefined;
      setOperation(undefined);
      await resource.refresh();
    } catch (cause) {
      setWriteError(cause instanceof ApiError ? cause.message : '暂未收到操作回执，请刷新订单后核对。');
    } finally {
      active.current = false;
      setBusy(false);
    }
  }

  return <PageContainer title={order?.order_no ?? '订单详情'}
    description={order && `${order.store.name} · 结算单 ${order.checkout_id || '未返回'}`}
    actions={<>
      <Link className="btn" to="/buyer/orders">返回订单</Link>
      <Button loading={resource.loading} onClick={() => void resource.refresh()}>刷新</Button>
      {!isMockMode && order?.simulated && order.status === 'pending_payment' &&
        <Button type="primary" onClick={() => { setWriteError(''); setOperation('pay'); }}>模拟支付</Button>}
      {!isMockMode && order?.cancel_allowed &&
        <Button onClick={() => { setWriteError(''); setOperation('cancel'); }}>取消订单</Button>}
      {order && !resource.loading && <StartBuyerConversation token={token} label="咨询本店"
        payload={{ conversation_type: 'store_consultation', store_id: order.store.id, order_id: order.id }} />}
    </>}>
    {operation && <Modal open title={operation === 'pay' ? '确认演示支付' : '确认取消订单'}
      onCancel={busy ? undefined : () => setOperation(undefined)} confirmLoading={busy}
      mask={{ closable: false }} onOk={() => void confirm()}
      okButtonProps={{ disabled: operation === 'cancel' && !reason.trim() }}>
      {operation === 'pay' ? <p>将模拟支付该结算单中相同币种的待支付店铺订单。</p>
        : <Input.TextArea aria-label="取消原因" placeholder="填写取消原因" value={reason} maxLength={500}
          onChange={event => setReason(event.target.value)} />}
      {writeError && <Alert className="mt12" type="error" message={writeError} showIcon />}
    </Modal>}
    {!order ? <BuyerOrderFeedback resource={resource} label="订单详情" /> : <>
      <OrderSection title="订单概况" extra={<div className="row gap6 wrap">
        <OrderStatus value={order.status} labels={orderLabels} /><RecordSource simulated={order.simulated} label="模拟订单" />
      </div>}>
        <div className="sf-order-kv">
          <div><span>订单金额</span><b>{orderMoney(order.total)}</b></div>
          <div><span>下单时间</span><b><OrderTimestamp time={order.created_at} /></b></div>
          <div><span>收货信息</span><b>{shippingText(order.shipping_address) || '未返回'}</b></div>
        </div>
      </OrderSection>
      <OrderSection title="订单明细" extra={<span className="f12 dim">下单时的商品与金额</span>}>
        <Table<BuyerOrderItem> rowKey="id" dataSource={order.items} size="small" pagination={false}
          scroll={{ x: 960 }} locale={{ emptyText: '暂无订单明细' }} columns={[
            { title: '商品', render: (_, item) => {
              const picture = safeProductImage(item.product_snapshot?.image_url);
              return <div className="sf-order-product">{picture && <img src={picture} alt="" loading="lazy" referrerPolicy="no-referrer" />}
                <div><b>{item.title}</b><div className="f11 dim">{item.product_snapshot?.internal_sku}</div></div></div>;
            } },
            { title: '数量', dataIndex: 'quantity', align: 'right' },
            { title: '单价', dataIndex: 'unit_price', render: orderMoney, align: 'right' },
            { title: '优惠', dataIndex: 'discount', render: orderMoney, align: 'right' },
            { title: '小计', dataIndex: 'line_total', render: orderMoney, align: 'right' },
            { title: '售后', render: (_, item) => {
              const gate = itemGate(order, item.id);
              return canApplyItem(order, item.id) && !resource.loading ? <div>
                <Link className="btn btn-sm" to={applyPath(order.id, item.id)}>申请售后</Link>
                {applicationLimit(gate) !== undefined && <div className="f11 dim mt4">可申请 {applicationLimit(gate)} 件</div>}
              </div> : <span className="f12 dim">{resource.loading ? '正在核对' :
                gate?.reason || order.after_sales_entry?.reason || '暂无可申请资格'}</span>;
            } },
          ]} />
        <div className="row gap8 wrap mt12">
          {anyEligible && !resource.loading && <Link className="btn btn-primary" to={applyPath(order.id)}>选择商品申请售后</Link>}
          <Link className="btn" to="/buyer/after-sales">查看售后进度</Link>
          {!anyEligible && <span className="f12 dim">{order.after_sales_entry?.reason ?? '接口未返回可申请的订单商品。'}</span>}
        </div>
      </OrderSection>
      <OrderSection title="订单时间线">
        {Array.isArray(order.timeline) && order.timeline.length ? <ol className="timeline sf-order-timeline">
          {order.timeline.map((step, index) => <li className="tl-item done" key={step.id ?? index}>
            <b className="tl-title">{step.title || step.status || '订单更新'}</b>
            <div className="tl-desc"><OrderTimestamp time={step.created_at} /> <RecordSource source={step.source} /></div>
            {step.description && <p className="f12 dim">{step.description}</p>}
          </li>)}
        </ol> : <p className="f12 dim">暂无订单时间线记录。</p>}
      </OrderSection>
    </>}
  </PageContainer>;
}
