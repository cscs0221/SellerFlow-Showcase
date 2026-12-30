import { ApiError } from './client';
import type { OpsReplyRequest, OpsServiceContext, OpsServiceMessage, ServiceQueueTicket } from './afterSalesTypes';
import { requireMockBuyerId } from './mock';
import { verifyMockBuyerOrder } from './mockBuyerOrders';
import { MOCK_BUYER_PRODUCTS, MOCK_BUYER_STORES, mockBuyerStock } from './mockHomeData';
import type { Page } from './opsProcurementTypes';
import type {
  BundleItem, ChatEvent, ChatHistory, ChatMessage, ChatResult, Conversation, ConversationType,
  CreateConversation, HandoffRequest, HumanServiceAction, SendMessage, SentMessage,
} from './buyerChatTypes';

interface MockRun { started: number; events: ChatEvent[] }
interface MockConversation extends Conversation {
  owner: string;
  messages: ChatMessage[];
  sent: Record<string, { request: string; result: SentMessage }>;
  runs: MockRun[];
  seq: number;
  creationKey?: string;
  orderId?: string;
  humanIdleSince?: number;
  humanPromptedAt?: number;
  humanContinuedAt?: number;
  humanContinued?: boolean;
  serviceReplies?: Record<string, { fingerprint: string; message: OpsServiceMessage }>;
}

const STORAGE_KEY = 'sf.mock.buyer-chat.v1';
let memory: MockConversation[] = [];

function load() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    const rows: unknown = raw && JSON.parse(raw);
    return Array.isArray(rows) ? rows as MockConversation[] : memory;
  } catch { return memory; }
}

function save(rows: MockConversation[]) {
  memory = rows;
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(rows)); } catch { /* keep the demo in memory */ }
}

const now = () => new Date().toISOString();
const uid = (prefix: string) => `${prefix}_${crypto.randomUUID()}`;
const delay = (ms = 180) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function pageOf<T>(items: T[], page: number, size = 20): Page<T> {
  return { items: items.slice((page - 1) * size, page * size), page, page_size: size, total: items.length };
}

function owned(rows: MockConversation[], owner: string, id: string, includeArchived = false) {
  const convo = rows.find((row) => row.id === id && row.owner === owner);
  if (!convo || (!includeArchived && convo.conversation_type === 'ai_shopping' && convo.status === 'archived')) throw new ApiError(404, 'NOT_FOUND', '会话不存在或当前账号无法查看。');
  return convo;
}

function summary(row: MockConversation): Conversation {
  const { id, conversation_type, store, status, unread_count, last_message_at,
    last_message, title, product } = row;
  const active = activeHumanService(row);
  return { id, conversation_type, store, status, unread_count, last_message_at,
    last_message, title, product, ticket_id: active?.ticket_id, handoff_status: active?.status };
}

function addConversation(rows: MockConversation[], owner: string, payload: CreateConversation, key?: string) {
  if (key) {
    const replay = rows.find((item) => item.owner === owner && item.creationKey === key);
    if (replay) return replay;
  }
  const shop = payload.conversation_type === 'store_consultation' ? payload : undefined;
  const store = shop ? MOCK_BUYER_STORES.find((item) => item.id === shop.store_id) : null;
  const product = shop?.product_id ? MOCK_BUYER_PRODUCTS.find((item) => item.id === shop.product_id) : undefined;
  if (shop && (!store || (shop.product_id && product?.store.id !== store.id))) {
    throw new ApiError(403, 'FORBIDDEN', '商品与咨询店铺不匹配。');
  }
  if (store) {
    if (shop?.order_id) verifyMockBuyerOrder(owner, shop.order_id, store.id, shop.product_id);
    const active = rows.find((row) => row.owner === owner && row.status === 'active' &&
      row.store?.id === store.id && row.product?.id === product?.id && row.orderId === shop?.order_id);
    if (active) return active;
  }
  const row: MockConversation = {
    id: uid('convo'), conversation_type: payload.conversation_type, store: store ?? null, owner,
    status: 'active', unread_count: 0, last_message_at: now(), product, messages: [], sent: {}, runs: [],
    seq: 0, creationKey: key, orderId: shop?.order_id,
  };
  rows.push(row);
  return row;
}

