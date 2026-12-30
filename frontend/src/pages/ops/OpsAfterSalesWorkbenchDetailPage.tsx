import { Alert, Button, Input, Modal, Table, Tabs } from 'antd';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { afterSalesApi } from '../../api/afterSales';
import type { AfterSalesEvent, AfterSalesProgressAction, OpsDraftRequest, OpsDraftResult, RefundRecord, ReturnRecord } from '../../api/afterSalesTypes';
import type { Citation } from '../../api/buyerChatTypes';
import { ApiError } from '../../api/client';
import { newIdempotencyKey } from '../../api/idempotency';
import { useAuth } from '../../auth/AuthContext';
import { getCurrentStore } from '../../auth/permissions';
import { PageContainer } from '../../components/PageContainer';
import { safeExternalLink } from '../buyer/buyerChatUtils';
import {
  LogisticsCard, LogisticsFeedback, PendingLogisticsWrite, useLogisticsQuery, useLogisticsWrite,
} from './LogisticsCommon';
import {
  buildAfterSalesConfirmationPath, describeAfterSalesError, getAfterSalesConfirmationPresentation, getAfterSalesEventLabel,
  getAfterSalesIssueLabel, getAfterSalesPolicyVersion, getAfterSalesRequestLabel, getAfterSalesResolutionLabel, getPolicyCheckPresentation,
  getRefundStatusPresentation, getReturnStatusPresentation,
} from './confirmationUtils';
import { executeDeskAction, OpsAfterSalesActionDialog, type DeskAction, type DeskActionModal } from './OpsAfterSalesActions';
import {
  caseEventSummary, caseNeedsRecheck, eligibleAssignees, opsCaseStatuses, opsProductStatuses,
  partitionCaseEvents, pendingChannel, permits, refundExecutionAmount,
} from './afterSalesWorkbenchUtils';
import { formatAfterSalesMoney } from '../../api/afterSalesMoney';
import { formatDateTime } from './workbenchUtils';

export function OpsAfterSalesWorkbenchDetailPage() {
  const { ticketId } = useParams();
  const { employee } = useAuth();
  const store = employee && getCurrentStore(employee.profile);
  if (!employee || !ticketId || !store) return null;
  return <AfterSalesDesk key={`${employee.token}:${store.id}:${ticketId}`} token={employee.token}
    id={ticketId} userId={employee.profile.id} storeId={store.id} storeName={store.name} />;
}

