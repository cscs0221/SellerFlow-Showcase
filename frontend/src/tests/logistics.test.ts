import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  mockCreatePurchaseReceipt, mockCreateShipment, mockGetFbaSnapshots, mockGetInventoryBalances,
  mockGetPurchaseOrderDetail, mockGetShipmentDetail, mockListPurchaseReceipts, mockUpdateShipmentQuantities,
} from '../api/mockProcurement';

vi.mock('../api/mock', () => ({
  getMockOpsContext: (token: string) => ({
    employeeId: 'tester',
    role: token === 'admin' ? 'store_admin' : 'operations',
    store: { id: token === 'different-store' ? 'store_de' : 'store_us' },
  }),
}));

const orderId = 'po_0049';
const productId = 'ops_bat100';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

async function resolveMock<T>(result: Promise<T>) {
  const observed = result.then((data) => ({ data }), (error: unknown) => ({ error }));
  await vi.runAllTimersAsync();
  const outcome = await observed;
  if ('error' in outcome) throw outcome.error;
  return outcome.data;
}

async function domesticQty() {
  const balances = await resolveMock(mockGetInventoryBalances('ops'));
  return balances.items.find((balance) => balance.product_id === productId)?.available_qty;
}

describe('收货与发运使用同一份演示库存', () => {
  it('分批收货仅入账一次，发运超量时两个对象均不变化，成功后分开显示在途与 FBA', async () => {
    const before = (await domesticQty()) ?? 0;
    const fbaBefore = await resolveMock(mockGetFbaSnapshots('ops'));
    const receipt = {
      source: 'manual' as const, received_at: '2026-12-03T04:00:00Z',
      idempotency_key: 'receipt-batch-1',
      lines: [{ purchase_order_line_id: 'pol_0049_1', quantity: 40, batch_no: 'B-01' }],
    };
    const posted = await resolveMock(mockCreatePurchaseReceipt('ops', orderId, receipt));
    expect(await resolveMock(mockCreatePurchaseReceipt('ops', orderId, receipt))).toEqual(posted);
    await expect(resolveMock(mockCreatePurchaseReceipt('ops', orderId, {
      ...receipt, idempotency_key: 'new-key',
    }))).rejects.toMatchObject({ code: 'DUPLICATE_ACTION' });
    expect(await domesticQty()).toBe(before + 40);
    expect(await resolveMock(mockGetPurchaseOrderDetail('ops', orderId)))
      .toMatchObject({ status: 'partially_received', lines: [{ quantity: 300, received_qty: 40 }] });
    const records = await resolveMock(mockListPurchaseReceipts('ops', orderId, 1));
    const receiptLineId = records.items[0].lines?.[0].id ?? null;
    expect(receiptLineId).toBeTruthy();

    const draft = { channel: '空运', route: '宁波 → 洛杉矶', eta_date: '2026-12-16',
      lines: [{ product_id: productId, quantity: 25, batch_no: 'B-01' }] };
    const planned = await resolveMock(mockCreateShipment('ops', draft, 'ship-1'));
    expect(await resolveMock(mockCreateShipment('ops', draft, 'ship-1'))).toEqual(planned);
    expect(planned).toMatchObject({ status: 'created', planned_qty: 25, shipped_qty: 0, fba_received_qty: 0 });
    expect(planned.purchase_order_id).toBeUndefined();
    expect(await domesticQty()).toBe(before + 40);
    const quantities = { expected_updated_at: planned.data_as_of!, lines: [{
      line_id: planned.lines![0].id!, planned_qty: before + 41, shipped_qty: before + 41, received_qty: 0,
    }] };
    await expect(resolveMock(mockUpdateShipmentQuantities('ops', planned.id, quantities, 'ship-excess')))
      .rejects.toMatchObject({ code: 'INSUFFICIENT_STOCK', details: { available_qty: before + 40 } });
    quantities.lines[0] = { ...quantities.lines[0], planned_qty: 25, shipped_qty: 25, received_qty: 0 };
    const shipped = await resolveMock(mockUpdateShipmentQuantities('ops', planned.id, quantities, 'ship-sent'));
    expect(await domesticQty()).toBe(before + 15);
    expect(shipped).toMatchObject({ in_transit_qty: 25, fba_received_qty: 0 });
    expect(await resolveMock(mockGetFbaSnapshots('ops'))).toEqual(fbaBefore);
    quantities.expected_updated_at = shipped.data_as_of!;
    quantities.lines[0].received_qty = 12;
    const received = await resolveMock(mockUpdateShipmentQuantities('ops', planned.id, quantities, 'ship-received'));
    expect(await resolveMock(mockUpdateShipmentQuantities('ops', planned.id, quantities, 'ship-received'))).toEqual(received);
    expect(received).toMatchObject({ in_transit_qty: 13, fba_received_qty: 12 });
    const stock = (await resolveMock(mockGetFbaSnapshots('ops'))).items.find((row) => row.product_id === productId);
    expect(stock?.fulfillable_qty).toBe((fbaBefore.items.find((row) => row.product_id === productId)?.fulfillable_qty ?? 0) + 12);
    await expect(resolveMock(mockGetShipmentDetail('different-store', planned.id)))
      .rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(resolveMock(mockCreateShipment('admin', draft, 'ship-admin')))
      .rejects.toMatchObject({ code: 'FORBIDDEN' });

    const extra = { ...receipt, idempotency_key: 'receipt-over-1',
      lines: [{ ...receipt.lines[0], quantity: 300, batch_no: 'B-02' }] };
    await expect(resolveMock(mockCreatePurchaseReceipt('ops', orderId, extra)))
      .rejects.toMatchObject({ code: 'OVER_RECEIPT_REQUIRES_CONFIRMATION' });
    expect(await domesticQty()).toBe(before + 15);
    const confirmed = await resolveMock(mockCreatePurchaseReceipt('ops', orderId, {
      ...extra, lines: [{ ...extra.lines[0], over_receipt_reason: '核对实际到货件数' }],
    }));
    expect(confirmed.confirmation_id).toBeTruthy();
    expect(confirmed.lines[0].over_receipt_qty).toBe(40);
    expect(await domesticQty()).toBe(before + 315);
  });
});
