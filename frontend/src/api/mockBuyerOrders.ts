import { ApiError } from './client';
import { requireMockBuyerId } from './mock';
import { MOCK_BUYER_PRODUCTS } from './mockHomeData';
import type { Page } from './opsProcurementTypes';
import type {
  BuyerCase, BuyerCaseCreate, BuyerCaseSupplement, BuyerOrder, BuyerOrderFilters,
  BuyerOrderItem, SaleItemEligibility,
} from './buyerOrderTypes';

interface MockBuyerOrder extends BuyerOrder { owner: string }
interface MockCase extends BuyerCase { owner: string }
interface MockState {
  cases: MockCase[];
  writes: Record<string, { fingerprint: string; result: MockCase }>;
}

const STORAGE_KEY = 'sf.mock.buyer-orders.v1';
const now = () => new Date().toISOString();
const delay = () => new Promise<void>((resolve) => setTimeout(resolve, 220));
let memory: MockState | undefined;

function items(index: number, id: string, quantity: number, total: string, discount: string): BuyerOrderItem {
  const product = MOCK_BUYER_PRODUCTS[index];
  return {
    id, product_id: product.id, title: product.title, quantity, unit_price: product.price,
    line_total: { amount: total, currency: product.price.currency },
    discount: { amount: discount, currency: product.price.currency },
    product_snapshot: { internal_sku: product.internal_sku, image_url: product.image_url },
  };
}

function eligible(item: BuyerOrderItem, maxQuantity: number, refundableAmount: string): SaleItemEligibility {
  return {
    order_item_id: item.id, eligible: maxQuantity > 0, max_quantity: maxQuantity,
    refundable_amount: { amount: refundableAmount, currency: item.unit_price.currency },
    options: [
      { issue_type: 'damaged', requested_resolutions: ['refund', 'return_refund', 'replacement', 'repair'] },
      { issue_type: 'missing', requested_resolutions: ['replacement', 'refund'] },
      { issue_type: 'not_fit', requested_resolutions: ['return_refund', 'other'] },
      { issue_type: 'usage', requested_resolutions: ['other', 'repair'] },
      { issue_type: 'refund', requested_resolutions: ['refund'] },
      { issue_type: 'return', requested_resolutions: ['return_refund'] },
    ],
  };
}

const panel = items(0, 'soi_us_panel', 2, '168.00', '10.00');
const controller = items(1, 'soi_us_mppt', 1, '42.00', '0.00');
const rigid = items(4, 'soi_de_rigid', 1, '51.00', '0.00');
const cable = items(5, 'soi_us_cable', 1, '12.00', '0.00');
const buyerId = 'buyer_lin_xiao';

function seedOrder(id: string, number: string, checkout: string, index: number, status: string,
  lines: BuyerOrderItem[], total: string, gates: SaleItemEligibility[], owner = buyerId): MockBuyerOrder {
  const created = '2026-11-29T02:42:00Z';
  return {
    id, owner, order_no: number, checkout_id: checkout, store: MOCK_BUYER_PRODUCTS[index].store,
    status, total: { amount: total, currency: lines[0].line_total.currency }, item_count: lines.length,
    created_at: created, simulated: true, items: lines,
    shipping_address: { recipient: '演示收件人', city: '深圳市', country: '中国', address_line1: '演示地址 100 号' },
    timeline: [
      { id: 'created', title: '订单已创建', created_at: created, source: 'demo' },
      ...(status === 'shipped' || status === 'completed' ? [
        { id: 'dispatched', title: '店铺已发货', created_at: '2026-11-29T08:10:00Z', source: 'demo' },
      ] : []),
      ...(status === 'completed' ? [
        { id: 'delivered', title: '订单已完成', created_at: '2026-11-30T04:24:00Z', source: 'demo' },
      ] : []),
    ],
    after_sales_entry: gates.length ? { eligible: true, items: gates }
      : { eligible: false, reason: '当前订单尚在处理，售后入口尚未开放。' },
  };
}

