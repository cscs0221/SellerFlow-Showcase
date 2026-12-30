import { PictureOutlined, PlusOutlined, ReloadOutlined, ShoppingOutlined, UploadOutlined } from '@ant-design/icons';
import { Alert, Button, Drawer, Form, Input, InputNumber, Modal, Pagination, Select, Tag } from 'antd';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, Navigate, useLocation, useSearchParams } from 'react-router-dom';
import { ApiError, isMockMode } from '../../api/client';
import type { OpsProductSummary } from '../../api/opsProcurementTypes';
import { knowledgeApi } from '../../api/knowledge';
import { inventoryApi } from '../../api/opsProcurement';
import { employeeRequest } from '../../api/employeeRequest';
import { newIdempotencyKey } from '../../api/idempotency';
import type { EmployeeStore } from '../../api/types';
import { useAuth } from '../../auth/AuthContext';
import { getCurrentStore } from '../../auth/permissions';
import { PageContainer } from '../../components/PageContainer';
import { StateFeedback } from '../../components/StateFeedback';
import { safeProductImage } from '../buyer/buyerChatUtils';
import { KnowledgeProbe } from './KnowledgeProbe';
import { LogisticsFeedback, useLogisticsQuery } from './LogisticsCommon';
import { formatMoney, formatQuantity } from './procurementUtils';

export function LegacyProductContentRedirect() {
  const { search, hash } = useLocation();
  return <Navigate replace to={{ pathname: '/ops/products', search, hash }} />;
}

export function OpsProductContentPage() {
  const { employee } = useAuth();
  const store = employee && getCurrentStore(employee.profile);
  if (!employee || !store) return null;
  return <ProductCatalog key={`${employee.token}:${store.id}`} token={employee.token} store={store} />;
}

