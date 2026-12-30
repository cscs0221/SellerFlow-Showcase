import { ApiError } from '../../api/client';
import type {
  AfterSalesTicket,
  AfterSalesTicketDetail,
} from '../../api/afterSalesTypes';
import type {
  PurchaseOrder,
  PurchasePlan,
} from '../../api/opsProcurementTypes';

export type ConfirmationStage =
  | 'pending'
  | 'waiting_execution'
  | 'executing'
  | 'succeeded'
  | 'failed'
  | 'recheck'
  | 'resolved'
  | 'cancelled'
  | 'closed';

export interface ConfirmationPresentation {
  label: string;
  className: string;
}

export const CONFIRMATION_STAGE_OPTIONS: Array<{
  value: ConfirmationStage | '';
  label: string;
}> = [
  { value: '', label: '全部确认阶段' },
  { value: 'pending', label: '待确认' },
  { value: 'waiting_execution', label: '已确认 · 等待执行' },
  { value: 'executing', label: '执行中' },
  { value: 'succeeded', label: '执行成功' },
  { value: 'failed', label: '执行失败' },
  { value: 'recheck', label: '结果未知 · 待核对' },
  { value: 'resolved', label: '已解决（无退款执行）' },
  { value: 'cancelled', label: '已取消' },
  { value: 'closed', label: '已关闭' },
];

export function getConfirmationStagePresentation(
  stage: ConfirmationStage,
): ConfirmationPresentation {
  switch (stage) {
    case 'pending':
      return { label: '待确认', className: 'tag warn' };
    case 'waiting_execution':
      return { label: '已确认 · 等待执行', className: 'tag info' };
    case 'executing':
      return { label: '执行中', className: 'tag info' };
    case 'succeeded':
      return { label: '执行成功', className: 'tag ok' };
    case 'failed':
      return { label: '执行失败', className: 'tag bad' };
    case 'recheck':
      return { label: '结果未知 · 待核对', className: 'tag bad' };
    case 'resolved':
      return { label: '已解决（无退款执行）', className: 'tag ok' };
    case 'cancelled':
      return { label: '已取消', className: 'tag gray' };
    case 'closed':
      return { label: '已关闭', className: 'tag gray' };
    default:
      return { label: '阶段未知', className: 'tag gray' };
  }
}

export function getPurchaseConfirmationPresentation(
  plan: Pick<PurchasePlan, 'status'>,
): ConfirmationPresentation {
  switch (plan.status) {
    case 'pending_confirmation':
      return { label: '待确认', className: 'tag warn' };
    case 'confirmed':
    case 'executing':
    case 'executed':
    case 'failed':
    case 'unknown':
      return { label: '已确认', className: 'tag ok' };
    case 'cancelled':
      return { label: '已取消', className: 'tag gray' };
    case 'draft':
      return { label: '草稿未提交', className: 'tag gray' };
    default:
      return { label: plan.status || '确认状态未知', className: 'tag gray' };
  }
}

export function getPurchaseExecutionPresentation(
  plan: Pick<PurchasePlan, 'status'>,
  order?: Pick<PurchaseOrder, 'status'>,
): ConfirmationPresentation {
  if (order) {
    switch (order.status) {
      case 'confirmed':
        return { label: '等待执行', className: 'tag info' };
      case 'executing':
        return { label: '执行中', className: 'tag info' };
      case 'partially_received':
        return { label: '部分收货', className: 'tag warn' };
      case 'received':
        return { label: '执行成功 · 已收货', className: 'tag ok' };
      case 'failed':
        return { label: '执行失败', className: 'tag bad' };
      case 'unknown':
        return { label: '结果未知 · 待核对', className: 'tag bad' };
      case 'cancelled':
        return { label: '已取消', className: 'tag gray' };
      default:
        return { label: order.status || '执行状态未知', className: 'tag gray' };
    }
  }
  switch (plan.status) {
    case 'pending_confirmation':
      return { label: '尚未创建采购单', className: 'tag gray' };
    case 'confirmed':
      return { label: '等待执行', className: 'tag info' };
    case 'executing':
      return { label: '执行中', className: 'tag info' };
    case 'executed':
      return { label: '执行成功', className: 'tag ok' };
    case 'failed':
      return { label: '执行失败', className: 'tag bad' };
    case 'unknown':
      return { label: '结果未知 · 待核对', className: 'tag bad' };
    case 'cancelled':
      return { label: '已取消', className: 'tag gray' };
    default:
      return { label: '执行记录未返回', className: 'tag gray' };
  }
}