const orders: MockBuyerOrder[] = [
  seedOrder('so_us_11842', 'SF-US-11842', 'CHK-2026-0031', 0, 'completed', [panel, controller], '210.00',
    [eligible(panel, 1, '84.00'), eligible(controller, 1, '42.00')]),
  seedOrder('so_de_11843', 'SF-DE-11843', 'CHK-2026-0031', 4, 'shipped', [rigid], '51.00', [eligible(rigid, 1, '51.00')]),
  seedOrder('so_us_12001', 'SF-US-12001', 'CHK-2026-0032', 5, 'processing', [cable], '12.00', []),
  seedOrder('so_other_account', 'SF-PRIVATE-01', 'CHK-OTHER-01', 4, 'shipped', [rigid], '51.00',
    [eligible(rigid, 1, '51.00')], 'mock_other_buyer'),
];

const seedCase: MockCase = {
  id: 'buyer_case_0187', owner: buyerId, ticket_no: 'SF-AFS-2026-0187',
  application_no: 'AFS-APP-0187', store: orders[0].store, order_id: orders[0].id,
  order_no: orders[0].order_no, status: 'processing', simulated: true,
  buyer_visible_summary: '店铺正在核对渠道退款回执。', buyer_visible_decision: '已同意部分退款，渠道结果待核对。',
  refund_status: 'unknown', return_status: 'none', product_handling_status: 'pending',
  reconciliation_required: true, allowed_actions: [],
  items: [{ id: 'case_panel', title: panel.title, order_item_id: panel.id, quantity: 1,
    issue_type: 'damaged', requested_resolution: 'refund', status: 'confirmed' }],
  created_at: '2026-11-30T06:22:00Z', updated_at: '2026-12-02T01:40:00Z',
  events: [
    { id: 'e1', event_type: 'submitted', visibility: 'buyer', summary: '已收到商品损坏说明。', created_at: '2026-11-30T06:22:00Z' },
    { id: 'e2', event_type: 'refund_requested', visibility: 'buyer', summary: '已向演示渠道发起退款，等待核对。', created_at: '2026-12-02T01:40:00Z', source: 'demo' },
  ],
  refunds: [{ id: 'refund_demo_0187', amount: { amount: '40.00', currency: 'USD' }, status: 'unknown',
    external_ref: 'DEMO-RF-0187', updated_at: '2026-12-02T01:40:00Z', simulated: true, source: 'demo' }],
  returns: [], product_handling: [{ id: 'handling_0187', status: 'pending', quantity: 1, simulated: true }],
};

const seedReturn: MockCase = {
  id: 'buyer_case_0192', owner: buyerId, ticket_no: 'SF-AFS-2026-0192', application_no: 'AFS-APP-0192',
  store: orders[1].store, order_id: orders[1].id, order_no: orders[1].order_no,
  status: 'processing', simulated: true, refund_status: 'pending', return_status: 'in_transit',
  product_handling_status: 'pending', allowed_actions: [],
  buyer_visible_summary: '退回商品正在运输。签收后会更新检查进度。',
  items: [{ id: 'case_rigid', title: rigid.title, order_item_id: rigid.id, quantity: 1,
    issue_type: 'return', requested_resolution: 'return_refund' }],
  events: [
    { id: 'return_event_1', event_type: 'submitted', visibility: 'buyer',
      summary: '申请退回 1 件刚性太阳能板。', created_at: '2026-11-30T06:45:00Z' },
    { id: 'return_event_2', event_type: 'confirmed', visibility: 'buyer',
      summary: '店铺已确认退货方案。', created_at: '2026-11-30T09:00:00Z' },
  ],
  refunds: [],
  returns: [{ id: 'return_demo_0192', status: 'in_transit', quantity: 1, tracking_no: 'DEMO-RT-0192',
    updated_at: '2026-12-01T02:05:00Z', simulated: true, source: 'demo' }],
  product_handling: [{ id: 'handling_0192', status: 'pending', quantity: 1, summary: '退货签收后安排检查。', simulated: true }],
  created_at: '2026-11-30T06:45:00Z', updated_at: '2026-12-01T02:05:00Z',
};

