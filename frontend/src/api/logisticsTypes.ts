import type { Shipment } from './opsProcurementTypes';

export interface ShipmentQuery {
  keyword?: string;
  status?: string;
  page?: number;
  page_size?: number;
}

export interface ReceiptRequest {
  received_at: string;
  source: 'manual';
  lines: Array<{
    purchase_order_line_id: string;
    quantity: number;
    batch_no: string;
    over_receipt_reason?: string;
  }>;
}

export interface ReceiptResult {
  receipt_id: string;
  status: string;
  inventory_updated: boolean;
  confirmation_id?: string;
  lines: Array<{
    purchase_order_line_id: string;
    received_qty: number;
    cumulative_received_qty: number;
    over_receipt_qty: number;
  }>;
}

export interface ShipmentCreateRequest {
  channel: string;
  route: string;
  eta_date: string;
  lines: Array<{
    product_id: string;
    quantity: number;
    batch_no: string;
  }>;
}

export interface ShipmentQuantitiesRequest {
  expected_updated_at: string;
  eta_date?: string;
  dispatched_on?: string;
  available_on?: string;
  lines: Array<{ line_id: string; planned_qty: number; shipped_qty: number; received_qty: number }>;
}

export interface FbaReceipt {
  id: string;
  receipt_no?: string;
  received_at?: string;
  source?: string;
  status?: string;
  total_received_qty?: number;
  difference_qty?: number;
  lines?: Array<{
    id?: string;
    product_id: string;
    received_qty: number;
    difference_qty: number;
    discrepancy_type?: string;
    note?: string;
  }>;
}

export interface ShipmentDetail extends Shipment {
  fba_receipts?: FbaReceipt[];
  can_simulate_next?: boolean;
}

export interface LogisticsEvent {
  id: string;
  event_type: string;
  occurred_at?: string;
  source?: string;
  quantity?: number | null;
  details?: Record<string, unknown>;
}

export interface LogisticsTiming {
  stage: string;
  duration_hours?: number | null;
}

export interface LogisticsEta {
  arrival_at?: string;
  previous_arrival_at?: string;
  available_at?: string;
  previous_available_at?: string;
  planned_available_at?: string;
  actual_available_at?: string;
  source?: string;
  updated_at?: string;
  sample_count?: number;
  sample_from?: string;
  sample_to?: string;
  uncertainty?: string;
  sample_insufficient?: boolean;
  schedule_delta_hours?: number;
}

export interface ShipmentTimeline {
  events?: LogisticsEvent[];
  timeline?: LogisticsTiming[];
  eta?: LogisticsEta;
  delay_reasons?: string[];
}
