import { Alert, Button, DatePicker, Form, Input, InputNumber, Modal, Select } from 'antd';
import { useCallback, useState } from 'react';
import type { Dayjs } from 'dayjs';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { logisticsApi } from '../../api/logistics';
import type { ShipmentCreateRequest } from '../../api/logisticsTypes';
import { inventoryApi } from '../../api/opsProcurement';
import type { Shipment } from '../../api/opsProcurementTypes';
import type { EmployeeStore } from '../../api/types';
import { useAuth } from '../../auth/AuthContext';
import { getCurrentStore } from '../../auth/permissions';
import { PageContainer } from '../../components/PageContainer';
import { StateFeedback } from '../../components/StateFeedback';
import { LogisticsCard, LogisticsFeedback, PendingLogisticsWrite, useLogisticsQuery, useLogisticsWrite } from './LogisticsCommon';
import { logisticsQty } from './logisticsUtils';

interface ShipmentFields {
  productId: string;
  quantity: number;
  batch: string;
  channel: string;
  route: string;
  etaDate: Dayjs;
}

export function OpsShipmentCreatePage() {
  const { employee } = useAuth();
  const [params] = useSearchParams();
  const store = employee && getCurrentStore(employee.profile);
  if (!employee || !store) return null;
  return <ShipmentForm key={store.id} token={employee.token}
    userId={employee.profile.id} store={store} productId={params.get('product_id') ?? undefined} />;
}

function ShipmentForm({ token, userId, store, productId }: {
  token: string; userId: string; store: EmployeeStore; productId?: string;
}) {
  const [form] = Form.useForm<ShipmentFields>();
  const [preview, setPreview] = useState<{ payload: ShipmentCreateRequest; sku: string }>();
  const navigate = useNavigate();
  const inventory = useLogisticsQuery(useCallback(() => inventoryApi.getBalances(token), [token]));
  const write = useLogisticsWrite(`${userId}.${store.id}.shipment`,
    (body: ShipmentCreateRequest, key) => logisticsApi.createShipment(token, body, key),
    inventory.refresh);
  const selected = Form.useWatch('productId', form);
  const balance = inventory.data?.items.find((item) => item.product_id === selected);

  function review(values: ShipmentFields) {
    if (!balance || inventory.loading) return;
    write.setError('');
    setPreview({
      sku: balance.product?.internal_sku ?? balance.product_id,
      payload: {
        channel: values.channel.trim(), route: values.route.trim(), eta_date: values.etaDate.format('YYYY-MM-DD'),
        lines: [{ product_id: balance.product_id, batch_no: values.batch.trim(), quantity: values.quantity }],
      },
    });
  }

  async function finish(request?: Promise<Shipment | undefined>) {
    const shipment = await request;
    if (shipment?.id) {
      navigate(`/ops/logistics/${encodeURIComponent(shipment.id)}`, { replace: true });
    }
  }

  return <PageContainer title="创建发运计划" description={store.name}
    actions={<Link className="btn" to="/ops/logistics">返回货件列表</Link>}>
    {write.pending && <PendingLogisticsWrite {...write} replay={() => void finish(write.replay())} />}
    {write.error && !preview && <Alert className="mb14" showIcon type="error" title={write.error} />}
    <LogisticsCard title="货件信息"
      extra={<Button size="small" loading={inventory.loading} onClick={() => void inventory.refresh()}>刷新库存</Button>}>
      {!inventory.data ? <LogisticsFeedback query={inventory} title="国内库存" />
        : inventory.data.items.length === 0 ? <StateFeedback kind="empty" compact title="暂无国内库存"
          description="可先在采购管理中登记收货。" action={<Link to="/ops/purchase?tab=orders">打开采购管理</Link>} />
        : <Form form={form} layout="vertical" initialValues={{ productId }} onFinish={review}
          disabled={write.busy || !!write.pending || inventory.loading}>
          <div className="sf-logistics-fields">
            <Form.Item name="productId" label="国内库存 SKU" rules={[{ required: true, message: '请选择 SKU' }]}>
              <Select showSearch optionFilterProp="label" placeholder="选择国内库存"
                options={inventory.data.items.map((item) => ({
                  value: item.product_id,
                  label: `${item.product?.internal_sku ?? item.product_id} · 可调拨 ${logisticsQty(item.available_qty)} 件`,
                }))} />
            </Form.Item>
            <Form.Item name="quantity" label="计划发运（件）"
              rules={[{ required: true, type: 'integer', min: 1, message: '请输入正整数' }]}>
              <InputNumber className="sf-logistics-input" min={1} max={2147483647} />
            </Form.Item>
            <Form.Item name="batch" label="发运批次" rules={[{ required: true, whitespace: true, message: '请输入发运批次' }]}>
              <Input maxLength={64} placeholder="输入库内批次或本次发运批次" />
            </Form.Item>
            <Form.Item name="channel" label="渠道" rules={[{ required: true, whitespace: true, message: '请输入渠道' }]}>
              <Input maxLength={64} placeholder="如海运" />
            </Form.Item>
            <Form.Item name="route" label="路线" rules={[{ required: true, whitespace: true, message: '请输入路线' }]}>
              <Input maxLength={120} placeholder="如深圳 → 法兰克福" />
            </Form.Item>
            <Form.Item name="etaDate" label="预计可用日期" rules={[{ required: true, message: '请选择预计可用日期' }]}>
              <DatePicker className="sf-logistics-input" format="YYYY-MM-DD" placeholder="选择预计可用日期" />
            </Form.Item>
          </div>
          <Button htmlType="submit" type="primary">核对计划</Button>
        </Form>}
    </LogisticsCard>
    <Modal title="核对发运计划" open={!!preview && !write.pending} okText="创建货件" onCancel={() => setPreview(undefined)}
      confirmLoading={write.busy} cancelButtonProps={{ disabled: write.busy }} closable={!write.busy}
      mask={{ closable: false }} keyboard={!write.busy}
      onOk={() => { if (preview) void finish(write.submit(preview.payload)); }}>
      {preview && <>
        <div className="sumline"><span>SKU / 批次</span><b>{preview.sku} / {preview.payload.lines[0].batch_no}</b></div>
        <div className="sumline"><span>计划发运</span><b>{preview.payload.lines[0].quantity} 件</b></div>
        <div className="sumline"><span>渠道 / 路线</span><b>{preview.payload.channel} / {preview.payload.route}</b></div>
        <div className="sumline"><span>预计可用日期</span><b>{preview.payload.eta_date}</b></div>
        <p className="f12 dim mt12">创建后，可在货件详情登记实际发运和接收数量。</p>
        {write.error && <Alert className="mt12" type="error" title={write.error} showIcon />}
      </>}
    </Modal>
  </PageContainer>;
}
