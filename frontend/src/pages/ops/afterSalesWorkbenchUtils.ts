import type {
  AfterSalesAction, AfterSalesEvent, AfterSalesTicket, AfterSalesTicketDetail, OpsServiceContext,
} from '../../api/afterSalesTypes';
import { withinRefundBalance } from '../../api/afterSalesMoney';

export const opsCasePath = (id: string) => `/ops/after-sales/${encodeURIComponent(id)}`;

export const opsCaseStatuses: Record<string, string> = {
  waiting_assignment: '待分配', processing: '处理中', waiting_buyer: '待买家补充',
  waiting_confirmation: '待运营确认', resolved: '已解决', closed: '已关闭', transferred: '已转派',
};

export const opsProductStatuses: Record<string, string> = {
  none: '暂无处理记录', pending: '待处理', inspecting: '质检中', replacement: '补发', repair: '维修',
  disposed: '已报废', returned_to_supplier: '已退回供应商', completed: '已完成',
};

export function pendingChannel(status?: string) {
  return status === 'unknown' || status === 'pending_reconciliation';
}

export function caseNeedsRecheck(ticket: AfterSalesTicket & Partial<Pick<AfterSalesTicketDetail, 'refunds' | 'returns'>>) {
  return !!ticket.reconciliation_required || !!ticket.unverified_items?.length ||
    pendingChannel(ticket.refund_status) || pendingChannel(ticket.return_status) ||
    (ticket.refunds ?? []).some((record) => pendingChannel(record.status)) ||
    (ticket.returns ?? []).some((record) => pendingChannel(record.status));
}

export function permits(ticket: AfterSalesTicket, action: AfterSalesAction, fallback: boolean, context?: OpsServiceContext) {
  const available = ticket.status !== 'closed' || action === 'channel_check';
  if (!available) return false;
  const explicit = ['assign', 'reply', 'reply_drafts'].includes(action)
    ? context?.allowed_actions ?? ticket.allowed_actions : ticket.allowed_actions;
  return explicit ? explicit.includes(action) : fallback;
}

export function eligibleAssignees(context?: OpsServiceContext) {
  return context?.assignment_candidates?.filter((candidate) => candidate?.id && candidate.eligible !== false) ?? [];
}

export function refundExecutionAmount(ticket: AfterSalesTicketDetail) {
  const confirmed = ticket.confirmation_id || ticket.resolution_status === 'confirmed';
  const amount = ticket.refund_execution_amount ?? ticket.approved_amount ?? (confirmed ? ticket.proposed_amount : undefined);
  if (!amount || !withinRefundBalance(amount, ticket.refundable_amount) || caseNeedsRecheck(ticket)) return undefined;
  if (ticket.refunds.some((record) => ['pending', 'executing', 'running'].includes(record.status)) ||
      ['pending', 'executing', 'running'].includes(ticket.refund_status ?? '')) return undefined;
  return permits(ticket, 'refund', Boolean(confirmed && ['refund', 'return_refund'].includes(ticket.proposed_resolution ?? '') &&
    !ticket.refunds.some((record) => record.status === 'succeeded'))) ? amount : undefined;
}

export function partitionCaseEvents(events: AfterSalesEvent[]) {
  return {
    buyer: events.filter((event) => event.visibility === 'buyer'),
    internal: events.filter((event) => event.visibility !== 'buyer'),
  };
}

export function caseEventSummary(event: AfterSalesEvent, buyerVisible: boolean) {
  const data = event.payload;
  const summary = data?.buyer_visible_summary ?? data?.summary;
  if (buyerVisible) return typeof summary === 'string' ? summary : undefined;
  const reason = data?.reason;
  return [summary, reason].filter((value): value is string => typeof value === 'string' && !!value).join(' · ') || undefined;
}