function AfterSalesDesk({ token, id, userId, storeId, storeName }: {
  token: string; id: string; userId: string; storeId: string; storeName: string;
}) {
  const detail = useLogisticsQuery(useCallback(async () => {
    const result = await afterSalesApi.getTicketDetail(token, id);
    if (result?.id !== id || (result.store?.id && result.store.id !== storeId)) {
      throw new ApiError(403, 'FORBIDDEN', '工单不属于当前店铺');
    }
    return { ...result, items: result.items ?? [], events: result.events ?? [], refunds: result.refunds ?? [], returns: result.returns ?? [] };
  }, [token, id, storeId]));
  const service = useLogisticsQuery(useCallback(async () => {
    const result = await afterSalesApi.getServiceContext(token, id);
    if (result?.id !== id || (result.store?.id && result.store.id !== storeId)) {
      throw new ApiError(403, 'FORBIDDEN', '该客服工单不属于当前店铺');
    }
    return result;
  }, [token, id, storeId]));
  const [modal, setModal] = useState<DeskActionModal>();
  const [notice, setNotice] = useState('');
  const [draft, setDraft] = useState<OpsDraftResult>();
  const [draftError, setDraftError] = useState('');
  const [drafting, setDrafting] = useState(false);
  const askingDraft = useRef(false);
  const ticket = detail.data;
  const context = ticket && service.data && (!service.data.order?.id || service.data.order.id === ticket.order_id)
    ? service.data : undefined;
  const write = useLogisticsWrite<DeskAction, string>(`${storeId}.${userId}.${id}`,
    (payload, key) => executeDeskAction(token, id, payload, key), detail.refresh, 'ops-after-sales', describeAfterSalesError);

  useEffect(() => {
    const pending = write.pending;
    if (pending?.payload.type === 'refund' && !detail.loading && ticket?.refunds.some((item) => item.idempotency_key === pending.key)) {
      write.clearPending();
      write.setError('');
      setNotice('已找到原退款请求的记录，请查看退款状态和对应渠道回执。');
    }
  }, [ticket, detail.loading, write.pending, write.clearPending, write.setError]);

  async function apply(result?: Promise<string | undefined>) {
    const outcome = await result;
    setModal(undefined);
    if (outcome) {
      setNotice(outcome);
      await Promise.all([detail.refresh(), service.refresh()]);
    }
  }

  async function loadDraft(mode: OpsDraftRequest['mode']) {
    if (!canDraft || askingDraft.current) return;
    askingDraft.current = true;
    setDraftError('');
    setDrafting(true);
    try {
      const result = await afterSalesApi.getDraft(token, id, { mode }, newIdempotencyKey('afs-reply-draft'));
      if (!Array.isArray(result?.drafts)) throw new ApiError(200, 'INVALID_RESPONSE', '接口未返回有效回复草稿');
      setDraft(result);
    } catch (error) {
      setDraftError(describeAfterSalesError(error));
    } finally {
      askingDraft.current = false;
      setDrafting(false);
    }
  }

  function open(next: DeskActionModal) {
    write.setError('');
    setNotice('');
    setModal(next);
  }

  const busy = detail.loading || write.busy || !!write.pending;
  const policy = ticket && getAfterSalesPolicyVersion(ticket);
  const unknown = ticket && caseNeedsRecheck(ticket);
  const canAssign = context && ticket && permits(ticket, 'assign', true, context) && eligibleAssignees(context).length > 0;
  const canReply = context && ticket && permits(ticket, 'reply', ticket.status !== 'resolved', context);
  const canDraft = context && ticket && permits(ticket, 'reply_drafts', ticket.status !== 'resolved', context);
  const canConfirmException = ticket && ticket.status === 'waiting_confirmation' && permits(ticket, 'exception_confirmation', true);
  const canConfirmStandard = ticket && ticket.status !== 'waiting_confirmation' && !!policy &&
    !!ticket.proposed_resolution && !!ticket.proposed_amount &&
    permits(ticket, 'resolution', ticket.status === 'processing' && !ticket.confirmation_id &&
      ticket.resolution_status !== 'confirmed' && !!ticket.policy_checks?.length &&
      ticket.policy_checks.every((check) => check.result === 'passed'));
  const canRefund = ticket && refundExecutionAmount(ticket);
  const knownReturnQty = ticket?.return_available_qty;
  const canReturn = ticket && (knownReturnQty === undefined || knownReturnQty > 0) &&
    !pendingChannel(ticket.return_status) && !ticket.returns.some((entry) => pendingChannel(entry.status)) &&
    permits(ticket, 'return', (knownReturnQty ?? 0) > 0 && !!ticket.confirmation_id &&
      ticket.proposed_resolution === 'return_refund');
  const canClose = ticket && permits(ticket, 'close', ticket.status === 'resolved');
  const canCheck = ticket && permits(ticket, 'channel_check', true);
  const status = ticket && getAfterSalesConfirmationPresentation(ticket);
  const eventLists = partitionCaseEvents(ticket?.events ?? []);

  return <PageContainer title={ticket?.ticket_no ?? '售后工单详情'}
    description={ticket && `${storeName} · 订单 ${ticket.order_no || ticket.order_id} · ${ticket.buyer?.display_name || '买家资料未返回'}`}
    actions={<>
      <Link className="btn" to="/ops/after-sales">返回售后处理</Link>
      <Button loading={detail.loading || service.loading}
        onClick={() => { void detail.refresh(); void service.refresh(); }}>刷新工单</Button>
      {canConfirmException && <Link className="btn btn-primary" to={buildAfterSalesConfirmationPath(id)}>确认特殊售后方案</Link>}
    </>}>
    {!ticket ? <LogisticsFeedback query={detail} title="售后工单详情" /> : <>
      {write.pending && <PendingLogisticsWrite {...write} replay={() => void apply(write.replay())} />}
      {write.error && <Alert className="mb14" showIcon type={write.pending ? 'warning' : 'error'} title={write.error} />}
      {notice && <Alert className="mb14" showIcon type="info" title={notice} />}
      {unknown && <Alert className="mb14" showIcon type="warning" title="渠道结果待核对"
        description={ticket.unverified_items?.length ? ticket.unverified_items.join('；') : '请查看对应记录的渠道回执和执行状态。'} />}
      <LogisticsCard title="工单进度" extra={<span className="f12 dim">更新于 {formatDateTime(ticket.updated_at)} {ticket.simulated && ' · 模拟工单'}</span>}>
        <div className="status-grid sf-afs-states">
          {[
            ['工单', opsCaseStatuses[ticket.status] ?? ticket.status],
            ['处理确认', status?.label ?? '未返回'],
            ['退款', getRefundStatusPresentation(ticket.refund_status).label],
            ['退货', getReturnStatusPresentation(ticket.return_status).label],
            ['商品处理', opsProductStatuses[ticket.product_handling_status ?? ''] ?? ticket.product_handling_status ?? '未返回'],
          ].map(([label, value]) => <div key={label} className="status-block"><div className="sh">{label}</div><div className="sv">{value}</div></div>)}
        </div>
        <div className="row gap8 wrap mt12">
          {!!ticket.progress_actions?.length && <AfterSalesProgressControls token={token} id={id}
            actions={ticket.progress_actions} refresh={() => detail.refresh()} />}
          {canAssign && <Button disabled={busy || service.loading} onClick={() => open({ type: 'assign' })}>指派负责人</Button>}
          {canReply && <Button disabled={busy || service.loading} onClick={() => open({ type: 'reply' })}>补充处理意见</Button>}
          {canConfirmStandard && <Button type="primary" disabled={busy} onClick={() => open({ type: 'resolution' })}>确认标准方案</Button>}
          {canRefund && <Button type="primary" disabled={busy} onClick={() => open({ type: 'refund' })}>提交退款执行</Button>}
          {canReturn && <Button disabled={busy} onClick={() => open({ type: 'return' })}>登记退货</Button>}
          {canClose && <Button danger disabled={busy} onClick={() => open({ type: 'close' })}>关闭工单</Button>}
        </div>
      </LogisticsCard>

      <div className="sf-plan-layout sf-afs-layout">
        <div>
          <LogisticsCard title="订单与买家问题">
            <dl className="sf-afs-facts">
              <div><dt>买家</dt><dd>{ticket.buyer?.display_name ?? '未返回'}</dd></div>
              <div><dt>店铺订单</dt><dd>{context?.order?.order_no ?? ticket.order_no ?? ticket.order_id}</dd></div>
              <div><dt>订单金额</dt><dd>{formatAfterSalesMoney(context?.order?.total)}</dd></div>
              <div><dt>负责人</dt><dd>{context?.assignee?.display_name ?? ticket.assignee?.display_name ?? '未指派'}</dd></div>
              {ticket.sla_due_at && <div><dt>首次响应期限</dt><dd>{formatDateTime(ticket.sla_due_at)}{ticket.response_overdue && ' · 已超时'}</dd></div>}
              {ticket.resolution_due_at && <div><dt>解决期限</dt><dd>{formatDateTime(ticket.resolution_due_at)}{ticket.resolution_overdue && ' · 已超时'}</dd></div>}
            </dl>
            {ticket.policy && <div className="note-box mb12">
              <b>{ticket.policy.title ?? '售后政策'} · {ticket.policy.version}</b>
              {ticket.policy.application_days != null && <div>申请期限 {ticket.policy.application_days} 天</div>}
              {ticket.policy.refund_limit != null && <div>退款上限 {ticket.policy.currency} {ticket.policy.refund_limit}</div>}
              {ticket.policy.terms && <p className="sf-afs-text">{ticket.policy.terms}</p>}
            </div>}
            {ticket.buyer_visible_summary && <p className="sf-afs-text mb12">{ticket.buyer_visible_summary}</p>}
            <Table rowKey="id" size="small" dataSource={ticket.items} pagination={false} scroll={{ x: 520 }}
              locale={{ emptyText: '暂无申请明细' }} columns={[
                { title: '商品 / 订单明细', render: (_, row) => <><b>{row.product?.title || row.order_item_id || '未返回'}</b>
                  <div className="f11 dim">{row.product?.internal_sku}</div></> },
                { title: '申请数量', dataIndex: 'quantity' },
                { title: '问题', render: (_, row) => getAfterSalesIssueLabel(row.issue_type) },
                { title: '期望方案', render: (_, row) => getAfterSalesRequestLabel(row.requested_resolution) },
              ]} />
          </LogisticsCard>
          <LogisticsCard title="处理记录与沟通">
            {!context && <LogisticsFeedback query={service.error || service.loading ? service : {
              ...service, error: '客服上下文未返回可核对的订单信息。',
            }} title="客服上下文" />}
            <Tabs items={[
              { key: 'buyer', label: '买家可见', children: <CaseHistory events={eventLists.buyer} buyerVisible
                messages={context?.messages?.filter((msg) => msg.visibility === 'buyer')} /> },
              { key: 'internal', label: '内部处理', children: <CaseHistory events={eventLists.internal} buyerVisible={false}
                messages={context?.messages?.filter((msg) => msg.visibility === 'internal')} /> },
            ]} />
          </LogisticsCard>
          <LogisticsCard title="退款与平台回执">
            <Table<RefundRecord> rowKey="id" size="small" dataSource={ticket.refunds} scroll={{ x: 720 }} pagination={false}
              locale={{ emptyText: '暂无退款记录' }} columns={[
                { title: '退款记录 / 执行记录', render: (_, row) => <><b className="mono">{row.id}</b>
                  {row.execution_id && <div className="f11 dim">{row.execution_id}</div>}</> },
                { title: '金额', render: (_, row) => formatAfterSalesMoney(row.amount) },
                { title: '退款状态', render: (_, row) => getRefundStatusPresentation(row.status).label },
                { title: '渠道回执 / 来源', render: (_, row) => <>{row.external_ref || '未返回'}
                  <div className="f11 dim">{row.simulated || ticket.simulated ? '模拟渠道' : row.source || '来源未返回'} · {formatDateTime(row.updated_at)}</div></> },
                { title: '操作', render: (_, row) => canCheck && pendingChannel(row.status)
                  ? <Button size="small" disabled={busy} onClick={() => open({ type: 'channel', recordType: 'refund', id: row.id })}>核对退款</Button> : '—' },
              ]} />
          </LogisticsCard>
          <LogisticsCard title="退货与质检">
            <Table<ReturnRecord> rowKey="id" size="small" dataSource={ticket.returns} scroll={{ x: 750 }} pagination={false}
              locale={{ emptyText: '暂无退货记录' }} columns={[
                { title: '退货记录', dataIndex: 'id' },
                { title: '数量 / 状态', render: (_, row) => <>{row.quantity} 件 · {getReturnStatusPresentation(row.status).label}</> },
                { title: '质检数量', render: (_, row) => <>可售 {row.sellable_qty ?? '—'} / 不可售 {row.unsellable_qty ?? '—'}</> },
                { title: '渠道回执 / 来源', render: (_, row) => <>{row.external_ref || '未返回'}
                  <div className="f11 dim">{row.simulated || ticket.simulated ? '模拟渠道' : row.source || '来源未返回'} · {formatDateTime(row.updated_at || row.received_at)}</div></> },
                { title: '操作', render: (_, row) => canCheck && pendingChannel(row.status)
                  ? <Button size="small" disabled={busy} onClick={() => open({ type: 'channel', recordType: 'return', id: row.id })}>核对退货</Button> : '—' },
              ]} />
          </LogisticsCard>
        </div>

        <aside>
          <LogisticsCard title="政策与方案依据" extra={<span className="tag gray">内部可见</span>}>
            <div className="sumline"><span>政策版本</span><b>{policy ?? '未返回'}</b></div>
            <div className="sumline"><span>处理方案</span><b>{getAfterSalesResolutionLabel(ticket.proposed_resolution)}</b></div>
            <div className="sumline"><span>方案金额</span><b>{formatAfterSalesMoney(ticket.approved_amount ?? ticket.proposed_amount)}</b></div>
            <div className="sumline"><span>可退余额</span><b>{formatAfterSalesMoney(ticket.refundable_amount)}</b></div>
            <div className="sumline"><span>确认 ID</span><b className="mono">{ticket.confirmation_id || '未返回'}</b></div>
            {ticket.policy_checks?.map((check, index) => <div className="sf-afs-entry" key={check.key ?? index}>
              <div className="row-between wrap gap6"><b>{check.label}</b><span className={getPolicyCheckPresentation(check.result).className}>
                {getPolicyCheckPresentation(check.result).label}</span></div>
              <div className="f12 dim">{check.basis || check.conclusion}</div>
            </div>)}
            {ticket.risk_flags?.map((risk) => <div className="f12 mt8" key={risk}>{risk}</div>)}
          </LogisticsCard>
          <LogisticsCard title="Agent 建议与回复草稿" extra={<span className="tag gray">内部可见</span>}>
            {ticket.agent_suggestion && <>
              <p className="sf-afs-text">{ticket.agent_suggestion.summary}</p>
              <Sources entries={ticket.agent_suggestion.citations} />
              {ticket.agent_suggestion.warnings?.map((warning) => <p className="f12 dim" key={warning}>{warning}</p>)}
            </>}
            {canDraft && <div className="row gap8 wrap mt12">
              <Button disabled={busy} loading={drafting} onClick={() => void loadDraft('generate')}>生成回复草稿</Button>
              {draft && <Button disabled={busy || drafting} onClick={() => void loadDraft('alternatives')}>换一换</Button>}
            </div>}
            {draftError && <Alert className="mt12" type="error" showIcon title={draftError} />}
            {draft && <div className="mt12">
              <Sources entries={draft.citations} />
              {draft.warnings?.map((warning) => <p className="f12 dim" key={warning}>{warning}</p>)}
              {draft.drafts.map((item, index) => {
                const content = typeof item === 'string' ? item : item?.content;
                return typeof content === 'string' && <div key={index} className="sf-afs-entry">
                  <p className="sf-afs-text">{content}</p>
                  {canReply && <Button size="small" disabled={busy} onClick={() => open({ type: 'reply', initialText: content })}>
                    编辑后发送
                  </Button>}
                </div>;
              })}
            </div>}
            {!ticket.agent_suggestion && !canDraft && <p className="f12 dim">暂无可用建议。</p>}
          </LogisticsCard>
        </aside>
      </div>
    </>}
    {ticket && modal && !write.pending && <OpsAfterSalesActionDialog modal={modal} ticket={ticket} context={context}
      busy={write.busy} disabled={detail.loading || ((modal.type === 'reply' || modal.type === 'assign') && service.loading)}
      dismiss={() => setModal(undefined)} submit={(payload) => { void apply(write.submit(payload)); }} />}
  </PageContainer>;
}