function ProductCatalog({ token, store }: { token: string; store: EmployeeStore }) {
  const [params, setParams] = useSearchParams();
  const [creating, setCreating] = useState(false);
  const [target, setTarget] = useState<OpsProductSummary>();
  const [statusError, setStatusError] = useState('');
  const [changing, setChanging] = useState(false);
  const statusLock = useRef(false);
  const productId = params.get('product_id');
  const keyword = params.get('keyword')?.trim() ?? '';
  const requestedPage = Number(params.get('page'));
  const page = Number.isSafeInteger(requestedPage) && requestedPage > 0 ? requestedPage : 1;
  const query = useLogisticsQuery(useCallback(() => inventoryApi.getProducts(token, {
    keyword: keyword || undefined, page,
  }), [token, keyword, page]));
  const rows = query.data?.items.filter((row) => row.store?.id === store.id) ?? [];

  function searchProducts(value: string, nextPage: number) {
    const next = new URLSearchParams(params);
    if (value.trim()) next.set('keyword', value.trim());
    else next.delete('keyword');
    if (nextPage > 1) next.set('page', String(nextPage));
    else next.delete('page');
    next.delete('product_id');
    setParams(next);
  }

  function productLocation(id: string) {
    const next = new URLSearchParams(params);
    next.set('product_id', id);
    return { search: `?${next}` };
  }

  function closeDetails() {
    const next = new URLSearchParams(params);
    next.delete('product_id');
    setParams(next, { replace: true });
  }

  async function changeStatus() {
    if (!target || statusLock.current) return;
    statusLock.current = true;
    setChanging(true);
    setStatusError('');
    try {
      await employeeRequest('/ops/products/' + encodeURIComponent(target.id) + '/status', token, {
        method: 'PATCH', body: { status: target.status === 'active' ? 'inactive' : 'active' },
      });
      setTarget(undefined);
      await query.refresh();
    } catch (error) {
      setStatusError(error instanceof ApiError ? error.message : '状态更新失败，请重试。');
    } finally {
      statusLock.current = false;
      setChanging(false);
    }
  }

  const delisting = target?.status === 'active';

  return <PageContainer title="商品管理" description={store.name}
    actions={!isMockMode && <div className="row gap8 wrap"><KnowledgeProbe token={token} /><Button type="primary" icon={<PlusOutlined />} onClick={() => setCreating(true)}>上架新品</Button></div>}>
    <section className="card sf-catalog-panel" aria-labelledby="ops-catalog-title" aria-busy={query.loading}>
      <header className="sf-catalog-toolbar">
        <div className="sf-panel-heading">
          <h2 id="ops-catalog-title">商品目录</h2>
          {query.data && <span className="sf-panel-count">{query.data.total} 件</span>}
          {isMockMode && <span className="tag sand">演示数据</span>}
        </div>
        <div className="sf-catalog-tools">
          <Input.Search key={keyword} defaultValue={keyword} allowClear aria-label="搜索商品"
            placeholder="搜索商品名或 SKU" onSearch={(value) => searchProducts(value, 1)} />
          <Button title="刷新商品" aria-label="刷新商品" icon={<ReloadOutlined />}
            loading={query.loading} onClick={() => void query.refresh()} />
        </div>
      </header>
      {!query.data ? <LogisticsFeedback query={query} title="商品目录" /> :
        rows.length ? <>
          <div className="sf-catalog-row sf-catalog-columns" aria-hidden="true">
            <span>商品</span><span>销售价格</span><span>可用库存</span><span>操作</span>
          </div>
          <ul className="sf-catalog-list">
            {rows.map((row) => <li className="sf-catalog-row" key={row.id}>
              <div className="row gap8 wrap">
                <ProductIdentity product={row} />
                <Tag color={row.status === 'active' ? 'green' : undefined}>
                  {row.status === 'active' ? '在售' : row.status === 'draft' ? '草稿' : '已下架'}
                </Tag>
              </div>
              <div className="sf-catalog-value"><span className="sf-catalog-label">销售价格</span><b>{formatMoney(row.price)}</b></div>
              <div className="sf-catalog-value"><span className="sf-catalog-label">可用库存</span>
                {row.available_qty === 0 ? <span className="sf-catalog-out"><b>0</b> 缺货</span>
                  : <b>{typeof row.available_qty === 'number' && Number.isFinite(row.available_qty) ? `${formatQuantity(row.available_qty)} 件` : '—'}</b>}
              </div>
              <div className="sf-catalog-actions">
                <Link className="btn btn-sm" to={productLocation(row.id)} preventScrollReset
                  aria-label={`查看商品资料：${row.title}`}>查看资料</Link>
                {!isMockMode && <button type="button"
                  className={row.status === 'active' ? 'btn btn-sm btn-danger' : 'btn btn-sm'} onClick={() => {
                    setStatusError('');
                    setTarget(row);
                  }}>{row.status === 'active' ? '下架' : '上架'}</button>}
              </div>
            </li>)}
          </ul>
        </> : <StateFeedback kind="empty" title={keyword ? '暂无匹配商品' : '本店暂无商品'}
          action={keyword ? <Button onClick={() => searchProducts('', 1)}>清除搜索</Button> : undefined} />}
      {query.data && query.data.total > query.data.page_size && <footer className="sf-catalog-pagination">
        <Pagination current={query.data.page} total={query.data.total} pageSize={query.data.page_size}
          showSizeChanger={false} onChange={(nextPage) => searchProducts(keyword, nextPage)} />
      </footer>}
    </section>
    {creating && <ProductEditor token={token} currency={store.currency}
      onClose={() => setCreating(false)} onSaved={(sku) => {
        setCreating(false);
        if (keyword === sku && page === 1) void query.refresh();
        else searchProducts(sku, 1);
      }} />}
    <Modal open={!!target} title={delisting ? '下架商品' : '上架商品'} okText={delisting ? '确认下架' : '确认上架'}
      okButtonProps={{ danger: delisting }} confirmLoading={changing} cancelText="取消"
      onCancel={() => { if (!changing) setTarget(undefined); }} onOk={() => void changeStatus()}>
      <p>{target?.title}</p>
      <p>{delisting ? '下架后，买家将无法查看或购买该商品。历史订单继续保留。' : '上架后，商品会显示在可配送地区的买家商城。'}</p>
      {statusError && <Alert type="error" showIcon message={statusError} />}
    </Modal>
    {productId && <ProductDetail key={productId} id={productId} product={rows.find((row) => row.id === productId)}
      token={token} onClose={closeDetails} onSaved={() => void query.refresh()} />}
  </PageContainer>;
}

