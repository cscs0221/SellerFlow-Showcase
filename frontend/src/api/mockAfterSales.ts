import { ApiError } from './client';
import { getMockOpsContext, mockAssigneesForStore } from './mock';
import { moneyUnits, withinRefundBalance } from './afterSalesMoney';
import { mockConsultationContext, mockConsultationTickets, mockReplyToConsultation } from './mockBuyerChat';
import { MOCK_AFTER_SALES_TICKETS } from './mockAfterSalesData';
import type {
  AfterSalesEvent,
  AfterSalesListFilters,
  AfterSalesTicket,
  AfterSalesTicketDetail,
  ChannelCheckRequest,
  ChannelCheckResult,
  RefundRecord,
  ResolutionRequest,
  ResolutionResult,
  ReturnRecord, AfterSalesAction, OpsServiceContext, OpsServiceMessage, OpsAssignRequest,
  OpsReplyRequest, OpsDraftRequest, OpsDraftResult, OpsRefundRequest, OpsRefundResult,
  OpsReturnRequest, OpsReturnResult, ServiceQueueFilters, ServiceQueueTicket,
} from './afterSalesTypes';
import type { Page } from './opsProcurementTypes';

const STORAGE_KEY = 'sf.mock.after-sales.v1';
const SUPPORTED_STORE_ID = 'store_us';
const REFUND_RESOLUTIONS = new Set(['refund', 'return_refund']);
const ALLOWED_RESOLUTIONS = new Set([
  'refund',
  'return_refund',
  'replacement',
  'repair',
  'deny',
]);

interface IdempotencyEntry {
  fingerprint: string;
  result: unknown;
}

interface MockAfterSalesState {
  version: 1;
  tickets: AfterSalesTicketDetail[];
  idempotency: Record<string, IdempotencyEntry>;
  messages: Record<string, OpsServiceMessage[]>;
}

let memoryState: MockAfterSalesState | null = null;

function seedState(): MockAfterSalesState {
  return structuredClone({
    version: 1,
    tickets: MOCK_AFTER_SALES_TICKETS,
    idempotency: {},
    messages: {},
  });
}

function loadState(): MockAfterSalesState {
  if (memoryState) return memoryState;
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<MockAfterSalesState>;
      if (parsed.version === 1 && Array.isArray(parsed.tickets)) {
        memoryState = {
          version: 1,
          tickets: parsed.tickets,
          idempotency: parsed.idempotency ?? {},
          messages: parsed.messages ?? {},
        };
        if (!memoryState.tickets.some((item) => item.id === 'afs_0210')) {
          const fixture = MOCK_AFTER_SALES_TICKETS.find((item) => item.id === 'afs_0210');
          if (fixture) memoryState.tickets.push(structuredClone(fixture));
        }
        return memoryState;
      }
    }
  } catch {
    // 损坏时重置演示数据，不影响真实 API 模式。
  }
  memoryState = seedState();
  saveState(memoryState);
  return memoryState;
}

function saveState(state: MockAfterSalesState): void {
  memoryState = state;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // 存储不可用时保留内存状态。
  }
}

function delay(ms = 380): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function newId(prefix: string): string {
  const random =
    typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `${Date.now()}_${Math.random().toString(16).slice(2)}`;
  return `${prefix}_${random}`;
}

function pageOf<T>(items: T[], page = 1, size = 100): Page<T> {
  return {
    items: items.slice((page - 1) * size, page * size).map((item) => structuredClone(item)),
    page,
    page_size: size,
    total: items.length,
  };
}

function requireAfterSalesRole(token: string | undefined) {
  const context = getMockOpsContext(token);
  if (context.role !== 'operations') {
    throw new ApiError(403, 'FORBIDDEN', '店铺管理员只读，不能处理售后退款或确认');
  }
  return context;
}

function requireAfterSalesStore(token: string | undefined) {
  const context = requireAfterSalesRole(token);
  if (context.store.id !== SUPPORTED_STORE_ID) {
    throw new ApiError(404, 'NOT_FOUND', '当前演示店铺暂无售后确认数据');
  }
  return context;
}

function fingerprintKey(scope: string, key?: string): string {
  return `${scope}:${key ?? ''}`;
}

