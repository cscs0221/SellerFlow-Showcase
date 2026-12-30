import type { LogisticsEvent, ShipmentDetail, ShipmentTimeline } from './logisticsTypes';
import type { Shipment } from './opsProcurementTypes';

export function seedShipmentDetails(shipments: Shipment[]): ShipmentDetail[] {
  return shipments.map((shipment) => {
    switch (shipment.id) {
      case 'ship_0341':
        return { ...shipment, marketplace: 'US', planned_qty: 1200, shipped_qty: 900,
          in_transit_qty: 900, signed_qty: 0, fba_received_qty: 0, fulfillable_qty: 0,
          difference_qty: 0, delayed: true, previous_eta_arrival_at: '2026-12-05',
          eta_arrival_at: '2026-12-08', eta_date: '2026-12-12', fba_receipts: [] };
      case 'ship_0320':
        return { ...shipment, marketplace: 'US', shipped_qty: 300, in_transit_qty: 300,
          signed_qty: 0, fba_received_qty: 0, fulfillable_qty: 0, difference_qty: 0,
          delayed: false, fba_receipts: [] };
      case 'ship_0299':
        return { ...shipment, marketplace: 'US', shipped_qty: 1200, in_transit_qty: 0,
          signed_qty: 1200, fba_received_qty: 1180, fulfillable_qty: 0, difference_qty: -20,
          delayed: false, fba_receipts: [{
            id: 'fba_0299', receipt_no: 'FBA-DEMO-0299', received_at: '2026-11-29T18:30:00Z',
            source: 'demo', status: 'discrepancy', total_received_qty: 1180, difference_qty: -20,
            lines: [{ product_id: 'ops_cbl10', received_qty: 1180, difference_qty: -20,
              discrepancy_type: 'short', note: '签收 1,200 件，平台接收 1,180 件，剩余 20 件待核对。' }],
          }] };
      default:
        return { ...shipment };
    }
  });
}

function event(event_type: string, occurred_at: string, quantity?: number, note?: string): LogisticsEvent {
  return { id: event_type, event_type, occurred_at, quantity, source: 'demo', details: note ? { note } : undefined };
}

export const mockShipmentTimelines: Record<string, ShipmentTimeline> = {
  ship_0341: {
    events: [
      event('purchase_receipt_completed', '2026-11-16T02:05:00Z', 900),
      event('shipped', '2026-11-18T03:00:00Z', 900),
      event('departure', '2026-11-22T08:00:00Z'),
      event('arrival', '2026-12-01T08:00:00Z'),
      event('exception', '2026-12-02T01:30:00Z', undefined, '清关查验，预计到达顺延 3 天。'),
    ],
    timeline: [
      { stage: 'domestic', duration_hours: 48.92 },
      { stage: 'export', duration_hours: 101 },
      { stage: 'international', duration_hours: 216 },
    ],
    eta: {
      previous_arrival_at: '2026-12-05', arrival_at: '2026-12-08',
      previous_available_at: '2026-12-09', available_at: '2026-12-12',
      planned_available_at: '2026-12-09', source: 'configuration',
      updated_at: '2026-12-02T01:30:00Z', sample_count: 3, sample_insufficient: true, schedule_delta_hours: 72,
      sample_from: '2026-09-03', sample_to: '2026-12-02',
      uncertainty: '清关完成时间仍待确认。',
    },
    delay_reasons: ['清关查验，货代通知预计到达顺延 3 天（演示）'],
  },
  ship_0299: {
    events: [
      event('shipped', '2026-11-05T00:00:00Z', 1200),
      event('fba_signed', '2026-11-27T18:30:00Z', 1200),
      event('fba_received', '2026-11-29T18:30:00Z', 1180),
    ],
    timeline: [{ stage: 'receipt', duration_hours: 48 }],
  },
};
