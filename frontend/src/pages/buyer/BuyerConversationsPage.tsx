import { DeleteOutlined, MessageOutlined, PlusOutlined } from '@ant-design/icons';
import { Alert, Button, Modal, Pagination } from 'antd';
import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { buyerChatApi, type ConversationPage } from '../../api/buyerChat';
import type { Conversation, ConversationType, CreateConversation } from '../../api/buyerChatTypes';
import { ApiError, isMockMode } from '../../api/client';
import { newIdempotencyKey } from '../../api/idempotency';
import { useAuth } from '../../auth/AuthContext';
import { PageContainer } from '../../components/PageContainer';
import { StateFeedback } from '../../components/StateFeedback';
import { BuyerChatRoom } from './BuyerChatRoom';
import { ambiguousWrite, chatError, chatPath, messagePreview, safeProductImage } from './buyerChatUtils';
import { formatQueryTime } from './buyerHomeUtils';

function conversationListError(cause: unknown, isGuide: boolean) {
  const label = isGuide ? '导购历史' : '店铺咨询';
  if (cause instanceof ApiError && cause.status === 404) {
    return `当前服务暂未提供${label}查询。`;
  }
  return chatError(cause, `${label}加载失败。`);
}

export function StartBuyerConversation({ token, payload, label, type = 'default' }: {
  token: string; payload: CreateConversation; label: string; type?: 'primary' | 'default';
}) {
  const [busy, setBusy] = useState(false);
  const [tip, setTip] = useState('');
  const key = useRef<string | undefined>(undefined);
  const pending = useRef(false);
  const active = useRef(false);
  const navigate = useNavigate();
  useEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);
  async function start() {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setTip('');
    key.current ??= newIdempotencyKey('buyer-conversation');
    try {
      const created = await buyerChatApi.create(token, payload, key.current);
      if (!created?.id || created.conversation_type !== payload.conversation_type ||
        (payload.conversation_type === 'store_consultation' && created.store?.id !== payload.store_id)) {
        throw new ApiError(200, 'INVALID_RESPONSE', '会话回执不完整，请稍后核对。');
      }
      key.current = undefined;
      if (active.current) navigate(chatPath(payload.conversation_type, created.id));
    } catch (cause) {
      if (!ambiguousWrite(cause)) key.current = undefined;
      if (active.current) setTip(chatError(cause, '会话暂未创建成功，可以重试。'));
    } finally {
      pending.current = false;
      if (active.current) setBusy(false);
    }
  }
  return <div className="sf-chat-start"><Button type={type} loading={busy}
    icon={payload.conversation_type === 'ai_shopping' ? <PlusOutlined /> : <MessageOutlined />} onClick={() => void start()}>
    {label}</Button>{tip && <span role="alert" className="f12">{tip}</span>}</div>;
}

export function BuyerConversationsPage({ type }: { type: ConversationType }) {
  const { buyer } = useAuth();
  const { conversationId } = useParams();
  if (!buyer) return null;
  return <Conversations key={`${buyer.token}:${type}:${conversationId ?? ''}`}
    token={buyer.token} type={type} selectedId={conversationId} />;
}

