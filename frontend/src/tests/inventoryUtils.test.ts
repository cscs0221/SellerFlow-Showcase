import { describe, expect, it } from 'vitest';
import type { OpsProductSummary } from '../api/opsProcurementTypes';
import type {
  DailySales,
  FbaInventorySnapshot,
  InventoryBalance,
  ReplenishmentAlert,
} from '../api/opsProcurementTypes';
import {
  fbaSummary,
  filterInventoryRows,
  latestDataTime,
  mergeInventoryRows,
} from '../pages/ops/inventoryUtils';

const product: OpsProductSummary = {
  id: 'p1',
  store: {
    id: 's1',
    name: 'Store',
    slug: 'store',
    status: 'active',
  },
  title: '测试商品',
  internal_sku: 'SKU-1',
  price: { amount: '10.00', currency: 'USD' },
  available_qty: 10,
  simulated_rating: '4.5',
  tags: [],
  image_url: null,
};

const balance: InventoryBalance = {
  product_id: 'p1',
  on_hand_qty: 10,
  reserved_qty: 2,
  available_qty: 8,
  data_as_of: '2026-12-03T02:00:00Z',
  source: 'demo',
};

const fba: FbaInventorySnapshot[] = [
  {
    product_id: 'p1',
    marketplace: 'US',
    fulfillable_qty: 5,
    inbound_qty: 0,
    reserved_qty: 0,
    data_as_of: '2026-12-03T01:00:00Z',
    source: 'demo',
  },
  {
    product_id: 'p1',
    marketplace: 'DE',
    fulfillable_qty: 3,
    inbound_qty: 0,
    reserved_qty: 0,
    data_as_of: '2026-12-03T01:00:00Z',
    source: 'demo',
  },
];

const sales: DailySales[] = [
  {
    product_id: 'p1',
    marketplace: 'US',
    stat_date: '2026-12-01',
    units_sold: 2,
    source: 'demo',
    data_as_of: '2026-12-02T01:00:00Z',
  },
  {
    product_id: 'p1',
    marketplace: 'US',
    stat_date: '2026-12-02',
    units_sold: 4,
    source: 'demo',
    data_as_of: '2026-12-03T01:00:00Z',
  },
];

function alert(id: string, level: string, status = 'open'): ReplenishmentAlert {
  return {
    id,
    product: {
      id: 'p1',
      title: '测试商品',
      internal_sku: 'SKU-1',
    },
    risk_type: 'quantity_gap',
    risk_level: level,
    status,
    data_as_of: '2026-12-03T02:00:00Z',
  };
}

describe('库存监控行合并', () => {
  it('选择最近日销量和最高等级活动预警，不计算覆盖率', () => {
    const rows = mergeInventoryRows({
      products: [product],
      balances: [balance],
      fbaSnapshots: fba,
      dailySales: sales,
      alerts: [alert('a1', 'medium'), alert('a2', 'urgent')],
      rules: [],
    });
    expect(rows[0].latestSale?.units_sold).toBe(4);
    expect(rows[0].alert?.id).toBe('a2');
    expect(rows[0].balance?.available_qty).toBe(8);
    expect(fbaSummary(rows[0])).toBe('DE 3 / US 5');
    expect(latestDataTime(rows[0])).toBe('2026-12-03T02:00:00Z');
  });

  it('已解决预警不参与活动风险展示', () => {
    const rows = mergeInventoryRows({
      products: [product],
      balances: [balance],
      fbaSnapshots: fba,
      dailySales: sales,
      alerts: [alert('a1', 'urgent', 'resolved')],
      rules: [],
    });
    expect(rows[0].alert).toBeUndefined();
  });

  it('按风险等级和最迟下单日排列商品，无活动预警排最后', () => {
    function productFor(id: string): OpsProductSummary {
      return { ...product, id, internal_sku: id.toUpperCase() };
    }

    const rows = mergeInventoryRows({
      products: ['p1', 'p2', 'p3', 'p4', 'p5', 'p6', 'p7'].map(productFor),
      balances: [],
      fbaSnapshots: [],
      dailySales: [],
      rules: [],
      alerts: [
        { ...alert('obsolete', 'urgent', 'resolved'), product: productFor('p1') },
        { ...alert('medium-later', 'medium'), product: productFor('p2'), latest_order_date: '2026-12-09' },
        { ...alert('medium-undated', 'medium'), product: productFor('p3') },
        { ...alert('medium-first', 'medium'), product: productFor('p4'), latest_order_date: '2026-12-05' },
        { ...alert('high', 'high', 'deferred'), product: productFor('p5') },
        { ...alert('urgent', 'urgent', 'processing'), product: productFor('p6') },
        { ...alert('observe', 'observe'), product: productFor('p7') },
        { ...alert('medium-earlier', 'medium'), product: productFor('p2'), latest_order_date: '2026-12-04' },
      ],
    });

    expect(filterInventoryRows(rows, '', '').map((row) => row.id))
      .toEqual(['p6', 'p5', 'p2', 'p4', 'p3', 'p7', 'p1']);
    expect(filterInventoryRows(rows, '', 'medium').map((row) => row.alert?.id))
      .toEqual(['medium-earlier', 'medium-first', 'medium-undated']);
  });

  it('搜索和风险筛选不改变服务端数量', () => {
    const rows = mergeInventoryRows({
      products: [product],
      balances: [balance],
      fbaSnapshots: fba,
      dailySales: sales,
      alerts: [alert('a1', 'urgent')],
      rules: [],
    });
    expect(filterInventoryRows(rows, 'sku-1', 'urgent')).toHaveLength(1);
    expect(filterInventoryRows(rows, 'other', '')).toHaveLength(0);
    expect(filterInventoryRows(rows, '', 'medium')).toHaveLength(0);
    expect(rows[0].balance?.available_qty).toBe(8);
  });
});
