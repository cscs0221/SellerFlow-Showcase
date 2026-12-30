import type { Address } from './buyerCart';
import { request } from './client';

export type ShippingAddress = { id: string; address: Address };
export type ShippingAddressBook = { items: ShippingAddress[]; selected_id: string | null };

const path = '/buyer/shipping-addresses';

export const buyerShippingApi = {
  list: (token: string, signal?: AbortSignal) =>
    request<ShippingAddressBook>(path, { token, portal: 'buyer', signal }),
  add: (token: string, address: Address) =>
    request<ShippingAddressBook>(path, { token, portal: 'buyer', method: 'POST', body: address }),
  select: (token: string, id: string) =>
    request<ShippingAddressBook>(`${path}/${encodeURIComponent(id)}/selection`, {
      token, portal: 'buyer', method: 'PUT',
    }),
};
