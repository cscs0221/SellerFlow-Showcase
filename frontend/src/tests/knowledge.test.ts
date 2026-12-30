import { afterEach, describe, expect, it, vi } from 'vitest';
import { knowledgeApi } from '../api/knowledge';
import { mockKnowledge } from '../api/mockKnowledge';
import { documentPayload, jobFinished } from '../pages/ops/knowledgeUtils';

vi.mock('../api/mock', () => ({
  getMockOpsContext: (token: string) => ({
    employeeId: token, role: token === 'admin' ? 'store_admin' : 'operations',
    store: { id: token === 'other' ? 'store_de' : 'store_us' },
  }),
}));

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const input = {
  title: ' 常见问题 ', content: '## 适配说明', doc_type: 'faq', visibility: 'internal',
} as const;

describe('知识资料', () => {
  it('按 J2 只提交正文与资料元数据，并校验有效期', () => {
    expect(documentPayload(input, 'FAQ.md')).toMatchObject({
      title: '常见问题', content: input.content, source_uri: 'FAQ.md', source_type: 'upload', visibility: 'internal',
    });
    expect(() => documentPayload({ ...input, content: '   ' }, '')).toThrow();
    expect(() => documentPayload({
      ...input, effective_from: '2026-12-04T12:00:00Z', effective_to: '2026-12-04T11:00:00Z',
    }, '')).toThrow('失效时间');
    expect(jobFinished({ status: 'future_status', finished_at: '2026-12-04T12:00:00Z' })).toBe(true);
    expect(jobFinished({ status: 'queued' })).toBe(false);
  });

  it('J5/J6 使用现有端点和鉴权，服务端失败直接反馈', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify({ code: 'OK', message: '', data: { import_id: 'task/1', status: 'queued' } }), { status: 202 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ code: 'FORBIDDEN', message: '无权限' }), { status: 403 }));
    vi.stubGlobal('fetch', fetch);
    await expect(knowledgeApi.importDocuments('token', ['doc-1'], 'idem-1')).resolves.toMatchObject({ import_id: 'task/1' });
    expect(fetch).toHaveBeenNthCalledWith(1, '/api/v1/ops/knowledge/imports', expect.objectContaining({
      method: 'POST', body: JSON.stringify({ source_type: 'import', document_ids: ['doc-1'] }),
      headers: expect.objectContaining({ Authorization: 'Bearer token', 'Idempotency-Key': 'idem-1' }),
    }));
    await expect(knowledgeApi.importStatus('token', 'task/1')).rejects.toMatchObject({ status: 403 });
    expect(fetch).toHaveBeenNthCalledWith(2, '/api/v1/ops/knowledge/imports/task%2F1', expect.objectContaining({ method: 'GET' }));
  });

  it('演示资料和任务按店铺隔离，管理员只读，原请求重放复用回执', async () => {
    const items = new Map<string, string>();
    vi.stubGlobal('localStorage', { getItem: (key: string) => items.get(key) ?? null,
      setItem: (key: string, value: string) => items.set(key, value) });
    vi.useFakeTimers();
    const body = documentPayload(input, 'FAQ.md');
    const created = await mockKnowledge.create('ops', body, 'req-1');
    expect(await mockKnowledge.create('ops', body, 'req-1')).toEqual(created);
    expect((await mockKnowledge.detail('admin', created.id)).status).toBe('draft');
    await expect(mockKnowledge.detail('other', created.id)).rejects.toMatchObject({ status: 404 });
    await expect(mockKnowledge.create('admin', body, 'req-1')).rejects.toMatchObject({ status: 403 });
    await expect(mockKnowledge.reindex('ops', created.id, 'job-1')).rejects.toMatchObject({ status: 409 });
    vi.advanceTimersByTime(7200);
    const job = await mockKnowledge.reindex('ops', created.id, 'job-1');
    expect(await mockKnowledge.reindex('ops', created.id, 'job-1')).toEqual(job);
    expect(await mockKnowledge.importStatus('ops', job.import_id)).toMatchObject({ status: 'queued' });
    await expect(mockKnowledge.importStatus('other', job.import_id)).rejects.toMatchObject({ status: 404 });
    await expect(mockKnowledge.importStatus('admin', job.import_id)).rejects.toMatchObject({ status: 403 });
    vi.advanceTimersByTime(7200);
    expect(await mockKnowledge.importStatus('ops', job.import_id)).toMatchObject({ status: 'succeeded', processed_documents: 1 });
  });
});
