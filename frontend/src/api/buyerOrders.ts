import { ApiError, isMockMode, request } from './client';
import { idempotencyHeaders } from './idempotency';
import { mockBuyerOrders } from './mockBuyerOrders';
import type { Page } from './opsProcurementTypes';
import type {
  BuyerCase, BuyerCaseCreate, BuyerCaseSupplement, BuyerOrder, BuyerOrderFilters, BuyerOrderSummary,
} from './buyerOrderTypes';

const orders = '/buyer/orders';
const cases = '/buyer/after-sales';

function queryOf(filters: Record<string, string | number | undefined>) {
  const params = new URLSearchParams({ page_size: '20' });
  for (const [key, value] of Object.entries(filters)) {
    if (value != null && value !== '') params.set(key, String(value));
  }
  return params.toString();
}

function receipt(value: BuyerCase) {
  if (!value?.id || !value.ticket_no || !value.status) {
    throw new ApiError(200, 'INVALID_RESPONSE', '服务返回的工单回执不完整，请先查看售后进度。');
  }
  return value;
}

export const buyerOrdersApi = {
  list(token: string, filters: BuyerOrderFilters = {}, signal?: AbortSignal) {
    if (isMockMode) return mockBuyerOrders.list(token, filters);
    return request<Page<BuyerOrderSummary>>(`${orders}?${queryOf({ ...filters })}`, { token, portal: 'buyer', signal });
  },
  detail(token: string, orderId: string, signal?: AbortSignal) {
    if (isMockMode) return mockBuyerOrders.detail(token, orderId);
    return request<BuyerOrder>(`${orders}/${encodeURIComponent(orderId)}`, { token, portal: 'buyer', signal });
  },
  listCases(token: string, filters: { status?: string; page?: number } = {}, signal?: AbortSignal) {
    if (isMockMode) return mockBuyerOrders.listCases(token, filters);
    return request<Page<BuyerCase>>(`${cases}?${queryOf(filters)}`, { token, portal: 'buyer', signal });
  },
  caseDetail(token: string, ticketId: string, signal?: AbortSignal) {
    if (isMockMode) return mockBuyerOrders.caseDetail(token, ticketId);
    return request<BuyerCase>(`${cases}/${encodeURIComponent(ticketId)}`, { token, portal: 'buyer', signal });
  },
  async createCase(token: string, body: BuyerCaseCreate, key: string) {
    if (isMockMode) return mockBuyerOrders.createCase(token, body, key);
    return receipt(await request<BuyerCase>(cases, {
      method: 'POST', token, portal: 'buyer', body, headers: idempotencyHeaders(key),
    }));
  },
  async supplement(token: string, ticketId: string, body: BuyerCaseSupplement, key: string) {
    if (isMockMode) return mockBuyerOrders.supplement(token, ticketId, body, key);
    return receipt(await request<BuyerCase>(`${cases}/${encodeURIComponent(ticketId)}/supplements`, {
      method: 'POST', token, portal: 'buyer', body, headers: idempotencyHeaders(key),
    }));
  },
};
