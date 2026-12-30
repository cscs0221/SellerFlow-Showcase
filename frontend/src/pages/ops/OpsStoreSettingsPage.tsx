import { ReloadOutlined, ShopOutlined, SwapOutlined } from '@ant-design/icons';
import { Alert, Button, Form, Input, InputNumber, Modal, Select, Space, Table, Tabs, Tag } from 'antd';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, isMockMode } from '../../api/client';
import { employeeRequest } from '../../api/employeeRequest';
import { inventoryApi } from '../../api/opsProcurement';
import { newIdempotencyKey } from '../../api/idempotency';
import { StateFeedback } from '../../components/StateFeedback';
import { LogisticsFeedback, useLogisticsQuery } from './LogisticsCommon';
import { formatQueryTime as formatDateTime } from '../buyer/buyerHomeUtils';
import { Link, Navigate } from 'react-router-dom';
import { useAuth } from '../../auth/AuthContext';
import { getCurrentStore } from '../../auth/permissions';
import { PageContainer } from '../../components/PageContainer';
import { formatMoney } from './procurementUtils';

const RULES = [
  { key: 'discount', name: '优惠规则' },
  { key: 'after_sales', name: '售后政策' },
  { key: 'sla', name: '服务 SLA' },
] as const;

type RuleKind = typeof RULES[number]['key'];
type RuleProduct = { id: string; title: string; internal_sku: string };
type Config = Record<string, string | number | string[] | undefined>;
type RuleVersion = {
  id: string; version: number; status: string; config: Config; products?: RuleProduct[]; reason: string | null;
  created_by: string | null; created_at: string; effective_from: string | null; effective_to: string | null;
};
type RuleList = { active: RuleVersion | null; active_rules?: RuleVersion[]; pending_rules?: RuleVersion[]; versions: RuleVersion[] };

const LABELS: Record<string, string> = {
  title: '政策名称', terms: '适用范围、退换条件与例外', application_days: '申请期限（天）', refund_limit: '退款上限',
  type: '优惠类型', value: '优惠值', min_subtotal: '满多少金额', min_quantity: '满多少件',
  max_discount: '优惠上限', currency: '销售币种', first_response_hours: '首次响应时限（小时）', resolution_hours: '解决时限（小时）',
};

const POLICY_EXAMPLES: Partial<Record<RuleKind, { config: Config; reason: string }>> = {
  after_sales: {
    config: {
      title: '杯壶商品售后政策', application_days: 30,
      terms: '适用于本店在售杯壶。到货破损、缺件或错发时，请在签收后 30 天内从订单详情提交售后，说明情况并保留商品和包装供核对。\n核实后根据情况安排补发、换货或退款。退款按该商品的实付金额核算。',
    },
    reason: '明确杯壶商品到货破损、缺件和错发的处理方式。',
  },
  sla: {
    config: { first_response_hours: 4, resolution_hours: 48 },
    reason: '统一客服工单的首次响应时间和处理时限。',
  },
};

export function OpsStoreSettingsPage() {
  const { employee } = useAuth();
  const store = employee && getCurrentStore(employee.profile);
  if (!employee) return null;
  if (!store) return <Navigate to="/ops/stores" replace state={{ returnTo: '/ops/settings' }} />;
  const isAdmin = employee.profile.role === 'store_admin';

  return <PageContainer title="店铺设置与规则"
    actions={<Link className="btn" to="/ops/stores"><SwapOutlined /> 切换店铺</Link>}>
    <section className="card sf-settings-store" aria-label="当前店铺">
      <div className="sf-settings-store-identity">
        <span className="sf-ops-panel-icon"><ShopOutlined /></span>
        <div><h2>{store.name}</h2><small>店铺编号 {store.code} · {isAdmin ? '店铺管理员' : '运营只读规则'}</small></div>
      </div>
      <dl className="sf-settings-store-facts">
        <div><dt>站点</dt><dd>{store.site ?? '—'}</dd></div>
        <div><dt>销售币种</dt><dd>{store.currency ?? '—'}</dd></div>
        <div><dt>业务时区</dt><dd>{store.timezone ?? '—'}</dd></div>
      </dl>
    </section>

    <section className="card sf-settings-rules" aria-label="店铺规则">
      <Tabs items={RULES.map(({ key, name }) => ({
        key, label: name,
        children: <RulePanel key={store.id + key} kind={key} name={name} token={employee.token}
          currency={store.currency} isAdmin={isAdmin && !isMockMode} />,
      }))} />
    </section>
  </PageContainer>;
}

