import { ApiError, isMockMode, request } from './client';
import { readChatStream } from './chatEventStream';
import { idempotencyHeaders } from './idempotency';
import type { StoreRef, ProductSummary } from './homeTypes';
import type { Page } from './opsProcurementTypes';
import type {
  BuyerProductDetail, ChatHistory, Conversation, ConversationType, CreateConversation, GuideOrder,
  HandoffRequest, HandoffResult, HumanService, HumanServiceAction, SendMessage, SentMessage, ShareableOrder,
} from './buyerChatTypes';
import { mockBuyerChat } from './mockBuyerChat';

const root = '/buyer/conversations';
const chatPath = (id: string) => `${root}/${encodeURIComponent(id)}`;
const streamPath = (id: string) => `/conversations/${encodeURIComponent(id)}`;

function catalogPath(path: string, browseCountry?: string, page?: number, preferredVariant?: string) {
  const params = new URLSearchParams();
  if (page !== undefined) params.set('page', String(page));
  if (browseCountry) params.set('browse_country', browseCountry);
  if (preferredVariant) params.set('preferred_variant', preferredVariant);
  const query = params.toString();
  return query ? `${path}?${query}` : path;
}


export type ConversationPage = Page<Conversation> & { generation_available?: boolean };

export const buyerChatApi = {
  list(token: string, type: ConversationType, page = 1, signal?: AbortSignal): Promise<ConversationPage> {
    if (isMockMode) return mockBuyerChat.list(token, type, page);
    const query = new URLSearchParams({ type, page: String(page), page_size: '20' });
    return request<ConversationPage>(`${root}?${query}`, { token, portal: 'buyer', signal });
  },
  create(token: string, body: CreateConversation, key: string) {
    if (isMockMode) return mockBuyerChat.create(token, body, key);
    return request<Conversation>(root, { method: 'POST', token, portal: 'buyer', body, headers: idempotencyHeaders(key) });
  },
  remove(token: string, id: string) {
    if (isMockMode) return mockBuyerChat.remove(token, id);
    return request<{ deleted: boolean }>(chatPath(id), { method: 'DELETE', token, portal: 'buyer' });
  },
  history(token: string, id: string, signal?: AbortSignal, before?: string) {
    if (isMockMode) return mockBuyerChat.history(token, id, before);
    const query = new URLSearchParams({ limit: '30' });
    if (before) query.set('before', before);
    return request<ChatHistory>(`${chatPath(id)}/messages?${query}`, { token, portal: 'buyer', signal });
  },
  shareableOrders(token: string, id: string, page: number, signal?: AbortSignal) {
    return request<Page<ShareableOrder>>(`${chatPath(id)}/shareable-orders?page=${page}`, { token, portal: 'buyer', signal });
  },
  cancelGuideOrder(token: string, id: string, messageId: string, key: string) {
    return request<GuideOrder>(`${chatPath(id)}/guide-orders/${encodeURIComponent(messageId)}/cancel`, {
      method: 'POST', token, portal: 'buyer', headers: idempotencyHeaders(key),
    });
  },
  async send(token: string, id: string, body: SendMessage): Promise<SentMessage> {
    if (isMockMode) return mockBuyerChat.send(token, id, body);
    const result = await request<SentMessage>(`${chatPath(id)}/messages`, {
      method: 'POST', token, portal: 'buyer', body, headers: idempotencyHeaders(body.client_message_id),
    });
    if (!result?.user_message_id) throw new ApiError(200, 'INVALID_RESPONSE', '发送回执缺少消息标识。');
    return result;
  },
  events(token: string, id: string, messageId: string | undefined, url: string | null | undefined,
    cursor: string | undefined, signal: AbortSignal) {
    if (isMockMode) return mockBuyerChat.events(token, id, messageId, cursor, signal);
    return readChatStream(token, id, url, cursor, signal, messageId);
  },
  cancel(token: string, id: string, messageId: string, key: string) {
    if (isMockMode) return mockBuyerChat.cancel(token, id);
    return request<{ cancelled: boolean; message_id?: string }>(`${streamPath(id)}/cancel-generation`, {
      method: 'POST', token, portal: 'buyer', body: { message_id: messageId }, headers: idempotencyHeaders(key),
    });
  },
  handoff(token: string, id: string, body: HandoffRequest, key: string) {
    if (isMockMode) return mockBuyerChat.handoff(token, id, body);
    return request<HandoffResult>(`${chatPath(id)}/handoff`, {
      method: 'POST', token, portal: 'buyer', body, headers: idempotencyHeaders(key),
    });
  },
  humanService(token: string, id: string, ticketId: string, action: HumanServiceAction, key: string) {
    if (isMockMode) return mockBuyerChat.humanService(token, id, ticketId, action);
    return request<{ human_service: HumanService | null }>(`${chatPath(id)}/human-service`, {
      method: 'POST', token, portal: 'buyer', body: { ticket_id: ticketId, action }, headers: idempotencyHeaders(key),
    });
  },
  read(token: string, id: string, messageId: string, key: string) {
    if (isMockMode) return mockBuyerChat.read(token, id, messageId);
    return request<{ unread_count: number }>(`${chatPath(id)}/read`, {
      method: 'POST', token, portal: 'buyer', body: { last_message_id: messageId }, headers: idempotencyHeaders(key),
    });
  },
  stores(token: string, page: number, signal?: AbortSignal, browseCountry?: string) {
    if (isMockMode) return mockBuyerChat.stores(page);
    return request<Page<StoreRef>>(catalogPath('/buyer/stores', browseCountry, page), { token, portal: 'buyer', signal });
  },
  store(token: string, id: string, signal?: AbortSignal, browseCountry?: string) {
    if (isMockMode) return mockBuyerChat.store(id);
    return request<{ store: StoreRef; products: ProductSummary[] | Page<ProductSummary> }>(
      catalogPath(`/buyer/stores/${encodeURIComponent(id)}`, browseCountry), { token, portal: 'buyer', signal });
  },
  product(token: string, id: string, signal?: AbortSignal, browseCountry?: string) {
    if (isMockMode) return mockBuyerChat.product(id);
    return request<BuyerProductDetail>(catalogPath(`/buyer/products/${encodeURIComponent(id)}`, browseCountry), { token, portal: 'buyer', signal });
  },
  productFamily(token: string, slug: string, signal?: AbortSignal, browseCountry?: string, preferredVariant?: string) {
    const path = catalogPath('/buyer/product-families/' + encodeURIComponent(slug), browseCountry, undefined, preferredVariant);
    return request<BuyerProductDetail>(path, { token, portal: 'buyer', signal });
  },
};
