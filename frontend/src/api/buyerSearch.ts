import { isMockMode, request } from './client';
import type { ProductSummary } from './homeTypes';
import { MOCK_BUYER_PRODUCTS } from './mockHomeData';
import type { Page } from './opsProcurementTypes';

export interface BuyerSearchQuery {
  q?: string;
  category_id?: string;
  store_id?: string;
  price_min?: string;
  price_max?: string;
  rating_min?: string;
  in_stock?: string;
  page?: number;
}

const CATEGORY_PRODUCTS: Record<string, string[]> = {
  cat_solar_panel: ['prod_sp200f', 'prod_sp100r', 'prod_sp300p'],
  cat_controller: ['prod_mppt20'],
  cat_battery: ['prod_bat100'],
  cat_inverter: ['prod_inv1000j'],
  cat_cable: ['prod_cbl10', 'prod_mc4y2'],
};

const PAGE_SIZE = 20;

export function filterDemoProducts(query: BuyerSearchQuery) {
  const terms = query.q?.toLowerCase().trim().split(/\s+/) ?? [];
  return MOCK_BUYER_PRODUCTS.filter((item) => {
    const text = [item.title, item.internal_sku, item.store.name, ...item.tags].join(' ').toLowerCase();
    const price = Number(item.price.amount);
    return terms.every((term) => text.includes(term)) &&
      (!query.store_id || item.store.id === query.store_id) &&
      (!query.category_id || CATEGORY_PRODUCTS[query.category_id]?.includes(item.id)) &&
      (!query.price_min || price >= Number(query.price_min)) &&
      (!query.price_max || price <= Number(query.price_max)) &&
      (!query.rating_min || (item.simulated_rating != null && Number(item.simulated_rating) >= Number(query.rating_min))) &&
      (query.in_stock !== 'true' || item.stock_status === 'in_stock');
  });
}

export async function searchBuyerProducts(token: string, query: BuyerSearchQuery, signal: AbortSignal, browseCountry?: string): Promise<Page<ProductSummary>> {
  const page = query.page ?? 1;
  if (isMockMode) {
    const items = filterDemoProducts(query);
    return { items: items.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE), total: items.length, page, page_size: PAGE_SIZE };
  }
  const params = new URLSearchParams({ page: String(page), page_size: String(PAGE_SIZE) });
  if (browseCountry) params.set('browse_country', browseCountry);
  Object.entries(query).forEach(([key, value]) => {
    if (value !== undefined && value !== '') params.set(key, String(value));
  });
  return request<Page<ProductSummary>>(`/buyer/search?${params}`, { token, portal: 'buyer', signal });
}