function load(): MockState {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as MockState;
      if (Array.isArray(parsed.cases) && parsed.writes) return parsed;
    }
  } catch { /* demo storage is optional */ }
  return memory ?? { cases: structuredClone([seedCase, seedReturn]), writes: {} };
}

function save(data: MockState) {
  memory = data;
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(data)); } catch { /* preserve demo in memory */ }
}

function pageOf<T>(items: T[], page = 1): Page<T> {
  return { items: items.slice((page - 1) * 20, page * 20), page, page_size: 20, total: items.length };
}

function orderFor(owner: string, id: string) {
  const order = orders.find((item) => item.id === id && item.owner === owner);
  if (!order) throw new ApiError(403, 'BUYER_DATA_FORBIDDEN', '当前账号无权访问该订单。');
  return order;
}
export function verifyMockBuyerOrder(owner: string, id: string, storeId: string, productId?: string) {
  const order = orderFor(owner, id);
  if (order.store.id !== storeId || (productId && !order.items.some((item) => item.product_id === productId))) {
    throw new ApiError(403, 'BUYER_DATA_FORBIDDEN', '咨询商品或店铺与本人订单不匹配。');
  }
}

function caseFor(data: MockState, owner: string, id: string) {
  const record = data.cases.find((item) => item.id === id && item.owner === owner);
  if (!record) throw new ApiError(403, 'BUYER_DATA_FORBIDDEN', '当前账号无权访问该售后工单。');
  return record;
}

function publicCase({ owner: _owner, ...record }: MockCase): BuyerCase {
  return structuredClone(record);
}

function write(data: MockState, scope: string, key: string, payload: unknown, operation: () => MockCase) {
  const requestId = `${scope}:${key}`;
  const fingerprint = JSON.stringify(payload);
  const prior = data.writes[requestId];
  if (prior) {
    if (prior.fingerprint !== fingerprint) throw new ApiError(409, 'IDEMPOTENCY_CONFLICT', '该请求编号已用于其他内容。');
    return publicCase(prior.result);
  }
  const result = operation();
  data.writes[requestId] = { fingerprint, result: structuredClone(result) };
  save(data);
  return publicCase(result);
}