export function getPurchaseStage(
  plan: Pick<PurchasePlan, 'status'>,
  order?: Pick<PurchaseOrder, 'status'>,
): ConfirmationStage {
  if (plan.status === 'pending_confirmation') return 'pending';
  if (plan.status === 'cancelled' || order?.status === 'cancelled') {
    return 'cancelled';
  }
  if (plan.status === 'unknown' || order?.status === 'unknown') {
    return 'recheck';
  }
  if (plan.status === 'failed' || order?.status === 'failed') return 'failed';
  if (order?.status === 'received') return 'succeeded';
  if (
    order?.status === 'executing' ||
    order?.status === 'partially_received'
  ) {
    return 'executing';
  }
  if (plan.status === 'executing') return 'executing';
  if (plan.status === 'executed') return 'succeeded';
  return 'waiting_execution';
}

export function isAfterSalesConfirmationTicket(
  ticket: Pick<
    AfterSalesTicket,
    'status' | 'confirmation_id' | 'refund_status' | 'return_status'
  >,
): boolean {
  return (
    ticket.status === 'waiting_confirmation' ||
    Boolean(ticket.confirmation_id) ||
    Boolean(ticket.refund_status && ticket.refund_status !== 'none') ||
    Boolean(ticket.return_status && ticket.return_status !== 'none') ||
    ['resolved', 'closed'].includes(ticket.status)
  );
}

export function getAfterSalesConfirmationPresentation(
  ticket: Pick<
    AfterSalesTicket,
    'status' | 'confirmation_id' | 'proposed_resolution' | 'resolution_status'
  >,
): ConfirmationPresentation {
  if (ticket.status === 'waiting_confirmation') {
    return { label: '待确认', className: 'tag warn' };
  }
  if (ticket.confirmation_id || ticket.resolution_status === 'confirmed') {
    if (ticket.proposed_resolution === 'deny') {
      return { label: '已拒绝', className: 'tag gray' };
    }
    return { label: '已确认', className: 'tag ok' };
  }
  if (ticket.status === 'processing') {
    return { label: '处理中（确认信息未返回）', className: 'tag info' };
  }
  if (ticket.status === 'resolved') {
    return { label: '已解决（确认 ID 未返回）', className: 'tag ok' };
  }
  if (ticket.status === 'closed') {
    return { label: '已关闭', className: 'tag gray' };
  }
  if (ticket.status === 'waiting_assignment') {
    return { label: '待分配', className: 'tag gray' };
  }
  if (ticket.status === 'waiting_buyer') {
    return { label: '待买家补充', className: 'tag warn' };
  }
  return {
    label: ticket.status || '确认状态未知',
    className: 'tag gray',
  };
}

function getRefundExecutionPresentation(
  status?: string,
): ConfirmationPresentation | undefined {
  switch (status) {
    case 'none':
      return { label: '无退款', className: 'tag gray' };
    case 'pending':
    case 'pending_execution':
    case 'pending_confirmation':
      return { label: '退款等待执行', className: 'tag info' };
    case 'executing':
      return { label: '退款执行中', className: 'tag info' };
    case 'succeeded':
      return { label: '退款执行成功', className: 'tag ok' };
    case 'failed':
      return { label: '退款执行失败', className: 'tag bad' };
    case 'unknown':
      return { label: '退款结果未知 · 待核对', className: 'tag bad' };
    default:
      return undefined;
  }
}

function getReturnExecutionPresentation(
  status?: string,
): ConfirmationPresentation | undefined {
  switch (status) {
    case 'none':
      return { label: '无退货', className: 'tag gray' };
    case 'pending':
      return { label: '等待买家寄回', className: 'tag info' };
    case 'in_transit':
      return { label: '退货运输中', className: 'tag info' };
    case 'received':
      return { label: '退货已收货', className: 'tag info' };
    case 'inspecting':
      return { label: '退货质检中', className: 'tag info' };
    case 'completed':
      return { label: '退货已完成', className: 'tag ok' };
    case 'cancelled':
      return { label: '退货已取消', className: 'tag gray' };
    default:
      return undefined;
  }
}

export function getAfterSalesExecutionPresentation(
  ticket: Pick<
    AfterSalesTicket,
    | 'status'
    | 'confirmation_id'
    | 'refund_status'
    | 'return_status'
    | 'proposed_resolution'
  >,
): ConfirmationPresentation {
  const refund = getRefundExecutionPresentation(
    ticket.refund_status && ticket.refund_status !== 'none'
      ? ticket.refund_status
      : undefined,
  );
  if (refund) return refund;
  const returned = getReturnExecutionPresentation(
    ticket.return_status && ticket.return_status !== 'none'
      ? ticket.return_status
      : undefined,
  );
  if (returned) return returned;
  if (!ticket.confirmation_id) {
    return { label: '尚无确认，未发生执行', className: 'tag gray' };
  }
  if (ticket.proposed_resolution === 'deny') {
    return { label: '已拒绝，无退款执行', className: 'tag gray' };
  }
  if (['replacement', 'repair', 'other'].includes(ticket.proposed_resolution ?? '')) {
    return { label: '无资金执行 · 处理结果待回执', className: 'tag info' };
  }
  if (ticket.status === 'resolved') {
    return { label: '已解决（执行记录未返回）', className: 'tag ok' };
  }
  return { label: '已确认 · 等待执行', className: 'tag info' };
}

