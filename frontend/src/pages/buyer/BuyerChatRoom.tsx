import { CustomerServiceOutlined, RobotOutlined, SendOutlined } from '@ant-design/icons';
import { Alert, Button, Input, Modal, Pagination, Popconfirm, Select } from 'antd';
import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { buyerChatApi } from '../../api/buyerChat';
import type { BundleItem, ChatResult, Conversation, GuideOrder, HandoffRequest, HandoffResult, HumanServiceAction, SendMessage, ShareableOrder } from '../../api/buyerChatTypes';
import { isMockMode } from '../../api/client';
import type { StoreRef } from '../../api/homeTypes';
import { newIdempotencyKey } from '../../api/idempotency';
import { StateFeedback } from '../../components/StateFeedback';
import { GuidePreferences, PreferenceSuggestion } from './GuidePreferences';
import { ChatCitations, ChatMarkdown, ChatSuggestions } from './BuyerChatContent';
import { chatError, chatPath, readChatResult } from './buyerChatUtils';
import { formatQueryTime } from './buyerHomeUtils';
import { useBuyerConversation } from './useBuyerConversation';
import { useDeliveryAddress } from './BuyerDeliveryAddress';
import { casePath, orderLabels, orderMoney } from './buyerOrderUtils';

export function BuyerChatRoom({ token, conversation, onUpdate }: {
  token: string; conversation: Conversation; onUpdate: () => void;
}) {
  const chat = useBuyerConversation(token, conversation, onUpdate);
  const { browseCountry, openPicker } = useDeliveryAddress();
  const [input, setInput] = useState('');
  const [preview, setPreview] = useState<BundleItem[]>();
  const [inspected, setInspected] = useState<string>();
  const [handoff, setHandoff] = useState(false);
  const [shareOrder, setShareOrder] = useState(false);
  const [serviceAction, setServiceAction] = useState<HumanServiceAction>();
  const [serviceError, setServiceError] = useState('');
  const scrollRef = useRef<HTMLDivElement>(null);
  const followBottom = useRef(true);

  const storeConsultation = conversation.conversation_type === 'store_consultation';
  const humanService = chat.humanService === undefined
    ? conversation.ticket_id && conversation.handoff_status && !['closed', 'resolved'].includes(conversation.handoff_status)
      ? { ticket_id: conversation.ticket_id, status: conversation.handoff_status, prompted: false }
      : null
    : chat.humanService;
  const handoffStatus = humanService?.status;
  const humanConversation = storeConsultation && !!handoffStatus;
  const closed = ['closed', 'archived'].includes(conversation.status);
  const busy = chat.loading || chat.sending || !!chat.generation || !!chat.unsent || chat.denied || closed;
  const liveResult = chat.generation?.result;
  const visible = chat.messages.filter((item) => item.id !== chat.generation?.id &&
    !(item.status === 'running' && !item.content));
  const promptMessage = humanService?.prompted && [...visible].reverse().find((item) =>
    item.human_service_prompt || (item.source === 'system' && item.content.startsWith('还需要继续咨询人工客服吗？')));
  const selected = visible.find((item) => item.id === inspected);
  const suggestions = selected?.result ? readChatResult(selected.result)
    : liveResult && Object.keys(liveResult).length ? liveResult
    : readChatResult([...visible].reverse().find((item) => item.result)?.result);

  useEffect(() => {
    if (followBottom.current) {
      const area = scrollRef.current;
      if (area) area.scrollTop = area.scrollHeight;
    }
  }, [chat.messages, chat.generation?.text, chat.generation?.progress, chat.guideSuggestion]);

  function ask(content: string, context?: SendMessage['context']) {
    const text = content.trim();
    if (!text || busy || serviceAction) return Promise.resolve(false);
    followBottom.current = true;
    setInspected(undefined);
    return chat.send({
      content: text, attachments: [], client_message_id: newIdempotencyKey('buyer-message'),
      context, browse_country: storeConsultation ? undefined : browseCountry,
    })
      .then((ok) => { if (ok && !context) setInput(''); return ok; });
  }

  async function changeService(action: HumanServiceAction) {
    if (!humanService || serviceAction || chat.sending) return;
    setServiceError('');
    setServiceAction(action);
    try {
      const result = await buyerChatApi.humanService(token, conversation.id, humanService.ticket_id, action,
        newIdempotencyKey('human-service'));
      chat.setHumanService(result.human_service);
      onUpdate();
      await chat.refresh(false);
    } catch (cause) {
      setServiceError(chatError(cause, '暂时无法更新人工服务，请重试。'));
    } finally {
      setServiceAction(undefined);
    }
  }

  function showInsufficiency(result?: ChatResult) {
    return result?.insufficient_information ? <Alert type="warning" showIcon
      title="资料不足" description={typeof result.insufficient_information === 'string'
        ? result.insufficient_information : '可以补充型号、用途或预算。'} /> : null;
  }

  return <div className={storeConsultation ? "sf-buyer-chat-workspace is-store-consultation" : "sf-buyer-chat-workspace"}>
    <section className="card sf-buyer-chat-room">
      <div className="chat-head sf-buyer-chat-head">
        <div className="row gap10">
          <span className="sf-chat-avatar">{humanConversation ? <CustomerServiceOutlined /> : <RobotOutlined />}</span>
          <div><b>{storeConsultation ? conversation.store?.name || '店铺咨询' : 'SellerFlow AI 导购'}</b>
            <div className="f11 dim">{storeConsultation ? humanConversation ? '店铺运营接待' : conversation.product?.title ?? (conversation.after_sales_id ? 'AI 售后咨询' : 'AI 店铺咨询') : '跨店商品比较与推荐'}</div>
          </div>
        </div>
        {conversation.conversation_type === 'ai_shopping' && !isMockMode && !chat.denied &&
          <GuidePreferences key={token} token={token} onSaved={chat.clearGuideSuggestion} />}
        {storeConsultation && (humanConversation ? <Button size="small" disabled={chat.denied || chat.sending}
          loading={chat.loading} onClick={() => { onUpdate(); void chat.refresh(false); }}>刷新消息</Button> :
          <Button size="small" disabled={chat.denied || closed || !!handoffStatus}
            icon={<CustomerServiceOutlined />} onClick={() => setHandoff(true)}>转人工</Button>)}
      </div>
      <div className="sf-buyer-chat-scroll" ref={scrollRef}
        onScroll={(event) => {
          const { scrollHeight, scrollTop, clientHeight } = event.currentTarget;
          followBottom.current = scrollHeight - scrollTop - clientHeight < 90;
        }}>
        {chat.before && <div className="sf-chat-center"><Button size="small" loading={chat.olderLoading}
          onClick={() => {
            followBottom.current = false;
            const area = scrollRef.current;
            const height = area?.scrollHeight ?? 0;
            void chat.loadOlder().then(() => requestAnimationFrame(() => {
              if (area) area.scrollTop += area.scrollHeight - height;
            }));
          }}>加载更早消息</Button></div>}
        {chat.denied ? <StateFeedback compact kind="denied" title="无法查看该会话" description={chat.error} />
          : chat.loading && !visible.length ? <StateFeedback compact kind="loading" title="正在读取会话" />
            : !visible.length && !chat.generation && !chat.error ? <StateFeedback compact kind="empty"
              title={storeConsultation ? '向店铺提问' : '你想选什么？'}
              description={storeConsultation ? "可以问商品用法、售后申请或进度。" : "告诉我用途、预算、数量或需要核对的型号。"} /> : null}
        {handoffStatus && <Alert type="info" showIcon title={handoffStatus === 'waiting_assignment' ? '等待店铺运营接入' :
          handoffStatus === 'processing' ? '等待店铺运营回复' :
          handoffStatus === 'waiting_buyer' ? '店铺运营已回复，有问题可以继续留言' : '已提交人工服务请求'}
          description={humanService?.ticket_id ? `工单 ${humanService.ticket_id}` : undefined} />}
        {visible.map((item) => {
          const result = readChatResult(item.result);
          const mine = item.sender?.type === 'buyer';
          return <article className={`sf-chat-row ${mine ? 'is-user' : ''}`} key={item.id}>
            <div className="sf-chat-avatar" aria-hidden>{mine ? '我' : item.source === 'ai' ? <RobotOutlined /> : <CustomerServiceOutlined />}</div>
            <div className="sf-chat-bubble">
              <div className="sf-chat-author">{mine ? '我' : item.source === 'ai' ? 'AI' :
                item.source === 'human' ? item.sender?.display_name || '店铺客服' : '系统'}
                <span className="sf-chat-time">{item.created_at ? formatQueryTime(item.created_at) : ''}</span></div>
              {!storeConsultation && !mine && item.guide_conditions &&
                <div className="row gap8 wrap f12 dim mb8">
                  <span>本轮需求 · {item.guide_conditions}</span>
                  {item.id === visible.at(-1)?.id && <Button type="link" size="small" disabled={busy}
                    onClick={() => void ask('清空本轮需求', {})}>清空本轮需求</Button>}
                </div>}
              {mine || item.guide_confirmation || item.after_sales_confirmation ? <p className="sf-chat-plain">{item.content}</p> : <ChatMarkdown content={typeof item.content === 'string' ? item.content : ''} plainReferences={!storeConsultation} />}
              {item.status === 'cancelled' && <div className="f11 dim">生成已停止</div>}
              {item.status === 'failed' && <div className="f11 dim">{item.failure_message || '回复未生成完毕'}</div>}
              {showInsufficiency(result)}
              {!storeConsultation && item.guide_confirmation && item.guide_confirmation === chat.guideConfirmation &&
                <div className="row gap8 wrap mt12">
                  <Button type="primary" size="small" disabled={busy} onClick={() => void ask('确认下单', {
                    guide_confirmation: item.guide_confirmation,
                  })}>确认下单</Button>
                  <Button size="small" disabled={busy} onClick={() => void ask('取消本次下单', {
                    guide_confirmation: item.guide_confirmation,
                  })}>取消</Button>
                </div>}
              {!storeConsultation && result.order && <GuideOrderCard token={token} conversationId={conversation.id}
                messageId={item.id} order={result.order} refresh={() => chat.refresh(false)} />}
              {result.needs_shipping_address && <Button size="small" onClick={openPicker}>设置收货地址</Button>}
              {promptMessage && item.id === promptMessage.id && <div className="sf-human-service-actions">
                <Button size="small" type="primary" loading={serviceAction === 'continue'}
                  disabled={chat.sending || serviceAction === 'end'} onClick={() => void changeService('continue')}>继续人工</Button>
                <Button size="small" loading={serviceAction === 'end'}
                  disabled={chat.sending || serviceAction === 'continue'} onClick={() => void changeService('end')}>结束人工</Button>
              </div>}
              {storeConsultation && <ChatCitations citations={[...(Array.isArray(item.citations) ? item.citations : []), ...(result.citations ?? [])]} />}
              {storeConsultation && item.after_sales_ticket_id && <Link className="btn btn-sm" to={casePath(item.after_sales_ticket_id)}>查看售后工单</Link>}
              {storeConsultation && !humanConversation && item.after_sales_confirmation &&
                item.after_sales_confirmation === chat.afterSalesConfirmation && <div className="row gap8 wrap mt12">
                  <Button type="primary" size="small" disabled={busy} onClick={() => void ask('确认申请', {
                    after_sales_confirmation: item.after_sales_confirmation,
                  })}>确认提交售后</Button>
                  <Button size="small" disabled={busy} onClick={() => void ask('取消售后申请', {
                    after_sales_confirmation: item.after_sales_confirmation,
                  })}>取消申请</Button>
                </div>}
              {(result.bundle || result.preview) ? <Button size="small" type="link"
                onClick={() => setInspected(item.id)}>查看本条购买建议</Button> : null}
            </div>
          </article>;
        })}
        {conversation.conversation_type === 'ai_shopping' && !isMockMode && !chat.denied && !closed &&
          !chat.generation && chat.guideSuggestion &&
          <PreferenceSuggestion key={chat.guideSuggestion.message_id} token={token} conversationId={conversation.id}
            suggestion={chat.guideSuggestion} busy={busy} onComplete={chat.clearGuideSuggestion} />}
        {chat.generation && <article className="sf-chat-row" aria-busy="true">
          <div className="sf-chat-avatar"><RobotOutlined /></div>
          <div className="sf-chat-bubble">
            <div className="sf-chat-author">AI</div>
            {chat.generation.text && <ChatMarkdown content={chat.generation.text} plainReferences={!storeConsultation} />}
            {showInsufficiency(liveResult)}
            {storeConsultation && <ChatCitations citations={liveResult?.citations ?? []} />}
            <div className="f12 dim" role="status">{chat.connection === 'reconnecting' ? '回复连接中断，正在重连…'
              : chat.connection === 'disconnected' ? '回复连接已中断，已收到的内容仍保留。'
                : chat.generation.progress}</div>
          </div>
        </article>}
      </div>
      <div className="sf-buyer-chat-composer">
        {serviceError && <Alert className="mb12" type="error" showIcon title={serviceError} />}
        {chat.error && !chat.denied && <Alert className="mb12" type="info" showIcon title={chat.error}
          action={<Button size="small" onClick={() => void chat.refresh()}>刷新历史</Button>} />}
        {chat.markReadError && <Button size="small" onClick={() => void chat.markRead()}>重试标记已读</Button>}
        {chat.unsent && <Button className="mb12" size="small" loading={chat.sending}
          onClick={() => { if (chat.unsent) void chat.send(chat.unsent).then((ok) => { if (ok) setInput(''); }); }}>重试原消息</Button>}
        {chat.connection === 'disconnected' && <Button className="mb12" size="small" onClick={chat.reconnect}>重新连接</Button>}
        {storeConsultation && !isMockMode && <Button className="mb12" size="small" disabled={busy || !!serviceAction}
          onClick={() => setShareOrder(true)}>发送店铺订单</Button>}
        <div className="sf-chat-compose-row">
          <Input.TextArea aria-label="消息内容" value={input} maxLength={3000} autoSize={{ minRows: 2, maxRows: 4 }}
            disabled={chat.denied || closed || chat.sending || !!chat.unsent}
            placeholder={closed ? '会话已结束' : humanConversation ? '给店铺运营发送消息' : '输入消息'}
            onChange={(event) => setInput(event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== 'Enter' || event.shiftKey) return;
              // Safari can clear isComposing before dispatching the IME confirmation key.
              if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
              event.preventDefault();
              if (!event.repeat) ask(input);
            }} />
          {chat.generation ? <Button loading={chat.cancelling} disabled={chat.generation.stopping}
            onClick={() => void chat.cancel()}>{chat.generation.stopping ? '正在停止' : '停止生成'}</Button>
            : <Button type="primary" icon={<SendOutlined />} loading={chat.sending} disabled={busy || !!serviceAction || !input.trim()}
              onClick={() => ask(input)}>发送</Button>}
        </div>
      </div>
    </section>
    {!storeConsultation && <ChatSuggestions result={suggestions} busy={busy} preview={setPreview} />}
    <Modal open={!!preview} title="确认试算组合" okText="确认数量并试算" onCancel={() => setPreview(undefined)}
      onOk={() => {
        if (!preview || busy) return;
        const confirmed_bundle = preview.map(({ product_id, quantity }) => ({ product_id, quantity }));
        setPreview(undefined);
        ask('请按已确认的商品与数量，按店铺试算优惠。', { confirmed_bundle });
      }}>
      {preview?.map((item, i) => <div className="sumline" key={i}>
        <span>{item.product?.store?.name ? `${item.product.store.name} · ` : ''}{item.product?.title ?? item.product_id}</span>
        <b>× {item.quantity}</b>
      </div>)}
      <p className="f12 dim mt12">试算结果用于选购参考，结算前会重新校验。</p>
    </Modal>
    {handoff && <BuyerHandoff token={token} conversation={conversation} result={suggestions} close={() => setHandoff(false)}
      completed={(result) => {
        chat.setHumanService({ ticket_id: result.ticket_id, status: result.status, prompted: false });
        onUpdate();
        void chat.refresh(false);
      }} />}
    {shareOrder && <ShareStoreOrder token={token} conversationId={conversation.id} busy={busy}
      close={() => setShareOrder(false)} send={(order, text) => ask(`订单 ${order.order_no}${text ? `：${text}` : ''}`,
        { shared_order_id: order.id })} />}
  </div>;
}