function replayIdempotent<T>(
  state: MockAfterSalesState,
  scope: string,
  key: string | undefined,
  payload: unknown,
): T | undefined {
  if (!key) return undefined;
  const record = state.idempotency[fingerprintKey(scope, key)];
  if (!record) return undefined;
  if (record.fingerprint !== JSON.stringify(payload)) {
    throw new ApiError(
      409,
      'IDEMPOTENCY_CONFLICT',
      '幂等键已用于不同请求，请刷新后重试',
    );
  }
  return structuredClone(record.result) as T;
}

function rememberIdempotent(
  state: MockAfterSalesState,
  scope: string,
  key: string | undefined,
  payload: unknown,
  result: unknown,
): void {
  if (!key) return;
  state.idempotency[fingerprintKey(scope, key)] = {
    fingerprint: JSON.stringify(payload),
    result: structuredClone(result),
  };
}

function allowedActions(ticket: AfterSalesTicketDetail): AfterSalesAction[] {
  const actions: AfterSalesAction[] = [];
  const hasUnknown = unresolved(ticket);
  const activeRefund = ticket.refunds.some((item) => item.status === 'executing' || item.status === 'pending');
  if (hasUnknown) actions.push('channel_check');
  if (ticket.status === 'closed') return actions;
  actions.push('assign', 'reply', 'reply_drafts');
  if (ticket.status === 'waiting_confirmation') actions.push('exception_confirmation');
  if (!ticket.confirmation_id && ticket.status === 'processing' && ticket.policy_checks?.length &&
      ticket.policy_checks.every((check) => check.result === 'passed')) actions.push('resolution');
  if (ticket.confirmation_id && REFUND_RESOLUTIONS.has(ticket.proposed_resolution ?? '') &&
      !activeRefund && !hasUnknown && !ticket.refunds.some((item) => item.status === 'succeeded')) actions.push('refund');
  if (ticket.confirmation_id && ticket.proposed_resolution === 'return_refund' &&
      (ticket.return_available_qty ?? 0) > 0 && !hasUnknown) actions.push('return');
  if (!activeRefund && (ticket.status === 'resolved' || hasUnknown || ticket.refund_status === 'succeeded' ||
    ticket.returns.some((item) => item.status === 'completed' || item.status === 'received'))) actions.push('close');
  return actions;
}

function unresolved(ticket: AfterSalesTicketDetail) {
  return ticket.refund_status === 'unknown' || ticket.return_status === 'unknown' ||
    ticket.refunds.some((record) => record.status === 'unknown') || ticket.returns.some((record) => record.status === 'unknown');
}

function updateMockExecutions(state: MockAfterSalesState) {
  let changed = false;
  for (const ticket of state.tickets) {
    for (const refund of ticket.refunds) {
      if (!refund.execution_id || refund.status !== 'executing' || Date.now() - Date.parse(refund.created_at ?? '') < 1400) continue;
      refund.status = 'unknown';
      refund.updated_at = new Date().toISOString();
      ticket.refund_status = 'unknown';
      ticket.updated_at = refund.updated_at;
      changed = true;
    }
  }
  if (changed) saveState(state);
}

function toSummary(ticket: AfterSalesTicketDetail): AfterSalesTicket {
  const { events: _events, refunds: _refunds, returns: _returns, agent_suggestion: _advice, ...summary } =
    ticket;
  return structuredClone({ ...summary, allowed_actions: allowedActions(ticket) });
}

function appendEvent(
  ticket: AfterSalesTicketDetail,
  eventType: string,
  payload: Record<string, unknown>,
): AfterSalesEvent {
  const item: AfterSalesEvent = {
    id: newId('afs_event'),
    event_type: eventType,
    visibility: 'internal',
    actor_type: 'employee',
    payload,
    created_at: new Date().toISOString(),
  };
  ticket.events.push(item);
  return item;
}

function getTicket(
  state: MockAfterSalesState,
  ticketId: string,
): AfterSalesTicketDetail {
  const ticket = state.tickets.find((item) => item.id === ticketId);
  if (!ticket) {
    throw new ApiError(404, 'NOT_FOUND', '售后工单不存在');
  }
  return ticket;
}

function normalizeMoney(
  amount: ResolutionRequest['amount'],
  currencyFallback: string,
): { amount: string; currency: string } {
  const normalized = amount.amount.trim();
  if (!/^\d+(\.\d{1,4})?$/.test(normalized)) {
    throw new ApiError(422, 'VALIDATION_ERROR', '确认金额格式不正确');
  }
  return {
    amount: normalized,
    currency: amount.currency || currencyFallback,
  };
}

