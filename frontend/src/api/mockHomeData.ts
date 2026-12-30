import panelFlexible from '../assets/demo-products/panel-flexible.jpg';
import mppt20 from '../assets/demo-products/mppt20.jpg';
import battery100 from '../assets/demo-products/battery100.jpg';
import inverter1000 from '../assets/demo-products/inverter1000.jpg';
import panelRigid100 from '../assets/demo-products/panel-rigid100.jpg';
import cableMc4 from '../assets/demo-products/cable-mc4.jpg';
import panelBag300 from '../assets/demo-products/panel-bag300.jpg';
import type {
  BuyerCategory,
  BuyerHomeData,
  ProductSummary,
  StoreRef,
  WorkbenchAlert,
  WorkbenchData,
  WorkbenchMetric,
  WorkbenchTodo,
} from './homeTypes';

const STORE_US: StoreRef = {
  id: 'store_us',
  name: 'SellerFlow US 旗舰店',
  slug: 'sellerflow-us',
  status: 'active',
  simulated_rating: '4.8',
};

const STORE_JP: StoreRef = {
  id: 'store_econest',
  name: 'EcoNest 家居能源店',
  slug: 'econest',
  status: 'active',
  simulated_rating: '4.7',
};

const STORE_DE: StoreRef = {
  id: 'store_suntrail',
  name: 'SunTrail 户外装备店',
  slug: 'suntrail',
  status: 'active',
  simulated_rating: '4.7',
};

export const MOCK_BUYER_STORES: StoreRef[] = [STORE_US, STORE_JP, STORE_DE];

export const MOCK_BUYER_CATEGORIES: BuyerCategory[] = [
  { id: 'cat_solar_panel', name: '太阳能板', product_count: 3 },
  { id: 'cat_controller', name: '控制器', product_count: 1 },
  { id: 'cat_battery', name: '储能电池', product_count: 1 },
  { id: 'cat_inverter', name: '逆变器', product_count: 1 },
  { id: 'cat_cable', name: '线缆与接头', product_count: 2 },
];

const mockListings: (Omit<ProductSummary, 'stock_status'> & { available_qty: number })[] = [
  {
    id: 'prod_sp200f',
    store: STORE_US,
    title: '200W 柔性单晶硅太阳能板（弧形车顶适用）',
    internal_sku: 'SF-SP200F',
    price: { amount: '89.00', currency: 'USD' },
    available_qty: 8,
    simulated_rating: '4.9',
    tags: ['主推', '车顶/房车', '满 2 件优惠'],
    image_url: panelFlexible,
  },
  {
    id: 'prod_mppt20',
    store: STORE_US,
    title: '20A MPPT 太阳能控制器（12V/24V 自适应）',
    internal_sku: 'SF-MPPT20',
    price: { amount: '42.00', currency: 'USD' },
    available_qty: 26,
    simulated_rating: '4.8',
    tags: ['12V/24V', 'MPPT'],
    image_url: mppt20,
  },
  {
    id: 'prod_bat100',
    store: STORE_JP,
    title: '100Ah 磷酸铁锂储能电池（带 BMS）',
    internal_sku: 'EN-BAT100',
    price: { amount: '27800', currency: 'JPY' },
    available_qty: 12,
    simulated_rating: '4.6',
    tags: ['本地仓发货', '带 BMS'],
    image_url: battery100,
  },
  {
    id: 'prod_inv1000j',
    store: STORE_JP,
    title: '1000W 纯正弦波逆变器（日规插座）',
    internal_sku: 'EN-INV1000J',
    price: { amount: '19800', currency: 'JPY' },
    available_qty: 9,
    simulated_rating: '4.5',
    tags: ['本地仓发货', '日规插座'],
    image_url: inverter1000,
  },
  {
    id: 'prod_sp100r',
    store: STORE_DE,
    title: '100W 刚性太阳能板（平面车顶/支架安装）',
    internal_sku: 'ST-SP100R',
    price: { amount: '51.00', currency: 'EUR' },
    available_qty: 40,
    simulated_rating: '4.6',
    tags: ['平面车顶', '刚性板'],
    image_url: panelRigid100,
  },
  {
    id: 'prod_cbl10',
    store: STORE_US,
    title: '10AWG 光伏延长线 10m（MC4 接头）',
    internal_sku: 'SF-CBL10',
    price: { amount: '12.00', currency: 'USD' },
    available_qty: 80,
    simulated_rating: '4.7',
    tags: ['配件', 'MC4'],
    image_url: cableMc4,
  },
  {
    id: 'prod_sp300p',
    store: STORE_DE,
    title: '300W 折叠便携太阳能包（露营）',
    internal_sku: 'ST-SP300P',
    price: { amount: '259.00', currency: 'EUR' },
    available_qty: 0,
    simulated_rating: '4.7',
    tags: ['露营', '补货在途'],
    image_url: panelBag300,
  },
  {
    id: 'prod_mc4y2',
    store: STORE_US,
    title: 'MC4 一分二分支接头套装（并联两串）',
    internal_sku: 'SF-MC4Y2',
    price: { amount: '18.00', currency: 'USD' },
    available_qty: 64,
    simulated_rating: '4.6',
    tags: ['配件', '并联两串'],
    image_url: cableMc4,
  },
];

