import { Alert, Button, DatePicker, Form, InputNumber, Modal, Table } from 'antd';
import dayjs, { type Dayjs } from 'dayjs';
import { useCallback, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { logisticsApi } from '../../api/logistics';
import type { ShipmentDetail, ShipmentQuantitiesRequest } from '../../api/logisticsTypes';
import { useAuth } from '../../auth/AuthContext';
import { getCurrentStore } from '../../auth/permissions';
import { PageContainer } from '../../components/PageContainer';
import { LogisticsCard, LogisticsFeedback, PendingLogisticsWrite, useLogisticsQuery, useLogisticsWrite } from './LogisticsCommon';
import { logisticsDate, logisticsQty, logisticsSource, milestoneLabels, shipmentStage } from './logisticsUtils';

interface QuantityFields {
  etaDate?: Dayjs;
  dispatchedOn?: Dayjs;
  availableOn?: Dayjs;
  lines: ShipmentQuantitiesRequest['lines'];
}

const quantityLabels = [
  { key: 'planned_qty', label: '计划' },
  { key: 'shipped_qty', label: '已发' },
  { key: 'received_qty', label: '接收' },
] as const;

export function OpsShipmentDetailPage() {
  const { shipmentId = '' } = useParams();
  const [params] = useSearchParams();
  const { employee } = useAuth();
  const store = employee && getCurrentStore(employee.profile);
  if (!employee || !store) return null;
  return <ShipmentDetailView key={`${store.id}:${shipmentId}`} shipmentId={shipmentId}
    token={employee.token} scope={`${employee.profile.id}.${store.id}`}
    timezone={store.timezone} editable={employee.profile.role === 'operations'} openEditor={params.get('edit') === '1'} />;
}

function ShipmentDetailView({ token, scope, timezone, editable, shipmentId, openEditor }: {
  token: string; scope: string; timezone?: string; editable: boolean; shipmentId: string; openEditor: boolean;
}) {
  const [editing, setEditing] = useState(openEditor);
  const details = useLogisticsQuery(useCallback(() => logisticsApi.getShipment(token, shipmentId), [token, shipmentId]));
  const timeline = useLogisticsQuery(useCallback(() => logisticsApi.getTimeline(token, shipmentId), [token, shipmentId]));
  const shipment = details.data;
  const events = timeline.data?.events ?? [];
  const write = useLogisticsWrite(`${scope}.${shipmentId}`,
    (payload: ShipmentQuantitiesRequest, key) => logisticsApi.updateQuantities(token, shipmentId, payload, key),
    refresh, 'shipment-quantities');
  const date = (value?: string) => logisticsDate(value, timezone);
  const canEdit = editable && shipment?.can_edit_quantities && Boolean(shipment.data_as_of);

  async function refresh() {
    return (await Promise.all([details.refresh(), timeline.refresh()])).every(Boolean);
  }

  async function finish(request?: Promise<ShipmentDetail | undefined>) {
    if (await request) {
      setEditing(false);
      await refresh();
    }
  }

  return <PageContainer title={shipment?.shipment_no ?? '货件详情'}
    description={shipment && [shipmentStage(shipment), shipment.channel, shipment.route].filter(Boolean).join(' · ')}
    actions={<><Link className="btn" to="/ops/logistics">返回货件列表</Link>
      <Button loading={details.loading || timeline.loading} onClick={() => void refresh()}>刷新</Button>
      {canEdit && <Button type="primary" disabled={!!write.pending || details.loading}
        onClick={() => { write.setError(''); setEditing(true); }}>更新数量</Button>}
    </>}>
    {!shipment ? <LogisticsFeedback query={details} title="货件详情" /> : <>
      {write.pending && <PendingLogisticsWrite {...write} replay={() => void finish(write.replay())} />}
      {write.error && !editing && <Alert className="mb14" showIcon type="error" title={write.error} />}
      <div className="grid g3 sf-logistics-kpis">
        {[
          { label: '计划发运', qty: shipment.planned_qty },
          { label: '累计已发', qty: shipment.shipped_qty },
          { label: '累计接收', qty: shipment.fba_received_qty },
        ].map(({ label, qty }) => <div className="kpi" key={label}>
          <div className="k-lab">{label}</div><div className="k-val">{logisticsQty(qty)}</div>
        </div>)}
      </div>
      <LogisticsCard title="商品明细" extra={<span className="f12 dim">预计可用 {date(shipment.eta_date)}</span>}>
        {(shipment.dispatched_on || shipment.available_on) && <div className="f12 dim mb12">
          {shipment.dispatched_on && <span>实际发运 {date(shipment.dispatched_on)}</span>}
          {shipment.dispatched_on && shipment.available_on && ' · '}
          {shipment.available_on && <span>实际海外可售 {date(shipment.available_on)}</span>}
        </div>}
        <Table rowKey={(line) => line.id ?? line.product_id} size="small" pagination={false}
          dataSource={shipment.lines ?? []} scroll={{ x: 560 }} columns={[
            { title: 'SKU', render: (_, line) => line.product?.internal_sku ?? line.product_id },
            { title: '批次', render: (_, line) => line.batch_no ?? '—' },
            { title: '计划', dataIndex: 'quantity', render: logisticsQty },
            { title: '已发', dataIndex: 'shipped_qty', render: logisticsQty },
            { title: '接收', dataIndex: 'received_qty', render: logisticsQty },
          ]} />
      </LogisticsCard>
      <LogisticsCard title="货件记录">
        {!timeline.data ? <LogisticsFeedback query={timeline} title="货件记录" />
          : events.length ? <ol className="timeline sf-logistics-events">
            {[...events].reverse().map((event) => <li className="tl-item done" key={event.id}>
              <b className="tl-title">{({
                quantity_update: '运营更新数量', pickup: '国内发运', exception: '物流异常',
                ...milestoneLabels,
              } as Record<string, string>)[event.event_type] ?? event.event_type}</b>
              <div className="tl-desc">{date(event.occurred_at)} · {logisticsSource(event.source)}
                {event.quantity != null && ` · ${logisticsQty(event.quantity)} 件`}</div>
              {typeof event.details?.note === 'string' && <div className="f12 dim">{event.details.note}</div>}
            </li>)}
          </ol> : <div className="dim">暂无更新记录</div>}
      </LogisticsCard>
      {!!shipment.fba_receipts?.length && <LogisticsCard title="历史 FBA 接收记录">
        <Table rowKey="id" size="small" pagination={false} dataSource={shipment.fba_receipts}
          scroll={{ x: 520 }} columns={[
            { title: '接收记录', render: (_, row) => row.receipt_no ?? row.id },
            { title: '接收时间', render: (_, row) => date(row.received_at) },
            { title: '接收数量', render: (_, row) => logisticsQty(row.total_received_qty) },
            { title: '数量差异', render: (_, row) => logisticsQty(row.difference_qty) },
          ]} />
      </LogisticsCard>}
      {canEdit && editing && !write.pending && <Modal title="更新货件数量" open okText="保存并同步库存"
        onCancel={() => setEditing(false)} confirmLoading={write.busy}
        okButtonProps={{ htmlType: 'submit', form: 'shipment-quantities', disabled: details.loading }}
        cancelButtonProps={{ disabled: write.busy }} closable={!write.busy} keyboard={!write.busy}
        mask={{ closable: false }}>
        <p className="f12 dim">填写累计数量。已发数量的变化会调整国内库存，接收数量的变化会调整 FBA 可售库存。</p>
        <Form<QuantityFields> key={shipment.data_as_of} id="shipment-quantities" layout="vertical"
          disabled={write.busy || details.loading}
          initialValues={{
            etaDate: shipment.eta_date ? dayjs(shipment.eta_date) : undefined,
            dispatchedOn: shipment.dispatched_on ? dayjs(shipment.dispatched_on) : undefined,
            availableOn: shipment.available_on ? dayjs(shipment.available_on) : undefined,
            lines: shipment.lines?.map((line) => ({
              line_id: line.id, planned_qty: line.quantity,
              shipped_qty: line.shipped_qty, received_qty: line.received_qty,
            })),
          }}
          onFinish={(values) => void finish(write.submit({
            expected_updated_at: shipment.data_as_of as string, lines: values.lines,
            eta_date: values.etaDate?.format('YYYY-MM-DD'),
            dispatched_on: values.dispatchedOn?.format('YYYY-MM-DD'),
            available_on: values.availableOn?.format('YYYY-MM-DD'),
          }))}>
          {shipment.lines?.map((line, index) => <section key={line.id} className="sf-logistics-quantity-line">
            <b>{line.product?.internal_sku ?? line.product_id} · {line.batch_no}</b>
            <Form.Item name={['lines', index, 'line_id']} hidden><input type="hidden" /></Form.Item>
            <div className="sf-logistics-quantity-controls">
              {quantityLabels.map(({ key, label }) => <Form.Item name={['lines', index, key]} key={key} label={label + '（件）'}
                rules={[{ required: true, type: 'integer', min: key === 'planned_qty' ? 1 : 0, message: '请输入有效数量' }]}>
                <InputNumber className="sf-logistics-input" min={key === 'planned_qty' ? 1 : 0} max={2147483647} />
              </Form.Item>)}
            </div>
          </section>)}
          <Form.Item name="etaDate" label="预计可用日期">
            <DatePicker className="sf-logistics-input" format="YYYY-MM-DD" />
          </Form.Item>
          <div className="sf-logistics-fields">
            <Form.Item name="dispatchedOn" label="实际发运日期" extra="首次登记发运时，空白默认当天。">
              <DatePicker className="sf-logistics-input" format="YYYY-MM-DD" />
            </Form.Item>
            <Form.Item name="availableOn" label="实际海外可售日期" extra="全部接收时，空白默认当天。">
              <DatePicker className="sf-logistics-input" format="YYYY-MM-DD" />
            </Form.Item>
          </div>
          {write.error && <Alert className="mt12" type="error" title={write.error} showIcon />}
        </Form>
      </Modal>}
    </>}
  </PageContainer>;
}