function message(convoId: string, id: string, type: ChatMessage['sender']['type'], content: string): ChatMessage {
  return {
    id, conversation_id: convoId, sender: { type }, content, visibility: 'buyer',
    source: type === 'buyer' ? 'human' : type === 'agent' ? 'ai' : 'system', created_at: now(),
  };
}

function commit(row: MockConversation, run: MockRun) {
  const done = run.events.at(-1);
  if (!done || Date.now() < run.started + (run.events.length - 1) * 360) return false;
  const msg = row.messages.find((item) => item.id === done.message_id);
  if (!msg || msg.status !== 'running') return false;
  msg.status = done.status === 'cancelled' ? 'cancelled' : 'succeeded';
  msg.content = run.events.map((event) => event.delta ?? '').join('');
  msg.result = run.events.find((event) => event.type === 'result')?.payload as ChatResult | undefined;
  msg.seq = done.seq;
  msg.last_event_id = done.id;
  if (msg.content) row.last_message = msg.content;
  row.last_message_at = now();
  row.unread_count += 1;
  return true;
}

function activeHumanService(row: MockConversation) {
  if (!row.ticket_id || !row.handoff_status || row.handoff_status === 'resolved') return null;
  return { ticket_id: row.ticket_id, status: row.handoff_status, prompted: row.humanPromptedAt !== undefined };
}

function systemNotice(row: MockConversation, content: string, prompt = false) {
  row.messages.push({ ...message(row.id, uid('msg'), 'system', content), human_service_prompt: prompt });
  row.last_message = content;
  row.last_message_at = row.messages.at(-1)?.created_at;
  row.unread_count += 1;
}

function finishHumanService(row: MockConversation) {
  row.handoff_status = 'resolved';
  row.humanContinuedAt = undefined;
  row.humanContinued = undefined;
  row.humanIdleSince = undefined;
  row.humanPromptedAt = undefined;
  systemNotice(row, '人工服务已结束，已切回 AI 客服。');
}

function settle(rows: MockConversation[], row: MockConversation) {
  let changed = row.runs.some((run) => commit(row, run));
  if (row.handoff_status === 'waiting_buyer') {
    const current = Date.now();
    if (row.humanContinued && row.humanContinuedAt === undefined) {
      row.humanContinuedAt = current;
      row.humanContinued = undefined;
      changed = true;
    }
    const waitingSince = row.humanContinuedAt ?? row.humanPromptedAt;
    const lastReply = [...row.messages].reverse().find((item) => item.sender.type === 'employee');
    const lastReplyAt = row.humanIdleSince ?? Date.parse(lastReply?.created_at ?? '');
    if (waitingSince !== undefined && current - waitingSince >= 20 * 60_000) {
      finishHumanService(row);
      changed = true;
    } else if (waitingSince === undefined && current - lastReplyAt >= 10 * 60_000) {
      systemNotice(row, '还需要继续人工服务吗？20 分钟内没有回应，人工服务将自动结束。', true);
      row.humanPromptedAt = current;
      changed = true;
    }
  }
  if (changed) save(rows);
}

function amount(value: number, currency: string) {
  const minorUnits = currency === 'JPY' ? 1 : 100;
  return { amount: (value / minorUnits).toFixed(currency === 'JPY' ? 0 : 2), currency };
}

