import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mockBuyerOrders, verifyMockBuyerOrder } from '../api/mockBuyerOrders';
import type { BuyerCaseCreate, BuyerOrder } from '../api/buyerOrderTypes';
import { applicationLimit, canApplyItem, canSupplement, visibleCaseEvents } from '../pages/buyer/buyerOrderUtils';

vi.mock('../api/mock', () => ({
  requireMockBuyerId: (token: string) => token === 'buyer' ? 'buyer_lin_xiao' : 'mock_other_buyer',
}));

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

async function settle<T>(promise: Promise<T>) {
  const result = promise.then((data) => ({ data }), (error: unknown) => ({ error }));
  await vi.runAllTimersAsync();
  const observed = await result;
  if ('error' in observed) throw observed.error;
  return observed.data;
}

const baseRequest: BuyerCaseCreate = {
  order_id: 'so_us_11842', order_item_id: 'soi_us_panel', quantity: 1,
  issue_type: 'damaged', requested_resolution: 'refund', description: '包装内发现损坏。', attachments: [],
};

describe('买家售后资格', () => {
  it('只允许订单中服务端明确开放的商品，并同时遵守商品和问题数量上限', () => {
    const order = { items: [{ id: 'i' }] } as BuyerOrder;
    expect(canApplyItem(order, 'i')).toBe(false);
    order.after_sales_entry = { eligible: true, items: [{
      order_item_id: 'i', max_quantity: 2,
      options: [{ issue_type: 'damaged', requested_resolutions: ['refund'], max_quantity: 4 }],
    }] };
    expect(canApplyItem(order, 'i')).toBe(true);
    expect(canApplyItem(order, 'foreign')).toBe(false);
    expect(applicationLimit(order.after_sales_entry.items?.[0], 'damaged')).toBe(2);
    expect(applicationLimit(order.after_sales_entry.items?.[0], 'missing')).toBeUndefined();
    order.after_sales_entry.eligible = false;
    expect(canApplyItem(order, 'i')).toBe(false);
  });

  it('补充动作和公开进度记录独立于渠道结果', () => {
    expect(canSupplement({ status: 'waiting_buyer', allowed_actions: [] })).toBe(false);
    expect(canSupplement({ status: 'waiting_buyer' })).toBe(true);
    expect(canSupplement({ status: 'closed', allowed_actions: ['supplement'] })).toBe(false);
    expect(visibleCaseEvents([
      { event_type: 'private', summary: '内部备注', visibility: 'internal' },
      { event_type: 'other', summary: '无可见性字段' },
      { event_type: 'submitted', summary: '已提交', visibility: 'buyer' },
    ]).map((event) => event.summary)).toEqual(['已提交']);
  });
});

describe('买家订单与售后演示接口', () => {
  it('同一结算单可查看不同店铺订单，其他账号和错误订单上下文会被拒绝', async () => {
    const page = await settle(mockBuyerOrders.list('buyer', { checkout_id: 'CHK-2026-0031' }));
    expect(page.items.map((order) => order.store.id)).toEqual(['store_us', 'store_suntrail']);
    await expect(settle(mockBuyerOrders.detail('buyer', 'so_other_account')))
      .rejects.toMatchObject({ code: 'BUYER_DATA_FORBIDDEN' });
    await expect(settle(mockBuyerOrders.caseDetail('other', 'buyer_case_0187')))
      .rejects.toMatchObject({ code: 'BUYER_DATA_FORBIDDEN' });
    expect(() => verifyMockBuyerOrder('buyer_lin_xiao', 'so_us_11842', 'store_suntrail')).toThrow();
    expect(() => verifyMockBuyerOrder('buyer_lin_xiao', 'so_us_11842', 'store_us', 'prod_sp200f')).not.toThrow();
  });

  it('重复工单、跨单商品及超量被拒绝，重放申请和补充时保留同一结果', async () => {
    await expect(settle(mockBuyerOrders.createCase('buyer', baseRequest, 'duplicate')))
      .rejects.toMatchObject({ code: 'DUPLICATE_ACTIVE_TICKET', details: { ticket_id: 'buyer_case_0187' } });
    await expect(settle(mockBuyerOrders.createCase('buyer', {
      ...baseRequest, order_item_id: 'soi_de_rigid',
    }, 'foreign-item'))).rejects.toMatchObject({ code: 'BUYER_DATA_FORBIDDEN' });
    const next = { ...baseRequest, order_item_id: 'soi_us_mppt' };
    await expect(settle(mockBuyerOrders.createCase('buyer', { ...next, quantity: 2 }, 'excess')))
      .rejects.toMatchObject({ code: 'STATE_CONFLICT' });
    const created = await settle(mockBuyerOrders.createCase('buyer', next, 'application-1'));
    expect(created).toMatchObject({ status: 'waiting_buyer', refund_status: 'none', return_status: 'none' });
    expect(await settle(mockBuyerOrders.createCase('buyer', next, 'application-1'))).toEqual(created);
    const note = { message: '损坏集中在控制器左侧接口。', attachments: [] };
    const updated = await settle(mockBuyerOrders.supplement('buyer', created.id, note, 'supplement-1'));
    expect(await settle(mockBuyerOrders.supplement('buyer', created.id, note, 'supplement-1'))).toEqual(updated);
    expect(updated).toMatchObject({ status: 'processing', refund_status: 'none', return_status: 'none' });
    expect(updated.events?.filter((entry) => entry.event_type === 'supplemented')).toHaveLength(1);
    await expect(settle(mockBuyerOrders.supplement('buyer', created.id, note, 'second-supplement')))
      .rejects.toMatchObject({ code: 'STATE_CONFLICT' });
  });
});
