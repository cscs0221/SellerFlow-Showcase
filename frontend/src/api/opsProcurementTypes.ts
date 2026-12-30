/**
 * 库存、补货、采购页面 DTO。
 *
 * 顶层路径和核心字段来自《API设计.md》F/G/H 接口及《数据库设计.md》。
 * 文档未展开以下嵌套结构，当前为最小展示 DTO，需后端 OpenAPI 最终确认：
 * - InventoryBalance / FbaInventorySnapshot / DailySales / Shipment 的列表项
 * - PurchasePlanVersion.lines、PurchasePlanVersion.parameter_snapshot
 * - SupplierQuote 的前端展示字段
 * - PurchaseOrder 的 supplier_confirmation / execution_id 展示字段
 */

import type { Money, ProductSummary, StoreRef } from './homeTypes';

export interface Page<T> {
  items: T[];
  page: number;
  page_size: number;
  total: number;
}

export interface ProductRef {
  id: string;
  title: string;
  internal_sku: string;
  status?: string;
  store_id?: string;
  store_name?: string;
}

export interface InventoryBalance {
  id?: string;
  product_id: string;
  product?: ProductRef;
  on_hand_qty: number;
  reserved_qty: number;
  available_qty: number;
  data_as_of: string;
  source: string;
  version?: number;
  expected_available_date?: string | null;
}

export interface FbaInventorySnapshot {
  id?: string;
  product_id: string;
  product?: ProductRef;
  marketplace: string;
  fulfillable_qty: number;
  inbound_qty: number;
  reserved_qty: number;
  data_as_of: string;
  source: string;
}

export interface DailySalesFilters {
  product_id?: string;
  from?: string;
  to?: string;
  page?: number;
  page_size?: number;
}

export interface DailySales {
  id?: string;
  product_id: string;
  product?: ProductRef;
  marketplace: string;
  stat_date: string;
  units_sold: number;
  source: string;
  data_as_of: string;
}

export interface ShipmentLine {
  id?: string;
  product_id: string;
  product?: ProductRef;
  quantity: number;
  batch_no?: string;
  purchase_receipt_line_id?: string | null;
  shipped_qty?: number | null;
  received_qty?: number | null;
}

export interface Shipment {
  id: string;
  shipment_no: string;
  store?: StoreRef;
  status: string;
  channel?: string;
  route?: string;
  eta_date?: string;
  dispatched_on?: string | null;
  available_on?: string | null;
  source: string;
  external_ref?: string;
  purchase_order_id?: string;
  purchase_no?: string;
  marketplace?: string;
  planned_qty?: number;
  can_edit_quantities?: boolean;
  shipped_qty?: number;
  in_transit_qty?: number;
  signed_qty?: number;
  fba_received_qty?: number;
  fulfillable_qty?: number;
  difference_qty?: number;
  delayed?: boolean;
  eta_arrival_at?: string;
  previous_eta_arrival_at?: string;
  data_as_of?: string;
  simulated?: boolean;
  lines?: ShipmentLine[];
}

export interface ReplenishmentRule {
  product_id: string;
  product?: ProductRef;
  lead_time_mode?: 'auto' | 'manual';
  effective_lead_time_days?: number | null;
  lead_time_days: number;
  planning_days: number;
  safety_days?: number;
  safety_stock_qty?: number;
  warning_window_days: number;
  scan_interval_hours: number;
  version: number;
  status: string;
}

export interface ReplenishmentAlert {
  id: string;
  product: ProductRef;
  risk_type: string;
  risk_level: string;
  status: string;
  latest_calculation_id?: string;
  suggested_qty?: number;
  latest_order_date?: string;
  data_as_of: string;
  first_seen_at?: string;
  last_evaluated_at?: string;
  previous_alert_id?: string;
  defer_until?: string;
  simulated?: boolean;
}

export interface ReplenishmentCalculation {
  id: string;
  product_id: string;
  product?: ProductRef;
  calculation_batch: string;
  calculation_at?: string;
  data_as_of: string;
  formula_version: string;
  risk_level: string;
  risk_date?: string;
  latest_order_date?: string;
  suggested_qty?: number;
  inputs_snapshot: Record<string, unknown>;
  result_snapshot: Record<string, unknown>;
}

export interface ScanStartResult {
  batch_id: string;
  status: string;
}

export interface ScanProgress {
  batch_id: string;
  status:
    | 'queued'
    | 'running'
    | 'succeeded'
    | 'partial_failed'
    | 'failed'
    | string;
  processed?: number;
  incomplete?: number;
  failed?: number;
  data_as_of?: string;
}

export interface UpdateRuleRequest {
  lead_time_mode?: 'auto' | 'manual';
  lead_time_days: number;
  planning_days: number;
  safety_days?: number;
  safety_stock_qty?: number;
  warning_window_days: number;
  scan_interval_hours: number;
  expected_version: number;
  reason: string;
}

