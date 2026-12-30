import { ApiError } from '../../api/client';
import { inventoryApi } from '../../api/opsProcurement';
import type { DailySales } from '../../api/opsProcurementTypes';

const SALES_WINDOW_DAYS = 7;

export function workbenchSalesWindow(now: Date, timeZone?: string) {
  const dayFormat = new Intl.DateTimeFormat('sv-SE', {
    timeZone: timeZone || 'UTC',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  const to = dayFormat.format(now);
  const first = new Date(`${to}T00:00:00Z`);
  first.setUTCDate(first.getUTCDate() - (SALES_WINDOW_DAYS - 1));
  return { from: first.toISOString().slice(0, 10), to };
}

export async function loadWorkbenchSales(token: string, timeZone?: string) {
  const window = workbenchSalesWindow(new Date(), timeZone);
  const items: DailySales[] = [];
  let page = 1;
  for (;;) {
    const result = await inventoryApi.getDailySales(token, { ...window, page });
    if (!Array.isArray(result?.items) || result.page !== page ||
        !Number.isSafeInteger(result.page_size) || result.page_size < 1 ||
        !Number.isSafeInteger(result.total) || result.total < 0) {
      throw new ApiError(200, 'INVALID_RESPONSE', '日销量分页信息未完整返回。');
    }
    items.push(...result.items);
    if (page * result.page_size >= result.total) break;
    if (!result.items.length) throw new ApiError(200, 'INVALID_RESPONSE', '日销量记录暂不完整，请刷新后重试。');
    page += 1;
  }
  return { ...window, items };
}

export function shopSalesDays(rows: DailySales[], storeId: string, from: string, to: string) {
  const days = new Map<string, Map<string, DailySales>>();
  for (const sale of rows) {
    if (!sale.product_id || !sale.marketplace ||
        (sale.product?.store_id && sale.product.store_id !== storeId) ||
        !/^\d{4}-\d{2}-\d{2}$/.test(sale.stat_date) || sale.stat_date < from || sale.stat_date > to ||
        !Number.isSafeInteger(sale.units_sold) || sale.units_sold < 0) continue;
    const records = days.get(sale.stat_date) ?? new Map<string, DailySales>();
    const key = JSON.stringify([sale.product_id, sale.marketplace]);
    const previous = records.get(key);
    const asOf = Date.parse(sale.data_as_of);
    const previousAsOf = Date.parse(previous?.data_as_of ?? '');
    if (!previous || (Number.isFinite(asOf) && (!Number.isFinite(previousAsOf) || asOf > previousAsOf))) {
      records.set(key, sale);
    }
    days.set(sale.stat_date, records);
  }
  return new Map([...days].sort(([a], [b]) => b.localeCompare(a)));
}

export function summarizeShopSales(rows: Iterable<DailySales>) {
  const products = new Map<string, {
    id: string;
    title: string;
    sku?: string;
    sites: Set<string>;
    units: number;
  }>();
  const sites = new Set<string>();
  const sources = new Set<string>();
  let units = 0;
  let updated: string | undefined;

  for (const row of rows) {
    const product = products.get(row.product_id) ?? {
      id: row.product_id, title: row.product?.title || row.product?.internal_sku || row.product_id,
      sku: row.product?.internal_sku, sites: new Set<string>(), units: 0,
    };
    if (row.product?.title) product.title = row.product.title;
    if (row.product?.internal_sku) product.sku = row.product.internal_sku;
    product.sites.add(row.marketplace);
    product.units += row.units_sold;
    products.set(row.product_id, product);
    units += row.units_sold;
    sites.add(row.marketplace);
    if (row.source) sources.add(row.source);
    if (Number.isFinite(Date.parse(row.data_as_of)) &&
        (!updated || Date.parse(row.data_as_of) > Date.parse(updated))) updated = row.data_as_of;
  }

  return {
    products: [...products.values()].sort((a, b) => b.units - a.units || a.title.localeCompare(b.title, 'zh-CN')),
    units, sites: sites.size, sources: [...sources], updated,
  };
}