function simulateEstimate(items: BundleItem[]): ChatResult['preview'] {
  const groups = new Map<string, BundleItem[]>();
  for (const line of items) {
    const id = line.product?.store.id;
    if (id) groups.set(id, [...(groups.get(id) ?? []), line]);
  }
  return {
    simulated: true, expires_at: new Date(Date.now() + 15 * 60_000).toISOString(),
    stores: [...groups.values()].map((lines) => {
      const first = lines[0].product!;
      const currency = first.price.currency;
      const subtotal = lines.reduce((sum, item) => sum + Math.round(Number(item.product?.price.amount) *
        (currency === 'JPY' ? 1 : 100)) * item.quantity, 0);
      const eligible = lines.some((item) => item.product_id === 'prod_sp200f' && item.quantity >= 2);
      const discount = eligible ? 1000 : 0;
      return { store: first.store, subtotal: amount(subtotal, currency), discount: amount(discount, currency),
        payable: amount(subtotal - discount, currency),
        conditions: eligible ? ['同店 200W 柔性板至少 2 件，减 10 USD（模拟规则）'] : [],
        excluded_reasons: eligible ? [] : ['这组商品未满足演示优惠条件'] };
    }),
  };
}

function reply(row: MockConversation, body: SendMessage): { text: string; result: ChatResult } {
  const pool = MOCK_BUYER_PRODUCTS.filter((product) => !row.store || row.store.id === product.store.id);
  const selected = body.context?.confirmed_bundle;
  if (selected?.length) {
    const items = selected.map((item) => ({ ...item, product: pool.find((product) => product.id === item.product_id) }));
    if (items.some((item) => !item.product || !Number.isSafeInteger(item.quantity) ||
      item.quantity < 1 || item.quantity > mockBuyerStock(item.product_id))) {
      return { text: '有商品当前无法按所选数量试算。', result: { insufficient_information: '请核对商品和可购数量后再试。' } };
    }
    return { text: '已按确认的商品和数量分别试算各店铺的优惠。请核对下方金额、条件和有效期。',
      result: { bundle: { title: '已确认试算组合', items }, preview: simulateEstimate(items) } };
  }
  if (/供应商|内部成本|采购价/.test(body.content)) {
    return { text: '我可以查询公开商品资料、售价和库存。你希望了解哪件商品？', result: {} };
  }
  const product = pool.find((item) => item.id === (row.product?.id ?? body.context?.product_id)) ??
    pool.find((item) => item.id === 'prod_sp200f') ?? pool[0];
  if (!product || /适配|一定|具体型号|装得下/.test(body.content)) {
    return { text: '现有资料不足以确认适配。请补充设备型号、安装面尺寸和系统电压。',
      result: { insufficient_information: '确认安装前可向对应店铺咨询。' } };
  }
  const companion = pool.find((item) => item.id === 'prod_mppt20' && item.id !== product.id);
  const comparison = row.store ? companion : pool.find((item) => item.id === 'prod_sp100r' && item.id !== product.id) ?? companion;
  const products = comparison ? [product, comparison] : [product];
  const bundleProducts = companion ? [product, companion] : [product];
  return {
    text: '可以先按**用途、安装面和电压**比较下面的商品。价格与库存见商品卡；适配需要结合具体型号与安装条件核对。你可以确认组合后试算，也可以继续补充预算和数量。',
    result: {
      products: products.map((item) => ({ product: item, reason: '按公开商品规格比较', source: '演示商品目录' })),
      bundle: { title: '推荐商品组合', items: bundleProducts.map((item) => ({ product_id: item.id, product: item, quantity: 1 })) },
      citations: [{ document_id: product.id, title: '商品规格与安装说明', version: 'demo-v1',
        source: '演示商品资料', snippet: '安装前核对固定方式、安装面空间和设备电压。', visibility: 'buyer' }],
    },
  };
}