function RulePanel({ kind, name, token, currency, isAdmin }: {
  kind: RuleKind; name: string; token: string; currency?: string; isAdmin: boolean;
}) {
  const path = '/ops/store-policies/' + kind;
  const query = useLogisticsQuery(useCallback(() => isMockMode ? Promise.resolve<RuleList>({ active: null, versions: [] })
    : employeeRequest<RuleList>(path, token), [path, token]), kind === 'discount' && !isMockMode ? 15000 : undefined);
  const [form] = Form.useForm();
  const [editor, setEditor] = useState<'draft' | RuleVersion>();
  const [preview, setPreview] = useState<RuleVersion>();
  const [disabling, setDisabling] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const inFlight = useRef(false);
  const attempt = useRef<{ key: string; fingerprint: string } | null>(null);
  const active = query.data?.active;
  const versions = query.data?.versions ?? [];
  const activeRules = query.data?.active_rules ?? (active ? [active] : []);
  const isDiscount = kind === 'discount';
  const latestDraft = versions.find((row) => row.status === 'draft');

  useEffect(() => {
    if (!isDiscount || isMockMode) return;
    const reload = () => { void query.refresh(true); };
    window.addEventListener('focus', reload);
    return () => window.removeEventListener('focus', reload);
  }, [isDiscount, query.refresh]);

  function openEditor(mode: 'draft' | RuleVersion, example = false, stop = false) {
    setError('');
    setDisabling(stop);
    setEditor(mode);
    form.resetFields();
    if (mode === 'draft') {
      const defaults = kind === 'discount' ? { type: 'fixed', scope: 'store' } : {};
      form.setFieldsValue(example ? POLICY_EXAMPLES[kind] : { config: { ...defaults, ...(!isDiscount ? (latestDraft ?? active)?.config : {}) } });
    }
  }

  async function save(values: { config?: Config; reason?: string }) {
    if (!editor || inFlight.current) return;
    const target = editor === 'draft' ? path + '/drafts' : path + '/' + editor.id + (disabling ? '/disable' : '/publish');
    const fields = { ...values.config };
    delete fields.currency;
    if (fields.scope !== 'products') delete fields.product_ids;
    for (const key of Object.keys(fields)) {
      if (fields[key] == null || fields[key] === '') delete fields[key];
    }
    const body = editor === 'draft' ? { config: fields, ...(isDiscount ? {} : { reason: values.reason }) }
      : isDiscount ? {} : { reason: values.reason, expected_active_version: active?.version ?? 0 };
    const fingerprint = JSON.stringify([target, body]);
    if (attempt.current?.fingerprint !== fingerprint) {
      attempt.current = { fingerprint, key: newIdempotencyKey('store-policy') };
    }
    inFlight.current = true;
    setBusy(true);
    setError('');
    try {
      await employeeRequest(target, token, { method: 'POST', body, idempotencyKey: attempt.current.key });
      setEditor(undefined);
      attempt.current = null;
      await query.refresh();
    } catch (cause) {
      setError(cause instanceof ApiError ? cause.message : '保存失败，请重试。');
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  return <div className="sf-settings-content">
    <div className="row-between wrap gap8 mb14">
      <h2>{isDiscount ? '当前生效优惠券' : '当前生效版本'}</h2>
      <Space wrap>
        {isDiscount && !isMockMode && <Button icon={<ReloadOutlined />} loading={query.loading}
          onClick={() => void query.refresh()}>刷新优惠规则</Button>}
        {isAdmin && query.data && <Button type="primary" onClick={() => openEditor('draft')}>
          {isDiscount ? '新建优惠券' : '新建草稿'}
        </Button>}
      </Space>
    </div>
    {isDiscount && <p className="f12 dim">可同时发布多张优惠券。同店结算自动使用减免金额最高的一张。</p>}
    {!query.data ? <LogisticsFeedback query={query} title={name} /> : activeRules.length
      ? <div className="sf-live-rule-list">{activeRules.map((rule) => <section className="sf-rule-summary" key={rule.id}>
        <div className="row-between wrap gap8">
          <div className="sf-rule-meta">
            {isDiscount && <b className="sf-live-rule-name">{rule.config.name || '店铺优惠'}</b>}
            <Tag color="green">v{rule.version} · 生效中</Tag>
            {rule.effective_from && <span>生效于 {formatDateTime(rule.effective_from)}</span>}
          </div>
          {isDiscount && isAdmin && <Button size="small" onClick={() => openEditor(rule, false, true)}>停用</Button>}
        </div>
        <RuleDetails rule={rule} kind={kind} />
      </section>)}</div>
      : <StateFeedback compact kind="empty" title={'暂无生效' + name}
        action={isAdmin && POLICY_EXAMPLES[kind] && <Button onClick={() => openEditor('draft', true)}>使用示例</Button>} />}
    {isDiscount && !isAdmin && !!query.data?.pending_rules?.length && <>
      <h2 className="mt14">待生效优惠券</h2>
      <div className="sf-live-rule-list">
        {query.data.pending_rules.map((rule) => <section key={rule.id} className="sf-rule-summary row-between wrap gap8">
          <div className="sf-rule-meta">
            <b className="sf-live-rule-name">{rule.config.name || '店铺优惠'}</b>
            <Tag>{rule.status === 'draft' ? '未发布' : '待生效'}</Tag>
            {rule.status !== 'draft' && rule.effective_from && <span>{formatDateTime(rule.effective_from)} 生效</span>}
          </div>
          <Button size="small" onClick={() => setPreview(rule)}>查看规则</Button>
        </section>)}
      </div>
    </>}
    {isAdmin && versions.length > 0 && <>
      <h2 className="mt14">版本记录</h2>
      <Table<RuleVersion> rowKey="id" size="small" dataSource={versions} pagination={{ pageSize: 6, hideOnSinglePage: true }}
        scroll={{ x: 580 }} columns={[
          { title: '版本', dataIndex: 'version', render: (version: number) => 'v' + version },
          ...(isDiscount ? [{ title: '优惠券', key: 'coupon', render: (_: unknown, row: RuleVersion) => row.config.name || '店铺优惠' }] : []),
          { title: '状态', dataIndex: 'status', render: (status: string) => ({ active: '生效中', draft: '草稿', expired: '已结束', disabled: '停用' }[status] ?? status) },
          { title: '创建人', dataIndex: 'created_by' },
          ...(isDiscount ? [{ title: '创建时间', key: 'created_at', render: (_: unknown, row: RuleVersion) => formatDateTime(row.created_at) }]
            : [{ title: '变更原因', dataIndex: 'reason' }]),
          { title: '操作', render: (_, row) => <Space>
            <Button size="small" onClick={() => setPreview(row)}>查看</Button>
            {row.status === 'draft' && (isDiscount || row.version > (active?.version ?? 0)) &&
              <Button size="small" type="primary" onClick={() => openEditor(row)}>发布</Button>}
          </Space> },
        ]} />
    </>}
    <Modal open={!!preview} title={preview ? name + ' v' + preview.version : name} width={680} footer={null} destroyOnHidden
      onCancel={() => setPreview(undefined)}>
      {preview && <div className="sf-rule-preview">
        <div className="sf-rule-meta">
          <span>创建于 {formatDateTime(preview.created_at)}</span>
          {preview.effective_from && <span>生效于 {formatDateTime(preview.effective_from)}</span>}
          {preview.effective_to && <span>结束于 {formatDateTime(preview.effective_to)}</span>}
        </div>
        <RuleDetails rule={preview} kind={kind} />
      </div>}
    </Modal>
    <Modal forceRender open={!!editor} title={disabling ? '停用优惠券' : editor === 'draft' ? (isDiscount ? '新建优惠券' : '新建' + name + '草稿') : '发布' + name}
      okText={disabling ? '确认停用' : editor === 'draft' ? '保存草稿' : '确认发布'} cancelText="取消" confirmLoading={busy}
      onCancel={() => { if (!busy) setEditor(undefined); }} onOk={() => form.submit()}>
      <Form name={`policy-${kind}`} form={form} layout="vertical" disabled={busy} onFinish={save}>
        {editor === 'draft' ? <RuleFields kind={kind} currency={currency} token={token}
          currentProducts={(latestDraft ?? active)?.products} /> : editor && <>
            <p>{disabling ? '停用后，该券立即退出试算和结算。' : 'v' + editor.version + ' 将立即生效。'}</p>
            {kind === 'discount' && <RuleDetails rule={editor} kind={kind} />}
          </>}
        {editor === 'draft' && POLICY_EXAMPLES[kind] && <Button type="link" className="mb14" onClick={() => openEditor('draft', true)}>
          填入示例
        </Button>}
        {!isDiscount && <Form.Item name="reason" label="变更原因" rules={[{ required: true, whitespace: true, message: '请填写变更原因' }]}>
          <Input.TextArea maxLength={500} rows={2} />
        </Form.Item>}
      </Form>
      {error && <Alert type="error" showIcon message={error} />}
    </Modal>
  </div>;
}

const DETAIL_FIELDS: Record<RuleKind, string[]> = {
  discount: ['name', 'scope', 'type', 'value', 'min_subtotal', 'min_quantity', 'max_discount', 'currency'],
  after_sales: ['title', 'application_days', 'refund_limit', 'currency'],
  sla: ['first_response_hours', 'resolution_hours'],
};

const DETAIL_LABELS: Record<string, string> = {
  name: '优惠券名称', scope: '适用范围', min_subtotal: '金额门槛', min_quantity: '件数门槛', application_days: '申请期限',
  first_response_hours: '首次响应时限', resolution_hours: '解决时限',
};

function ruleValue(field: string, config: Config) {
  const value = config[field];
  if (field === 'scope') return config.scope === 'products' ? '指定商品' : '全店商品';
  if (field === 'type') return value === 'fixed' ? '固定减免' : '按比例减免';
  if (field === 'value' && config.type === 'percentage') return String(value) + '%';
  if (field.endsWith('_hours')) return String(value) + ' 小时';
  if (field === 'application_days') return String(value) + ' 天';
  if (field === 'min_quantity') return '满 ' + String(value) + ' 件';
  if (['value', 'min_subtotal', 'max_discount', 'refund_limit'].includes(field) && typeof config.currency === 'string') {
    return formatMoney({ amount: String(value), currency: config.currency });
  }
  return value;
}

function RuleDetails({ rule, kind }: { rule: RuleVersion; kind: RuleKind }) {
  const config = rule.config;
  const fields = DETAIL_FIELDS[kind].filter((field) => field === 'scope' || (
    config[field] != null && (!['min_subtotal', 'min_quantity'].includes(field) || Number(config[field]) > 0)
  ));
  const productIds = kind === 'discount' && config.scope === 'products' && Array.isArray(config.product_ids)
    ? config.product_ids : [];
  const products = new Map(rule.products?.map((product) => [product.id, product]));

  return <div className="sf-rule-details">
    <dl className="sf-rule-fields">
      {fields.map((field) => <div key={field}>
        <dt>{DETAIL_LABELS[field] ?? LABELS[field]}</dt>
        <dd>{ruleValue(field, config)}</dd>
      </div>)}
    </dl>
    {kind === 'after_sales' && typeof config.terms === 'string' &&
      <section className="sf-rule-section"><h3>售后条款</h3><p>{config.terms}</p></section>}
    {productIds.length > 0 && <section className="sf-rule-section">
      <h3>适用商品</h3>
      <ul className="sf-rule-products">{productIds.map((id) => {
        const product = products.get(id);
        return <li key={id}><b>{product?.title ?? '商品已不可用'}</b>
          {product && <small>{product.internal_sku}</small>}</li>;
      })}</ul>
    </section>}
  </div>;
}

function DiscountProductPicker({ token, currentProducts }: { token: string; currentProducts?: RuleProduct[] }) {
  const [search, setSearch] = useState('');
  const [keyword, setKeyword] = useState('');
  const [known, setKnown] = useState<RuleProduct[]>(currentProducts ?? []);
  useEffect(() => {
    const timer = window.setTimeout(() => setKeyword(search.trim()), 200);
    return () => window.clearTimeout(timer);
  }, [search]);
  const query = useLogisticsQuery(useCallback(() => inventoryApi.getProducts(token, {
    status: 'active', page_size: 40, keyword: keyword || undefined,
  }), [token, keyword]));
  const current = query.data?.items ?? [];
  const byId = new Map([...known, ...current].map((item) => [item.id, item]));
  return <>
    <Form.Item name={['config', 'product_ids']} label="适用商品" preserve={false}
      rules={[{ required: true, type: 'array', min: 1, message: '请至少选择一件适用商品' }]}>
      <Select mode="multiple" placeholder="搜索本店商品名或 SKU" maxCount={500}
        showSearch={{ filterOption: false, onSearch: setSearch }} loading={query.loading}
        notFoundContent={query.loading ? '正在查询商品' : '暂无匹配的在售商品'}
        options={current.map((item) => ({ value: item.id, label: `${item.title} · ${item.internal_sku}` }))}
        labelRender={({ value, label }) => {
          const item = byId.get(String(value));
          return item ? `${item.title} · ${item.internal_sku}` : label ?? '商品已不可用';
        }}
        onSelect={(id) => {
          const product = current.find((item) => item.id === id);
          if (product) setKnown((items) => [...items.filter((item) => item.id !== id), product]);
        }} />
    </Form.Item>
    {query.error && <Alert type="error" showIcon message={query.error}
      action={<Button size="small" onClick={() => void query.refresh()}>重试</Button>} />}
  </>;
}

function RuleFields({ kind, currency, token, currentProducts }: {
  kind: RuleKind; currency?: string; token: string; currentProducts?: RuleProduct[];
}) {
  const form = Form.useFormInstance();
  const scope = Form.useWatch(['config', 'scope'], form);
  const number = (field: string, required = false, decimal = false, min = 0, max?: number) =>
    <Form.Item name={['config', field]} label={LABELS[field]} rules={[{ required, message: '请填写' + LABELS[field] }]}>
      <InputNumber className="w-full" min={min} max={max} precision={decimal ? 2 : 0} stringMode={decimal} />
    </Form.Item>;
  if (kind === 'discount') return <>
    {currency && <p className="f12 dim">符合条件的商品会在结算时按 {currency} 自动减免。</p>}
    <Form.Item name={['config', 'name']} label="优惠券名称" rules={[{ required: true, whitespace: true, message: '请填写优惠券名称' }]}>
      <Input maxLength={80} placeholder="例如 通勤杯满 2 件减 3" />
    </Form.Item>
    <Form.Item name={['config', 'scope']} label="适用范围" rules={[{ required: true }]}>
      <Select options={[{ value: 'store', label: '全店商品' }, { value: 'products', label: '指定商品' }]} />
    </Form.Item>
    {scope === 'products' && <DiscountProductPicker token={token} currentProducts={currentProducts} />}
    <Form.Item name={['config', 'type']} label="优惠类型" rules={[{ required: true }]}>
      <Select options={[{ value: 'fixed', label: '固定减免' }, { value: 'percentage', label: '按比例减免（%）' }]} />
    </Form.Item>
    {number('value', true, true, 0.01)}
    <details className="mb14" open={Number(form.getFieldValue(['config', 'min_subtotal'])) > 0 ||
      Number(form.getFieldValue(['config', 'min_quantity'])) > 0 || Number(form.getFieldValue(['config', 'max_discount'])) > 0}>
      <summary>使用门槛和优惠上限（选填）</summary>
      <p className="f12 dim mt12">门槛按适用商品计算。金额和件数都填写时，须同时满足。</p>
      {number('min_subtotal', false, true)}
      {number('min_quantity', false, false, 0, 100000)}
      {number('max_discount', false, true)}
    </details>
  </>;
  if (kind === 'after_sales') return <>
    <Form.Item name={['config', 'title']} label="政策名称" rules={[{ required: true, whitespace: true }]}>
      <Input maxLength={120} />
    </Form.Item>
    {number('application_days', false, false, 1, 730)}
    {number('refund_limit', false, true)}
    <Form.Item name={['config', 'terms']} label={LABELS.terms} rules={[{ required: true, whitespace: true }]}>
      <Input.TextArea rows={4} maxLength={4000} />
    </Form.Item>
  </>;
  return <>
    <p className="f12 dim">按工单创建后的自然小时计时。</p>
    {number('first_response_hours', true, false, 1, 8760)}
    {number('resolution_hours', true, false, 1, 8760)}
  </>;
}