export async function mockListAfterSales(
  token: string | undefined,
  filters: AfterSalesListFilters = {},
  pageSize = 100,
): Promise<Page<AfterSalesTicket>> {
  await delay(300);
  const context = requireAfterSalesRole(token);
  if (context.store.id !== SUPPORTED_STORE_ID) return pageOf([]);
  const state = loadState();
  updateMockExecutions(state);
  const items = state.tickets
    .filter((ticket) => !filters.status || ticket.status === filters.status)
    .map(toSummary);
  return pageOf(items, filters.page, pageSize);
}

export async function mockGetAfterSalesDetail(
  token: string | undefined,
  ticketId: string,
): Promise<AfterSalesTicketDetail> {
  await delay(280);
  requireAfterSalesStore(token);
  const state = loadState();
  updateMockExecutions(state);
  const ticket = getTicket(state, ticketId);
  return structuredClone({ ...ticket, allowed_actions: allowedActions(ticket), agent_suggestion: ticket.policy_version ? {
    summary: '先核对申请商品、数量、订单和当前政策版本。对渠道回执待核对的工单，先查询已有记录。',
    citations: [{ title: '店铺售后政策', version: ticket.policy_version, source: '演示店铺政策' }],
  } : undefined });
}

export async function mockConfirmAfterSalesResolution(
  token: string | undefined,
  ticketId: string,
  payload: ResolutionRequest,
  idempotencyKey?: string,
): Promise<ResolutionResult> {
  await delay(620);
  requireAfterSalesStore(token);
  const state = loadState();
  const replay = replayIdempotent<ResolutionResult>(
    state,
    'after-sales-resolution',
    idempotencyKey,
    { ticketId, payload },
  );
  if (replay) return replay;
  const ticket = getTicket(state, ticketId);
  const exception = ticket.status === 'waiting_confirmation';
  if (!exception && !allowedActions(ticket).includes('resolution')) {
    throw new ApiError(
      409,
      'STATE_CONFLICT',
      '当前工单状态不允许确认处理方案',
    );
  }
  if (exception && !payload.confirm) {
    throw new ApiError(
      422,
      'CONFIRMATION_REQUIRED',
      '例外售后必须完成二次确认',
    );
  }
  if (!ALLOWED_RESOLUTIONS.has(payload.resolution)) {
    throw new ApiError(422, 'VALIDATION_ERROR', '不支持的售后处理方案');
  }
  if (!payload.reason.trim()) {
    throw new ApiError(422, 'VALIDATION_ERROR', '请填写确认原因');
  }
  const policyVersion =
    payload.policy_version || ticket.policy_version || '';
  if (
    !policyVersion ||
    (ticket.policy_version && policyVersion !== ticket.policy_version)
  ) {
    throw new ApiError(
      409,
      'VERSION_CONFLICT',
      '政策版本已变化，请刷新后基于最新政策重新确认',
    );
  }
  const currency =
    ticket.store?.slug === 'sellerflow-us'
      ? 'USD'
      : ticket.proposed_amount?.currency ?? 'USD';
  const amount = normalizeMoney(payload.amount, currency);
  if (amount.currency !== currency || (REFUND_RESOLUTIONS.has(payload.resolution) &&
    !withinRefundBalance(amount, ticket.refundable_amount))) {
    throw new ApiError(422, 'VALIDATION_ERROR', '退款金额或币种不符合当前可退额度');
  }
  if (payload.resolution === 'deny' && moneyUnits(amount) !== 0n) {
    throw new ApiError(422, 'VALIDATION_ERROR', '拒绝方案金额必须为 0');
  }

  const confirmationId = newId('cf');
  const nextStatus = payload.resolution === 'deny' ? 'resolved' : 'processing';
  ticket.confirmation_id = confirmationId;
  ticket.resolution_status = 'confirmed';
  ticket.approved_amount = amount;
  ticket.status = nextStatus;
  ticket.proposed_resolution = payload.resolution;
  ticket.proposed_amount = {
    amount: amount.amount,
    currency: amount.currency,
  };
  ticket.updated_at = new Date().toISOString();
  ticket.items = ticket.items.map((item) => ({
    ...item,
    status: payload.resolution === 'deny' ? 'rejected' : 'confirmed',
    proposed_amount: {
      amount: amount.amount,
      currency: amount.currency,
    },
  }));
  appendEvent(ticket, 'confirmed', {
    confirmation_id: confirmationId,
    resolution: payload.resolution,
    amount: amount.amount,
    currency: amount.currency,
    policy_version: policyVersion,
    reason: payload.reason.trim(),
  });
  const result: ResolutionResult = {
    ticket_id: ticket.id,
    status: nextStatus,
    confirmation_id: confirmationId,
  };
  rememberIdempotent(
    state,
    'after-sales-resolution',
    idempotencyKey,
    { ticketId, payload },
    result,
  );
  saveState(state);
  return structuredClone(result);
}

