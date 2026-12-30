import { employeeRequest } from './employeeRequest';
import type { Money } from './homeTypes';
import type { Page } from './opsProcurementTypes';
import type { EmployeeProfile, EmployeeRole } from './types';

export type AnalyticsRange = 'today' | '7d' | '30d';

export interface OperatorWorkload {
  id: string;
  display_name: string;
  username: string;
  status: 'active' | 'disabled';
  pending_procurement: number;
  pending_service: number;
  pending_after_sales: number;
}

export interface ShopAnalytics {
  store_id: string;
  start_date: string;
  end_date: string;
  metrics: {
    new_orders: number;
    simulated_orders: number;
    paid_order_amount: Money;
    simulated_paid_orders: number;
    active_products: number;
    active_skus?: number;
    open_replenishment_alerts: number;
    pending_service_tickets: number;
    pending_after_sales_tickets: number;
  };
  series: { date: string; units_sold: number | null; sources: string[] }[];
  team: Page<OperatorWorkload>;
  data_as_of: string;
}

export interface EmployeeRow extends EmployeeProfile {
  pending_count: number;
}

export interface NewEmployee {
  username: string;
  email: string;
  display_name: string;
  initial_password: string;
  role: EmployeeRole;
}

export interface HandoverItem {
  type: 'purchase_plan' | 'purchase_order' | 'service_ticket' | 'conversation';
  id: string;
  title: string;
  assignee: { id: string; display_name: string };
}

export interface HandoverWork {
  items: HandoverItem[];
  recipients: HandoverItem['assignee'][];
}

export interface HandoverTransfer {
  type: HandoverItem['type'];
  id: string;
  to_employee_id: string;
}

export interface AuditEntry {
  id: string;
  store_id: string;
  action: string;
  actor_type: string;
  actor_id: string | null;
  actor_name: string | null;
  target_type: string;
  target_id: string | null;
  created_at: string;
  reason: string | null;
  request_id: string | null;
  before_data: { authorization_status?: 'active' | 'revoked' } | null;
  after_data: {
    authorization_status?: 'active' | 'revoked';
    transfers?: (HandoverTransfer & { from_employee_id: string })[];
  } | null;
}

export type Severity = 'info' | 'warning' | 'high' | 'critical';

export type SecuritySource = 'security_event' | 'operation_confirmation';
export type SecurityReadStatus = 'read' | 'unread';
export type SecurityMessageAction = 'read' | 'unread' | 'delete';
export interface SecurityMessageRef {
  id: string;
  source: SecuritySource;
}

export interface SecurityEntry extends SecurityMessageRef {
  store_id: string;
  store_name: string;
  event_type: string;
  severity: Severity;
  actor_type: string | null;
  actor_id: string | null;
  actor_name: string | null;
  target_type: string | null;
  target_id: string | null;
  occurred_at: string;
  status: 'open' | 'acknowledged' | 'resolved';
  is_read: boolean;
  result: string | null;
}

interface SecurityFilter {
  read_status?: SecurityReadStatus;
  page: number;
  page_size: number;
  event_type?: string;
  severity?: Severity;
  actor?: string;
  from?: string;
  to?: string;
}

interface GrantResult {
  employee_id: string;
  status: 'active' | 'revoked';
}

const employees = '/ops/employees';
const events = '/ops/security/events';
const grantPath = (id: string) => `${employees}/${encodeURIComponent(id)}/store-authorizations`;

export const governanceApi = {
  analytics: (token: string, range: AnalyticsRange, page: number) =>
    employeeRequest<ShopAnalytics>('/ops/analytics', token, { query: { range, page } }),
  employees: (token: string, page: number, keyword: string) =>
    employeeRequest<Page<EmployeeRow>>(employees, token, { query: { page, keyword } }),
  create: (token: string, storeId: string, employee: NewEmployee, key: string) =>
    employeeRequest<EmployeeRow>(employees, token, {
      method: 'POST', body: { ...employee, store_id: storeId }, idempotencyKey: key,
    }),
  grant: (token: string, storeId: string, id: string, key: string) =>
    employeeRequest<GrantResult>(grantPath(id), token, {
      method: 'POST', body: { store_id: storeId }, idempotencyKey: key,
    }),
  revoke: (token: string, storeId: string, id: string, key: string) =>
    employeeRequest<GrantResult>(`${grantPath(id)}/${encodeURIComponent(storeId)}`, token, {
      method: 'DELETE', idempotencyKey: key,
    }),
  work: (token: string, id: string) =>
    employeeRequest<HandoverWork>(`${employees}/${encodeURIComponent(id)}/handover-items`, token),
  handover: (token: string, id: string, items: HandoverTransfer[], reason: string, key: string) =>
    employeeRequest<GrantResult>(`${employees}/${encodeURIComponent(id)}/handover`, token, {
      method: 'POST', body: { items, reason }, idempotencyKey: key,
    }),
  audit: (token: string, page: number) =>
    employeeRequest<Page<AuditEntry>>('/ops/audit-logs', token, { query: { page } }),
  security: (token: string, filters: SecurityFilter) =>
    employeeRequest<Page<SecurityEntry>>(events, token, { query: { ...filters } }),
  event: (token: string, entry: SecurityMessageRef) =>
    employeeRequest<SecurityEntry>(`${events}/${encodeURIComponent(entry.id)}`, token, { query: { source: entry.source } }),
  updateSecurityMessages: (token: string, action: SecurityMessageAction, entries: SecurityMessageRef[]) =>
    employeeRequest<null>('/ops/security/inbox', token, {
      method: 'PATCH', body: { action, events: entries.map(({ id, source }) => ({ id, source })) },
    }),
};