const progressLabels: Record<AfterSalesProgressAction, string> = {
  start: '开始处理', request_info: '请买家补充', approve: '同意申请', reject: '拒绝申请',
  receive: '登记退货已收到', refund: '执行模拟退款', close: '关闭工单',
};

function AfterSalesProgressControls({ token, id, actions, refresh }: {
  token: string; id: string; actions: AfterSalesProgressAction[]; refresh: () => Promise<unknown>;
}) {
  const [action, setAction] = useState<AfterSalesProgressAction>();
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const attempt = useRef<{ key: string; note: string } | undefined>(undefined);
  const inFlight = useRef(false);
  const requiresNote = action === 'request_info' || action === 'reject';

  async function submit() {
    if (!action || inFlight.current || (requiresNote && !note.trim())) return;
    inFlight.current = true;
    setBusy(true);
    setError('');
    const body = note.trim();
    if (attempt.current?.note !== body) attempt.current = { note: body, key: newIdempotencyKey('after-sales-progress') };
    try {
      await afterSalesApi.updateProgress(token, id, action, body, attempt.current.key);
      setAction(undefined);
      await refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '暂未保存售后进度，请重试。');
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  return <>
    {actions.map((value) => <Button key={value} type={value === 'approve' || value === 'refund' ? 'primary' : 'default'}
      danger={value === 'reject'} disabled={busy} onClick={() => {
        setAction(value); setNote(''); setError(''); attempt.current = undefined;
      }}>{progressLabels[value]}</Button>)}
    <Modal open={!!action} title={action && progressLabels[action]} okText="确认并通知买家" confirmLoading={busy}
      okButtonProps={{ disabled: requiresNote && !note.trim() }}
      onCancel={() => { if (!busy) setAction(undefined); }} onOk={() => void submit()}>
      {error && <Alert className="mb12" type="error" showIcon title={error} />}
      {action === 'refund' && <Alert className="mb12" type="info" showIcon title="模拟渠道处理，退款金额由后台核算。" />}
      <Input.TextArea aria-label="给买家的进度说明" value={note} maxLength={500}
        placeholder={requiresNote ? '请填写原因或需要买家补充的资料' : '给买家的补充说明（选填）'}
        onChange={(event) => setNote(event.target.value)} disabled={busy} />
    </Modal>
  </>;
}

function Sources({ entries }: { entries?: Citation[] }) {
  if (!entries?.length) return null;
  return <ul className="sf-afs-sources f12">{entries.map((source, index) => {
    const href = safeExternalLink(source.url);
    const title = source.title || source.source || '引用资料';
    return <li key={index}>{href ? <a href={href} target="_blank" rel="noopener noreferrer">{title}</a> : title}
      {source.version && ` · ${source.version}`}{source.snippet && <div className="dim">{source.snippet}</div>}</li>;
  })}</ul>;
}

function CaseHistory({ events, messages, buyerVisible }: {
  events: AfterSalesEvent[]; messages?: Array<{ id: string; content: string; sender?: { display_name?: string }; created_at?: string; source?: string }>;
  buyerVisible: boolean;
}) {
  return <>
    {!events.length && !messages?.length && <p className="f12 dim">暂无{buyerVisible ? '买家可见' : '内部处理'}记录。</p>}
    {events.map((event, index) => <div className="sf-afs-entry" key={event.id ?? index}>
      <b>{getAfterSalesEventLabel(event.event_type)}</b><span className="f11 dim"> · {formatDateTime(event.created_at)}</span>
      <p className="sf-afs-text">{caseEventSummary(event, buyerVisible)}</p>
    </div>)}
    {messages?.map((item) => <div className="sf-afs-entry" key={item.id}>
      <b>{item.sender?.display_name || '会话消息'}</b><span className="f11 dim"> · {formatDateTime(item.created_at)}</span>
      <p className="sf-afs-text">{item.content}</p>
    </div>)}
  </>;
}
