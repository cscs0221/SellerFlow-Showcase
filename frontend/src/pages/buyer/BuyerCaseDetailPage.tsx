import { Alert, Button, Input, Modal } from 'antd';
import { useCallback, useState } from 'react';
import { Link, useLocation, useParams } from 'react-router-dom';
import { buyerOrdersApi } from '../../api/buyerOrders';
import type { BuyerCase, BuyerCaseSupplement } from '../../api/buyerOrderTypes';
import { ApiError } from '../../api/client';
import { useAuth } from '../../auth/AuthContext';
import { PageContainer } from '../../components/PageContainer';
import { StartBuyerConversation } from './BuyerConversationsPage';
import {
  BuyerOrderFeedback, OrderSection, OrderStatus, OrderTimestamp, PendingBuyerAction,
  RecordSource, useBuyerCaseAction, useBuyerOrderResource,
} from './BuyerOrderCommon';
import {
  canSupplement, eventLabels, handlingLabels, isUnknownStatus, issueLabels, labelOf, orderMoney,
  orderPath, refundLabels, resolutionLabels, returnLabels, ticketLabels, visibleCaseEvents,
} from './buyerOrderUtils';

export function BuyerCaseDetailPage() {
  const { buyer } = useAuth();
  const { ticketId } = useParams();
  const { state } = useLocation();
  if (!buyer || !ticketId) return null;
  return <CaseDetail key={`${buyer.token}:${ticketId}`} token={buyer.token} buyerId={buyer.profile.id}
    ticketId={ticketId} applied={state?.appliedTicket === ticketId} />;
}