export const MOCK_BUYER_PRODUCTS: ProductSummary[] = mockListings.map(({ available_qty, ...product }) => ({
  ...product, stock_status: available_qty > 0 ? 'in_stock' : 'out_of_stock',
}));

export function mockBuyerStock(productId: string) {
  return mockListings.find((item) => item.id === productId)?.available_qty ?? 0;
}

export const MOCK_RECENT_SEARCHES = ['车顶 200W', 'MPPT 控制器', '露营电源'];

export function buildMockBuyerHome(
  recentSearches: string[],
  recentLimit = 8,
): BuyerHomeData {
  return {
    categories: MOCK_BUYER_CATEGORIES.map((category) => ({ ...category })),
    stores: MOCK_BUYER_STORES.map((store) => ({ ...store })),
    products: MOCK_BUYER_PRODUCTS.map((product) => ({
      ...product,
      store: { ...product.store },
      price: { ...product.price },
      tags: [...product.tags],
    })),
    recent_searches: recentSearches.slice(0, Math.max(0, recentLimit)),
    recommendation_reason: recentSearches.length
      ? '根据你最近搜索的“车顶 200W”和“MPPT 控制器”，优先展示柔性太阳能板与控制器组合。'
      : '暂无近期搜索，先展示当前可售的热门商品。',
  };
}

function mockDataAsOf(minutesAgo = 86): string {
  return new Date(Date.now() - minutesAgo * 60 * 1000).toISOString();
}

function buildUsWorkbench(): WorkbenchData {
  const dataAsOf = mockDataAsOf();
  const metrics: WorkbenchMetric[] = [
    {
      key: 'fba_available',
      label: 'FBA 可履约库存',
      value: '1,136',
      unit: '件',
      hint: '最新库存快照',
      tone: 'neutral',
      data_as_of: dataAsOf,
    },
    {
      key: 'domestic_available',
      label: '国内可调拨',
      value: '860',
      unit: '件',
      hint: '按预计发运日期',
      tone: 'neutral',
      data_as_of: dataAsOf,
    },
    {
      key: 'purchase_open',
      label: '采购未收',
      value: '2,040',
      unit: '件',
      hint: '2 个采购单在途',
      tone: 'info',
      data_as_of: dataAsOf,
    },
    {
      key: 'in_transit',
      label: '在途货件',
      value: '4',
      unit: '票',
      hint: '1 票 ETA 发生变更',
      tone: 'warn',
      data_as_of: dataAsOf,
    },
    {
      key: 'urgent_alerts',
      label: '紧急补货预警',
      value: '2',
      unit: '条',
      hint: '最迟下单日期已过',
      tone: 'bad',
    },
    {
      key: 'pending_confirm',
      label: '待运营确认',
      value: '1',
      unit: '单',
      hint: '采购确认，含 1 项超时效',
      tone: 'warn',
    },
    {
      key: 'after_sales_pending',
      label: '售后待处理',
      value: '2',
      unit: '单',
      hint: '1 单渠道结果待核对',
      tone: 'bad',
    },
    {
      key: 'data_quality',
      label: '数据质量',
      value: '92',
      unit: '%',
      hint: '1 个 SKU 销量数据过期',
      tone: 'warn',
      data_as_of: dataAsOf,
    },
  ];

  const alerts: WorkbenchAlert[] = [
    {
      id: 'alert_sp200f',
      product: {
        id: 'prod_sp200f',
        title: '200W 柔性单晶硅太阳能板',
        internal_sku: 'SF-SP200F',
      },
      risk_type: 'supply_timing',
      risk_level: 'urgent',
      status: 'pending',
      suggested_qty: 600,
      latest_order_date: '2026-12-01',
      data_as_of: dataAsOf,
    },
    {
      id: 'alert_bat100',
      product: {
        id: 'prod_bat100',
        title: '100Ah 磷酸铁锂储能电池',
        internal_sku: 'SF-BAT100',
      },
      risk_type: 'quantity_gap',
      risk_level: 'urgent',
      status: 'pending',
      suggested_qty: 300,
      latest_order_date: '2026-12-02',
      data_as_of: dataAsOf,
    },
    {
      id: 'alert_mppt20',
      product: {
        id: 'prod_mppt20',
        title: '20A MPPT 太阳能控制器',
        internal_sku: 'SF-MPPT20',
      },
      risk_type: 'quantity_gap',
      risk_level: 'high',
      status: 'pending',
      suggested_qty: 200,
      latest_order_date: '2026-12-05',
      data_as_of: dataAsOf,
    },
  ];

  const todos: WorkbenchTodo[] = [
    {
      id: 'todo_purchase_0071',
      module: 'purchase',
      title: '采购方案 SF-RPL-2026-0071 待运营确认',
      subtitle: '1,020 件 · CNY 186,405.00 · 已等待 16 小时',
      status: 'pending_confirmation',
      priority: 'urgent',
      target_type: 'purchase_plan',
      target_id: 'plan_0071',
      simulated: true,
    },
    {
      id: 'todo_logistics_0341',
      module: 'logistics',
      title: '货件 SF-SHP-2026-0341 ETA 变更',
      subtitle: '预计到仓由 12-05 调整为 12-08，需核对补货影响',
      status: 'eta_changed',
      priority: 'warn',
      target_type: 'shipment',
      target_id: 'ship_0341',
      simulated: true,
    },
    {
      id: 'todo_after_sales_0203',
      module: 'after_sales',
      title: '特殊售后方案 SF-AFS-2026-0203',
      subtitle: '补发 + 运费承担 · 超出政策额度 USD 120',
      status: 'pending',
      priority: 'urgent',
      target_type: 'after_sales_ticket',
      target_id: 'afs_0203',
      simulated: true,
    },
    {
      id: 'todo_product_content_01',
      module: 'products',
      title: '1 个商品内容待更新',
      subtitle: '适配资料版本已过期，需更新后重新发布',
      status: 'pending',
      priority: 'normal',
      target_type: 'product',
      target_id: 'ops_sp200f',
    },
  ];

  return {
    metrics,
    alerts,
    todos,
    quick_links: [],
    data_as_of: dataAsOf,
    simulated: true,
  };
}