export const mockBuyerChat = {
  async list(token: string, type: ConversationType, page: number) {
    await delay();
    const owner = requireMockBuyerId(token);
    const rows = load();
    const filtered = rows.filter((row) => row.owner === owner && row.conversation_type === type &&
      (type !== 'ai_shopping' || row.status !== 'archived'));
    filtered.forEach((row) => settle(rows, row));
    return pageOf(filtered.sort((a, b) => (b.last_message_at ?? '').localeCompare(a.last_message_at ?? '')).map(summary), page);
  },
  async create(token: string, payload: CreateConversation, key: string) {
    await delay();
    const owner = requireMockBuyerId(token);
    const rows = load();
    const row = addConversation(rows, owner, payload, key);
    save(rows);
    return summary(row);
  },
  async remove(token: string, id: string) {
    await delay();
    const rows = load();
    const row = owned(rows, requireMockBuyerId(token), id, true);
    if (row.conversation_type !== 'ai_shopping') throw new ApiError(404, 'NOT_FOUND', '导购会话不存在。');
    row.status = 'archived';
    save(rows);
    return { deleted: true };
  },
  async history(token: string, id: string, before?: string): Promise<ChatHistory> {
    await delay();
    const rows = load();
    const row = owned(rows, requireMockBuyerId(token), id);
    settle(rows, row);
    if (before && !row.messages.some((item) => item.id === before)) throw new ApiError(422, 'VALIDATION_ERROR', '历史游标无效。');
    const end = before ? row.messages.findIndex((item) => item.id === before) : row.messages.length;
    const offset = Math.max(0, end - 30);
    const items = row.messages.slice(offset, end);
    return { items, page: 1, page_size: 30, total: row.messages.length, next_before: offset > 0 ? items[0].id : null,
      human_service: activeHumanService(row) };
  },
  async send(token: string, id: string, body: SendMessage): Promise<SentMessage> {
    await delay();
    const rows = load();
    const row = owned(rows, requireMockBuyerId(token), id);
    settle(rows, row);
    const prior = row.sent[body.client_message_id];
    const fingerprint = JSON.stringify(body);
    if (prior) {
      if (prior.request !== fingerprint) throw new ApiError(409, 'IDEMPOTENCY_CONFLICT', '该请求编号已用于其他消息。');
      return prior.result;
    }
    if (row.status !== 'active') throw new ApiError(409, 'STATE_CONFLICT', '会话已结束。');
    if (row.messages.some((item) => item.status === 'running')) throw new ApiError(409, 'STATE_CONFLICT', '已有回复正在生成。');
    const userId = uid('msg');
    row.messages.push(message(id, userId, 'buyer', body.content));
    row.last_message = body.content;
    row.last_message_at = now();
    row.title ??= body.content.slice(0, 34);
    if (row.handoff_status === 'waiting_buyer') {
      row.handoff_status = 'processing';
      row.humanContinuedAt = undefined;
      row.humanContinued = undefined;
      row.humanIdleSince = undefined;
      row.humanPromptedAt = undefined;
    }
    const result: SentMessage = { user_message_id: userId };
    if (!activeHumanService(row)) {
      const assistant = uid('reply');
      result.assistant_message_id = assistant;
      const answer = reply(row, body);
      row.messages.push({ ...message(id, assistant, 'agent', ''), status: 'running' });
      const event = (type: string, bits: Partial<ChatEvent> = {}): ChatEvent => ({
        type, conversation_id: id, message_id: assistant, seq: ++row.seq, id: `${assistant}:${row.seq}`, ...bits,
      });
      row.runs.push({ started: Date.now(), events: [
        event('message.started'), event('tool.started', { tool: body.context?.confirmed_bundle ? 'preview_checkout' : 'search_products' }),
        event('message.delta', { delta: answer.text.slice(0, 28) }),
        event('message.delta', { delta: answer.text.slice(28) }),
        event('result', { payload: answer.result }), event('done', { status: 'succeeded' }),
      ] });
    }
    row.sent[body.client_message_id] = { request: fingerprint, result };
    save(rows);
    return result;
  },
  async *events(token: string, id: string, assistant: string | undefined, cursor: string | undefined, signal: AbortSignal) {
    let seq = cursor ? Number(cursor.split(':').at(-1)) : -1;
    while (!signal.aborted) {
      const rows = load();
      const row = owned(rows, requireMockBuyerId(token), id);
      const run = row.runs.find((item) => item.events[0].message_id === assistant) ?? (!assistant ? row.runs.at(-1) : undefined);
      if (!run) return;
      for (const [index, event] of run.events.entries()) {
        if (Date.now() < run.started + index * 360) break;
        if (event.seq <= seq) continue;
        seq = event.seq;
        if (event.type === 'done' && commit(row, run)) save(rows);
        if (signal.aborted) return;
        yield event;
        if (event.type === 'done') return;
      }
      await delay(80);
    }
  },
  async cancel(token: string, id: string) {
    await delay();
    const rows = load();
    const row = owned(rows, requireMockBuyerId(token), id);
    settle(rows, row);
    const run = row.runs.at(-1);
    const assistant = run?.events[0].message_id;
    if (!run || !row.messages.some((item) => item.id === assistant && item.status === 'running')) {
      throw new ApiError(409, 'STATE_CONFLICT', '当前没有正在生成的回复。');
    }
    run.events = run.events.filter((event, index) => event.type !== 'done' && Date.now() >= run.started + index * 360);
    run.events.push({ type: 'done', conversation_id: id, message_id: assistant, seq: ++row.seq,
      id: `${assistant}:${row.seq}`, status: 'cancelled' });
    run.started = Date.now() - run.events.length * 360;
    commit(row, run);
    save(rows);
    return { cancelled: true, message_id: assistant };
  },
  async handoff(token: string, id: string, body: HandoffRequest) {
    await delay();
    const rows = load();
    const row = owned(rows, requireMockBuyerId(token), id);
    if (row.store && row.store.id !== body.store_id) throw new ApiError(403, 'FORBIDDEN', '只能转交给本会话所属店铺。');
    const target = row.store ? row : addConversation(rows, row.owner, {
      conversation_type: 'store_consultation', store_id: body.store_id, product_id: body.product_id,
    });
    settle(rows, target);
    const active = activeHumanService(target);
    if (active) return { ticket_id: active.ticket_id, status: active.status, conversation_id: target.id };
    if (body.reason.trim()) target.messages.push(message(target.id, uid('msg'), 'buyer', body.reason.trim()));
    systemNotice(target, '已提交人工服务请求，等待店铺客服接入。');
    target.ticket_id = uid('ticket');
    target.handoff_status = 'waiting_assignment';
    save(rows);
    return { ticket_id: target.ticket_id, status: target.handoff_status, conversation_id: target.id };
  },
  async humanService(token: string, id: string, ticketId: string, action: HumanServiceAction) {
    const rows = load();
    const row = owned(rows, requireMockBuyerId(token), id);
    settle(rows, row);
    const active = activeHumanService(row);
    if (active?.ticket_id !== ticketId) return { human_service: active };
    if (action === 'end') finishHumanService(row);
    else if (active.prompted) {
      row.humanContinuedAt = Date.now();
      row.humanPromptedAt = undefined;
      systemNotice(row, '已继续人工服务。请发送你的问题，20 分钟内没有新消息将自动结束。');
    }
    save(rows);
    return { human_service: activeHumanService(row) };
  },
  async read(token: string, id: string, messageId: string) {
    const rows = load();
    const row = owned(rows, requireMockBuyerId(token), id);
    if (row.messages.at(-1)?.id === messageId) row.unread_count = 0;
    save(rows);
    return { unread_count: row.unread_count };
  },
  async stores(page: number) { await delay(); return pageOf(MOCK_BUYER_STORES, page); },
  async store(id: string) {
    await delay();
    const store = MOCK_BUYER_STORES.find((item) => item.id === id);
    if (!store) throw new ApiError(404, 'NOT_FOUND', '该店铺当前不可用。');
    return { store, products: MOCK_BUYER_PRODUCTS.filter((item) => item.store.id === id) };
  },
  async product(id: string) {
    await delay();
    const product = MOCK_BUYER_PRODUCTS.find((item) => item.id === id);
    if (!product) throw new ApiError(404, 'NOT_FOUND', '该商品当前不可用。');
    return { ...product, description: product.tags.join(' · '), content_version: 'demo-v1', source: '演示商品目录' };
  },
};

