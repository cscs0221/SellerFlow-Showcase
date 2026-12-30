import type { Money, ProductSummary, StoreRef } from './homeTypes';
import type { Page } from './opsProcurementTypes';

export type ConversationType = 'ai_shopping' | 'store_consultation';

export interface Conversation {
  id: string;
  conversation_type: ConversationType;
  store: StoreRef | null;
  status: string;
  unread_count: number;
  last_message_at?: string;
  last_message?: string | { content?: string; visibility?: 'buyer' | 'internal' };
  title?: string;
  product?: Pick<ProductSummary, 'id' | 'title' | 'image_url'>;
  ticket_id?: string;
  handoff_status?: string;
  after_sales_id?: string | null;
  generation_available?: boolean;
}

export type CreateConversation =
  | { conversation_type: 'ai_shopping' }
  | { conversation_type: 'store_consultation'; store_id: string; product_id?: string; order_id?: string; after_sales_id?: string };

export interface Citation {
  rank?: number;
  document_id?: string;
  chunk_id?: string;
  title?: string;
  version?: string;
  snippet?: string;
  source?: string;
  url?: string;
  updated_at?: string;
  visibility?: string;
}

export interface BundleItem {
  product_id: string;
  quantity: number;
  product?: ProductSummary;
}

export interface CheckoutEstimate {
  expires_at?: string;
  simulated?: boolean;
  stores: Array<{
    store: StoreRef;
    subtotal: Money;
    discount: Money;
    payable: Money;
    conditions?: string[];
    excluded_reasons?: string[];
  }>;
}

export interface GuideOrder {
  id: string;
  order_no: string;
  status: string;
  total: Money;
  items: Array<{ title: string; quantity: number }>;
}

export interface ChatResult {
  order?: GuideOrder;
  needs_shipping_address?: boolean;
  products?: Array<{ product: ProductSummary; reason?: string; source?: string }>;
  bundle?: { title?: string; items: BundleItem[] };
  preview?: CheckoutEstimate;
  citations?: Citation[];
  insufficient_information?: string | boolean;
}

export type GenerationStatus = 'running' | 'succeeded' | 'failed' | 'cancelled';

export interface ChatMessage {
  id: string;
  conversation_id: string;
  sender: { type: 'buyer' | 'employee' | 'agent' | 'system'; display_name?: string | null };
  content: string;
  visibility: 'buyer' | 'internal';
  source: 'ai' | 'human' | 'system';
  citations?: Citation[];
  created_at: string;
  result?: ChatResult;
  status?: GenerationStatus;
  failure_message?: string;
  seq?: number;
  last_event_id?: string;
  human_service_prompt?: boolean;
  guide_conditions?: string;
  guide_confirmation?: string;
  after_sales_confirmation?: string;
  after_sales_ticket_id?: string;
}

export interface ShareableOrder { id: string; order_no: string; status: string; created_at: string }

export interface HumanService {
  ticket_id: string;
  status: string;
  prompted: boolean;
}

export type HumanServiceAction = 'continue' | 'end';

export type GuidePreferencesData = { capacity_ml?: number; material?: string; usage?: string };
export interface GuideSuggestion {
  message_id: string;
  previous: GuidePreferencesData;
  changes: { [K in keyof GuidePreferencesData]?: GuidePreferencesData[K] | null };
}

export interface ChatHistory extends Page<ChatMessage> {
  guide_suggestion?: GuideSuggestion;
  next_before?: string | null;
  human_service?: HumanService | null;
  guide_confirmation?: string | null;
  after_sales_confirmation?: string | null;
}

export interface SendMessage {
  browse_country?: string;
  client_message_id: string;
  content: string;
  attachments: string[];
  context?: { product_id?: string; confirmed_bundle?: Array<Pick<BundleItem, 'product_id' | 'quantity'>>;
    shared_order_id?: string; guide_confirmation?: string; after_sales_confirmation?: string };
}

export interface SentMessage {
  user_message_id: string;
  assistant_message_id?: string | null;
  stream_url?: string | null;
}

export interface HandoffRequest {
  reason: string;
  store_id: string;
  product_id?: string;
}

export interface HandoffResult {
  ticket_id: string;
  status: string;
  conversation_id?: string;
}

export interface ChatEvent {
  id?: string;
  type: string;
  conversation_id: string;
  message_id?: string;
  seq: number;
  delta?: string;
  tool?: string;
  payload?: unknown;
  error?: { code?: string; message?: string };
  status?: string;
}

export interface BuyerProductDetail extends ProductSummary {
  description?: string;
  specifications?: string;
  usage?: string;
  faq?: string;
  content_version?: string;
  source?: string;
  updated_at?: string;
}
