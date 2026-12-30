import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  mockAfterSalesServiceContext, mockAssignAfterSales, mockCheckAfterSalesChannel, mockCloseAfterSales,
  mockConfirmAfterSalesResolution, mockDraftAfterSalesReply, mockGetAfterSalesDetail,
  mockRegisterAfterSalesReturn, mockSendAfterSalesReply, mockStartAfterSalesRefund,
} from '../api/mockAfterSales';
import { withinRefundBalance } from '../api/afterSalesMoney';
import { caseNeedsRecheck, partitionCaseEvents, refundExecutionAmount } from '../pages/ops/afterSalesWorkbenchUtils';

vi.mock('../api/mock', () => ({
  getMockOpsContext: (token: string) => ({
    role: token === 'admin' ? 'store_admin' : 'operations', displayName: '测试运营',
    store: { id: token === 'other' ? 'store_de' : 'store_us' },
  }),
  mockAssigneesForStore: () => [{ id: 'ops', display_name: '测试运营', eligible: true }],
}));

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

async function resolveMock<T>(request: Promise<T>) {
  const handled = request.then((data) => ({ data }), (error: unknown) => ({ error }));
  await vi.runAllTimersAsync();
  const result = await handled;
  if ('error' in result) throw result.error;
  return result.data;
}

describe('运营售后处理', () => {
  it('标准确认、退款执行、核对及退货分别提交，原请求重放不会重复执行', async () => {
    const id = 'afs_0210';
    const amount = { amount: '80.00', currency: 'USD' };
    expect(refundExecutionAmount(await resolveMock(mockGetAfterSalesDetail('ops', id)))).toBeUndefined();
    const confirmed = await resolveMock(mockConfirmAfterSalesResolution('ops', id, {
      amount, confirm: false, resolution: 'return_refund', policy_version: 'after-sales-v3', reason: '资料核验通过',
    }, 'resolution'));
    const ready = await resolveMock(mockGetAfterSalesDetail('ops', id));
    expect(ready).toMatchObject({ refund_status: 'none', return_status: 'none' });
    expect(refundExecutionAmount(ready)).toEqual(amount);
    const body = { amount, confirmation_id: confirmed.confirmation_id, reason: '已核对确认与余额' };
    const submitted = await resolveMock(mockStartAfterSalesRefund('ops', id, body, 'refund-1'));
    expect(submitted.status).toBe('executing');
    expect(await resolveMock(mockStartAfterSalesRefund('ops', id, body, 'refund-1'))).toEqual(submitted);
    vi.advanceTimersByTime(2100);
    const unknown = await resolveMock(mockGetAfterSalesDetail('ops', id));
    expect(caseNeedsRecheck(unknown)).toBe(true);
    expect(refundExecutionAmount(unknown)).toBeUndefined();
    expect(unknown.returns).toHaveLength(0);
    await expect(resolveMock(mockStartAfterSalesRefund('ops', id, body, 'new-refund')))
      .rejects.toMatchObject({ code: 'STATE_CONFLICT' });
    await resolveMock(mockCheckAfterSalesChannel('ops', id, { refund_id: submitted.refund_id }, 'recheck'));
    const returned = await resolveMock(mockRegisterAfterSalesReturn('ops', id, {
      quantity: 1, reason: '退回商品已签收', confirmation_id: confirmed.confirmation_id,
    }, 'return'));
    expect(returned).toMatchObject({ status: 'received', inventory_effect: { sellable_qty: 0 } });
    const closed = await resolveMock(mockCloseAfterSales('ops', id, { reason: '退款回执已核对，退货已登记' }, 'close'));
    expect(closed).toMatchObject({ status: 'closed', refund_status: 'succeeded', return_status: 'received' });
    const history = await resolveMock(mockGetAfterSalesDetail('ops', id));
    expect(history.refunds).toHaveLength(1);
    expect(history.returns).toHaveLength(1);
  });

  it('店管和非授权店铺不可写入，草稿不会自动发送，指派与内部记录保留可见性', async () => {
    const id = 'afs_0187';
    await expect(resolveMock(mockGetAfterSalesDetail('admin', id))).rejects.toMatchObject({ status: 403 });
    await expect(resolveMock(mockGetAfterSalesDetail('other', id))).rejects.toMatchObject({ status: 404 });
    await expect(resolveMock(mockAssignAfterSales('ops', id, { assignee_employee_id: 'forbidden' }, 'bad')))
      .rejects.toMatchObject({ code: 'STATE_CONFLICT' });
    await resolveMock(mockAssignAfterSales('ops', id, { assignee_employee_id: 'ops', reason: '转交跟进' }, 'assign'));
    const drafted = await resolveMock(mockDraftAfterSalesReply('ops', id, { mode: 'generate' }));
    expect(drafted.citations?.[0].version).toBe('after-sales-v3');
    expect((await resolveMock(mockAfterSalesServiceContext('ops', id))).messages).toHaveLength(0);
    const message = { content: '请关注工单最新记录。', client_message_id: 'reply-1' };
    expect(await resolveMock(mockSendAfterSalesReply('ops', id, message, 'reply-1'))).toMatchObject({ visibility: 'buyer' });
    await resolveMock(mockSendAfterSalesReply('ops', id, message, 'reply-1'));
    expect((await resolveMock(mockAfterSalesServiceContext('ops', id))).messages).toHaveLength(1);
    const notes = partitionCaseEvents((await resolveMock(mockGetAfterSalesDetail('ops', id))).events);
    expect(notes.buyer.some((entry) => entry.event_type === 'assigned')).toBe(false);
    expect(notes.internal.some((entry) => entry.event_type === 'assigned')).toBe(true);
    const closed = await resolveMock(mockCloseAfterSales('ops', id, { reason: '保留未核对回执' }, 'close-unknown'));
    expect(closed).toMatchObject({ status: 'closed', refund_status: 'unknown', reconciliation_required: true });
  });

  it('以十进制定点校验金额和币种', () => {
    expect(withinRefundBalance({ amount: '60.0001', currency: 'USD' }, { amount: '60.0000', currency: 'USD' })).toBe(false);
    expect(withinRefundBalance({ amount: '60', currency: 'EUR' }, { amount: '60.0000', currency: 'USD' })).toBe(false);
  });
});
