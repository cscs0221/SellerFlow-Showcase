import { terminal } from './replyRecovery';
import { ApiError } from '../../api/client';
import type { ChatEvent, ChatMessage, ChatResult, Conversation } from '../../api/buyerChatTypes';

export function safeExternalLink(value?: string): string | undefined {
  if (typeof value !== 'string') return undefined;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password ? url.href : undefined;
  } catch { return undefined; }
}

const demoImages = import.meta.glob<string>('../../assets/demo-products/*.jpg', {
  eager: true, query: '?url', import: 'default',
});

export function safeProductImage(value?: string | null) {
  if (typeof value !== 'string') return undefined;
  if (value.startsWith('/demo-products/')) {
    return demoImages[`../../assets${value}`];
  }
  if (/^\/(?![\/\\])/.test(value) && !/[\\\u0000-\u001f]/.test(value)) return value;
  return safeExternalLink(value);
}

export function messagePreview(conversation: Conversation) {
  const last = conversation.last_message;
  if (typeof last === 'string') return last;
  return last?.visibility !== 'internal' ? last?.content : undefined;
}

export function chatPath(type: Conversation['conversation_type'], id?: string) {
  const root = type === 'ai_shopping' ? '/buyer/ai-guide' : '/buyer/messages';
  return id ? `${root}/${encodeURIComponent(id)}` : root;
}

export function chatError(error: unknown, fallback: string) {
  if (!(error instanceof ApiError)) return fallback;
  if (error.status === 403 || error.status === 404) return '会话或资源不可用，请检查账号与访问权限。';
  return error.message || fallback;
}

export function ambiguousWrite(error: unknown) {
  return !(error instanceof ApiError) || error.status === 0 || error.status >= 500 || error.code === 'INVALID_RESPONSE';
}

export function mergeBuyerMessages(current: ChatMessage[], next: ChatMessage[], conversationId: string) {
  const map = new Map(current.map((item) => [item.id, item]));
  for (const item of next) {
    if (item.conversation_id !== conversationId) continue;
    if (item.visibility !== 'buyer') {
      map.delete(item.id);
      continue;
    }
    const previous = map.get(item.id);
    if (item.status === 'running' && previous && (terminal(previous.status) ||
      (item.seq !== undefined && previous.seq !== undefined && item.seq < previous.seq))) continue;
    map.set(item.id, item);
  }
  return [...map.values()].sort((a, b) => (a.created_at ?? '').localeCompare(b.created_at ?? ''));
}

export function readChatResult(payload: unknown): ChatResult {
  if (!payload || typeof payload !== 'object') return {};
  const result = payload as ChatResult;
  const order = result.order;
  return {
    ...(order && typeof order.id === 'string' && typeof order.order_no === 'string' &&
      typeof order.status === 'string' && typeof order.total?.amount === 'string' &&
      typeof order.total.currency === 'string' && Array.isArray(order.items) ? { order } : {}),
    ...(result.needs_shipping_address === true ? { needs_shipping_address: true } : {}),
    ...(Array.isArray(result.products) ? { products: result.products.filter((item) =>
      item?.product && typeof item.product.id === 'string' && item.product.store?.id) } : {}),
    ...(Array.isArray(result.bundle?.items) ? { bundle: {
      title: result.bundle.title,
      items: result.bundle.items.filter((item) => item && typeof item.product_id === 'string' &&
        Number.isSafeInteger(item.quantity) && item.quantity > 0),
    } } : {}),
    ...(Array.isArray(result.preview?.stores) ? { preview: {
      ...result.preview, stores: result.preview.stores.filter((item) => item?.store?.id),
    } } : {}),
    ...(Array.isArray(result.citations) ? { citations: result.citations.filter((item) =>
      item && (!item.visibility || ['buyer', 'public'].includes(item.visibility))) } : {}),
    ...(typeof result.insufficient_information === 'string' || typeof result.insufficient_information === 'boolean' ?
      { insufficient_information: result.insufficient_information } : {}),
  };
}

export function freshEvent(event: ChatEvent, conversationId: string, messageId: string, lastSeq: number) {
  if (event.conversation_id !== conversationId || event.seq <= lastSeq) return false;
  if (['message.delta', 'message.started', 'done'].includes(event.type)) return event.message_id === messageId;
  return true;
}