function ShareStoreOrder({ token, conversationId, busy, close, send }: {
  token: string; conversationId: string; busy: boolean; close: () => void;
  send: (order: ShareableOrder, text: string) => Promise<boolean>;
}) {
  const [page, setPage] = useState(1);
  const [orders, setOrders] = useState<ShareableOrder[]>([]);
  const [total, setTotal] = useState(0);
  const [selected, setSelected] = useState<string>();
  const [text, setText] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    void buyerChatApi.shareableOrders(token, conversationId, page, controller.signal).then((data) => {
      if (controller.signal.aborted) return;
      setOrders(data.items);
      setTotal(data.total);
    }, (cause) => {
      if (!controller.signal.aborted) setError(chatError(cause, '当前店铺的订单暂时无法加载。'));
    }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [token, conversationId, page]);
  const order = orders.find((entry) => entry.id === selected);
  return <Modal open title="发送店铺订单" okText="发送" onCancel={close} confirmLoading={busy}
    okButtonProps={{ disabled: !order || loading || !!error }} onOk={() => {
      if (order) void send(order, text.trim()).then(close);
    }}>
    {error && <Alert className="mb12" type="error" showIcon title={error} />}
    <Select aria-label="选择当前店铺订单" placeholder="选择本人在当前店铺购买的订单" loading={loading}
      value={selected} onChange={setSelected} style={{ width: '100%' }} disabled={loading || !!error}
      notFoundContent="当前店铺暂无订单" options={orders.map((entry) => ({ value: entry.id,
        label: `${entry.order_no} · ${orderLabels[entry.status] ?? entry.status}` }))} />
    {total > 20 && <Pagination className="mt12" size="small" current={page} total={total} pageSize={20}
      showSizeChanger={false} onChange={(value) => {
        setPage(value); setSelected(undefined); setOrders([]); setError(''); setLoading(true);
      }} />}
    <Input.TextArea className="mt12" aria-label="随订单发送的消息" value={text} maxLength={500}
      placeholder="可同时说明诉求，例如：仅退款 1 件，原因：收到时已破损"
      onChange={(event) => setText(event.target.value)} />
  </Modal>;
}