function serviceConversation(storeId: string, ticketId: string) {
  const rows = load();
  const row = rows.find((item) => item.conversation_type === 'store_consultation' &&
    item.store?.id === storeId && item.ticket_id === ticketId);
  if (!row) return undefined;
  settle(rows, row);
  return { row, rows };
}

export function mockConsultationTickets(storeId: string): ServiceQueueTicket[] {
  return load().flatMap((row) => row.conversation_type === 'store_consultation' && row.store?.id === storeId && row.ticket_id
    ? [{ id: row.ticket_id, ticket_no: row.ticket_id, status: row.handoff_status ?? 'waiting_assignment',
        store: row.store, ticket_type: row.orderId ? 'order' : 'pre_sales', updated_at: row.last_message_at }]
    : []);
}

export function mockConsultationContext(storeId: string, ticketId: string): OpsServiceContext | undefined {
  const session = serviceConversation(storeId, ticketId);
  if (!session) return undefined;
  const { row } = session;
  return {
    id: ticketId, ticket_type: row.orderId ? 'order' : 'pre_sales', status: row.handoff_status ?? 'waiting_assignment', store: row.store ?? undefined,
    order: row.orderId ? { id: row.orderId } : undefined,
    messages: row.messages.filter((item) => item.content && item.status !== 'running').map((item) => ({
      id: item.id, content: item.content, visibility: item.visibility, source: item.source,
      sender: { type: item.sender.type, display_name: item.sender.display_name ?? undefined },
      created_at: item.created_at,
    })),
    allowed_actions: row.status === 'active' && activeHumanService(row) ? ['reply'] : [],
  };
}