export async function mockCheckAfterSalesChannel(
  token: string | undefined,
  ticketId: string,
  payload: ChannelCheckRequest,
  idempotencyKey?: string,
): Promise<ChannelCheckResult> {
  await delay(620);
  requireAfterSalesStore(token);
  const state = loadState();
  const replay = replayIdempotent<ChannelCheckResult>(
    state,
    'after-sales-channel-check',
    idempotencyKey,
    { ticketId, payload },
  );
  if (replay) return replay;
  const ticket = getTicket(state, ticketId);
  if (payload.return_id && !payload.refund_id) {
    const record = ticket.returns.find((item) => item.id === payload.return_id);
    if (!record || record.status !== 'unknown') throw new ApiError(409, 'STATE_CONFLICT', '当前退货状态不支持核对');
    record.status = 'received';
    record.updated_at = new Date().toISOString();
    record.external_ref = `DEMO-RETURN-${record.id}`;
    ticket.return_status = record.status;
    ticket.reconciliation_required = unresolved(ticket);
    ticket.updated_at = record.updated_at;
    appendEvent(ticket, 'channel_checked', { return_id: record.id, channel_status: record.status, reason: payload.reason });
    const result = { channel_status: record.status, return: record };
    rememberIdempotent(state, 'after-sales-channel-check', idempotencyKey, { ticketId, payload }, result);
    saveState(state);
    return structuredClone(result);
  }
  const refund = payload.refund_id
    ? ticket.refunds.find((item) => item.id === payload.refund_id)
    : ticket.refunds.find((item) => item.status === 'unknown');
  if (!refund) {
    const returnRecord = payload.return_id
      ? ticket.returns.find((item) => item.id === payload.return_id)
      : undefined;
    if (!returnRecord) {
      throw new ApiError(404, 'NOT_FOUND', '没有可核对的退款或退货记录');
    }
    throw new ApiError(
      409,
      'STATE_CONFLICT',
      '当前退货状态不支持渠道结果核对',
    );
  }
  if (refund.status !== 'unknown') {
    throw new ApiError(409, 'STATE_CONFLICT', '只有结果未知的退款可以核对');
  }
  const updated: RefundRecord = {
    ...refund,
    status: 'succeeded',
    external_ref: `DEMO-RECHECK-${refund.id}`,
    updated_at: new Date().toISOString(),
  };
  ticket.refunds = ticket.refunds.map((item) =>
    item.id === updated.id ? updated : item,
  );
  ticket.refund_status = 'succeeded';
  ticket.reconciliation_required = unresolved(ticket);
  ticket.risk_flags = (ticket.risk_flags ?? []).filter(
    (flag) => !flag.includes('未知'),
  );
  ticket.updated_at = new Date().toISOString();
  appendEvent(ticket, 'channel_checked', {
    refund_id: updated.id,
    channel_status: 'succeeded',
    external_ref: updated.external_ref,
    reason: payload.reason?.trim() || '',
  });
  const result: ChannelCheckResult = {
    channel_status: 'succeeded',
    refund: updated,
  };
  rememberIdempotent(
    state,
    'after-sales-channel-check',
    idempotencyKey,
    { ticketId, payload },
    result,
  );
  saveState(state);
  return structuredClone(result);
}

/** 仅 Mock 使用：便于确认工作台展示退货记录，不发起真实退货。 */
export async function mockListAfterSalesReturns(
  token: string | undefined,
  ticketId: string,
): Promise<Page<ReturnRecord>> {
  await delay(180);
  requireAfterSalesStore(token);
  const state = loadState();
  return pageOf(getTicket(state, ticketId).returns);
}

