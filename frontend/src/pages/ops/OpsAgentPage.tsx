import { ArrowRightOutlined, PlusOutlined, RobotOutlined, SendOutlined } from '@ant-design/icons';
import { Alert, Button, Input, Select } from 'antd';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { ApiError, isMockMode } from '../../api/client';
import { newIdempotencyKey } from '../../api/idempotency';
import {
  procurementAssistantApi,
  type ProcurementContext, type ProcurementMessage, type ProcurementSource,
} from '../../api/opsProcurementAssistant';
import { useAuth } from '../../auth/AuthContext';
import { getCurrentStore } from '../../auth/permissions';
import { PageContainer } from '../../components/PageContainer';
import { StateFeedback } from '../../components/StateFeedback';
import { ChatMarkdown } from '../buyer/BuyerChatContent';
import { formatQueryTime } from '../buyer/buyerHomeUtils';
import { LogisticsFeedback, useLogisticsQuery } from './LogisticsCommon';

const contextKinds = ['plan', 'order', 'alert', 'product'] as const;
const quickQuestions = [
  '查看本店库存与销量',
  '有哪些需要关注的补货预警？',
  '查看待确认的采购方案',
];

function sourcePath({ kind, id }: ProcurementSource) {
  const safeId = encodeURIComponent(id ?? '');
  switch (kind) {
    case 'plan': return '/ops/purchase/' + safeId;
    case 'order': return '/ops/purchase-orders/' + safeId;
    case 'alert': return '/ops/inventory?tab=alerts&alert_id=' + safeId;
    case 'product': return '/ops/products?product_id=' + safeId;
    case 'alerts': return '/ops/inventory?tab=alerts';
    case 'orders': return '/ops/purchase?tab=orders';
    case 'plans': return '/ops/purchase';
    case 'inventory': return '/ops/inventory';
  }
}

export function OpsAgentPage() {
  const { employee } = useAuth();
  const [params] = useSearchParams();
  const store = employee && getCurrentStore(employee.profile);
  const kind = contextKinds.find((value) => params.get(value + '_id'));
  const targetId = kind ? params.get(kind + '_id') : null;
  if (!employee || !store) return null;
  if (isMockMode) return <PageContainer title="AI 采购助手">
    <div className="card"><StateFeedback kind="empty" title="请连接后端以查询采购数据"
      action={<Link className="btn" to="/ops/purchase">查看采购管理</Link>} /></div>
  </PageContainer>;
  return <ProcurementChat key={[employee.token, store.id, kind, targetId].join(':')}
    token={employee.token} storeName={store.name} kind={kind} targetId={targetId} />;
}

