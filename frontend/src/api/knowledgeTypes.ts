export const DOCUMENT_TYPES = {
  product_manual: '商品说明书', policy: '政策', faq: '常见问题', sop: '操作规范',
} as const;

export const DOCUMENT_STATUSES = {
  draft: '草稿', active: '生效中', expired: '已过期', disabled: '已停用',
} as const;

export type DocumentType = keyof typeof DOCUMENT_TYPES;
export type DocumentStatus = keyof typeof DOCUMENT_STATUSES;
export type KnowledgeSource = 'upload' | 'import' | 'demo';
export type Visibility = 'public' | 'internal';

export interface KnowledgeDocument {
  id: string;
  store_id: string | null;
  title: string;
  doc_type: DocumentType;
  version: string;
  visibility: Visibility;
  status: DocumentStatus;
  effective_from?: string | null;
  effective_to?: string | null;
  source_type?: KnowledgeSource;
  source_uri?: string | null;
}

export interface KnowledgeDocumentDetail extends KnowledgeDocument {
  chunks_summary: unknown;
}

export interface KnowledgeCreate {
  title: string;
  doc_type: DocumentType;
  source_type: 'upload';
  source_uri?: string;
  content: string;
  visibility: Visibility;
  effective_from?: string;
  effective_to?: string;
}

export interface KnowledgeFilters {
  doc_type?: DocumentType;
  status?: DocumentStatus;
  page?: number;
}

export interface ImportAccepted {
  import_id: string;
  status: string;
}

export interface ImportJob {
  id: string;
  status: string;
  source_type: KnowledgeSource;
  total_documents: number;
  processed_documents: number;
  failed_documents: number;
  started_at?: string | null;
  finished_at?: string | null;
}

export interface ProductContent {
  content: unknown;
  version: string | number | null;
  status: string | null;
  source: unknown;
}