export async function mockListServiceTickets(token: string, filters: ServiceQueueFilters): Promise<Page<ServiceQueueTicket>> {
  await delay(300);
  const { store } = requireAfterSalesRole(token);
  const rows = mockConsultationTickets(store.id)
    .filter((ticket) => (!filters.status || ticket.status === filters.status) &&
      (!filters.priority || ticket.priority === filters.priority))
    .sort((a, b) => (b.updated_at ?? '').localeCompare(a.updated_at ?? ''));
  return pageOf(rows, filters.page, 20);
}

function serviceContext(state: MockAfterSalesState, ticket: AfterSalesTicketDetail): OpsServiceContext {
  return {
    id: ticket.id, ticket_type: 'after_sales', status: ticket.status, store: ticket.store, assignee: ticket.assignee,
    assignment_candidates: mockAssigneesForStore(ticket.store?.id ?? SUPPORTED_STORE_ID),
    messages: state.messages[ticket.id] ?? [],
    order: { id: ticket.order_id, order_no: ticket.order_no, simulated: true },
    last_reply_at: state.messages[ticket.id]?.at(-1)?.created_at,
    allowed_actions: allowedActions(ticket),
  };
}

function ticketMutation<P, R>(token: string, id: string, scope: string, key: string, body: P,
  action: AfterSalesAction, apply: (state: MockAfterSalesState, ticket: AfterSalesTicketDetail,
    auth: ReturnType<typeof requireAfterSalesStore>) => R) {
  const auth = requireAfterSalesStore(token);
  const state = loadState();
  const ticket = getTicket(state, id);
  const input = { id, body };
  const prior = replayIdempotent<R>(state, scope, key, input);
  if (prior) return prior;
  updateMockExecutions(state);
  if (!allowedActions(ticket).includes(action)) throw new ApiError(409, 'STATE_CONFLICT', '当前工单状态不允许此操作');
  const output = apply(state, ticket, auth);
  ticket.updated_at = new Date().toISOString();
  rememberIdempotent(state, scope, key, input, output);
  saveState(state);
  return structuredClone(output);
}

export async function mockAfterSalesServiceContext(token: string, id: string) {
  await delay(200);
  const { store } = requireAfterSalesRole(token);
  const conversation = mockConsultationContext(store.id, id);
  if (conversation) return conversation;
  requireAfterSalesStore(token);
  const state = loadState();
  return structuredClone(serviceContext(state, getTicket(state, id)));
}

export async function mockAssignAfterSales(token: string, id: string, body: OpsAssignRequest, key: string) {
  await delay();
  return ticketMutation(token, id, 'afs-assign', key, body, 'assign', (state, ticket, auth) => {
    const candidate = mockAssigneesForStore(auth.store.id).find((item) => item.id === body.assignee_employee_id);
    if (!candidate) throw new ApiError(409, 'STATE_CONFLICT', '负责人不具备本店售后权限');
    ticket.assignee = { id: candidate.id, display_name: candidate.display_name };
    if (ticket.status === 'waiting_assignment') ticket.status = 'processing';
    appendEvent(ticket, 'assigned', { summary: `已将工单指派给 ${candidate.display_name}`, reason: body.reason });
    return serviceContext(state, ticket);
  });
}

export async function mockSendAfterSalesReply(token: string, id: string, body: OpsReplyRequest, key: string) {
  await delay();
  const { store, displayName } = requireAfterSalesRole(token);
  const delivered = mockReplyToConsultation(store.id, displayName, id, body, key);
  if (delivered) return delivered;
  return ticketMutation(token, id, 'afs-reply', key, body, 'reply', (state, ticket, auth) => {
    if (!body.content.trim()) throw new ApiError(422, 'VALIDATION_ERROR', '请填写发送内容');
    const msg: OpsServiceMessage = { id: newId('msg'), content: body.content.trim(), visibility: 'buyer', source: 'human',
      sender: { type: 'employee', display_name: auth.displayName }, created_at: new Date().toISOString() };
    state.messages[ticket.id] = [...(state.messages[ticket.id] ?? []), msg];
    return msg;
  });
}