function buildDeWorkbench(): WorkbenchData {
  const dataAsOf = mockDataAsOf(130);
  return {
    metrics: [
      {
        key: 'fba_available',
        label: 'FBA 可履约库存',
        value: '328',
        unit: '件',
        hint: '最新库存快照',
        tone: 'neutral',
        data_as_of: dataAsOf,
      },
      {
        key: 'domestic_available',
        label: '国内可调拨',
        value: '140',
        unit: '件',
        hint: '按预计发运日期',
        tone: 'neutral',
        data_as_of: dataAsOf,
      },
      {
        key: 'purchase_open',
        label: '采购未收',
        value: '480',
        unit: '件',
        hint: '1 个采购单在途',
        tone: 'info',
        data_as_of: dataAsOf,
      },
      {
        key: 'in_transit',
        label: '在途货件',
        value: '1',
        unit: '票',
        hint: '暂无 ETA 变更',
        tone: 'ok',
        data_as_of: dataAsOf,
      },
      {
        key: 'urgent_alerts',
        label: '紧急补货预警',
        value: '1',
        unit: '条',
        hint: '1 条供给时点风险',
        tone: 'bad',
      },
      {
        key: 'pending_confirm',
        label: '待运营确认',
        value: '0',
        unit: '单',
        hint: '当前无采购待确认',
        tone: 'ok',
      },
      {
        key: 'after_sales_pending',
        label: '售后待处理',
        value: '1',
        unit: '单',
        hint: '等待买家补充证据',
        tone: 'warn',
      },
      {
        key: 'data_quality',
        label: '数据质量',
        value: '87',
        unit: '%',
        hint: '供应商报价已过期',
        tone: 'warn',
        data_as_of: dataAsOf,
      },
    ],
    alerts: [
      {
        id: 'alert_de_sp100',
        product: {
          id: 'de_prod_sp100',
          title: '100W 刚性太阳能板',
          internal_sku: 'DE-SP100R',
        },
        risk_type: 'supply_timing',
        risk_level: 'urgent',
        status: 'pending',
        suggested_qty: 120,
        latest_order_date: '2026-12-02',
        data_as_of: dataAsOf,
      },
    ],
    todos: [
      {
        id: 'todo_de_logistics_0210',
        module: 'logistics',
        title: '货件 SF-DE-SHP-0210 待入仓核对',
        subtitle: '预计到仓 12-06 · 数量差异待确认',
        status: 'eta_changed',
        priority: 'warn',
        target_type: 'shipment',
        simulated: true,
      },
      {
        id: 'todo_de_after_sales_0088',
        module: 'after_sales',
        title: '售后工单 DE-AFS-0088',
        subtitle: '等待买家补充证据照片',
        status: 'waiting_buyer',
        priority: 'normal',
        target_type: 'after_sales_ticket',
        simulated: true,
      },
    ],
    quick_links: [],
    data_as_of: dataAsOf,
    simulated: true,
  };
}

export function buildMockWorkbench(storeCode: string): WorkbenchData {
  return storeCode === 'DE' ? buildDeWorkbench() : buildUsWorkbench();
}