function Conversations({ token, type, selectedId }: { token: string; type: ConversationType; selectedId?: string }) {
  const [history, setHistory] = useState<ConversationPage>();
  const [page, setPage] = useState(1);
  const [updates, setUpdates] = useState(0);
  const [loading, setLoading] = useState(true);
  const [historyError, setHistoryError] = useState('');
  const [active, setActive] = useState<Conversation>();
  const [activeLoading, setActiveLoading] = useState(!!selectedId);
  const [activeError, setActiveError] = useState('');
  const [activeDenied, setActiveDenied] = useState(false);
  const [retryActive, setRetryActive] = useState(0);
  const [deleteTarget, setDeleteTarget] = useState<Conversation>();
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState('');
  const deletePending = useRef(false);
  const navigate = useNavigate();
  const isGuide = type === 'ai_shopping';

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setHistoryError('');
    void buyerChatApi.list(token, type, page, controller.signal).then((result) => {
      if (!controller.signal.aborted) setHistory({ ...result, items: result.items.filter((item) => item.conversation_type === type) });
    }).catch((cause: unknown) => {
      if (!controller.signal.aborted) {
        setHistory(undefined);
        setHistoryError(conversationListError(cause, isGuide));
      }
    }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    let polling = false;
    const timer = isGuide ? undefined : setInterval(() => {
      if (polling || document.visibilityState !== 'visible') return;
      polling = true;
      void buyerChatApi.list(token, type, page, controller.signal).then((result) => {
        if (!controller.signal.aborted) {
          setHistory({ ...result, items: result.items.filter((item) => item.conversation_type === type) });
          setHistoryError('');
        }
      }).catch(() => undefined).finally(() => { polling = false; });
    }, 12_000);
    return () => { controller.abort(); clearInterval(timer); };
  }, [token, type, page, updates, isGuide]);

  useEffect(() => {
    if (!selectedId) return;
    const controller = new AbortController();
    async function lookup() {
      setActiveLoading(true);
      setActiveError('');
      setActiveDenied(false);
      try {
        for (let current = 1; !controller.signal.aborted; current += 1) {
          const result = await buyerChatApi.list(token, type, current, controller.signal);
          if (controller.signal.aborted) return;
          const entry = result.items.find((item) => item.id === selectedId && item.conversation_type === type);
          if (entry && (isGuide ? !entry.store : !!entry.store)) { setActive(entry); return; }
          if (!result.items.length || current * (result.page_size || 20) >= result.total) break;
        }
        if (!controller.signal.aborted) {
          setActiveDenied(true);
          setActiveError('会话不在当前账号的此类历史中。');
        }
      } catch (cause) {
        if (!controller.signal.aborted) {
          setActiveDenied(cause instanceof ApiError && cause.status === 403);
          setActiveError(conversationListError(cause, isGuide));
        }
      } finally { if (!controller.signal.aborted) setActiveLoading(false); }
    }
    void lookup();
    return () => controller.abort();
  }, [token, type, isGuide, selectedId, retryActive]);

  async function deleteConversation() {
    if (!deleteTarget || deletePending.current) return;
    const id = deleteTarget.id;
    deletePending.current = true;
    setDeleting(true);
    setDeleteError('');
    try {
      const result = await buyerChatApi.remove(token, id);
      if (result?.deleted !== true) throw new ApiError(200, 'INVALID_RESPONSE', '暂未收到删除回执。');
      setDeleteTarget(undefined);
      if (id === selectedId) {
        navigate(chatPath(type), { replace: true });
      } else {
        if (page > 1 && history?.items.length === 1) setPage(page - 1);
        setUpdates((value) => value + 1);
      }
    } catch (cause) {
      setDeleteError(chatError(cause, '会话暂未删除，请重试。'));
    } finally {
      deletePending.current = false;
      setDeleting(false);
    }
  }

  const rows = history?.items ?? [];
  const groups = new Map<string, Conversation[]>();
  if (!isGuide) for (const row of rows) {
    if (!row.store?.id) continue;
    groups.set(row.store.id, [...(groups.get(row.store.id) ?? []), row]);
  }

  const unread = [...groups.values()].flat().reduce((total, row) => total + Math.max(0, row.unread_count || 0), 0);
  const listError = historyError ? <StateFeedback compact kind="error" title={isGuide ? '导购历史加载失败' : '消息加载失败'} description={historyError}
    action={<Button size="small" onClick={() => setUpdates((value) => value + 1)}>重试</Button>} /> : null;
  const pagination = !!history && history.total > history.page_size && <Pagination size="small" current={page}
    total={history.total} pageSize={history.page_size} showSizeChanger={false} onChange={setPage} />;
  const current = active && (rows.find((row) => row.id === active.id) ?? active);
  const guideAvailable = isMockMode || (current?.generation_available ?? history?.generation_available) !== false;

  return <PageContainer title={isGuide ? 'AI 导购' : selectedId ? '店铺咨询' : '我的消息'}
    description={isGuide ? (guideAvailable ? '根据用途、预算和安装条件比较多家店铺的商品。' : '查看跨店导购历史，或选择店铺咨询人工客服。') : selectedId ? undefined : '继续查看各店铺的咨询和客服回复。'}
    actions={isGuide ? <StartBuyerConversation token={token} payload={{ conversation_type: 'ai_shopping' }} type="primary" label="新建会话" />
      : selectedId ? <Link className="btn" to={chatPath(type)}>返回消息</Link>
        : <>
          {!loading && history && !historyError && <span className={`tag ${unread ? 'info' : 'gray'}`} aria-live="polite">
            本页 {unread} 条未读
          </span>}
          <Link className="btn" to="/buyer/home">逛逛商品</Link>
        </>}>
    {!isMockMode && (isGuide ? !guideAvailable : active?.status === 'active' && !active.handoff_status && active.generation_available === false) &&
      <Alert className="mb14" type="info" showIcon
        message={isGuide ? '商品推荐暂不可用。你仍可用商品名称或 SKU 下单。' : '自动回复暂不可用，可以使用转人工。'} />}
    <div className={isGuide ? 'sf-guide-layout' : undefined}>
    {isGuide && <aside className="card sf-guide-history">
        <div className="card-head"><b>导购历史</b></div>
        {listError ?? (loading && !rows.length ? <StateFeedback compact kind="loading" title="正在加载历史" />
          : !rows.length ? <StateFeedback compact kind="empty" title="暂无导购历史" /> : <nav aria-label="导购历史">
            {rows.map((row) => <div className="sf-guide-history-entry" key={row.id}>
              <Link className="msg-row" to={chatPath(type, row.id)} aria-current={row.id === selectedId ? 'page' : undefined}>
                <div className="msg-main">
                  <div className="msg-title" title={row.title}>{row.title || '新导购会话'}</div>
                  <div className="msg-sub">{row.last_message_at ? formatQueryTime(row.last_message_at) : ''}</div>
                </div>
              </Link>
              <Button type="text" size="small" icon={<DeleteOutlined />}
                className="sf-guide-delete" title="删除会话"
                aria-label={'删除会话：' + (row.title || '新导购会话')}
                onClick={() => { setDeleteError(''); setDeleteTarget(row); }} />
            </div>)}
          </nav>)}
        {pagination && <div className="card-body">{pagination}</div>}
      </aside>}
      {selectedId ? current ? <BuyerChatRoom token={token} conversation={current} onUpdate={() => setUpdates((value) => value + 1)} />
        : <div className="card"><StateFeedback kind={activeLoading ? 'loading' : activeDenied ? 'denied' : 'error'}
          title={activeLoading ? '正在打开会话' : '无法打开会话'} description={activeError}
          action={!activeLoading && !activeDenied ? <Button onClick={() => setRetryActive((value) => value + 1)}>重试</Button> : undefined} /></div>
        : isGuide ? <div className="card sf-guide-intro">
          <MessageOutlined />
          <h2>今天想选什么？</h2>
          <p>新建会话，或打开一条历史继续咨询。</p>
          <p className="f12 dim">你可以问：「哪款杯子适合通勤，杯盖和密封圈可以拆洗吗？」</p>
        </div> : <div className="msg-groups">
          {listError ?? (loading && !rows.length ? <StateFeedback kind="loading" title="正在读取店铺消息" />
            : groups.size ? [...groups.entries()].map(([id, items]) => <section className="msg-store" key={id}>
              <div className="msg-store-head"><div className="msg-store-id"><div className="msg-store-mark">{items[0].store?.name.slice(0, 2)}</div>
                <b>{items[0].store?.name}</b></div><Link className="link" to={`/buyer/stores/${encodeURIComponent(id)}`}>进店</Link></div>
              {items.map((row) => {
                const thumbnail = safeProductImage(row.product?.image_url);
                return <Link className="msg-row" key={row.id} to={chatPath(type, row.id)}>
                  {thumbnail && <img className="msg-thumb" src={thumbnail} alt="" referrerPolicy="no-referrer" />}
                  <div className="msg-main">
                    <div className="msg-title">{row.product?.title || row.title || '店铺咨询'}
                      {row.handoff_status === 'waiting_assignment' && <span className="tag warn">待客服接入</span>}</div>
                    <div className="msg-sub">{messagePreview(row) ?? '暂无消息'}</div>
                  </div>
                  <div className="msg-side"><div className="msg-time">{row.last_message_at ? formatQueryTime(row.last_message_at) : ''}</div>
                    {row.unread_count > 0 && <span className="msg-unread" aria-label={`${row.unread_count} 条未读`}>{row.unread_count}</span>}</div>
                </Link>;
              })}
            </section>) : <div className="card"><StateFeedback kind="empty" title="暂无店铺咨询"
              description="从商品详情或店铺详情可发起咨询。" /></div>)}
          {pagination}
        </div>}
    </div>
    {!isGuide && !!selectedId && historyError && <Alert className="mt12" type="warning" title="店铺消息列表暂未更新" />}
    {isGuide && <Modal open={!!deleteTarget} title="删除导购会话"
      okText="删除" cancelText="取消" okButtonProps={{ danger: true }} confirmLoading={deleting}
      cancelButtonProps={{ disabled: deleting }} closable={!deleting} keyboard={!deleting} mask={{ closable: false }}
      onOk={() => void deleteConversation()} onCancel={() => { if (!deleting) setDeleteTarget(undefined); }}>
      <p>确认从导购历史删除「{deleteTarget?.title || '新导购会话'}」？</p>
      {deleteError && <Alert type="error" showIcon message={deleteError} />}
    </Modal>}
  </PageContainer>;
}
