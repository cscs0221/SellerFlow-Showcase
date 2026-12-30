import { ApiError, isMockMode, request } from './client';
import type { DiscountOffer, Money, StoreRef } from './homeTypes';
import { idempotencyHeaders } from './idempotency';

export interface CartItem {
  id: string;
  product_id: string;
  product: { id: string; internal_sku: string; title: string };
  quantity: number;
  stock_status: 'available' | 'insufficient' | 'unavailable' | 'not_deliverable';
  unit_price: Money;
  line_total: Money;
  price_changed: boolean;
}

export interface CartStore {
  store: StoreRef;
  items: CartItem[];
  subtotal: Money;
  discount: Money;
  payable: Money;
  discount_note?: string;
  applied_discount_id?: string | null;
  discount_offers?: DiscountOffer[];
}

export interface Address {
  name: string;
  phone: string;
  line1: string;
  line2?: string;
  city: string;
  state: string;
  postal_code: string;
  country: string;
  note?: string;
}

export interface CheckoutPreview {
  checkout_token: string;
  stores: CartStore[];
  currencies: Money[];
  expires_at: string;
}

export interface CheckoutReceipt {
  checkout_id: string;
  orders: { order_id: string; order_no: string; store: StoreRef; total: Money }[];
  payments: { payment_id: string; currency: string; amount: Money; status: string }[];
  simulated: boolean;
}

interface Cart {
  cart_id: string;
  stores: CartStore[];
  updated_at: string;
}

type RequestOptions = NonNullable<Parameters<typeof request>[1]>;

function buyerRequest<T>(path: string, token: string, options: RequestOptions = {}, key?: string) {
  if (isMockMode) {
    return Promise.reject(new ApiError(503, 'REAL_API_REQUIRED', '此操作需要连接 SellerFlow 开发后端。'));
  }
  return request<T>(`/buyer${path}`, {
    ...options, token, portal: 'buyer', headers: key ? idempotencyHeaders(key) : undefined,
  });
}

export const buyerCartApi = {
  read: (token: string, signal?: AbortSignal) =>
    buyerRequest<Cart>('/cart?refresh=true', token, { signal }),
  add: (token: string, productId: string, quantity: number, key: string) =>
    buyerRequest<Cart>('/cart/items', token, { method: 'POST', body: { product_id: productId, quantity } }, key),
  update: (token: string, id: string, quantity: number, key: string) =>
    buyerRequest<Cart>(`/cart/items/${encodeURIComponent(id)}`, token, { method: 'PATCH', body: { quantity } }, key),
  remove: (token: string, id: string, key: string) =>
    buyerRequest<Cart>(`/cart/items/${encodeURIComponent(id)}`, token, { method: 'DELETE' }, key),
  preview: (token: string, address: Address, itemIds: string[]) =>
    buyerRequest<CheckoutPreview>('/checkouts/preview', token, {
      method: 'POST', body: { shipping_address: address, cart_item_ids: itemIds },
    }),
  checkout: (token: string, address: Address, previewId: string, key: string) =>
    buyerRequest<CheckoutReceipt>('/checkouts', token, {
      method: 'POST', body: { shipping_address: address, checkout_token: previewId, payment_method: 'demo' },
    }, key),
  pay: (token: string, checkoutId: string, currency: string, key: string) =>
    buyerRequest<{ payment_id: string; status: string; amount: Money }>(
      `/checkouts/${encodeURIComponent(checkoutId)}/payments`, token, {
        method: 'POST', body: { currency },
      }, key,
    ),
  cancel: (token: string, orderId: string, reason: string, key: string) =>
    buyerRequest(`/orders/${encodeURIComponent(orderId)}/cancel`, token, {
      method: 'POST', body: { reason },
    }, key),
};