export async function mockDraftAfterSalesReply(token: string, id: string, body: OpsDraftRequest): Promise<OpsDraftResult> {
  await delay(400);
  requireAfterSalesStore(token);
  const ticket = getTicket(loadState(), id);
  if (!allowedActions(ticket).includes('reply_drafts') || !ticket.policy_version) {
    throw new ApiError(409, 'STATE_CONFLICT', '工单缺少有效政策或已关闭');
  }
  const draft = unresolved(ticket) ? '您好，您的售后渠道回执待核对。核对结果将在工单中更新。'
    : '您好，我们正在核对您提交的订单商品和问题。后续进度将在工单中更新。';
  return {
    drafts: body.mode === 'alternatives' ? [draft, '已收到您的售后反馈，请通过工单查看后续处理进展。'] : [draft],
    citations: [{ title: '店铺售后政策', version: ticket.policy_version, source: '模拟政策' }],
    warnings: ['发送前请人工核对订单、政策和渠道状态。'],
  };
}

export async function mockStartAfterSalesRefund(token: string, id: string, body: OpsRefundRequest, key: string) {
  await delay();
  return ticketMutation(token, id, 'afs-refund', key, body, 'refund', (_state, ticket): OpsRefundResult => {
    const approved = ticket.approved_amount ?? ticket.proposed_amount;
    if (body.confirmation_id !== ticket.confirmation_id || !body.reason.trim() || !approved ||
      body.amount.currency !== approved.currency || moneyUnits(body.amount) !== moneyUnits(approved) ||
      !withinRefundBalance(body.amount, ticket.refundable_amount)) {
      throw new ApiError(409, 'STATE_CONFLICT', '退款金额、确认记录或当前额度不匹配');
    }
    const record: RefundRecord = {
      id: newId('refund'), execution_id: newId('ex'), amount: body.amount, status: 'executing',
      simulated: true, source: 'demo_refund_channel', internal_decision: ticket.proposed_resolution,
      created_at: new Date().toISOString(), idempotency_key: key,
    };
    ticket.refunds.push(record);
    ticket.refund_status = 'executing';
    appendEvent(ticket, 'refund_requested', { summary: '已向模拟渠道提交退款', reason: body.reason });
    return { refund_id: record.id, execution_id: record.execution_id!, status: record.status };
  });
}

export async function mockRegisterAfterSalesReturn(token: string, id: string, body: OpsReturnRequest, key: string) {
  await delay();
  return ticketMutation(token, id, 'afs-return', key, body, 'return', (_state, ticket): OpsReturnResult => {
    const sellable = body.sellable_qty ?? 0;
    const unsellable = body.unsellable_qty ?? 0;
    if (!Number.isSafeInteger(body.quantity) || body.quantity < 1 || body.quantity > (ticket.return_available_qty ?? 0) ||
      !Number.isSafeInteger(sellable) || !Number.isSafeInteger(unsellable) ||
      sellable < 0 || unsellable < 0 || sellable + unsellable > body.quantity ||
      body.confirmation_id !== ticket.confirmation_id || !body.reason.trim()) {
      throw new ApiError(409, 'STATE_CONFLICT', '退货或质检数量超过允许范围，或确认记录不匹配');
    }
    const inspected = sellable + unsellable > 0;
    const record: ReturnRecord = {
      id: newId('return'), quantity: body.quantity, status: inspected && sellable + unsellable === body.quantity ? 'completed'
        : inspected ? 'inspecting' : 'received',
      received_at: new Date().toISOString(), sellable_qty: sellable, unsellable_qty: unsellable,
      simulated: true, source: 'demo_return_channel',
    };
    ticket.returns.push(record);
    ticket.return_status = record.status;
    ticket.product_handling_status = record.status === 'completed' ? 'completed' : 'inspecting';
    ticket.return_available_qty = (ticket.return_available_qty ?? 0) - body.quantity;
    appendEvent(ticket, 'return_received', { summary: `实际收货 ${body.quantity} 件`, reason: body.reason });
    return { return_id: record.id, status: record.status, inventory_effect: { sellable_qty: sellable, unsellable_qty: unsellable } };
  });
}

export async function mockCloseAfterSales(token: string, id: string, body: { reason?: string }, key: string) {
  await delay();
  return ticketMutation(token, id, 'afs-close', key, body, 'close', (_state, ticket) => {
    if (!body.reason?.trim()) throw new ApiError(422, 'VALIDATION_ERROR', '请填写关单原因');
    ticket.status = 'closed';
    if (unresolved(ticket)) ticket.reconciliation_required = true;
    appendEvent(ticket, 'closed', { reason: body.reason, summary: '已关闭工单，保留处理和渠道记录。' });
    return toSummary(ticket);
  });
}
