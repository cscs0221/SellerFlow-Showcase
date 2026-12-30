import {
  ArrowRightOutlined, BarChartOutlined, ClockCircleOutlined, CommentOutlined, DeleteOutlined, HistoryOutlined, PlusOutlined,
  ReloadOutlined, RobotOutlined, SendOutlined,
} from '@ant-design/icons';
import { Alert, Button, Input, Popconfirm } from 'antd';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { ApiError, isMockMode } from '../../api/client';
import { employeeRequest } from '../../api/employeeRequest';
import { useAuth } from '../../auth/AuthContext';
import { getCurrentStore } from '../../auth/permissions';
import { PageContainer } from '../../components/PageContainer';
import { StateFeedback } from '../../components/StateFeedback';
import { LogisticsFeedback, useLogisticsQuery } from './LogisticsCommon';
import { PromotionBreakdown, type Promotion } from './PromotionBreakdown';
import { formatKnowledgeTime } from './knowledgeUtils';

interface Finding {
  id: string;
  title: string;
  reason: string;
  sources?: string[];
  metrics?: { label: string; value: string }[];
  breakdown?: { label: string; count: number; detail: string; id?: string }[];
  attention?: boolean;
  urgency?: number;
  action?: string;
}

interface Report {
  items: Finding[];
  report_date?: string;
  data_as_of?: string;
}

interface Advice extends Report {
  summary: string;
  promotion?: Promotion;
  recommendations?: { title: string; detail: string; mode?: 'model' | 'rules' }[];
  thread?: Thread;
  turn_id?: string;
}

interface Thread {
  id: string;
  title: string;
  last_message_at: string;
}

interface Page<T> {
  items: T[];
  next_before: string | null;
}

interface Turn {
  id: string;
  question: string;
  answer?: Advice;
  error?: string;
}

type View = 'daily' | 'chat';

const examples = [
  { title: '查看待办', question: '店铺有什么需要处理的吗？' },
  { title: '了解经营走势', question: '过去 14 天的经营表现怎么样？' },
  { title: '促销联合分析', question: '结合近 7 天销量、库存和物流，哪些商品适合促销？' },
  { title: '核对库存和物流', question: '库存和物流风险有哪些？' },
];

const followupQuestions: Record<string, string> = {
  sales: '近 30 天的销售表现怎么样？',
  inventory: '现在有哪些库存问题需要优先核对？',
  logistics: '有哪些货件可能影响补货？',
  security: '目前店铺有什么安全问题？',
  service: '哪些客服时效问题需要跟进？',
  marketing: '安排促销前，有哪些库存问题要先核对？',
};

const findingLinks: Record<string, { to: string; label: string }> = {
  security: { to: '/ops/governance/security', label: '查看安全监控' },
  sales: { to: '/ops/governance', label: '查看经营监控' },
  marketing: { to: '/ops/settings', label: '查看店铺规则' },
  discount_usage: { to: '/ops/settings', label: '查看优惠规则' },
};

export function OpsManagementAdvicePage() {
  const { employee } = useAuth();
  const store = employee && getCurrentStore(employee.profile);
  if (!employee || !store) return null;
  return <ManagementAdvice key={employee.token + ':' + store.id} token={employee.token}
    store={store.name} timeZone={store.timezone} />;
}