export interface AlertActionRequest {
  action: 'acknowledge' | 'defer';
  reason?: string;
  defer_until?: string;
}

export interface SupplierRef {
  id: string;
  name: string;
}

export interface PurchasePlanLine {
  id?: string;
  product_id: string;
  product?: ProductRef;
  supplier_id: string;
  supplier?: SupplierRef;
  supplier_quote_id: string;
  quote_no?: string;
  quantity: number;
  unit_price: Money;
  amount: Money;
  currency?: string;
  moq: number;
  carton_qty: number;
  lead_time_days?: number;
  quote_valid_to?: string;
  quote_status?: string;
  quote_version?: number;
  quote_source?: string;
  expected_available_date?: string;
}

export interface PurchasePlanVersion {
  id: string;
  plan_id: string;
  version_no: number;
  status: string;
  total: Money;
  currency?: string;
  lines: PurchasePlanLine[];
  parameter_snapshot: Record<string, unknown>;
  calculation_id?: string;
  created_at: string;
  created_by?: string;
  reason?: string;
}

export interface PurchasePlan {
  id: string;
  store?: StoreRef;
  title: string;
  status: string;
  current_version_no?: number;
  current_version?: PurchasePlanVersion | null;
  source_alert_id?: string | null;
  created_by?: string;
  updated_at?: string;
  allowed_actions?: string[];
}

export interface PurchasePlanDetail extends PurchasePlan {
  versions: PurchasePlanVersion[];
  submit_blocker?: string | null;
  confirmation_blocker?: string | null;
}

export interface CreatePlanVersionRequest {
  lines: Array<{
    product_id: string;
    supplier_id: string;
    supplier_quote_id: string;
    quantity: number;
  }>;
  parameter_snapshot?: Record<string, unknown>;
  reason?: string;
}

export interface UpdatePlanVersionRequest {
  lines?: Array<{
    product_id: string;
    supplier_id: string;
    supplier_quote_id: string;
    quantity: number;
  }>;
  parameter_snapshot?: Record<string, unknown>;
  expected_version_no: number;
  reason?: string;
}

export interface SubmitPlanVersionRequest {
  expected_version_no: number;
}

export interface ConfirmPlanVersionRequest {
  expected_version_no: number;
  reason?: string;
  idempotency_key: string;
}

export interface ConfirmPlanResult {
  confirmation_id: string;
  purchase_order_id: string;
  purchase_no?: string;
  execution_id: string;
  status: string;
}

export interface PurchaseOrderLine {
  id: string;
  product_id: string;
  product?: ProductRef;
  supplier_quote_id?: string;
  quantity: number;
  received_qty: number;
  unit_price: Money;
  amount: Money;
  currency?: string;
}

export interface PurchaseReceiptLine {
  id?: string;
  purchase_order_line_id: string;
  product_id?: string;
  quantity: number;
  batch_no?: string;
  available_to_ship_qty?: number;
  over_receipt_qty?: number;
  discrepancy_type?: string;
  note?: string;
  confirmation_id?: string;
}

export interface PurchaseReceipt {
  id: string;
  receipt_no?: string;
  status?: string;
  received_at?: string;
  source?: string;
  lines?: PurchaseReceiptLine[];
  confirmation_id?: string;
  created_by_employee_id?: string;
}

export interface SupplierConfirmation {
  status: 'pending' | 'confirmed' | 'failed' | string;
  confirmed_at?: string;
  note?: string;
}

export interface PurchaseOrder {
  id: string;
  purchase_no: string;
  store?: StoreRef;
  supplier: SupplierRef;
  status: string;
  total: Money;
  confirmation_id?: string;
  external_ref?: string;
  created_at?: string;
  plan_version_id?: string;
  execution_id?: string;
  supplier_confirmation?: SupplierConfirmation;
  outstanding_qty?: number;
  simulated?: boolean;
}

export interface PurchaseOrderDetail extends PurchaseOrder {
  allowed_actions?: string[];
  lines: PurchaseOrderLine[];
  receipts: PurchaseReceipt[];
}

export interface Execution {
  id: string;
  action_type: string;
  target_type: string;
  target_id: string;
  status: 'pending' | 'running' | 'succeeded' | 'failed' | 'unknown' | 'cancelled' | string;
  request_id: string;
  external_ref?: string;
  next_check_at?: string;
  updated_at: string;
  simulated?: boolean;
  source?: string;
  error_code?: string;
  error_message?: string;
}

export interface SupplierQuoteView {
  id: string;
  supplier: SupplierRef;
  quote_no?: string;
  currency: string;
  unit_price: string;
  moq: number;
  carton_qty: number;
  lead_time_days: number;
  valid_from?: string;
  valid_to: string;
  status: string;
  source?: string;
}

export type OpsProductSummary = Omit<ProductSummary, 'stock_status'> & {
  status?: 'draft' | 'active' | 'inactive' | 'archived';
  available_qty: number | null;
};
