import { describe, expect, it } from 'vitest';
import type { DailySales } from '../api/opsProcurementTypes';
import { shopSalesDays, summarizeShopSales, workbenchSalesWindow } from '../pages/ops/workbenchSales';

function sale(fields: Partial<DailySales> = {}): DailySales {
  return {
    product_id: 'product-a',
    product: { id: 'product-a', internal_sku: 'SKU-A', title: '商品 A', store_id: 'store-us' },
    marketplace: 'US',
    stat_date: '2026-12-02',
    units_sold: 12,
    source: 'demo',
    data_as_of: '2026-12-03T07:00:00Z',
    ...fields,
  };
}

describe('工作台商品销量', () => {
  it('按当前店铺的日期划定最近七天', () => {
    expect(workbenchSalesWindow(new Date('2026-12-03T05:00:00Z'), 'America/Los_Angeles')).toEqual({
      from: '2026-11-26',
      to: '2026-12-02',
    });
  });

  it('按日期隔离销量，保留同商品同站点的新记录并忽略其他店铺', () => {
    const days = shopSalesDays([
      sale({ units_sold: 13, data_as_of: '2026-12-03T08:00:00Z' }),
      sale(),
      sale({ marketplace: 'CA', units_sold: 4 }),
      sale({ stat_date: '2026-12-01', units_sold: 40 }),
      sale({ stat_date: '2026-11-01', units_sold: 70 }),
      sale({ marketplace: 'UK', units_sold: 99, product: {
        id: 'product-a', internal_sku: 'SKU-B', title: '其他店铺商品', store_id: 'store-uk',
      } }),
      sale({ marketplace: 'DE', units_sold: -1 }),
    ], 'store-us', '2026-11-26', '2026-12-02');

    expect([...days.keys()]).toEqual(['2026-12-02', '2026-12-01']);
    expect(summarizeShopSales(days.get('2026-12-02')!.values())).toMatchObject({
      units: 17, sites: 2, sources: ['demo'], updated: '2026-12-03T08:00:00Z',
      products: [{ id: 'product-a', title: '商品 A', sku: 'SKU-A', units: 17 }],
    });
  });
});
