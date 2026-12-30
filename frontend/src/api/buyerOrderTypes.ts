import type { Money, StoreRef } from './homeTypes';

export interface BuyerOrderItem {
  id: string;
  product_id: string;
  title: string;
  quantity: number;
  unit_price: Money;
  discount: Money;
  line_total: Money;
  product_snapshot?: { title?: string; internal_sku?: string; image_url?: string | null };
}

export interface BuyerOrderSummary {
  id: string;
  order_no: string;
  checkout_id: string;
  store: StoreRef;
  status: string;
  total: Money;
  item_count: number;
  created_at: string;
  simulated?: boolean;
  cancel_allowed?: boolean;
  items?: BuyerOrderItem[];
}

export interface SaleIssueOption {
  issue_type: string;
  requested_resolutions: string[];
  max_quantity?: number;
  refundable_amount?: Money;
}

export interface SaleItemEligibility {
  order_item_id: string;
  eligible?: boolean;
  reason?: string;
  max_quantity?: number;
  refundable_amount?: Money;
  options?: SaleIssueOption[];
}

export interface SaleEligibility {
  eligible?: boolean;
  reason?: string;
  items?: SaleItemEligibility[];
}

export interface BuyerOrder extends BuyerOrderSummary {
  items: BuyerOrderItem[];
  shipping_address?: string | {
    recipient?: string; phone?: string; address_line1?: string; address_line2?: string;
    city?: string; state?: string; postal_code?: string; country?: string;
  };
  timeline?: Array<{ id?: string; title?: string; status?: string; description?: string; created_at?: string; source?: string }>;
  after_sales_entry?: SaleEligibility;
}

export interface BuyerOrderFilters {
  status?: string;
  store_id?: string;
  checkout_id?: string;
  page?: number;
}

export interface BuyerCaseItem {
  id: string;
  order_item_id?: string;
  product?: { id?: string; title: string; internal_sku?: string; image_url?: string };
  title?: string;
  quantity: number;
  issue_type: string;
  requested_resolution: string;
  status?: string;
}

export interface BuyerCaseEvent {
  id?: string;
  event_type: string;
  visibility?: 'buyer' | 'internal';
  summary?: string;
  payload?: { buyer_visible_summary?: string };
  created_at?: string;
  source?: string;
}

export interface BuyerCaseRefund {
  id: string;
  amount?: Money;
  status: string;
  external_ref?: string;
  updated_at?: string;
  simulated?: boolean;
  source?: string;
}

export interface BuyerCaseReturn {
  id: string;
  quantity?: number;
  status: string;
  tracking_no?: string;
  received_at?: string;
  updated_at?: string;
  simulated?: boolean;
  source?: string;
}

export interface BuyerCaseProductHandling {
  id?: string;
  status: string;
  quantity?: number;
  summary?: string;
  updated_at?: string;
  simulated?: boolean;
  source?: string;
}

export interface BuyerCase {
  id: string;
  ticket_no: string;
  application_no?: string;
  store: StoreRef;
  order_id: string;
  order_no?: string;
  items: BuyerCaseItem[];
  status: string;
  buyer_visible_summary?: string;
  buyer_visible_decision?: string;
  refund_status?: string;
  return_status?: string;
  product_handling_status?: string;
  allowed_actions?: string[];
  created_at?: string;
  updated_at: string;
  simulated?: boolean;
  reconciliation_required?: boolean;
  events?: BuyerCaseEvent[];
  refunds?: BuyerCaseRefund[];
  returns?: BuyerCaseReturn[];
  product_handling?: BuyerCaseProductHandling[];
}

export interface BuyerCaseCreate {
  order_id: string;
  order_item_id: string;
  quantity: number;
  issue_type: string;
  requested_resolution: string;
  description: string;
  attachments: string[];
}

export interface BuyerCaseSupplement {
  message: string;
  attachments: string[];
}
