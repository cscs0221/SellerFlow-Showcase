import { ApiError } from './client';
import type {
  ImportAccepted, ImportJob, KnowledgeCreate, KnowledgeDocument, KnowledgeFilters,
} from './knowledgeTypes';
import { getMockOpsContext } from './mock';
import { mockOpsProducts } from './mockProcurement';

interface DemoDocument extends KnowledgeDocument { readyAt?: number }
interface DemoJob { documentIds: string[]; startedAt: number; source: 'import' | 'demo' }
interface DemoKnowledge {
  documents: DemoDocument[];
  jobs: Record<string, DemoJob>;
  receipts: Record<string, ImportAccepted | KnowledgeDocument>;
}

const mockDuration = 6500;
const storageKey = (storeId: string) => `sellerflow.mock.knowledge.v1.${storeId}`;

function access(token: string, write = false) {
  const context = getMockOpsContext(token);
  if (write && context.role !== 'operations') {
    throw new ApiError(403, 'FORBIDDEN', '当前角色仅可查看知识资料');
  }
  return context;
}

function load(storeId: string): DemoKnowledge {
  const persisted = localStorage.getItem(storageKey(storeId));
  if (persisted) return JSON.parse(persisted) as DemoKnowledge;
  return {
    documents: [
      { id: `demo-faq-${storeId}`, store_id: storeId, title: '储能设备常见问题', version: 'v2',
        doc_type: 'faq', status: 'active', visibility: 'public', source_type: 'demo' },
      { id: `demo-sop-${storeId}`, store_id: storeId, title: '售后资料核对规范', version: 'v1',
        doc_type: 'sop', status: 'active', visibility: 'internal', source_type: 'demo' },
    ],
    jobs: {}, receipts: {},
  };
}

function save(storeId: string, data: DemoKnowledge) {
  localStorage.setItem(storageKey(storeId), JSON.stringify(data));
}

function find(data: DemoKnowledge, id: string) {
  const document = data.documents.find((item) => item.id === id);
  if (!document) throw new ApiError(404, 'NOT_FOUND', '当前店铺未找到该资料');
  return document;
}

function documentData(document: DemoDocument): KnowledgeDocument {
  const { readyAt, ...row } = document;
  return readyAt && Date.now() >= readyAt ? { ...row, status: 'active' } : row;
}

function accept(token: string, ids: string[], idempotencyKey: string, source: DemoJob['source']) {
  const { store, employeeId } = access(token, true);
  const data = load(store.id);
  const key = JSON.stringify([employeeId, source, idempotencyKey]);
  const existing = data.receipts[key];
  if (existing && 'import_id' in existing) return existing;
  if (!ids.length) throw new ApiError(422, 'VALIDATION_ERROR', '请选择资料');
  const now = Date.now();
  for (const id of ids) {
    const document = find(data, id);
    const busy = (document.readyAt ?? 0) > now || Object.values(data.jobs).some((job) =>
      job.documentIds.includes(id) && job.startedAt + mockDuration > now);
    if (busy) throw new ApiError(409, 'CONFLICT', '选中的资料正在处理，请等待已有任务完成');
  }
  const id = crypto.randomUUID();
  data.jobs[id] = { documentIds: ids, startedAt: now, source };
  const result = { import_id: id, status: 'queued' };
  data.receipts[key] = result;
  save(store.id, data);
  return result;
}

export const mockKnowledge = {
  async list(token: string, filters: KnowledgeFilters) {
    const { store } = access(token);
    const page = filters.page ?? 1;
    const pageSize = 10;
    const rows = load(store.id).documents.map(documentData).filter((item) =>
      (!filters.doc_type || item.doc_type === filters.doc_type) &&
      (!filters.status || item.status === filters.status));
    return { items: rows.slice((page - 1) * pageSize, page * pageSize), page, page_size: pageSize, total: rows.length };
  },
  async detail(token: string, id: string) {
    const { store } = access(token);
    const data = load(store.id);
    const document = find(data, id);
    const row = documentData(document);
    const reindexing = Object.values(data.jobs).some((job) =>
      job.documentIds.includes(id) && job.startedAt + mockDuration > Date.now());
    return { ...row, chunks_summary: {
      '演示状态': row.status === 'draft' || reindexing ? '分块处理中' : '分块完成',
    } };
  },
  async create(token: string, body: KnowledgeCreate, idempotencyKey: string): Promise<KnowledgeDocument> {
    const { store, employeeId } = access(token, true);
    const data = load(store.id);
    const key = JSON.stringify([employeeId, 'create', idempotencyKey]);
    const existing = data.receipts[key];
    if (existing && 'id' in existing) return existing;
    if (!body.title.trim() || !body.content.trim()) {
      throw new ApiError(422, 'VALIDATION_ERROR', '请输入资料标题和正文');
    }
    const row: KnowledgeDocument = {
      id: crypto.randomUUID(), store_id: store.id, title: body.title,
      doc_type: body.doc_type, version: 'v1', visibility: body.visibility,
      status: 'draft', source_type: body.source_type, source_uri: body.source_uri,
      effective_from: body.effective_from, effective_to: body.effective_to,
    };
    data.documents.unshift({ ...row, readyAt: Date.now() + mockDuration });
    data.receipts[key] = row;
    save(store.id, data);
    return row;
  },
  async reindex(token: string, id: string, key: string) {
    return accept(token, [id], key, 'demo');
  },
  async importDocuments(token: string, ids: string[], key: string) {
    return accept(token, ids, key, 'import');
  },
  async importStatus(token: string, id: string): Promise<ImportJob> {
    const { store } = access(token, true);
    const { jobs } = load(store.id);
    const job = Object.hasOwn(jobs, id) ? jobs[id] : undefined;
    if (!job) throw new ApiError(404, 'NOT_FOUND', '当前店铺未找到该导入任务');
    const age = Date.now() - job.startedAt;
    const finished = age >= mockDuration;
    return {
      id, status: finished ? 'succeeded' : age > 1500 ? 'processing' : 'queued', source_type: job.source,
      total_documents: job.documentIds.length, processed_documents: finished ? job.documentIds.length : 0,
      failed_documents: 0, started_at: age > 1500 ? new Date(job.startedAt + 1500).toISOString() : null,
      finished_at: finished ? new Date(job.startedAt + mockDuration).toISOString() : null,
    };
  },
  async productContent(token: string, id: string) {
    access(token, true);
    const result = await mockOpsProducts(token);
    const product = result.items.find((row) => row.id === id);
    if (!product) throw new ApiError(404, 'NOT_FOUND', '当前店铺未找到该商品');
    return { content: { '商品标题': product.title, 'SKU': product.internal_sku },
      version: 'v1', status: 'active', source: 'demo' };
  },
};
