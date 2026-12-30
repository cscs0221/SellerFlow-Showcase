import { isMockMode } from './client';
import { employeeRequest } from './employeeRequest';
import type {
  ImportAccepted, ImportJob, KnowledgeCreate, KnowledgeDocument,
  KnowledgeDocumentDetail, KnowledgeFilters, ProductContent,
} from './knowledgeTypes';
import { mockKnowledge } from './mockKnowledge';
import type { Page } from './opsProcurementTypes';

const DOCUMENTS = '/ops/knowledge/documents';
const IMPORTS = '/ops/knowledge/imports';

export const knowledgeApi = {
  list(token: string, filters: KnowledgeFilters): Promise<Page<KnowledgeDocument>> {
    if (isMockMode) return mockKnowledge.list(token, filters);
    return employeeRequest(DOCUMENTS, token, { query: { ...filters } });
  },
  detail(token: string, id: string): Promise<KnowledgeDocumentDetail> {
    if (isMockMode) return mockKnowledge.detail(token, id);
    return employeeRequest(`${DOCUMENTS}/${encodeURIComponent(id)}`, token);
  },
  create(token: string, body: KnowledgeCreate, idempotencyKey: string): Promise<KnowledgeDocument> {
    if (isMockMode) return mockKnowledge.create(token, body, idempotencyKey);
    return employeeRequest(DOCUMENTS, token, { method: 'POST', body, idempotencyKey });
  },
  reindex(token: string, id: string, idempotencyKey: string): Promise<ImportAccepted> {
    if (isMockMode) return mockKnowledge.reindex(token, id, idempotencyKey);
    return employeeRequest(`${DOCUMENTS}/${encodeURIComponent(id)}/reindex`, token, {
      method: 'POST', body: {}, idempotencyKey,
    });
  },
  importDocuments(token: string, documentIds: string[], idempotencyKey: string): Promise<ImportAccepted> {
    if (isMockMode) return mockKnowledge.importDocuments(token, documentIds, idempotencyKey);
    return employeeRequest(IMPORTS, token, {
      method: 'POST', body: { source_type: 'import', document_ids: documentIds }, idempotencyKey,
    });
  },
  importStatus(token: string, id: string): Promise<ImportJob> {
    if (isMockMode) return mockKnowledge.importStatus(token, id);
    return employeeRequest(`${IMPORTS}/${encodeURIComponent(id)}`, token);
  },
  productContent(token: string, id: string): Promise<ProductContent> {
    if (isMockMode) return mockKnowledge.productContent(token, id);
    return employeeRequest(`/ops/products/${encodeURIComponent(id)}/content`, token);
  },
};