export function mockReplyToConsultation(storeId: string, displayName: string, ticketId: string, body: OpsReplyRequest, key: string) {
  const session = serviceConversation(storeId, ticketId);
  if (!session) return undefined;
  const { row, rows } = session;
  const fingerprint = JSON.stringify(body);
  row.serviceReplies ??= {};
  const prior = Object.hasOwn(row.serviceReplies, key) ? row.serviceReplies[key] : undefined;
  if (prior) {
    if (prior.fingerprint !== fingerprint) throw new ApiError(409, 'IDEMPOTENCY_CONFLICT', '该请求编号已用于其他回复。');
    return prior.message;
  }
  if (row.status !== 'active' || !activeHumanService(row)) throw new ApiError(409, 'STATE_CONFLICT', '人工服务已结束。');
  if (!body.content.trim()) throw new ApiError(422, 'VALIDATION_ERROR', '请填写回复内容。');
  const entry: ChatMessage = { ...message(row.id, uid('msg'), 'employee', body.content.trim()),
    sender: { type: 'employee', display_name: displayName }, source: 'human' };
  row.messages.push(entry);
  row.last_message = entry.content;
  row.last_message_at = entry.created_at;
  row.handoff_status = 'waiting_buyer';
  row.humanIdleSince = Date.now();
  row.humanContinuedAt = undefined;
  row.humanContinued = undefined;
  row.humanPromptedAt = undefined;
  row.unread_count += 1;
  row.serviceReplies[key] = { fingerprint, message: {
    id: entry.id, content: entry.content, visibility: 'buyer', source: 'human',
    sender: { type: 'employee', display_name: displayName }, created_at: entry.created_at,
  } };
  save(rows);
  return row.serviceReplies[key].message;
}