const MATERIAL = [
  ['description', '商品描述'], ['specifications', '规格参数'], ['usage', '使用与保养'], ['faq', '常见问题'],
] as const;
type MaterialKey = typeof MATERIAL[number][0];
type ListingForm = { title: string; internal_sku: string; category_id: string; price_amount: string } &
  Partial<Record<MaterialKey, string>>;
type ListingDetails = {
  product: OpsProductSummary;
  category?: { id: string; name: string };
  capacity_ml?: number | null;
  updated_at: string;
  version: number | null;
  source: string | null;
  content: Partial<Record<MaterialKey, unknown>>;
};

function ProductEditor({ token, currency, details, onClose, onSaved }: {
  token: string; currency?: string; details?: ListingDetails; onClose: () => void; onSaved: (sku: string) => void;
}) {
  const [form] = Form.useForm<ListingForm>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [drafting, setDrafting] = useState<'write' | 'polish'>();
  const [review, setReview] = useState<{ text: string; error?: boolean }>();
  const [file, setFile] = useState<File>();
  const [preview, setPreview] = useState('');
  const [removed, setRemoved] = useState(false);
  const picker = useRef<HTMLInputElement>(null);
  const uploaded = useRef<{ file: File; id: string }>(null);
  const attempt = useRef<{ key: string; fingerprint: string }>(null);
  const locked = useRef(false);
  const generating = useRef(false);
  const categories = useLogisticsQuery(useCallback(() =>
    details ? Promise.resolve({ items: [] }) :
      employeeRequest<{ items: { id: string; name: string }[] }>('/ops/products/categories', token), [token, details]));

  useEffect(() => {
    if (!file) { setPreview(''); return; }
    const url = URL.createObjectURL(file);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);

  async function draftDescription(action: 'write' | 'polish') {
    if (generating.current || locked.current) return;
    const title = String(form.getFieldValue('title') ?? '').trim();
    const original = String(form.getFieldValue('description') ?? '');
    if (!title || (action === 'polish' && !original.trim())) {
      setReview({ error: true, text: !title ? '请先填写商品名称。' : '请先填写一段商品描述再润色。' });
      return;
    }
    generating.current = true;
    setDrafting(action);
    setReview(undefined);
    try {
      const result = await employeeRequest<{ description: string }>('/ops/products/copy-draft', token, {
        method: 'POST', body: { title, action, ...(action === 'polish' ? { facts: original } : {}) }, timeoutMs: 32_000,
      });
      if (String(form.getFieldValue('title') ?? '').trim() === title && (form.getFieldValue('description') ?? '') === original) {
        form.setFieldValue('description', result.description);
        setReview({ text: '已填入 AI 文案，可在保存前继续修改。' });
      } else {
        setReview({ text: '商品名称或描述已改变，请重新生成。' });
      }
    } catch (cause) {
      setReview({ error: true, text: cause instanceof ApiError ? cause.message : '暂时无法生成文案，请重试。' });
    } finally {
      generating.current = false;
      setDrafting(undefined);
    }
  }

  function chooseFile(chosen?: File) {
    if (!chosen) return;
    if (chosen.size > 5 * 1024 * 1024) {
      setError('商品图片不能超过 5 MB。');
      return;
    }
    setError('');
    setFile(chosen);
    setRemoved(false);
  }

  async function publish(fields: ListingForm) {
    if (locked.current || generating.current) return;
    locked.current = true;
    setBusy(true);
    setError('');
    try {
      if (file && uploaded.current?.file !== file) {
        const result = await employeeRequest<{ id: string }>('/ops/products/images', token, { method: 'POST', body: file });
        uploaded.current = { file, id: result.id };
      }
      const image = file && uploaded.current ? { image_id: uploaded.current.id } : removed ? { image_url: '' } : {};
      const material = Object.fromEntries(MATERIAL.flatMap(([key]) =>
        fields[key] === undefined ? [] : [[key, fields[key]]]));
      const common = { title: fields.title.trim(), ...material, ...image };
      const payload = details ? { ...common, expected_updated_at: details.updated_at } : {
        ...common, category_id: fields.category_id, internal_sku: fields.internal_sku.trim(), price_amount: fields.price_amount,
      };
      const fingerprint = JSON.stringify(payload);
      if (attempt.current?.fingerprint !== fingerprint) {
        attempt.current = { fingerprint, key: newIdempotencyKey(details ? 'product-edit' : 'product-create') };
      }
      const path = details ? '/ops/products/' + details.product.id : '/ops/products';
      await employeeRequest(path, token, { method: details ? 'PATCH' : 'POST', body: payload, idempotencyKey: attempt.current.key });
      onSaved(details?.product.internal_sku ?? fields.internal_sku.trim());
    } catch (cause) {
      setError(cause instanceof ApiError ? cause.message : '商品保存失败，请重试。');
    } finally {
      locked.current = false;
      setBusy(false);
    }
  }

  const image = (file && preview) || (!removed ? safeProductImage(details?.product.image_url) : undefined);
  const initial = details ? { title: details.product.title, ...Object.fromEntries(
    MATERIAL.flatMap(([key]) => typeof details.content[key] === 'string' ? [[key, details.content[key]]] : []),
  ) } : undefined;
  return <Modal open title={details ? '编辑商品资料' : '上架新品'} width={620}
    okText={details ? '保存资料' : '确认上架'} cancelText="取消" confirmLoading={busy}
    okButtonProps={{ disabled: !!drafting || (!details && !categories.data?.items.length) }}
    onOk={() => form.submit()} onCancel={() => { if (!busy) onClose(); }}>
    {categories.error && <Alert type="error" title={categories.error}
      action={<Button size="small" onClick={() => void categories.refresh()}>重试</Button>} />}
    <Form form={form} layout="vertical" initialValues={initial} disabled={busy} onFinish={(value) => void publish(value)}>
      <Form.Item name="title" label="商品名称" rules={[{ required: true, whitespace: true, message: '请输入商品名称' }]}>
        <Input maxLength={200} />
      </Form.Item>
      {!details && <>
        <Form.Item name="internal_sku" label="SKU" rules={[{ required: true, pattern: /^\S+$/, message: '请输入无空格的 SKU' }]}>
          <Input maxLength={64} />
        </Form.Item>
        <Form.Item name="category_id" label="商品类目" rules={[{ required: true, message: '请选择商品类目' }]}>
          <Select loading={categories.loading} options={categories.data?.items.map((row) => ({ value: row.id, label: row.name }))} />
        </Form.Item>
        <Form.Item name="price_amount" label={currency ? '销售价格 · ' + currency : '销售价格'}
          rules={[{ required: true, message: '请输入销售价格' }]}>
          <InputNumber className="w-full" min={0.01} max={9999999999.99} precision={2} stringMode />
        </Form.Item>
      </>}
      <Form.Item label="商品图片">
        <div className="sf-catalog-image-picker">
          <span className="sf-catalog-image-preview">
            {image ? <img src={image} alt="商品图片预览" /> : <PictureOutlined aria-hidden />}
          </span>
          <div className="sf-catalog-image-controls">
            <input ref={picker} type="file" aria-label="选择商品图片" accept="image/jpeg,image/png,image/webp"
              className="sf-catalog-file-input" hidden disabled={busy}
              onChange={(event) => { chooseFile(event.currentTarget.files?.[0]); event.currentTarget.value = ''; }} />
            <div className="sf-catalog-image-actions">
              <Button icon={<UploadOutlined />} onClick={() => picker.current?.click()}>
                {image ? '更换图片' : '选择图片'}
              </Button>
              {image && <Button type="text" danger onClick={() => { setFile(undefined); setRemoved(true); }}>移除图片</Button>}
            </div>
            <small>{file?.name ?? 'JPG、PNG 或 WebP，最大 5 MB'}</small>
          </div>
        </div>
      </Form.Item>
      <Form.Item name="description" label="商品描述" className="mb8">
        <Input.TextArea rows={4} maxLength={4000} placeholder="输入描述后可润色，也可以根据商品名称帮写" />
      </Form.Item>
      <div className="row gap8 wrap mb14">
        <Button onClick={() => void draftDescription('write')} loading={drafting === 'write'} disabled={drafting === 'polish'}>AI 帮写</Button>
        <Button onClick={() => void draftDescription('polish')} loading={drafting === 'polish'} disabled={drafting === 'write'}>AI 润色</Button>
      </div>
      {review && <Alert className="mb14" type={review.error ? 'error' : 'info'} showIcon title={review.text} />}
      <details open={details ? true : undefined}>
        <summary className="mb8">更多商品资料</summary>
        {MATERIAL.slice(1).map(([name, label]) => <Form.Item key={name} name={name} label={label}>
          <Input.TextArea rows={2} maxLength={4000} />
        </Form.Item>)}
      </details>
    </Form>
    {error && <Alert type="error" showIcon title={error} />}
  </Modal>;
}

function ProductIdentity({ product }: { product: OpsProductSummary }) {
  const source = safeProductImage(product.image_url);
  return <div className="sf-catalog-identity">
    <span className="sf-catalog-thumbnail">
      {source ? <img src={source} alt="" loading="lazy" referrerPolicy="no-referrer" /> : <ShoppingOutlined />}
    </span>
    <span><b>{product.title}</b><small>{product.internal_sku}</small></span>
  </div>;
}

function ProductDetail({ id, product, token, onClose, onSaved }: {
  id: string; product?: OpsProductSummary; token: string; onClose: () => void; onSaved: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const query = useLogisticsQuery(useCallback(async (): Promise<ListingDetails> => {
    if (!isMockMode) return employeeRequest<ListingDetails>('/ops/products/' + id, token);
    const current = await knowledgeApi.productContent(token, id);
    if (!product) throw new ApiError(404, 'NOT_FOUND', '商品不存在');
    return { product, version: Number(current.version) || null, source: typeof current.source === 'string' ? current.source : null,
      content: (current.content ?? {}) as ListingDetails['content'], updated_at: '' };
  }, [token, id, product]));
  const data = query.data;
  const fields = MATERIAL.filter(([key]) => data?.content[key]);
  return <Drawer open title="商品资料" size={600} onClose={onClose}
    extra={data && !isMockMode && data.product.status !== 'archived' &&
      <div className="row gap8 wrap">
        {data.product.status === 'active' && <KnowledgeProbe key={data.updated_at} token={token} productId={id} />}
        <Button type="primary" onClick={() => setEditing(true)}>编辑资料</Button>
      </div>}>
    {!data ? <LogisticsFeedback query={query} title="商品资料" /> : <>
      <div className="sf-catalog-detail-heading">
        <ProductIdentity product={data.product} />
        <dl className="sf-catalog-detail-meta">
          <div><dt>商品类目</dt><dd>{data.category?.name ?? '—'}</dd></div>
          <div><dt>销售价格</dt><dd>{formatMoney(data.product.price)}</dd></div>
          <div><dt>上架状态</dt><dd>{{ active: '在售', draft: '草稿', inactive: '已下架', archived: '已归档' }[data.product.status ?? 'draft'] ?? data.product.status}</dd></div>
          <div><dt>所属店铺</dt><dd>{data.product.store?.name ?? '—'}</dd></div>
          {data.capacity_ml && <div><dt>容量</dt><dd>{data.capacity_ml} mL</dd></div>}
          {data.version && <div><dt>资料版本</dt><dd>v{data.version}</dd></div>}
          {data.source && <div><dt>资料来源</dt><dd>{{ demo: '预置商品资料', manual: '店铺维护', imported: '已导入资料' }[data.source] ?? data.source}</dd></div>}
        </dl>
      </div>
      <section className="sf-catalog-content" aria-label="商品内容">
        <h2>商品内容</h2>
        {fields.length ? <dl>
          {fields.map(([key, label]) => <div key={key}><dt>{label}</dt><dd><KnowledgeValue value={data.content[key]} /></dd></div>)}
        </dl> : <p className="dim">可在「编辑资料」补充商品描述、规格与使用说明。</p>}
      </section>
      {editing && <ProductEditor token={token} details={data} onClose={() => setEditing(false)} onSaved={() => {
        setEditing(false);
        void query.refresh();
        onSaved();
      }} />}
    </>}
  </Drawer>;
}

function KnowledgeValue({ value }: { value: unknown }) {
  if (value == null || value === '') return <span>—</span>;
  return typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean'
    ? <span className="sf-knowledge-value">{String(value)}</span>
    : <pre className="sf-knowledge-value">{JSON.stringify(value, null, 2)}</pre>;
}
