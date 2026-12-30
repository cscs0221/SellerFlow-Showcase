/**
 * 售后确认相关 DTO。
 *
 * 已定义字段来自《API设计.md》I7/I8/I9/I12：
 * - AfterSalesTicket：id、ticket_no、store、order_id、status、items、
 *   buyer_visible_summary、refund_status、return_status、updated_at
 * - ResolutionRequest：resolution、amount、reason、confirm、policy_version
 * - RefundRecord / ReturnRecord 只按详情接口的最小展示字段建模
 *
 * 以下字段在 API 设计中没有展开，属于前端确认工作台展示所需的
 * “最小展示 DTO”，需后端 OpenAPI 最终确认；缺失时页面必须明确提示，
 * 不能由前端推断政策核验、金额或确认结果：
 * - buyer、order_no、created_at、priority、assignee
 * - proposed_resolution、proposed_amount、policy_version、policy_checks
 * - risk_flags、confirmation_id
 */

import type { Citation } from './buyerChatTypes';
import type { Money, StoreRef } from './homeTypes';
import type { Page } from './opsProcurementTypes';

export type AfterSalesTicketStatus =
  | 'waiting_assignment'
  | 'processing'
  | 'waiting_buyer'
  | 'waiting_confirmation'
  | 'resolved'
  | 'closed'
  | 'transferred'
  | string;

export type AfterSalesResolution =
  | 'refund'
  | 'return_refund'
  | 'replacement'
  | 'repair'
  | 'other'
  | 'deny'
  | string;

export interface AfterSalesActorRef {
  id?: string;
  display_name?: string;
}

export interface AfterSalesProductRef {
  id?: string;
  title: string;
  internal_sku?: string;
}

export interface AfterSalesItem {
  id: string;
  order_item_id?: string;
  product?: AfterSalesProductRef;
  quantity: number;
  issue_type: string;
  requested_resolution: AfterSalesResolution;
  status: string;
  processed_qty?: number;
  policy_version?: string;
  /** 待确认金额，接口文档未展开；缺失时页面不自行估算。 */
  proposed_amount?: Money;
}

export interface AfterSalesPolicyCheck {
  key?: string;
  label: string;
  result: 'passed' | 'failed' | 'unknown' | string;
  basis?: string;
  conclusion?: string;
}

export interface AfterSalesTicket {
  id: string;
  ticket_no: string;
  store?: StoreRef;
  order_id: string;
  order_no?: string;
  buyer?: AfterSalesActorRef;
  status: AfterSalesTicketStatus;
  priority?: string;
  assignee?: AfterSalesActorRef;
  items: AfterSalesItem[];
  buyer_visible_summary?: string;
  refund_status?: string;
  return_status?: string;
  /** 确认工作台展示所需的可选字段，后端未返回时不推断。 */
  confirmation_id?: string;
  policy_version?: string;
  proposed_resolution?: AfterSalesResolution;
  proposed_amount?: Money;
  approved_amount?: Money;
  refund_execution_amount?: Money;
  refundable_amount?: Money;
  return_available_qty?: number;
  resolution_status?: string;
  product_handling_status?: string;
  reconciliation_required?: boolean;
  unverified_items?: string[];
  allowed_actions?: AfterSalesAction[];
  progress_actions?: AfterSalesProgressAction[];
  policy?: { version: string; title?: string; terms?: string; application_days?: number; refund_limit?: string; currency?: string };
  sla_due_at?: string | null;
  resolution_due_at?: string | null;
  response_overdue?: boolean;
  resolution_overdue?: boolean;
  policy_checks?: AfterSalesPolicyCheck[];
  risk_flags?: string[];
  created_at?: string;
  updated_at: string;
  simulated?: boolean;
}

export type AfterSalesProgressAction = 'start' | 'request_info' | 'approve' | 'reject' | 'receive' | 'refund' | 'close';

export interface AfterSalesEvent {
  id?: string;
  event_type: string;
  visibility: 'buyer' | 'internal' | string;
  actor_type: 'buyer' | 'employee' | 'system' | 'agent' | string;
  actor_id?: string;
  /** 接口文档未展开；返回时用于展示操作人姓名。 */
  actor_name?: string;
  payload?: Record<string, unknown>;
  created_at?: string;
}