function ProcurementChat({ token, storeName, kind, targetId }: {
  token: string; storeName: string; kind?: ProcurementContext['kind']; targetId: string | null;
}) {
  const [thread, setThread] = useState<string>();
  const [draft, setDraft] = useState('');
  const [notice, setNotice] = useState('');
  const [pending, setPending] = useState(false);
  const [receipt, setReceipt] = useState<string>();
  const [older, setOlder] = useState<ProcurementMessage[]>([]);
  const [before, setBefore] = useState<string | null | undefined>();
  const pendingThread = useRef<string | undefined>(undefined);
  const pendingMessage = useRef<{ thread: string; id: string; content: string } | undefined>(undefined);
  const inFlight = useRef(false);
  const end = useRef<HTMLDivElement>(null);
  const context = useCallback(() => kind && targetId ? { kind, target_id: targetId } : undefined, [kind, targetId]);
  const threads = useLogisticsQuery(useCallback(() => procurementAssistantApi.list(token, context()), [token, context]));
  const current = thread ?? threads.data?.items[0]?.id;
  const history = useLogisticsQuery(useCallback(() => current
    ? procurementAssistantApi.history(token, current)
    : Promise.resolve({ items: [] as ProcurementMessage[], next_before: null }), [token, current]));
  const currentMessages = history.data?.items ?? [];
  const waiting = Boolean(receipt && !currentMessages.some((message) => message.id === receipt && message.status !== 'running')) ||
    currentMessages.some((message) => message.status === 'running');
  const next = before === undefined ? history.data?.next_before : before;

  useEffect(() => {
    if (receipt && history.data?.items.some((message) => message.id === receipt && message.status !== 'running')) {
      setReceipt(undefined);
    }
  }, [receipt, history.data]);

  useEffect(() => {
    if (!waiting || history.loading || history.error) return;
    const timer = window.setTimeout(() => void history.refresh(), 850);
    return () => window.clearTimeout(timer);
  }, [waiting, history.loading, history.error, history.refresh]);

  const latest = history.data?.items.at(-1);
  useEffect(() => {
    end.current?.scrollIntoView({ block: 'nearest' });
  }, [latest?.id, latest?.text]);

  function selectThread(id: string) {
    setThread(id);
    setOlder([]);
    setBefore(undefined);
    setReceipt(undefined);
    setNotice('');
  }

  async function createThread() {
    pendingThread.current ??= crypto.randomUUID();
    const result = await procurementAssistantApi.create(token, pendingThread.current, context());
    pendingThread.current = undefined;
    selectThread(result.id);
    void threads.refresh();
    return result.id;
  }

  async function run(createOnly = false) {
    const question = draft.trim();
    if (inFlight.current || waiting || (!createOnly && !question)) return;
    inFlight.current = true;
    setPending(true);
    setNotice('');
    try {
      const id = createOnly || !current ? await createThread() : current;
      if (createOnly) {
        setDraft('');
        return;
      }
      if (pendingMessage.current?.content !== question || pendingMessage.current.thread !== id) {
        pendingMessage.current = { id: newIdempotencyKey('procurement-question'), thread: id, content: question };
      }
      const result = await procurementAssistantApi.send(token, id, pendingMessage.current.id, question);
      pendingMessage.current = undefined;
      setReceipt(result.assistant_message_id);
      setDraft('');
      if (id === current) void history.refresh();
      void threads.refresh();
    } catch (cause) {
      setNotice(cause instanceof ApiError ? cause.message : '请求暂未完成，请重试。');
    } finally {
      setPending(false);
      inFlight.current = false;
    }
  }

  async function loadOlder() {
    if (!current || !next || inFlight.current) return;
    inFlight.current = true;
    setPending(true);
    try {
      const response = await procurementAssistantApi.history(token, current, next);
      setOlder((existing) => [...response.items, ...existing]);
      setBefore(response.next_before ?? null);
    } catch (cause) {
      setNotice(cause instanceof ApiError ? cause.message : '更早的消息暂未加载成功。');
    } finally {
      setPending(false);
      inFlight.current = false;
    }
  }

  const linked = threads.data?.context;
  const disabled = pending || waiting || (!threads.data && threads.loading) || Boolean(threads.error);
  return <PageContainer title="AI 采购助手" description={storeName + ' · 查询本店采购数据、核对补货依据'}
    actions={<Button icon={<PlusOutlined />} disabled={disabled} onClick={() => void run(true)}>新建会话</Button>}>
    {threads.error && <LogisticsFeedback query={threads} title="采购会话" />}
    {linked && <div className="mb14"><Link className="link" to={sourcePath({ ...linked, label: linked.title })}>
      {linked.title} <ArrowRightOutlined />
    </Link></div>}
    <div className="sf-agent-layout">
      <section className="card sf-agent-chat">
        <div className="card-head row-between wrap">
          <b>采购会话</b>
          {!!threads.data?.items.length && <Select aria-label="采购会话历史" value={current}
            style={{ minWidth: 180, maxWidth: '100%' }} disabled={pending} onChange={selectThread}
            options={threads.data.items.map((item) => ({ value: item.id, label: item.title }))} />}
        </div>
        <div className="sf-agent-messages sf-procurement-messages" aria-label="采购会话消息">
          {history.error ? <LogisticsFeedback query={history} title="采购消息" /> : <>
            {next && <Button size="small" disabled={pending} onClick={() => void loadOlder()}>加载更早消息</Button>}
            {!currentMessages.length && !waiting && <StateFeedback compact kind={history.loading ? 'loading' : 'empty'}
              title={history.loading ? '正在读取会话' : '想查哪项采购数据？'}
              description={history.loading ? undefined : '输入 SKU 或商品名，也可以从右侧选一个问题。'} />}
            {[...older, ...currentMessages].map((message) => <article key={message.id}
              className={'sf-chat-row' + (message.role === 'user' ? ' is-user' : '')}>
              <span className="sf-chat-avatar" aria-hidden>{message.role === 'user' ? '我' : <RobotOutlined />}</span>
              <div className="sf-chat-bubble">
                <div className="sf-chat-author">
                  {message.role === 'user' ? '我' : message.model_used ? 'AI 采购助手' : '采购查询'}
                  <span className="sf-chat-time">{formatQueryTime(message.created_at)}</span>
                </div>
                {message.text ? (message.role === 'user' ? <p>{message.text}</p> : <ChatMarkdown content={message.text} />)
                  : <p role="status">{message.status === 'running' ? '正在整理本店数据…' : '本次答复未完成，请重新提问。'}</p>}
                {!!message.sources.length && <div className="sf-buyer-citations" aria-label="采购数据来源">
                  {message.sources.map((entry) => <Link key={entry.kind + ':' + (entry.id ?? entry.label)}
                    className="btn btn-sm" to={sourcePath(entry)}>{entry.label} <ArrowRightOutlined /></Link>)}
                </div>}
              </div>
            </article>)}
            {waiting && !currentMessages.some((message) => message.status === 'running') && <p role="status">正在整理本店数据…</p>}
          </>}
          <div ref={end} />
        </div>
        <div className="sf-agent-compose">
          {notice && <Alert className="mb12" type="error" showIcon message={notice} />}
          <Input.TextArea aria-label="采购问题" value={draft} maxLength={500} disabled={disabled}
            placeholder="例如：这款保温杯还有多少库存？"
            autoSize={{ minRows: 2, maxRows: 4 }} onChange={(event) => setDraft(event.target.value)}
            onPressEnter={(event) => {
              if (!event.shiftKey && !event.nativeEvent.isComposing) {
                event.preventDefault();
                if (!disabled) void run();
              }
            }} />
          <div className="sf-agent-compose-foot">
            <span className="f11 dim">Enter 发送 · Shift + Enter 换行</span>
            <Button type="primary" icon={<SendOutlined />} disabled={disabled || !draft.trim()}
              loading={pending || waiting} onClick={() => void run()}>发送</Button>
          </div>
        </div>
      </section>
      <aside className="sf-agent-side">
        <div className="card">
          <div className="card-head"><b>快捷问题</b></div>
          <div className="card-body sf-quick-prompts">
            {(kind === 'plan' ? ['解释当前采购方案', '确认前需要核对哪些信息？']
              : kind === 'order' ? ['这张采购单现在是什么状态？', '还有多少件未收货？']
              : quickQuestions).map((question) => <button key={question} type="button" disabled={disabled}
              onClick={() => setDraft(question)}>{question}<ArrowRightOutlined /></button>)}
          </div>
        </div>
        <div className="card">
          <div className="card-head"><b>采购业务</b></div>
          <div className="card-body sf-agent-links">
            <Link to="/ops/inventory">库存监控 <ArrowRightOutlined /></Link>
            <Link to="/ops/inventory?tab=alerts">补货预警 <ArrowRightOutlined /></Link>
            <Link to="/ops/purchase">采购管理 <ArrowRightOutlined /></Link>
          </div>
        </div>
      </aside>
    </div>
  </PageContainer>;
}