function GuideOrderCard({ token, conversationId, messageId, order, refresh }: {
  token: string; conversationId: string; messageId: string; order: GuideOrder; refresh: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [cancelled, setCancelled] = useState(false);
  const [notice, setNotice] = useState('');
  const attempt = useRef<string | undefined>(undefined);
  const status = cancelled ? 'cancelled' : order.status;
  const pending = status === 'pending_payment';

  async function cancelOrder() {
    if (busy) return;
    attempt.current ??= newIdempotencyKey('guide-order-cancel');
    setBusy(true);
    setNotice('');
    try {
      const result = await buyerChatApi.cancelGuideOrder(token, conversationId, messageId, attempt.current);
      if (result.id !== order.id || result.status !== 'cancelled') throw new Error('Invalid cancellation receipt');
      setCancelled(true);
    } catch (cause) {
      setNotice(chatError(cause, '暂未收到取消回执，请核对订单后重试。'));
    } finally {
      await refresh();
      setBusy(false);
    }
  }

  return <div className="sf-guide-order">
    <div className="sf-guide-order-head">
      <b>{orderMoney(order.total)}</b>
      <span className={pending ? 'tag warn' : 'tag gray'}>{orderLabels[status] ?? status}</span>
    </div>
    <ul>{order.items.map((item, i) => <li key={i}>{item.title}<span>× {item.quantity}</span></li>)}</ul>
    <div className="sf-guide-order-no">{order.order_no}</div>
    {notice && <div role="alert" className="f12 dim">{notice}</div>}
    <div className="row gap8 wrap">
      {pending ? <>
        <Link className="btn btn-primary btn-sm" to={'/buyer/orders/' + encodeURIComponent(order.id)}>去结算</Link>
        <Popconfirm title="取消这笔待付款订单？" okText="取消订单" cancelText="返回"
          okButtonProps={{ danger: true }} onConfirm={cancelOrder}>
          <Button size="small" loading={busy}>取消订单</Button>
        </Popconfirm>
      </> : <Link className="btn btn-sm" to={'/buyer/orders/' + encodeURIComponent(order.id)}>查看订单</Link>}
    </div>
  </div>;
}

function BuyerHandoff({ token, conversation, result, close, completed }: {
  token: string; conversation: Conversation; result: ChatResult; close: () => void; completed: (result: HandoffResult) => void;
}) {
  const [stores, setStores] = useState<StoreRef[]>(conversation.store ? [conversation.store] : []);
  const [shop, setShop] = useState(conversation.store?.id);
  const [productId, setProductId] = useState(conversation.product?.id);
  const [reason, setReason] = useState('');
  const [loading, setLoading] = useState(!conversation.store);
  const [submitting, setSubmitting] = useState(false);
  const [notice, setNotice] = useState('');
  const [reload, setReload] = useState(0);
  const [receipt, setReceipt] = useState<HandoffResult>();
  const submission = useRef<{ fingerprint: string; key: string } | undefined>(undefined);
  const pending = useRef(false);
  const navigate = useNavigate();

  const sameStore = conversation.conversation_type === 'store_consultation';
  const products = (result.products ?? []).map((item) => item.product).filter((item) => item.store.id === shop);
  useEffect(() => {
    if (conversation.store) return;
    const ctrl = new AbortController();
    const known = new Map<string, StoreRef>();
    async function fetchStores() {
      setLoading(true);
      setNotice('');
      try {
        for (let page = 1; !ctrl.signal.aborted; page += 1) {
          const response = await buyerChatApi.stores(token, page, ctrl.signal);
          response.items.forEach((store) => {
            if (store.status === 'active') known.set(store.id, store);
          });
          if (!response.items.length || page * response.page_size >= response.total) break;
        }
        if (!ctrl.signal.aborted) setStores([...known.values()]);
      } catch (cause) {
        if (!ctrl.signal.aborted) setNotice(chatError(cause, '店铺列表加载失败。'));
      } finally {
        if (!ctrl.signal.aborted) setLoading(false);
      }
    }
    void fetchStores();
    return () => ctrl.abort();
  }, [token, conversation.store, reload]);

  async function submit() {
    if (!shop || !reason.trim() || pending.current) return;
    const body: HandoffRequest = { store_id: shop, reason: reason.trim(), product_id: productId };
    const signature = JSON.stringify(body);
    if (submission.current?.fingerprint !== signature) submission.current = { fingerprint: signature, key: newIdempotencyKey('handoff') };
    pending.current = true;
    setSubmitting(true);
    setNotice('');
    try {
      const transfer = await buyerChatApi.handoff(token, conversation.id, body, submission.current.key);
      if (!transfer?.ticket_id) throw new Error('Invalid handoff response');
      if (sameStore) {
        completed(transfer);
        close();
      } else {
        setReceipt(transfer);
      }
    } catch (cause) {
      setNotice(chatError(cause, '暂未收到转接回执。核对后可用相同参数重试。'));
    } finally {
      pending.current = false;
      setSubmitting(false);
    }
  }

  return <Modal open title={receipt ? '人工服务请求已提交' : '转人工'} onCancel={close} closable={!submitting}
    confirmLoading={submitting} mask={{ closable: false }} keyboard={!submitting}
    okButtonProps={{ disabled: !receipt && (loading || !shop || !reason.trim()) }}
    cancelButtonProps={{ disabled: submitting }} okText={receipt ? '查看店铺消息' : '确认转交'}
    onOk={() => {
      if (receipt) navigate(chatPath('store_consultation', receipt.conversation_id));
      else void submit();
    }}>
    {receipt ? <p>工单 {receipt.ticket_id}。可在店铺消息查看跟进。</p> : <div className="sf-chat-handoff-fields">
      {!sameStore && <>
        <label htmlFor="chat-handoff-shop">选择店铺</label>
        <Select id="chat-handoff-shop" value={shop} loading={loading} disabled={submitting}
          placeholder="请选择要联系的店铺" onChange={(value) => { setShop(value); setProductId(undefined); }}
          options={stores.map((store) => ({ value: store.id, label: store.name }))} />
        {!!products.length && <>
          <label htmlFor="chat-handoff-product">关联商品（可选）</label>
          <Select id="chat-handoff-product" value={productId} allowClear disabled={submitting} onChange={setProductId}
            options={products.map((item) => ({ value: item.id, label: item.title }))} />
        </>}
      </>}
      {sameStore && <p>{conversation.store?.name} {conversation.product?.title}</p>}
      <label htmlFor="chat-handoff-reason">需要人工协助的问题</label>
      <Input.TextArea id="chat-handoff-reason" value={reason} maxLength={500} rows={3} disabled={submitting}
        onChange={(event) => setReason(event.target.value)} placeholder="例如：请核对这件商品能否安装在我的车型上" />
      {notice && <Alert showIcon type="error" title={notice}
        action={!sameStore && !stores.length ? <Button size="small" onClick={() => setReload((value) => value + 1)}>重新加载</Button> : undefined} />}
    </div>}
  </Modal>;
}
