/**
 * 首页相关 DTO。
 *
 * 已确认字段来自《API设计.md》：
 * - B1：categories、stores、products、recent_searches、recommendation_reason
 * - ProductSummary、StoreRef、Money
 * - C1：metrics、alerts、todos、quick_links、data_as_of
 *
 * 文档未展开 B1.categories 和 C1.metrics/alerts/todos/quick_links 的嵌套字段。
 * 以下嵌套结构仅覆盖当前首页展示所需的最小字段，需后端在 OpenAPI 中确认，
 * 不应视为已经定稿的接口契约。
 */

export interface Money {
  amount: string;
  currency: string;
}

export interface StoreRef {
  id: string;
  name: string;
  slug: string;
  status: string;
  simulated_rating?: string | null;
}

export interface DiscountOffer {
  id: string;
  name: string;
  scope: 'store' | 'products';
  amount: Money | null;
  percentage: string | null;
  min_subtotal: Money;
  min_quantity: number;
  max_discount: Money | null;
  valid_to?: string | null;
}

export interface ProductSummary {
  id: string;
  store: StoreRef;
  title: string;
  internal_sku: string;
  price: Money;
  stock_status: 'in_stock' | 'out_of_stock' | 'unknown';
  stock_source?: string | null;
  data_as_of?: string | null;
  simulated_rating: string | null;
  tags: string[];
  image_url: string | null;
  capacity_ml?: number;
  family?: { slug: string; title: string };
  variants?: ProductVariant[];
  discount_offers?: DiscountOffer[];
}

export interface ProductVariant extends Omit<ProductSummary, 'family' | 'variants'> {
  capacity_ml: number;
  description?: string;
  specifications?: string;
  usage?: string;
  faq?: string;
  content_version?: string;
  source?: string;
  updated_at?: string;
}

/** B1 类目摘要：字段待后端确认。 */
export interface BuyerCategory {
  id: string;
  name: string;
  product_count?: number;
}

export interface BuyerHomeData {
  categories: BuyerCategory[];
  stores: StoreRef[];
  products: ProductSummary[];
  recent_searches: string[];
  recommendation_reason: string;
  catalog_market?: string | null;
}

export type WorkbenchTone = 'neutral' | 'ok' | 'warn' | 'bad' | 'info';

/** C1 指标：字段待后端确认；前端只展示服务端给定值，不自行计算。 */
export interface WorkbenchMetric {
  key: string;
  label: string;
  value: string | number;
  unit?: string;
  hint?: string;
  tone?: WorkbenchTone;
  simulated?: boolean;
  stale?: boolean;
  data_as_of?: string;
}

export type WorkbenchModule =
  | 'products'
  | 'purchase'
  | 'logistics'
  | 'service'
  | 'after_sales';

/** C1 待办：字段待后端确认。 */
export interface WorkbenchTodo {
  id: string;
  module: WorkbenchModule;
  title: string;
  subtitle?: string;
  status?: string;
  priority?: string;
  target_type?: string;
  target_id?: string;
  data_as_of?: string;
  simulated?: boolean;
}

/** C1 补货预警：复用 ReplenishmentAlert 的已定义核心字段。 */
export interface WorkbenchAlertProduct {
  id: string;
  title: string;
  internal_sku?: string;
  store_id?: string;
  store_name?: string;
}

export interface WorkbenchAlert {
  id: string;
  product: WorkbenchAlertProduct;
  risk_type: string;
  risk_level: string;
  status: string;
  latest_calculation_id?: string;
  suggested_qty?: number;
  latest_order_date?: string;
  data_as_of?: string;
  simulated?: boolean;
}

/** C1 quick_links：文档未展开字段，当前仅保留兼容位置。 */
export interface WorkbenchQuickLink {
  key?: string;
  label?: string;
  module?: WorkbenchModule;
  count?: number;
}

export interface WorkbenchData {
  metrics: WorkbenchMetric[];
  alerts: WorkbenchAlert[];
  todos: WorkbenchTodo[];
  quick_links?: WorkbenchQuickLink[];
  data_as_of: string;
  simulated?: boolean;
}
