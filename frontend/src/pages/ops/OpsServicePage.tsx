import { RobotOutlined } from '@ant-design/icons';
import { Alert, Button, Descriptions, Drawer, Input, Select, Table, Tag } from 'antd';
import { useCallback, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { afterSalesApi } from '../../api/afterSales';
import type { OpsServiceMessage, ServiceQueueTicket } from '../../api/afterSalesTypes';
import { ApiError, isMockMode } from '../../api/client';
import { useAuth } from '../../auth/AuthContext';
import { getCurrentStore } from '../../auth/permissions';
import { PageContainer } from '../../components/PageContainer';
import { StateFeedback } from '../../components/StateFeedback';
import { LogisticsCard, LogisticsFeedback, PendingLogisticsWrite, useLogisticsQuery, useLogisticsWrite } from './LogisticsCommon';
import { formatKnowledgeTime } from './knowledgeUtils';

const STATUSES: Record<string, string> = {
  waiting_assignment: '待客服接入', pending_assignment: '待分配', processing: '待回复', waiting_buyer: '已处理',
  waiting_confirmation: '待运营确认', resolved: '已结束', closed: '已关闭', reassigned: '已转派',
};

function serviceStatus(status: string) {
  if (status === 'open' || status === 'pending') return '待处理';
  return Object.hasOwn(STATUSES, status) ? STATUSES[status] : status || '状态未返回';
}

export function OpsServicePage() {
  const { employee } = useAuth();
  const store = employee && getCurrentStore(employee.profile);
  if (!employee || !store) return null;
  return <ServiceQueue key={`${employee.token}:${store.id}`} token={employee.token} employeeId={employee.profile.id} storeId={store.id} timeZone={store.timezone} />;
}

function ServiceQueue({ token, employeeId, storeId, timeZone }: { token: string; employeeId: string; storeId: string; timeZone?: string }) {
  const { ticketId } = useParams();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const status = params.get('status') ?? '';
  const page = Math.max(1, Number(params.get('page')) || 1);
  const query = useLogisticsQuery(useCallback(() => afterSalesApi.listServiceTickets(token, { status, page }), [token, status, page]), 12_000);
  const listUrl = `/ops/service${params.size ? `?${params}` : ''}`;

  function setFilter(next: string, nextPage: number) {
    const search = new URLSearchParams();
    if (next) search.set('status', next);
    if (nextPage > 1) search.set('page', String(nextPage));
    setParams(search);
  }

  return <PageContainer title="客服工作台" description="接收本店买家的转人工咨询，查看聊天记录并回复买家。"
    actions={<Link className="btn" to="/ops/after-sales">售后处理</Link>}>
    <LogisticsCard title="人工咨询队列" extra={<div className="row gap8 wrap">
      <Select aria-label="工单状态" value={status} onChange={(value) => setFilter(value, 1)}
        options={[{ value: '', label: '全部状态' }, ...Object.entries(STATUSES).map(([value, label]) => ({ value, label }))]} />
      <Button loading={query.loading} onClick={() => void query.refresh()}>刷新</Button>
    </div>}>
      {!query.data ? <LogisticsFeedback query={query} title="人工咨询队列" /> : <Table<ServiceQueueTicket>
        dataSource={query.data.items.filter((row) => row.ticket_type !== 'after_sales' && (!row.store || row.store.id === storeId))}
        rowKey="id" loading={query.loading} scroll={{ x: 'max-content' }}
        pagination={{ current: query.data.page, pageSize: query.data.page_size, total: query.data.total,
          showSizeChanger: false, onChange: (value) => setFilter(status, value) }}
        locale={{ emptyText: <StateFeedback compact kind="empty" title="本页暂无人工咨询" /> }}
        columns={[
          { title: '工单', render: (_, row) => <Link to={`/ops/service/${encodeURIComponent(row.id)}${params.size ? `?${params}` : ''}`}>
            {row.ticket_no || row.id}
          </Link> },
          { title: '状态', render: (_, row) => <Tag color={row.status === 'waiting_buyer' ? 'success' : undefined}>{serviceStatus(row.status)}</Tag> },
          { title: '负责人', render: (_, row) => row.assignee?.display_name ?? '待分配' },
          { title: '响应期限', render: (_, row) => <>{formatKnowledgeTime(row.sla_due_at, timeZone)} {row.response_overdue && <Tag color="red">已超时</Tag>}</> },
          { title: '更新时间', render: (_, row) => formatKnowledgeTime(row.updated_at, timeZone) },
        ]} />}
    </LogisticsCard>
    {ticketId && <ServiceDetail key={ticketId} token={token} employeeId={employeeId} ticketId={ticketId} storeId={storeId}
      timeZone={timeZone} refreshQueue={query.refresh} onClose={() => navigate(listUrl, { replace: true })} />}
  </PageContainer>;
}

function ServiceDetail({ token, employeeId, ticketId, storeId, timeZone, onClose, refreshQueue }: {
  token: string; employeeId: string; ticketId: string; storeId: string; timeZone?: string; onClose: () => void;
  refreshQueue: () => Promise<boolean>;
}) {
  const query = useLogisticsQuery(useCallback(async () => {
    const data = await afterSalesApi.getServiceContext(token, ticketId);
    if (data?.id !== ticketId || (data.store && data.store.id !== storeId)) {
      throw new ApiError(403, 'FORBIDDEN', '工单不属于当前店铺。');
    }
    return data;
  }, [token, ticketId, storeId]), 12_000);
  const { data } = query;
  const [input, setInput] = useState('');
  const [polishing, setPolishing] = useState(false);
  const [suggestion, setSuggestion] = useState<{ original: string; content: string }>();
  const [polishError, setPolishError] = useState('');

  async function requestPolish() {
    const original = input;
    if (polishing || !original.trim()) return;
    setPolishing(true);
    setSuggestion(undefined);
    setPolishError('');
    try {
      const result = await afterSalesApi.polishReply(token, ticketId, original.trim());
      if (!result?.content?.trim()) throw new ApiError(200, 'INVALID_RESPONSE', '未收到润色建议。');
      setSuggestion({ original, content: result.content });
    } catch (error) {
      setPolishError(error instanceof ApiError ? error.message : '暂时无法润色回复，请重试。');
    } finally {
      setPolishing(false);
    }
  }
  const [receipt, setReceipt] = useState<OpsServiceMessage>();
  const write = useLogisticsWrite(`${employeeId}.${storeId}.${ticketId}`, async (content: string, key) => {
    const sent = await afterSalesApi.reply(token, ticketId, { content, client_message_id: key }, key);
    if (!sent?.id || sent.visibility !== 'buyer') throw new ApiError(0, 'INVALID_RESPONSE', '未收到可核对的回复回执');
    return sent;
  }, query.refresh, 'service-reply');
  const closed = ['closed', 'resolved', 'archived'].includes(data?.status ?? '');
  const canReply = data && !closed && data.ticket_type !== 'after_sales' && (data.allowed_actions?.includes('reply') ?? true);
  const messages = data?.messages ?? [];
  const buyerMessages = messages.filter((entry) => entry.visibility === 'buyer');
  if (receipt && !buyerMessages.some((entry) => entry.id === receipt.id)) buyerMessages.push(receipt);

  async function finish(send: Promise<OpsServiceMessage | undefined> | undefined) {
    const result = await send;
    if (!result) return;
    setReceipt(result);
    setInput('');
    setSuggestion(undefined);
    setPolishError('');
    void query.refresh();
    void refreshQueue();
  }

  return <Drawer open size="large" title="人工咨询详情" onClose={onClose} extra={<Button size="small" loading={query.loading} onClick={() => void query.refresh()}>刷新消息</Button>}>
    {write.pending && <PendingLogisticsWrite {...write} title="回复结果待核对"
      description="刷新消息后，若仍需确认可使用原消息编号重试。"
      replay={() => void finish(write.replay())} />}
    {write.error && !write.pending && <Alert className="mb14" showIcon type="error" title={write.error} />}
    {data?.ticket_type === 'after_sales' ? <StateFeedback kind="empty" title="这是售后工单"
      action={<Link className="btn" to={`/ops/after-sales/${encodeURIComponent(ticketId)}`}>前往售后处理</Link>} /> : data ? <>
      <Descriptions column={1} size="small" bordered items={[
        { label: '工单', children: data.id },
        { label: '状态', children: serviceStatus(data.status) },
        { label: '负责人', children: data.assignee?.display_name ?? '待分配' },
        { label: '关联订单', children: data.order?.order_no ?? data.order?.id ?? '—' },
        ...(data.after_sales_id ? [{ label: '关联售后', children:
          <Link to={'/ops/after-sales/' + encodeURIComponent(data.after_sales_id)}>查看售后工单</Link> }] : []),
        { label: '响应期限', children: <>{formatKnowledgeTime(data.sla_due_at, timeZone)} {data.response_overdue && <Tag color="red">已超时</Tag>}</> },
        ...(data.resolution_due_at ? [{ label: '解决期限', children: <>{formatKnowledgeTime(data.resolution_due_at, timeZone)}
          {data.resolution_overdue && <Tag color="red">已超时</Tag>}</> }] : []),
      ]} />
      <div className="mt14">
        {data.handoff_brief && <Alert className="mb14" type="info" showIcon title={data.handoff_brief.reason}
          description={data.handoff_brief.suggestion} />}
        <MessageHistory title="买家可见消息" messages={buyerMessages} timeZone={timeZone} />
        {canReply && <form className="sf-service-compose" onSubmit={(event) => {
          event.preventDefault();
          if (input.trim() && !query.loading) void finish(write.submit(input.trim()));
        }}>
          <label htmlFor="service-reply">回复给买家</label>
          <Input.TextArea id="service-reply" value={input} onChange={(event) => {
            setInput(event.target.value);
            setSuggestion(undefined);
            setPolishError('');
          }} placeholder="输入要发给买家的回复" rows={3} maxLength={3000}
            disabled={write.busy || !!write.pending} />
          {polishError && <Alert showIcon type="warning" title={polishError} />}
          {suggestion?.original === input && <Alert type="info" title="润色建议" description={<>
            <p className="sf-chat-plain">{suggestion.content}</p>
            <div className="row gap8 wrap">
              <Button size="small" disabled={write.busy || !!write.pending} onClick={() => {
                setInput(suggestion.content);
                setSuggestion(undefined);
              }}>使用润色稿</Button>
              <Button size="small" type="text" onClick={() => setSuggestion(undefined)}>保留原文</Button>
            </div>
          </>} />}
          <div className="row gap8 wrap">
            {!isMockMode && <Button icon={<RobotOutlined />} onClick={() => void requestPolish()} loading={polishing}
              disabled={!input.trim() || write.busy || !!write.pending}>AI 润色</Button>}
            <Button type="primary" htmlType="submit" loading={write.busy}
              disabled={!input.trim() || query.loading || !!write.pending}>发送回复</Button>
          </div>
        </form>}
        <MessageHistory title="内部沟通" messages={data.messages?.filter((entry) => entry.visibility === 'internal')} timeZone={timeZone} />
      </div>
    </> : <LogisticsFeedback query={query} title="工单详情" />}
  </Drawer>;
}

function MessageHistory({ title, messages, timeZone }: { title: string; messages?: OpsServiceMessage[]; timeZone?: string }) {
  return <LogisticsCard title={title}>{messages?.length ? messages.map((item) => <div key={item.id} className="mb14">
    <div className="f12 dim">{item.sender?.display_name ?? ''} · {formatKnowledgeTime(item.created_at, timeZone)}</div>
    <p className="sf-knowledge-value">{item.content}</p>
  </div>) : <StateFeedback compact kind="empty" title="暂无消息" />}</LogisticsCard>;
}
