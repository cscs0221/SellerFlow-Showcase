import type { Money, ProductSummary } from '../../api/homeTypes';

export interface StockPresentation {
  label: string;
  className: string;
}

export function formatMoney(money: Money): string {
  const amount = Number(money.amount);
  if (!Number.isFinite(amount)) {
    return `${money.currency} ${money.amount}`;
  }
  try {
    return new Intl.NumberFormat('zh-CN', {
      style: 'currency',
      currency: money.currency,
      minimumFractionDigits: money.currency === 'JPY' ? 0 : 2,
      maximumFractionDigits: money.currency === 'JPY' ? 0 : 2,
    }).format(amount);
  } catch {
    return `${money.currency} ${money.amount}`;
  }
}

export function formatQueryTime(value: Date | string): string {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return '时间未知';
  return date.toLocaleString('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

export function getStockPresentation(product: Pick<ProductSummary, 'stock_status'>): StockPresentation {
  if (product.stock_status === 'in_stock') return { label: '有货', className: 'tag ok' };
  if (product.stock_status === 'out_of_stock') return { label: '暂时缺货', className: 'tag gray' };
  return { label: '库存待确认', className: 'tag gray' };
}

export function buildBuyerSearchUrl(
  params: Record<string, string | number | undefined | null>,
): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null || value === '') continue;
    search.set(key, String(value));
  }
  const query = search.toString();
  return query ? `/buyer/search?${query}` : '/buyer/search';
}

export function buildProductPath(productId: string, familySlug?: string): string {
  if (familySlug) return '/buyer/products/family/' + encodeURIComponent(familySlug);
  return `/buyer/products/${encodeURIComponent(productId)}`;
}

export function buildAiGuideUrl(options?: {
  productId?: string;
  storeId?: string;
}): string {
  const params = new URLSearchParams();
  if (options?.productId) params.set('product_id', options.productId);
  if (options?.storeId) params.set('store_id', options.storeId);
  const query = params.toString();
  return query ? `/buyer/ai-guide?${query}` : '/buyer/ai-guide';
}

export function formatRating(value: string | null): string {
  return value ? `评分 ${value}` : '暂无评分';
}