export function getAfterSalesStage(
  ticket: Pick<
    AfterSalesTicket,
    | 'status'
    | 'confirmation_id'
    | 'refund_status'
    | 'return_status'
    | 'proposed_resolution'
  >,
): ConfirmationStage {
  if (ticket.status === 'waiting_confirmation') return 'pending';
  if (ticket.status === 'closed') return 'closed';
  if (ticket.refund_status === 'unknown') return 'recheck';
  if (ticket.refund_status === 'failed') return 'failed';
  if (ticket.refund_status === 'executing') return 'executing';
  if (
    ['pending', 'in_transit', 'received', 'inspecting'].includes(
      ticket.return_status ?? '',
    )
  ) {
    return 'executing';
  }
  if (ticket.refund_status === 'succeeded') return 'succeeded';
  if (ticket.return_status === 'completed') return 'resolved';
  if (ticket.proposed_resolution === 'deny') return 'resolved';
  if (ticket.confirmation_id) return 'waiting_execution';
  if (ticket.status === 'resolved') return 'resolved';
  return 'waiting_execution';
}

export function getAfterSalesPolicyVersion(
  ticket: Pick<
    AfterSalesTicket,
    'policy_version' | 'items'
  >,
): string | undefined {
  return (
    ticket.policy_version ||
    ticket.items.find((item) => item.policy_version)?.policy_version
  );
}

// A buyer asking for a refund has not chosen a partial refund amount.
export function getAfterSalesRequestLabel(resolution?: string): string {
  return resolution === 'refund' ? '仅退款' : getAfterSalesResolutionLabel(resolution);
}

export function getAfterSalesResolutionLabel(resolution?: string): string {
  switch (resolution) {
    case 'refund':
      return '部分退款';
    case 'return_refund':
      return '退货退款';
    case 'replacement':
      return '补发/换新';
    case 'repair':
      return '维修';
    case 'deny':
      return '拒绝';
    case 'other':
      return '其他方案';
    default:
      return resolution || '方案未返回';
  }
}

export function getAfterSalesIssueLabel(issueType?: string): string {
  switch (issueType) {
    case 'not_fit':
      return '不适配';
    case 'missing':
      return '缺件';
    case 'damaged':
      return '损坏';
    case 'usage':
      return '使用问题';
    case 'refund':
      return '退款';
    case 'return':
      return '退货';
    default:
      return issueType || '问题类型未返回';
  }
}

export function getAfterSalesItemStatusLabel(status?: string): string {
  switch (status) {
    case 'pending':
      return '待确认';
    case 'confirmed':
      return '已确认';
    case 'refunded':
      return '已退款';
    case 'returned':
      return '已退货';
    case 'rejected':
      return '已拒绝';
    case 'closed':
      return '已关闭';
    default:
      return status || '状态未返回';
  }
}

export function getPolicyCheckPresentation(
  result: string,
): ConfirmationPresentation {
  switch (result) {
    case 'passed':
      return { label: '通过', className: 'tag ok' };
    case 'failed':
      return { label: '不通过', className: 'tag bad' };
    case 'unknown':
      return { label: '待核对', className: 'tag warn' };
    default:
      return { label: result || '结果未返回', className: 'tag gray' };
  }
}

export function getRefundStatusPresentation(
  status?: string,
): ConfirmationPresentation {
  return (
    getRefundExecutionPresentation(status) ?? {
      label: status || '退款状态未返回',
      className: 'tag gray',
    }
  );
}

export function getReturnStatusPresentation(
  status?: string,
): ConfirmationPresentation {
  return (
    getReturnExecutionPresentation(status) ?? {
      label: status || '退货状态未返回',
      className: 'tag gray',
    }
  );
}

export function getAfterSalesEventLabel(eventType: string): string {
  switch (eventType) {
    case 'assigned':
      return '负责人已指派';
    case 'submitted':
      return '买家提交/补充';
    case 'info_requested':
      return '要求补充信息';
    case 'evidence_received':
      return '收到补充证据';
    case 'confirmed':
      return '运营确认已记录';
    case 'refund_requested':
      return '退款执行已提交';
    case 'return_received':
      return '退货已收货';
    case 'channel_checked':
      return '渠道结果已核对';
    case 'processing':
      return '店铺开始处理';
    case 'rejected':
      return '申请未通过';
    case 'refund_completed':
      return '退款已处理';
    case 'closed':
      return '工单关闭';
    default:
      return eventType || '事件类型未返回';
  }
}