function CaseDetail({ token, buyerId, ticketId, applied }: {
  token: string; buyerId: string; ticketId: string; applied: boolean;
}) {
  const resource = useBuyerOrderResource(useCallback(async (signal) => {
    const record = await buyerOrdersApi.caseDetail(token, ticketId, signal);
    if (record?.id !== ticketId || !record.order_id || !record.store?.id) {
      throw new ApiError(200, 'INVALID_RESPONSE', '该工单的订单或店铺信息未完整返回。');
    }
    return record;
  }, [token, ticketId]));
  const [supplementOpen, setSupplementOpen] = useState(false);
  const [content, setContent] = useState('');
  const [lastSupplement, setLastSupplement] = useState<BuyerCase>();
  const action = useBuyerCaseAction(`${buyerId}.supplement.${ticketId}`, async (payload: BuyerCaseSupplement, key) => {
    const result = await buyerOrdersApi.supplement(token, ticketId, payload, key);
    if (result.id !== ticketId) throw new ApiError(200, 'INVALID_RESPONSE', '补充回执与当前工单不符。');
    return result;
  }, (result) => {
    setSupplementOpen(false);
    setContent('');
    setLastSupplement(result);
    void resource.refresh();
  });
  const record = resource.denied ? undefined : resource.data && lastSupplement && resource.loading
    ? { ...resource.data, ...lastSupplement } : resource.data ?? lastSupplement;
  const events = visibleCaseEvents(record?.events);
  const reconciliation = record && (record.reconciliation_required || isUnknownStatus(record.refund_status) ||
    isUnknownStatus(record.return_status) || isUnknownStatus(record.product_handling_status) ||
    (record.refunds ?? []).some((entry) => isUnknownStatus(entry.status)) ||
    (record.returns ?? []).some((entry) => isUnknownStatus(entry.status)) ||
    (record.product_handling ?? []).some((entry) => isUnknownStatus(entry.status)));
  const allowSupplement = record && canSupplement(record) && !resource.loading && !action.pending
    && action.cause?.status !== 403 && action.cause?.status !== 409;

  return <PageContainer title={record?.ticket_no ?? '售后详情'}
    description={record && `${record.store.name} · 订单 ${record.order_no ?? record.order_id}`}
    actions={<><Link className="btn" to="/buyer/after-sales">返回售后进度</Link>
      <Button loading={resource.loading} onClick={async () => {
        if (await resource.refresh()) action.clearError();
      }}>刷新进度</Button>
      {record && !resource.loading && <StartBuyerConversation token={token} label="咨询售后"
        payload={{ conversation_type: 'store_consultation', store_id: record.store.id, order_id: record.order_id, after_sales_id: record.id }} />}</>}>
    {applied && !resource.denied && <Alert className="mb14" showIcon type="success" title="售后申请已提交"
      description={record ? record.application_no ? `申请编号 ${record.application_no} · 工单 ${record.ticket_no}`
        : `工单 ${record.ticket_no}` : undefined} />}
    {!record ? <BuyerOrderFeedback resource={resource} label="售后详情" /> : <>
      {resource.error && <Alert className="mb14" showIcon type="warning" title="最新进度暂时无法读取" description={resource.error} />}
      {lastSupplement && <Alert className="mb14" showIcon type="success" title="补充信息已提交"
        description={lastSupplement.buyer_visible_summary} />}
      {action.pending && <PendingBuyerAction {...action}
        verify={async () => action.setChecked(!!await resource.refresh())} replay={() => void action.replay()} />}
      {action.cause && <Alert className="mb14" showIcon type="error"
        title={action.cause.status === 403 ? '当前账号无权补充此工单' :
          action.cause.message || '补充信息未提交'}
        description={action.cause.status === 409 ? '工单状态可能已变化，请刷新进度后核对。' : undefined} />}
      {reconciliation && <Alert className="mb14" showIcon type="warning" title="平台结果待核对"
        description="渠道回执尚待核对。可刷新此工单查看最新结果。" />}
      <OrderSection title="工单概况" extra={<div className="row gap8 wrap">
        <Link className="link" to={orderPath(record.order_id)}>查看对应订单</Link>
        {allowSupplement && <Button type="primary" onClick={() => { action.clearError(); setSupplementOpen(true); }}>补充信息</Button>}
      </div>}>
        <div className="status-grid sf-case-status-grid">
          {[
            { title: '工单状态', value: record.status, labels: ticketLabels },
            { title: '退款状态', value: record.refund_status, labels: refundLabels },
            { title: '退货状态', value: record.return_status, labels: returnLabels },
            { title: '商品处理', value: record.product_handling_status, labels: handlingLabels },
          ].map(({ title, value, labels }) => <div className="status-block" key={title}>
            <div className="f12 dim mb4">{title}</div><OrderStatus value={value} labels={labels} />
          </div>)}
        </div>
        <div className="sf-order-kv mt12">
          {record.application_no && <div><span>申请编号</span><b>{record.application_no}</b></div>}
          <div><span>最后更新</span><b><OrderTimestamp time={record.updated_at} /></b></div>
          <div><span>来源</span><b>{record.simulated ? '模拟工单' : '店铺售后记录'}</b></div>
        </div>
        {record.buyer_visible_summary && <p className="mt12">{record.buyer_visible_summary}</p>}
        {record.buyer_visible_decision && <div className="note-box mt12"><b>店铺处理决定</b>
          <p className="mb0">{record.buyer_visible_decision}</p></div>}
      </OrderSection>
      <div className="sf-case-detail-layout">
        <OrderSection title="申请与处理记录">
          <div className="sf-case-detail-main">
          <section className="sf-case-detail-section">
            <h3>申请商品</h3>
            {record.items?.length ? record.items.map((item) => <div className="sf-case-record" key={item.id}>
              <b>{item.product?.title ?? item.title ?? '订单商品'}</b>
              <div className="f12 dim mt4">{labelOf(issueLabels, item.issue_type)} · {item.quantity} 件 · 期望 {labelOf(resolutionLabels, item.requested_resolution)}</div>
            </div>) : <p className="f12 dim">商品明细未返回。</p>}
          </section>
          <section className="sf-case-detail-section">
            <h3>处理记录</h3>
            {events.length ? <ol className="timeline sf-order-timeline">{events.map((entry, index) => <li className="tl-item done" key={entry.id ?? index}>
              <b className="tl-title">{labelOf(eventLabels, entry.event_type)}</b>
              <div className="tl-desc"><OrderTimestamp time={entry.created_at} /> <RecordSource source={entry.source} /></div>
              {(entry.summary || entry.payload?.buyer_visible_summary) &&
                <p className="f12 mt4 sf-case-message">{entry.summary ?? entry.payload?.buyer_visible_summary}</p>}
            </li>)}</ol> : <p className="f12 dim">{Array.isArray(record.events) ? '暂无可见处理记录。' : '处理记录未返回。'}</p>}
          </section>
          </div>
        </OrderSection>
        <OrderSection title="退款、退货与商品处理">
          <div className="sf-case-detail-results">
          <section className="sf-case-detail-section">
            <h3>退款记录</h3>
            {record.refunds?.length ? record.refunds.map((entry) => <div className="sf-case-record" key={entry.id}>
              <div className="row-between wrap gap8"><b>{orderMoney(entry.amount)}</b>
                <OrderStatus labels={refundLabels} value={entry.status} /></div>
              <div className="f12 dim mt4">{entry.external_ref ? `渠道单号 ${entry.external_ref} · ` : ''}
                <OrderTimestamp time={entry.updated_at} /> <RecordSource simulated={entry.simulated ?? record.simulated} source={entry.source}
                  label="模拟退款" /></div>
            </div>) : <p className="f12 dim">{Array.isArray(record.refunds) ? '暂无退款记录。' : '退款明细未返回。'}</p>}
          </section>
          <section className="sf-case-detail-section">
            <h3>退货记录</h3>
            {record.returns?.length ? record.returns.map((entry) => <div className="sf-case-record" key={entry.id}>
              <div className="row-between wrap gap8"><b>{entry.quantity != null ? `${entry.quantity} 件` : '数量未返回'}</b>
                <OrderStatus labels={returnLabels} value={entry.status} /></div>
              {entry.tracking_no && <div className="f12 dim">物流单号 {entry.tracking_no}</div>}
              <div className="f12 dim mt4">{entry.received_at ? '收货时间 ' : '更新时间 '}
                <OrderTimestamp time={entry.received_at ?? entry.updated_at} /> <RecordSource simulated={entry.simulated ?? record.simulated}
                  source={entry.source} label="模拟退货" /></div>
            </div>) : <p className="f12 dim">{Array.isArray(record.returns) ? '暂无退货记录。' : '退货明细未返回。'}</p>}
          </section>
          <section className="sf-case-detail-section">
            <h3>商品处理记录</h3>
            {record.product_handling?.length ? record.product_handling.map((entry, index) => <div className="sf-case-record" key={entry.id ?? index}>
              <div className="row gap8 wrap"><OrderStatus labels={handlingLabels} value={entry.status} />
                {entry.quantity != null && <b>{entry.quantity} 件</b>}</div>
              {entry.summary && <p className="f12 mt4">{entry.summary}</p>}
              <div className="f12 dim mt4"><OrderTimestamp time={entry.updated_at} /> <RecordSource
                source={entry.source} simulated={entry.simulated ?? record.simulated} label="模拟商品处理" /></div>
            </div>) : <p className="f12 dim">{Array.isArray(record.product_handling) ? '暂无商品处理记录。' : '商品处理明细未返回。'}</p>}
          </section>
          </div>
        </OrderSection>
      </div>
    </>}
    <Modal title="补充售后信息" open={supplementOpen && !action.pending && !!record}
      onCancel={() => setSupplementOpen(false)} closable={!action.saving}
      mask={{ closable: false }} keyboard={!action.saving} cancelButtonProps={{ disabled: action.saving }}
      okText="提交补充" confirmLoading={action.saving} okButtonProps={{ disabled: !allowSupplement || !content.trim() }}
      onOk={async () => {
        if (!allowSupplement || !content.trim()) return;
        await action.send({ message: content.trim(), attachments: [] });
        setSupplementOpen(false);
      }}>
      <p>{record?.store.name} · {record?.ticket_no}</p>
      {record?.buyer_visible_summary && <p className="f12 dim">{record.buyer_visible_summary}</p>}
      <label className="sf-case-label" htmlFor="case-supplement">补充说明</label>
      <Input.TextArea id="case-supplement" rows={4} maxLength={500} showCount value={content}
        onChange={(event) => setContent(event.target.value)} disabled={action.saving} />
    </Modal>
  </PageContainer>;
}