export interface RefundRecord {
  id: string;
  amount: Money;
  currency?: string;
  internal_decision?: string;
  status: 'pending' | 'executing' | 'succeeded' | 'failed' | 'unknown' | string;
  external_ref?: string;
  idempotency_key?: string;
  execution_id?: string;
  created_at?: string;
  updated_at?: string;
  simulated?: boolean;
  source?: string;
}

export interface ReturnRecord {
  id: string;
  quantity: number;
  status:
    | 'pending'
    | 'in_transit'
    | 'received'
    | 'inspecting'
    | 'completed'
    | 'cancelled'
    | string;
  received_at?: string;
  external_ref?: string;
  simulated?: boolean;
  source?: string;
  inspection_result?: string;
  sellable_qty?: number;
  unsellable_qty?: number;
  created_at?: string;
  updated_at?: string;
}

export interface AfterSalesTicketDetail extends AfterSalesTicket {
  events: AfterSalesEvent[];
  refunds: RefundRecord[];
  returns: ReturnRecord[];
  agent_suggestion?: { summary: string; citations?: Citation[]; warnings?: string[] };
}

export interface AfterSalesListFilters {
  status?: string;
  page?: number;
}

export interface ResolutionRequest {
  resolution: AfterSalesResolution;
  amount: Money;
  reason: string;
  confirm: boolean;
  policy_version: string;
}

export interface ResolutionResult {
  ticket_id: string;
  status: AfterSalesTicketStatus;
  confirmation_id?: string;
}

export interface ChannelCheckRequest {
  refund_id?: string;
  return_id?: string;
  reason?: string;
}

export interface ChannelCheckResult {
  channel_status: string;
  refund?: RefundRecord;
  return?: ReturnRecord;
}

export type AfterSalesPage<T> = Page<T>;

export type AfterSalesAction =
  | 'assign' | 'reply' | 'reply_drafts' | 'resolution' | 'exception_confirmation'
  | 'refund' | 'return' | 'channel_check' | 'close';

export interface OpsServiceMessage {
  id: string;
  content: string;
  visibility: 'buyer' | 'internal';
  source?: string;
  sender?: { type?: string; display_name?: string };
  created_at?: string;
}

export interface OpsServiceContext {
  id: string;
  ticket_type?: string;
  status: string;
  store?: StoreRef;
  assignee?: AfterSalesActorRef;
  assignment_candidates?: Array<{ id: string; display_name: string; eligible?: boolean }>;
  messages?: OpsServiceMessage[];
  handoff_brief?: { reason: string; source_message_id: string; suggestion: string } | null;
  after_sales_id?: string | null;
  order?: {
    id: string; order_no?: string; status?: string; created_at?: string; total?: Money; simulated?: boolean;
  };
  sla_due_at?: string;
  resolution_due_at?: string;
  response_overdue?: boolean;
  resolution_overdue?: boolean;
  first_response_at?: string;
  last_reply_at?: string;
  allowed_actions?: AfterSalesAction[];
}

export interface ServiceQueueTicket {
  id: string;
  ticket_no: string;
  status: string;
  store?: StoreRef;
  ticket_type?: string;
  priority?: string;
  assignee?: AfterSalesActorRef | null;
  sla_due_at?: string | null;
  response_overdue?: boolean;
  updated_at?: string;
}

export interface ServiceQueueFilters { status?: string; priority?: string; page?: number }

export interface OpsAssignRequest { assignee_employee_id: string; reason?: string }
export interface OpsReplyRequest { content: string; client_message_id: string; attachments?: string[] }
export interface OpsDraftRequest {
  mode: 'generate' | 'polish' | 'alternatives' | 'quick_reply';
  instruction?: string;
  draft?: string;
}
export interface OpsDraftResult { drafts: Array<string | { content: string }>; citations?: Citation[]; warnings?: string[] }
export interface OpsRefundRequest { amount: Money; reason: string; confirmation_id?: string }
export interface OpsRefundResult { refund_id: string; execution_id: string; status: string }
export interface OpsReturnRequest {
  quantity: number; reason: string; confirmation_id?: string; sellable_qty?: number; unsellable_qty?: number;
}
export interface OpsReturnResult { return_id: string; status: string; inventory_effect?: unknown }
