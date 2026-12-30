import { Alert, Button, Form, Input, InputNumber, Modal, Select, Table } from 'antd';
import { useCallback, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { logisticsApi } from '../../api/logistics';
import type { ReceiptRequest, ReceiptResult } from '../../api/logisticsTypes';
import { procurementApi } from '../../api/opsProcurement';
import type { PurchaseReceipt } from '../../api/opsProcurementTypes';
import type { EmployeeStore } from '../../api/types';
import { useAuth } from '../../auth/AuthContext';
import { getCurrentStore } from '../../auth/permissions';
import { PageContainer } from '../../components/PageContainer';
import { StateFeedback } from '../../components/StateFeedback';
import { LogisticsCard, LogisticsFeedback, PendingLogisticsWrite, useLogisticsQuery, useLogisticsWrite } from './LogisticsCommon';
import { canReceiveOrder, discrepancyLabels, localDateTimeInput, logisticsDate, logisticsQty, logisticsSource } from './logisticsUtils';

interface ReceiptFields {
  lineId: string;
  quantity: number;
  batch: string;
  receivedAt: string;
}

interface ReceiptPreview {
  payload: ReceiptRequest;
  sku: string;
  outstanding?: number;
  over: number;
}

export function OpsPurchaseReceiptsPage() {
  const { employee } = useAuth();
  const { orderId } = useParams();
  const store = employee && getCurrentStore(employee.profile);
  if (!employee || !store || !orderId) return null;
  return <PurchaseReceipts key={`${employee.token}:${store.id}:${orderId}`}
    token={employee.token} userId={employee.profile.id} store={store} orderId={orderId} />;
}

function PurchaseReceipts({ token, userId, store, orderId }: {
  token: string; userId: string; store: EmployeeStore; orderId: string;
}) {
  const [form] = Form.useForm<ReceiptFields>();
  const [page, setPage] = useState(1);
  const [preview, setPreview] = useState<ReceiptPreview | null>(null);
  const [reason, setReason] = useState('');
  const [lastResult, setLastResult] = useState<ReceiptResult>();
  const [initialTime] = useState(localDateTimeInput);
  const orderQuery = useLogisticsQuery(useCallback(
    () => procurementApi.getPurchaseOrderDetail(token, orderId), [token, orderId]));
  const receiptsQuery = useLogisticsQuery(useCallback(
    () => logisticsApi.listReceipts(token, orderId, page), [token, orderId, page]));
  async function refresh() {
    const loaded = await Promise.all([orderQuery.refresh(), receiptsQuery.refresh()]);
    return loaded.every(Boolean);
  }
  const write = useLogisticsWrite(`${userId}.${store.id}.receipt.${orderId}`,
    (body: ReceiptRequest, key) => logisticsApi.createReceipt(token, orderId, body, key), refresh);
  const selected = Form.useWatch('lineId', form);
  const order = orderQuery.data;
  const lines = order?.lines ?? [];
  const selection = lines.find((line) => line.id === selected);
  const canReceive = order && canReceiveOrder(order);
  const path = `/ops/purchase-orders/${encodeURIComponent(orderId)}`;

  function review(values: ReceiptFields) {
    const line = lines.find((item) => item.id === values.lineId);
    if (!line) return;
    const receivedAt = new Date(values.receivedAt);
    if (!Number.isFinite(receivedAt.getTime())) {
      form.setFields([{ name: 'receivedAt', errors: ['请输入有效的收货时间'] }]);
      return;
    }
    const outstanding = Number.isFinite(line.received_qty) ? Math.max(0, line.quantity - line.received_qty) : undefined;
    setReason('');
    write.setError('');
    setPreview({
      payload: { received_at: receivedAt.toISOString(), source: 'manual',
        lines: [{ purchase_order_line_id: line.id, quantity: values.quantity, batch_no: values.batch.trim() }] },
      sku: line.product?.internal_sku ?? line.product_id,
      outstanding, over: outstanding === undefined ? 0 : Math.max(0, values.quantity - outstanding),
    });
  }

  async function finish(request?: Promise<ReceiptResult | undefined>) {
    const result = await request;
    if (!result) return;
    setPreview(null);
    setLastResult(result);
    form.resetFields();
    form.setFieldValue('receivedAt', localDateTimeInput());
    if (page !== 1) setPage(1);
    await refresh();
  }

  return <PageContainer title="采购收货"
    description={`${order?.purchase_no ?? orderId} · ${store.name} · 国内仓`}
    actions={<><Link className="btn" to={path}>返回采购单</Link>
      <Button loading={orderQuery.loading || receiptsQuery.loading} onClick={() => void refresh()}>刷新记录</Button></>}>
    {!order ? <LogisticsFeedback query={orderQuery} title="采购明细" /> : <>
      {write.pending && <PendingLogisticsWrite {...write} replay={() => void finish(write.replay())} />}
      {write.error && <Alert className="mb14" showIcon type={write.pending ? 'warning' : 'error'} title={write.error} />}
      {lastResult && <Alert className="mb14" showIcon type={lastResult.status === 'posted' ? 'success' : 'info'}
        title={lastResult.status === 'posted' ? '收货已登记' : '收货已受理，等待状态更新'}
        description={`收货 ID ${lastResult.receipt_id} · ${lastResult.inventory_updated ? '接口已确认国内库存更新' : '国内库存更新尚未确认'}${lastResult.confirmation_id ? ` · 确认 ID ${lastResult.confirmation_id}` : ''}`} />}
      <LogisticsCard title="采购明细">
        <Table rowKey="id" size="small" dataSource={lines} pagination={false} scroll={{ x: 540 }}
          columns={[
            { title: 'SKU / 商品', render: (_, line) => <><b>{line.product?.internal_sku ?? line.product_id}</b>
              <div className="f11 dim">{line.product?.title}</div></> },
            { title: '采购数量', align: 'right', render: (_, line) => logisticsQty(line.quantity) },
            { title: '累计已收', align: 'right', render: (_, line) => logisticsQty(line.received_qty) },
            { title: '采购未收', align: 'right', render: (_, line) => Number.isFinite(line.received_qty)
              ? logisticsQty(Math.max(0, line.quantity - line.received_qty)) : '未知' },
          ]} locale={{ emptyText: '暂无采购明细' }} />
      </LogisticsCard>
      <LogisticsCard title="登记本批收货">
        {canReceive && lines.length > 0 ? <Form form={form} layout="vertical" onFinish={review}
          initialValues={{ receivedAt: initialTime }} disabled={write.busy || !!write.pending || orderQuery.loading}>
          <div className="sf-logistics-fields">
            <Form.Item name="lineId" label="采购明细" rules={[{ required: true, message: '请选择采购明细' }]}>
              <Select placeholder="选择 SKU" options={lines.map((line) => ({
                value: line.id, label: [line.product?.internal_sku ?? line.product_id, line.product?.title].filter(Boolean).join(' · '),
              }))} />
            </Form.Item>
            <Form.Item name="quantity" label="本次实收（件）" extra={selection && Number.isFinite(selection.received_qty)
              ? `当前未收 ${logisticsQty(Math.max(0, selection.quantity - selection.received_qty))} 件，超收需运营确认` : undefined}
              rules={[{ required: true, type: 'integer', min: 1, message: '请输入正整数' }]}>
              <InputNumber className="sf-logistics-input" min={1} max={2147483647} />
            </Form.Item>
            <Form.Item name="batch" label="收货批次"
              extra="国内仓用来区分每次到货、追踪发运来源的编号。同一采购明细分次收货时，每次使用不同批次。"
              rules={[{ required: true, whitespace: true, message: '请输入收货批次' }]}>
              <Input maxLength={64} placeholder="如 B-20261203-01" />
            </Form.Item>
            <Form.Item name="receivedAt" label="收货时间（设备时区）" rules={[{ required: true, message: '请选择收货时间' }]}>
              <Input type="datetime-local" />
            </Form.Item>
          </div>
          <Button type="primary" htmlType="submit">核对本批收货</Button>
        </Form> : <StateFeedback kind="empty" compact title="当前采购单无法登记收货" description="可查看以下历史收货记录。" />}
      </LogisticsCard>
      <LogisticsCard title="收货记录" extra={<span className="dim f11">时间 · {store.timezone ?? '店铺时区未返回'}</span>}>
        {receiptsQuery.data ? <Table<PurchaseReceipt> rowKey="id" size="small" dataSource={receiptsQuery.data.items}
          loading={receiptsQuery.loading} scroll={{ x: 830 }}
          pagination={{ current: page, pageSize: 20, total: receiptsQuery.data.total, onChange: setPage, showSizeChanger: false }}
          columns={[
            { title: '收货单', render: (_, record) => <><b className="mono">{record.receipt_no ?? record.id}</b>
              {record.confirmation_id && <div className="f11 dim">确认 {record.confirmation_id}</div>}</> },
            { title: '批次 / 实收 / 差异', render: (_, record) => record.lines?.length
              ? record.lines.map((line, index) => <div key={line.id ?? index}>
                {line.batch_no ?? '未知批次'} · {logisticsQty(line.quantity)} 件
                {line.discrepancy_type && ` · ${discrepancyLabels[line.discrepancy_type] ?? line.discrepancy_type}`}
                {!!line.over_receipt_qty && ` ${logisticsQty(line.over_receipt_qty)} 件`}
                {line.note && <div className="f11 dim">{line.note}</div>}

              </div>) : '明细未返回' },
            { title: '状态', render: (_, record) => ({ posted: '已入账', draft: '待入账', cancelled: '已取消' }[record.status ?? ''] ?? record.status ?? '未知') },
            { title: '实收时间', render: (_, record) => logisticsDate(record.received_at, store.timezone) },
            { title: '来源', render: (_, record) => logisticsSource(record.source) },
            { title: '登记人', render: (_, record) => record.created_by_employee_id ?? '未知' },
          ]} locale={{ emptyText: '暂无收货记录' }} /> : <LogisticsFeedback query={receiptsQuery} title="收货记录" />}
      </LogisticsCard>
    </>}
    <Modal open={!!preview && !write.pending} title={preview?.over ? '运营确认超收' : '确认本批收货'}
      onCancel={() => setPreview(null)} closable={!write.busy} mask={{ closable: false }} keyboard={!write.busy}
      cancelButtonProps={{ disabled: write.busy }} confirmLoading={write.busy}
      okText={preview?.over ? '确认超收并登记' : '确认登记'}
      okButtonProps={{ disabled: !!preview?.over && !reason.trim() || !canReceive || !!write.error }}
      onOk={() => {
        if (!preview || !canReceive || preview.over && !reason.trim()) return;
        const payload = preview.over ? { ...preview.payload, lines: preview.payload.lines.map((line) => ({
          ...line, over_receipt_reason: reason.trim(),
        })) } : preview.payload;
        void finish(write.submit(payload));
      }}>
      {preview && <><p>{order?.purchase_no} · {preview.sku}</p>
        <div className="sumline"><span>批次</span><b>{preview.payload.lines[0].batch_no}</b></div>
        <div className="sumline"><span>未收 / 本次实收</span><b>{logisticsQty(preview.outstanding)} / {preview.payload.lines[0].quantity} 件</b></div>
        <div className="sumline"><span>收货时间（店铺时区）</span><b>{logisticsDate(preview.payload.received_at, store.timezone)}</b></div>
        {!!preview.over && <div className="mt12">
          <Alert type="warning" showIcon title={`本批超收 ${preview.over} 件，需说明原因`} />
          <label className="sf-logistics-label" htmlFor="receipt-over-reason">超收原因</label>
          <Input.TextArea id="receipt-over-reason" rows={3} maxLength={500} value={reason} disabled={write.busy}
            onChange={(event) => setReason(event.target.value)} />
        </div>}
        {write.error && <Alert className="mt12" type="error" showIcon title={write.error} description="关闭确认卡后重新核对明细。" />}
      </>}
    </Modal>
  </PageContainer>;
}