function ManagementAdvice({ token, store, timeZone }: { token: string; store: string; timeZone?: string }) {
  const [view, setView] = useState<View>('chat');
  const [draft, setDraft] = useState('');
  const [turns, setTurns] = useState<Turn[]>([]);
  const [loading, setLoading] = useState(false);
  const [currentThread, setCurrentThread] = useState<string>();
  const [history, setHistory] = useState<Thread[]>([]);
  const [historyCursor, setHistoryCursor] = useState<string | null>(null);
  const [turnCursor, setTurnCursor] = useState<string | null>(null);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [threadLoading, setThreadLoading] = useState(false);
  const [historyError, setHistoryError] = useState('');
  const [threadError, setThreadError] = useState('');
  const [historyOpen, setHistoryOpen] = useState(false);
  const [deleting, setDeleting] = useState<string>();
  const [deleteError, setDeleteError] = useState('');
  const deletedThreads = useRef(new Set<string>());
  const activeRequest = useRef(false);
  const threadKey = useRef<string | undefined>(undefined);
  const scrollAnchor = useRef<number | undefined>(undefined);
  const thread = useRef<HTMLDivElement>(null);
  const daily = useLogisticsQuery(useCallback(() => isMockMode ? Promise.resolve(null) :
    employeeRequest<Report | null>('/ops/advice/daily', token), [token]));

  useEffect(() => {
    if (view === 'chat' && turns.length && thread.current) {
      thread.current.scrollTop = thread.current.scrollHeight - (scrollAnchor.current ?? 0);
      scrollAnchor.current = undefined;
    }
  }, [view, turns.length, loading]);

  const loadHistory = useCallback(async (before?: string) => {
    if (isMockMode) return;
    setHistoryLoading(true);
    setHistoryError('');
    try {
      const page = await employeeRequest<Page<Thread>>('/ops/advice/conversations', token, { query: { before } });
      setHistory((previous) => {
        const incoming = new Map(page.items.map((item) => [item.id, item]));
        const known = new Map(previous.map((item) => [item.id, item]));
        for (const [id, item] of incoming) {
          if (!known.has(id) || known.get(id)!.last_message_at < item.last_message_at) known.set(id, item);
        }
        return [...known.values()].filter((item) => !deletedThreads.current.has(item.id))
          .sort((a, b) => b.last_message_at.localeCompare(a.last_message_at));
      });
      setHistoryCursor(page.next_before);
    } catch {
      setHistoryError('暂时无法读取历史对话');
    } finally {
      setHistoryLoading(false);
    }
  }, [token]);

  useEffect(() => { void loadHistory(); }, [loadHistory]);

  async function openThread(id: string, before?: string) {
    if (loading || threadLoading || deleting || activeRequest.current) return;
    setThreadLoading(true);
    setThreadError('');
    try {
      const page = await employeeRequest<Page<Turn>>('/ops/advice/conversations/' + id, token, { query: { before } });
      if (before && thread.current) scrollAnchor.current = thread.current.scrollHeight - thread.current.scrollTop;
      setTurns((previous) => before ? [...page.items, ...previous] : page.items);
      setTurnCursor(page.next_before);
      threadKey.current = id;
      setCurrentThread(id);
      setHistoryOpen(false);
      if (!before) setDraft('');
    } catch {
      setThreadError('暂时无法打开对话，请重试。');
    } finally {
      setThreadLoading(false);
    }
  }

  function newThread() {
    threadKey.current = undefined;
    setCurrentThread(undefined);
    setTurnCursor(null);
    setTurns([]);
    setDraft('');
    setThreadError('');
    setHistoryOpen(false);
  }

  async function deleteThread(id: string) {
    if (deleting || threadLoading || activeRequest.current) return;
    setDeleting(id);
    setDeleteError('');
    try {
      await employeeRequest('/ops/advice/conversations/' + id, token, { method: 'DELETE' });
      deletedThreads.current.add(id);
      setHistory((previous) => previous.filter((item) => item.id !== id));
      if (threadKey.current === id) {
        newThread();
        setHistoryOpen(historyOpen);
      }
    } catch {
      setDeleteError('暂时无法删除对话，请重试。');
    } finally {
      setDeleting(undefined);
    }
  }

  async function ask(question = draft, retryId?: string) {
    const text = question.trim();
    if (!text || activeRequest.current || threadLoading || deleting || isMockMode) return;
    activeRequest.current = true;
    threadKey.current ??= crypto.randomUUID();
    const clientId = retryId ?? crypto.randomUUID();
    setView('chat');
    setDraft('');
    setLoading(true);
    setTurns((previous) => [...(retryId ? previous.slice(0, -1) : previous), { id: clientId, question: text }]);
    try {
      const answer = await employeeRequest<Advice>('/ops/advice/ask', token, {
        method: 'POST', body: { question: text, thread_id: threadKey.current, client_message_id: clientId }, timeoutMs: 32_000,
      });
      if (!Array.isArray(answer?.items) || !answer.thread || !answer.turn_id) {
        throw new ApiError(0, 'INVALID_RESPONSE', '暂时无法读取分析结果');
      }
      const saved = answer.thread;
      setCurrentThread(saved.id);
      setHistory((previous) => [saved, ...previous.filter((item) => item.id !== saved.id)]);
      setTurns((previous) => [...previous.slice(0, -1), { id: answer.turn_id!, question: text, answer }]);
    } catch (caught) {
      const error = caught instanceof ApiError ? caught.message : '暂时无法获取分析结果，请重试。';
      setTurns((previous) => [...previous.slice(0, -1), { id: clientId, question: text, error }]);
    } finally {
      activeRequest.current = false;
      setLoading(false);
    }
  }

  return <PageContainer title="AI 管理助手"
    actions={<Link className="btn" to="/ops/governance">返回经营监控</Link>}>
    {isMockMode ? <section className="card"><StateFeedback kind="empty" title="连接店铺数据后可使用管理助手" /></section> :
      <div className="sf-management-workspace">
        <div className="sf-management-toolbar">
          <nav aria-label="管理助手视图">
            <Button type="text" aria-pressed={view === 'chat'} icon={<CommentOutlined />}
              onClick={() => setView('chat')}>AI 对话</Button>
            <Button type="text" aria-pressed={view === 'daily'} icon={<BarChartOutlined />}
              onClick={() => setView('daily')}>经营日报</Button>
          </nav>
          {view === 'chat' ? <Button className="sf-management-history-toggle" type="text" icon={<HistoryOutlined />}
            aria-expanded={historyOpen} onClick={() => setHistoryOpen(!historyOpen)}>历史对话</Button> :
            <Button type="text" icon={<ReloadOutlined />} loading={daily.loading}
              onClick={() => void daily.refresh()}>刷新日报</Button>}
        </div>
        {view === 'chat' ? <div className="sf-management-dialogue">
          <aside className={'sf-management-history' + (historyOpen ? ' is-open' : '')} aria-label="历史对话">
            <div className="sf-management-history-heading">
              <h2>对话记录</h2>
              <Button size="small" icon={<PlusOutlined />} disabled={loading || threadLoading || !!deleting}
                onClick={newThread}>新对话</Button>
            </div>
            {historyError && <Button type="link" size="small" onClick={() => void loadHistory()}>重试读取历史对话</Button>}
            {deleteError && <Alert type="error" showIcon title={deleteError} />}
            {!history.length && !historyError && <p>{historyLoading ? '正在加载对话…' : '暂无历史对话'}</p>}
            <div className="sf-management-history-list">
              {history.map((item) => <div className={'sf-management-history-row' + (currentThread === item.id ? ' is-current' : '')}
                key={item.id}>
                <button className="sf-management-history-item" type="button" title={item.title}
                  disabled={loading || threadLoading || !!deleting} aria-current={currentThread === item.id ? 'true' : undefined}
                  onClick={() => void openThread(item.id)}>
                  <span>{item.title}</span><small>{formatKnowledgeTime(item.last_message_at, timeZone)}</small>
                </button>
                <Popconfirm title="删除这条对话？" description={item.title} okText="删除对话" cancelText="取消"
                  okButtonProps={{ danger: true }} onConfirm={() => deleteThread(item.id)}>
                  <Button className="sf-management-history-delete" type="text" size="small" danger
                    icon={<DeleteOutlined />} aria-label={'删除对话：' + item.title} title="删除对话"
                    disabled={loading || threadLoading || !!deleting} />
                </Popconfirm>
              </div>)}
            </div>
            {historyCursor && <Button type="link" size="small" loading={historyLoading}
              onClick={() => void loadHistory(historyCursor)}>更多对话</Button>}
          </aside>
          <section className="sf-management-chat" aria-label="店铺对话">
          {threadError && <Alert type="error" showIcon title={threadError} />}
          {threadLoading && !turns.length && <p className="sf-management-progress" role="status">正在读取对话…</p>}
          {turns.length ? <div className="sf-management-thread" ref={thread} aria-live="polite">
            {turnCursor && currentThread && <Button type="link" size="small" loading={threadLoading}
              onClick={() => void openThread(currentThread, turnCursor)}>更早的消息</Button>}
            {turns.map((turn, index) => <div className="sf-management-turn" key={turn.id}>
              <div className="sf-management-user">{turn.question}</div>
              <div className="sf-management-reply">
                <div className="sf-management-avatar" aria-hidden><RobotOutlined /></div>
                <div className="sf-management-reply-body">
                  {turn.answer && <Answer answer={turn.answer} timeZone={timeZone} />}
                  {turn.error && <Alert type="error" showIcon title={turn.error}
                    action={index === turns.length - 1 && <Button size="small" onClick={() => void ask(turn.question, turn.id)}>重试</Button>} />}
                  {!turn.error && !turn.answer && <p role="status">正在核对本店数据…</p>}
                </div>
              </div>
            </div>)}
          </div> : <div className="sf-management-welcome">
            <div className="sf-management-avatar" aria-hidden><RobotOutlined /></div>
            <h2>想了解店铺的什么？</h2>
            <p>面向 {store}。直接输入问题，可以接着追问、比较时间范围或同时核对多个业务。</p>
            <div className="sf-management-examples" aria-label="提问示例">
              {examples.map(({ title, question }) => <button key={title} type="button"
                onClick={() => void ask(question)}>{title}<ArrowRightOutlined /></button>)}
            </div>
          </div>}
          <form className="sf-management-compose" onSubmit={(event) => { event.preventDefault(); void ask(); }}>
            <Input.TextArea aria-label="管理问题" placeholder={turns.length ? '继续追问，或问一个新问题…' : '用自己的话提问，例如：店铺有什么要优先处理的？'}
              value={draft} maxLength={500} autoSize={{ minRows: 1, maxRows: 4 }}
              onChange={(event) => setDraft(event.target.value)}
              onPressEnter={(event) => {
                if (event.shiftKey || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
                event.preventDefault();
                void ask();
              }} />
            <Button type="primary" htmlType="submit" icon={<SendOutlined />} loading={loading} disabled={!draft.trim() || threadLoading || !!deleting}>发送</Button>
          </form>
          </section>
        </div> : daily.data ? <DailyBrief report={daily.data} timeZone={timeZone} store={store}
          onAsk={(id) => void ask(followupQuestions[id] ?? examples[0].question)} busy={loading} /> :
          <section className="card">{daily.loading || daily.error ? <LogisticsFeedback query={daily} title="经营日报" /> :
            <StateFeedback kind="empty" title="暂无经营日报" action={<Button onClick={() => setView('chat')}>查询当前店铺</Button>} />}</section>}
      </div>}
  </PageContainer>;
}

function Answer({ answer, timeZone }: { answer: Advice; timeZone?: string }) {
  const single = answer.items.length === 1;
  return <>
    <p className="sf-management-summary">{answer.summary}</p>
    {answer.promotion && <PromotionBreakdown promotion={answer.promotion} />}
    {!!answer.recommendations?.length && <ol className="sf-management-recommendations">
      {answer.recommendations.map((step) => <li key={step.title}><b>{step.title}</b>
        {step.mode && <small className="dim"> · {step.mode === 'model' ? 'AI 选择核查项' : '规则建议'}</small>}
        <p>{step.detail}</p></li>)}
    </ol>}
    {!!answer.items.length && <div className="sf-management-evidence">
      {answer.items.map((item, index) => <FindingRow key={item.id ?? item.title} item={item}
        open={single || (index === 0 && !!item.attention)} showReason={!single} />)}
    </div>}
    {answer.data_as_of && <p className="sf-management-timestamp">
      <ClockCircleOutlined /> 核对时间 {formatKnowledgeTime(answer.data_as_of, timeZone)}
    </p>}
  </>;
}

function DailyBrief({ report, timeZone, store, onAsk, busy }: {
  report: Report; timeZone?: string; store: string; onAsk: (id: string) => void; busy: boolean;
}) {
  const [selectedId, setSelectedId] = useState<string>();
  const order = ['security', 'logistics', 'service', 'inventory', 'sales', 'marketing'];
  const sorted = [...report.items].sort((a, b) =>
    (b.urgency ?? Number(!!b.attention)) - (a.urgency ?? Number(!!a.attention)) ||
    order.indexOf(a.id) - order.indexOf(b.id));
  const attention = sorted.filter((item) => item.attention);
  const routine = sorted.filter((item) => !item.attention);
  const selected = attention.find((item) => item.id === selectedId) ?? attention[0];
  const indicators = [
    ['sales', '已付款金额', '近 30 个完整店铺日'],
    ['inventory', '未结束预警', '补货预警'],
    ['security', '待关注', '安全事件'],
    ['service', '首次响应超时', '客服工单'],
  ].flatMap(([id, label, caption]) => {
    const metric = report.items.find((item) => item.id === id)?.metrics?.find((item) => item.label === label);
    return metric ? [{ id, ...metric, caption }] : [];
  });
  return <section className="sf-management-brief" aria-label="经营日报内容">
    <header className="sf-management-brief-heading">
      <div>
        <p>{store}</p>
        <h2>{report.report_date ?? '经营摘要'}</h2>
        {report.data_as_of && <span>生成于 {formatKnowledgeTime(report.data_as_of, timeZone)}</span>}
      </div>
      <Button type="primary" icon={<CommentOutlined />} disabled={busy} onClick={() => onAsk('overview')}>问店铺待办</Button>
    </header>
    <dl className="sf-management-indicators">
      {indicators.map(({ id, label, value, caption }) => <div key={id}>
        <dt>{label}</dt><dd>{value}</dd><small>{caption}</small>
      </div>)}
    </dl>
    <div className="sf-management-report-body">
      <h3>优先跟进 <span>{attention.length}</span></h3>
      {selected ? <div className="sf-management-priority">
        <div className="sf-management-priority-list" role="group" aria-label="待跟进事项">
          {attention.map((item) => <button type="button" key={item.id} aria-pressed={selected.id === item.id}
            onClick={() => setSelectedId(item.id)}>
            <span className="sf-management-dot needs-attention" aria-hidden />
            <span><b>{item.title}</b>{item.metrics?.[0] && <small>{item.metrics[0].label} {item.metrics[0].value}</small>}</span>
            <ArrowRightOutlined />
          </button>)}
        </div>
        <article className="sf-management-priority-detail" aria-live="polite">
          <h4>{selected.title}</h4>
          <FindingDetails item={selected} onAsk={onAsk} busy={busy} />
        </article>
      </div> : <p className="sf-management-clear">日报快照中暂无待跟进事项。</p>}
      {!!routine.length && <><h3>其他监测结果</h3>
        <div className="sf-management-routine">
          {routine.map((item) => <FindingRow key={item.id ?? item.title} item={item} onAsk={onAsk} busy={busy} />)}
        </div>
      </>}
    </div>
  </section>;
}

function FindingRow({ item, open = false, showReason = true, onAsk, busy }: {
  item: Finding; open?: boolean; showReason?: boolean; onAsk?: (id: string) => void; busy?: boolean;
}) {
  return <details className="sf-management-finding" open={open}>
    <summary>
      <span className={item.attention ? 'sf-management-dot needs-attention' : 'sf-management-dot'} aria-hidden />
      <span className="sf-management-finding-title">{item.title}</span>
      {!!item.metrics?.length && <span className="sf-management-leading-metric">{item.metrics[0].label} {item.metrics[0].value}</span>}
      {item.attention && <span className="sf-management-status">{item.urgency === 3 ? '优先核对' : '待跟进'}</span>}
    </summary>
    <FindingDetails item={item} showReason={showReason} onAsk={onAsk} busy={busy} />
  </details>;
}

function FindingDetails({ item, showReason = true, onAsk, busy }: {
  item: Finding; showReason?: boolean; onAsk?: (id: string) => void; busy?: boolean;
}) {
  const link = findingLinks[item.id];
  return <div className="sf-management-finding-content">
      {showReason && <p className="sf-management-finding-reason">{item.reason}</p>}
      {!!item.metrics?.length && <dl className="sf-management-inline-metrics">
        {item.metrics.map((metric) => <div key={metric.label}><dt>{metric.label}</dt><dd>{metric.value}</dd></div>)}
      </dl>}
      {!!item.breakdown?.length && <ul className="sf-management-breakdown" aria-label="明细">
        {item.breakdown.map((entry) => <li key={entry.id ?? entry.label}>
          <b>{entry.label}</b><span>{entry.count} {item.id === 'discount_usage' ? '笔' : item.id === 'logistics' ? '个风险 SKU' : '条'}。{entry.detail}</span>
        </li>)}
      </ul>}
      {item.action && <p className="sf-management-action">{item.action}</p>}
      <footer className="sf-management-evidence-foot">
        {!!item.sources?.length && <span>依据 · {item.sources.join('、')}</span>}
        <div>
          {link && <Link className="link" to={link.to}>{link.label} <ArrowRightOutlined /></Link>}
          {onAsk && <Button type="link" size="small" disabled={busy} onClick={() => onAsk(item.id)}>问助手</Button>}
        </div>
      </footer>
  </div>;
}
