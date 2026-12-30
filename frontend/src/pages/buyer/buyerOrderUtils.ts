import type { Money } from '../../api/homeTypes';
import type { BuyerCase, BuyerCaseEvent, BuyerOrder, SaleItemEligibility } from '../../api/buyerOrderTypes';
import { ApiError } from '../../api/client';

export const orderLabels: Record<string, string> = {
  pending_payment: '待支付', paid: '已支付', processing: '处理中', shipped: '已发货',
  completed: '已完成', cancelled: '已取消', after_sales: '售后中',
};

export const ticketLabels: Record<string, string> = {
  waiting_assignment: '待分配', processing: '处理中', waiting_buyer: '待补充信息',
  waiting_confirmation: '待运营确认', resolved: '已解决', closed: '已关闭', transferred: '已转派',
};

export const refundLabels: Record<string, string> = {
  none: '暂无退款', waiting_confirmation: '待运营确认', pending: '待执行',
  executing: '执行中', succeeded: '退款成功', failed: '退款失败', unknown: '渠道结果待核对',
  pending_reconciliation: '渠道结果待核对',
};

export const returnLabels: Record<string, string> = {
  none: '暂无退货', pending: '待买家寄回', waiting_buyer: '待买家寄回', in_transit: '运输中', received: '已收货',
  inspecting: '质检中', sellable: '可再销售', unsellable: '不可再销售', disposed: '已报废',
  completed: '已完成', cancelled: '已取消', unknown: '渠道结果待核对', pending_reconciliation: '渠道结果待核对',
};

export const handlingLabels: Record<string, string> = {
  none: '暂无商品处理记录', pending: '待处理', inspecting: '质检中', replacement: '补发', repair: '维修',
  disposed: '已报废', returned_to_supplier: '退回供应商', completed: '已完成', unknown: '渠道结果待核对',
};

export const issueLabels: Record<string, string> = {
  damaged: '商品损坏', missing: '缺件', not_fit: '不适配', usage: '使用问题', refund: '退款', return: '退货',
};

export const resolutionLabels: Record<string, string> = {
  refund: '退款', return_refund: '退货退款', replacement: '补发或换新', repair: '维修', other: '说明或其他',
  deny: '不予受理',
};

export const eventLabels: Record<string, string> = {
  submitted: '提交申请', info_requested: '店铺请求补充信息', supplemented: '买家已补充说明',
  confirmed: '店铺已确认处理方案', refund_requested: '发起退款', refund_reconciled: '退款结果已核对',
  return_received: '退货已收货', closed: '工单关闭', resolved: '工单解决',
  processing: '店铺开始处理', rejected: '申请未通过', refund_completed: '退款已处理',
};

export const orderPath = (id: string) => `/buyer/orders/${encodeURIComponent(id)}`;
export const casePath = (id: string) => `/buyer/after-sales/${encodeURIComponent(id)}`;
export const applyPath = (orderId: string, itemId?: string) =>
  `${orderPath(orderId)}/after-sales${itemId ? `?${new URLSearchParams({ item_id: itemId })}` : ''}`;

export function orderMoney(value?: Money) {
  return typeof value?.amount === 'string' && typeof value.currency === 'string'
    ? `${value.currency} ${value.amount}` : '未返回';
}

export function labelOf(labels: Record<string, string>, value?: string) {
  return value ? Object.prototype.hasOwnProperty.call(labels, value) ? labels[value] : value : '未返回';
}

export function isUnknownStatus(value?: string) {
  return value === 'unknown' || value === 'pending_reconciliation';
}

function validLimit(value?: number): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

export function itemGate(order: BuyerOrder, itemId: string): SaleItemEligibility | undefined {
  if (order.after_sales_entry?.eligible !== true || !order.items.some((item) => item.id === itemId)) return undefined;
  return order.after_sales_entry.items?.find((item) => item.order_item_id === itemId);
}

export function applicationLimit(gate?: SaleItemEligibility, issue?: string) {
  if (!gate || gate.eligible === false) return undefined;
  const option = gate.options?.find((item) => item.issue_type === issue);
  if (issue && gate.options && !option) return undefined;
  const globalLimit = validLimit(gate.max_quantity) ? gate.max_quantity : undefined;
  const issueLimit = validLimit(option?.max_quantity) ? option.max_quantity : undefined;
  if (globalLimit === undefined) return issueLimit;
  if (issueLimit === undefined) return globalLimit;
  return Math.min(globalLimit, issueLimit);
}

export function canApplyItem(order: BuyerOrder, itemId: string) {
  const gate = itemGate(order, itemId);
  if (!gate || gate.eligible === false) return false;
  if (gate.options) return gate.options.some((item) => item.requested_resolutions?.length &&
    (applicationLimit(gate, item.issue_type) ?? 0) > 0);
  return (applicationLimit(gate) ?? 0) > 0;
}

export function issueOptions(gate?: SaleItemEligibility) {
  return gate?.options ? gate.options.map((item) => item.issue_type) : Object.keys(issueLabels);
}

export function resolutionOptions(gate: SaleItemEligibility | undefined, issue?: string) {
  if (!issue) return [];
  return gate?.options ? gate.options.find((item) => item.issue_type === issue)?.requested_resolutions ?? []
    : Object.keys(resolutionLabels).filter((key) => key !== 'deny');
}

export function canSupplement(record: Pick<BuyerCase, 'status' | 'allowed_actions'>) {
  if (['closed', 'resolved'].includes(record.status)) return false;
  return Array.isArray(record.allowed_actions) ? record.allowed_actions.includes('supplement') : record.status === 'waiting_buyer';
}

export function visibleCaseEvents(events?: BuyerCaseEvent[]) {
  return Array.isArray(events) ? events.filter((event) => event?.visibility === 'buyer').sort(
    (a, b) => (a.created_at ?? '').localeCompare(b.created_at ?? ''),
  ) : [];
}

export function orderReadError(cause: unknown, listLabel?: string) {
  if (listLabel && cause instanceof ApiError && cause.status === 404) {
    return { denied: false, text: `当前服务暂未提供${listLabel}查询。` };
  }
  const denied = cause instanceof ApiError && [403, 404].includes(cause.status);
  return {
    denied,
    text: denied ? '此记录不存在或当前买家账号无权访问。' :
      cause instanceof ApiError ? cause.message : '读取失败，请稍后重试。',
  };
}

export function duplicateTicket(error: ApiError) {
  if (error.code !== 'DUPLICATE_ACTIVE_TICKET') return undefined;
  const details = error.details;
  if (!details || typeof details !== 'object') return {};
  const result = details as { ticket_id?: unknown; ticket_no?: unknown };
  return {
    id: typeof result.ticket_id === 'string' ? result.ticket_id : undefined,
    no: typeof result.ticket_no === 'string' ? result.ticket_no : undefined,
  };
}