export function getAfterSalesVisibilityLabel(visibility: string): string {
  return visibility === 'buyer' ? '买家可见' : '仅内部';
}

export function getAfterSalesActorLabel(actorType: string): string {
  switch (actorType) {
    case 'buyer':
      return '买家';
    case 'employee':
      return '员工';
    case 'system':
      return '系统';
    case 'agent':
      return 'Agent';
    default:
      return actorType || '操作者未返回';
  }
}

export function getEventReason(
  payload: Record<string, unknown> | undefined,
): string | undefined {
  if (!payload) return undefined;
  const reason = payload.reason;
  if (typeof reason === 'string' && reason.trim()) return reason;
  const summary = payload.summary;
  if (typeof summary === 'string' && summary.trim()) return summary;
  return undefined;
}

export function getAfterSalesConfirmationId(
  ticket: Pick<AfterSalesTicket, 'confirmation_id'>,
): string | undefined {
  return ticket.confirmation_id;
}

export function getPurchaseSearchText(
  plan: PurchasePlan,
  order?: PurchaseOrder,
): string {
  const version = plan.current_version;
  return [
    plan.title,
    plan.id,
    plan.created_by ?? '',
    version?.version_no ? `v${version.version_no}` : '',
    ...(version?.lines.map(
      (line) =>
        `${line.product?.internal_sku ?? ''} ${
          line.product?.title ?? ''
        } ${line.supplier?.name ?? ''} ${line.quote_no ?? ''}`,
    ) ?? []),
    order?.purchase_no ?? '',
    order?.external_ref ?? '',
  ]
    .join(' ')
    .toLowerCase();
}

export function getAfterSalesSearchText(ticket: AfterSalesTicket): string {
  return [
    ticket.ticket_no,
    ticket.id,
    ticket.order_no ?? '',
    ticket.order_id,
    ticket.buyer?.display_name ?? '',
    getAfterSalesPolicyVersion(ticket) ?? '',
    ...(ticket.items ?? []).flatMap((item) => [
      item.product?.internal_sku ?? '',
      item.product?.title ?? '',
      item.issue_type,
      item.requested_resolution,
    ]),
  ]
    .join(' ')
    .toLowerCase();
}

export function describeAfterSalesError(error: unknown): string {
  if (!(error instanceof ApiError)) return '请求未完成，请稍后重试';
  if (error.code === 'VERSION_CONFLICT') {
    return '政策版本或方案版本已变化，原确认失效。请刷新后基于最新版本重新确认。';
  }
  if (error.code === 'CONFIRMATION_REQUIRED') {
    return '缺少二次确认。请重新打开确认卡并完成核对。';
  }
  if (error.code === 'IDEMPOTENCY_CONFLICT') {
    return '同一幂等键被用于不同请求。请刷新后重新发起。';
  }
  if (error.code === 'STATE_CONFLICT') {
    return `${error.message}。请刷新工单状态后重试。`;
  }
  if (error.status === 0) {
    return `${error.message}。请求结果未确认，请先刷新工单与退款状态，避免重复执行。`;
  }
  return error.message;
}

export function buildPurchaseConfirmationPath(planId: string): string {
  return `/ops/confirmations/purchase/${encodeURIComponent(planId)}`;
}

export function buildAfterSalesConfirmationPath(ticketId: string): string {
  return `/ops/confirmations/after-sales/${encodeURIComponent(ticketId)}`;
}

export function sortByUpdatedAtDesc<T>(
  items: T[],
  getTime: (item: T) => string | undefined,
): T[] {
  return [...items].sort((a, b) => {
    const timeA = getTime(a) ? new Date(getTime(a) ?? '').getTime() : 0;
    const timeB = getTime(b) ? new Date(getTime(b) ?? '').getTime() : 0;
    return (Number.isNaN(timeB) ? 0 : timeB) - (Number.isNaN(timeA) ? 0 : timeA);
  });
}

export function isAfterSalesUnknown(ticket: AfterSalesTicketDetail): boolean {
  return (
    ticket.refund_status === 'unknown' ||
    ticket.refunds.some((refund) => refund.status === 'unknown')
  );
}

export function getActionableAfterSalesRefund(
  ticket: AfterSalesTicketDetail,
): AfterSalesTicketDetail['refunds'][number] | undefined {
  return ticket.refunds.find((refund) => refund.status === 'unknown');
}