export const mockBuyerOrders = {
  async list(token: string, filters: BuyerOrderFilters) {
    await delay();
    const owner = requireMockBuyerId(token);
    const rows = orders.filter((order) => order.owner === owner &&
      (!filters.status || order.status === filters.status) &&
      (!filters.store_id || order.store.id === filters.store_id) &&
      (!filters.checkout_id || order.checkout_id === filters.checkout_id));
    return pageOf(rows.map(({ owner: _owner, timeline: _timeline, after_sales_entry: _entry, shipping_address: _address, ...row }) => row), filters.page);
  },
  async detail(token: string, id: string) {
    await delay();
    const { owner: _owner, ...order } = orderFor(requireMockBuyerId(token), id);
    return structuredClone(order);
  },
  async listCases(token: string, filters: { status?: string; page?: number }) {
    await delay();
    const owner = requireMockBuyerId(token);
    return pageOf(load().cases.filter((record) => record.owner === owner &&
      (!filters.status || record.status === filters.status)).sort((a, b) => b.updated_at.localeCompare(a.updated_at))
      .map(({ events: _events, refunds: _refunds, returns: _returns, product_handling: _handling, ...record }) => publicCase(record)),
    filters.page);
  },
  async caseDetail(token: string, id: string) {
    await delay();
    return publicCase(caseFor(load(), requireMockBuyerId(token), id));
  },
  async createCase(token: string, body: BuyerCaseCreate, key: string) {
    await delay();
    const owner = requireMockBuyerId(token);
    const order = orderFor(owner, body.order_id);
    const state = load();
    return write(state, `${owner}:create`, key, body, () => {
      const item = order.items.find((line) => line.id === body.order_item_id);
      if (!item) throw new ApiError(403, 'BUYER_DATA_FORBIDDEN', '商品明细不属于当前订单。');
      const existing = state.cases.find((record) => record.owner === owner &&
        record.order_id === order.id && !['closed', 'resolved'].includes(record.status) &&
        record.items.some((line) => line.order_item_id === item.id && line.issue_type === body.issue_type));
      if (existing) throw new ApiError(409, 'DUPLICATE_ACTIVE_TICKET', '该商品同类问题已有活动工单。', {
        ticket_id: existing.id, ticket_no: existing.ticket_no,
      });
      const entry = order.after_sales_entry;
      const gate = entry?.items?.find((line) => line.order_item_id === item.id);
      const issue = gate?.options?.find((option) => option.issue_type === body.issue_type);
      if (entry?.eligible !== true || gate?.eligible !== true || !issue?.requested_resolutions.includes(body.requested_resolution)) {
        throw new ApiError(409, 'STATE_CONFLICT', '订单当前不支持所选售后方案。');
      }
      if (!Number.isSafeInteger(body.quantity) || body.quantity < 1 || body.quantity > (issue?.max_quantity ?? gate.max_quantity ?? 0)) {
        throw new ApiError(409, 'STATE_CONFLICT', '申请数量超过当前可申请数量。');
      }
      if (!body.description.trim()) throw new ApiError(422, 'VALIDATION_ERROR', '请说明遇到的问题。');
      const id = crypto.randomUUID();
      const short = id.slice(0, 8).toUpperCase();
      const time = now();
      const needsMore = body.issue_type === 'damaged';
      const record: MockCase = {
        owner, id, ticket_no: `SF-AFS-${short}`, application_no: `AFS-APP-${short}`,
        store: order.store, order_id: order.id, order_no: order.order_no,
        status: needsMore ? 'waiting_buyer' : 'waiting_assignment', simulated: true,
        items: [{ id: `${id}:item`, order_item_id: item.id, title: item.title,
          quantity: body.quantity, issue_type: body.issue_type, requested_resolution: body.requested_resolution }],
        refund_status: 'none', return_status: 'none', product_handling_status: 'pending',
        allowed_actions: needsMore ? ['supplement'] : [],
        buyer_visible_summary: needsMore ? '请补充损坏部位及发现问题时的情况。' : '申请已提交，等待店铺处理。',
        created_at: time, updated_at: time,
        events: [{ id: `${id}:created`, event_type: 'submitted', visibility: 'buyer', summary: body.description, created_at: time }],
        refunds: [], returns: [], product_handling: [],
      };
      if (needsMore) record.events?.push({ id: `${id}:request`, event_type: 'info_requested', visibility: 'buyer',
        summary: record.buyer_visible_summary, created_at: time });
      state.cases.push(record);
      return record;
    });
  },
  async supplement(token: string, id: string, body: BuyerCaseSupplement, key: string) {
    await delay();
    const owner = requireMockBuyerId(token);
    const state = load();
    const record = caseFor(state, owner, id);
    return write(state, `${owner}:supplement:${id}`, key, body, () => {
      if (record.status !== 'waiting_buyer') throw new ApiError(409, 'STATE_CONFLICT', '工单当前无需补充信息。');
      if (!body.message.trim()) throw new ApiError(422, 'VALIDATION_ERROR', '请填写补充说明。');
      record.updated_at = now();
      record.events?.push({ id: crypto.randomUUID(), event_type: 'supplemented', visibility: 'buyer',
        summary: body.message, created_at: record.updated_at });
      record.status = 'processing';
      record.allowed_actions = [];
      record.buyer_visible_summary = '补充说明已收到，店铺继续处理。';
      return record;
    });
  },
};
