import { Alert, DatePicker, Form, Input, InputNumber, Modal } from 'antd';
import { useRef, useState } from 'react';
import dayjs, { type Dayjs } from 'dayjs';
import { ApiError } from '../../api/client';
import { employeeRequest } from '../../api/employeeRequest';
import { newIdempotencyKey } from '../../api/idempotency';
import type { InventoryRow } from './inventoryUtils';

export type InputMode = 'domestic' | 'sales';

type Values = {
  onHand?: number;
  reserved?: number;
  arrival?: Dayjs;
  sold?: Record<string, number | null>;
  reason: string;
};

function recentDates(timezone?: string) {
  const today = new Intl.DateTimeFormat('sv-SE', { timeZone: timezone ?? 'UTC', dateStyle: 'short' }).format(new Date());
  const minimum = Date.parse(today + 'T00:00:00Z');
  return Array.from({ length: 7 }, (_, index) =>
    new Date(minimum - (index + 1) * 86400000).toISOString().slice(0, 10));
}

export function OpsReplenishmentInputsDialog({ token, row, mode, timezone, onClose, onSaved }: {
  token: string; row: InventoryRow; mode: InputMode; timezone?: string;
  onClose: () => void; onSaved: () => void;
}) {
  const [form] = Form.useForm<Values>();
  const [dates] = useState(() => recentDates(timezone));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const lock = useRef(false);
  const attempt = useRef<{ key: string; signature: string } | null>(null);
  const isDomestic = mode === 'domestic';
  const number = (max = 2147483647) => <InputNumber className="w-full" min={0} max={max} precision={0} />;

  async function save(values: Values) {
    if (lock.current) return;
    const sales = Object.entries(values.sold ?? {}).flatMap(([stat_date, units_sold]) =>
      typeof units_sold === 'number' ? [{ stat_date, units_sold }] : []);
    if (!isDomestic && !sales.length) {
      setError('请填写当天核实的销量。零销量请填写 0。');
      return;
    }
    if (isDomestic && (values.reserved ?? 0) > (values.onHand ?? 0)) {
      form.setFields([{ name: 'reserved', errors: ['已占用数量不能超过实际在库数量。'] }]);
      return;
    }
    const body = isDomestic ? {
      reason: values.reason,
      domestic: { on_hand_qty: values.onHand, reserved_qty: values.reserved,
        expected_available_date: values.arrival?.format('YYYY-MM-DD') ?? null, expected_version: row.balance?.version ?? 0 },
    } : { reason: values.reason, sales };
    const signature = JSON.stringify(body);
    if (attempt.current?.signature !== signature)
      attempt.current = { signature, key: newIdempotencyKey('replenishment-inputs') };
    lock.current = true;
    setSaving(true);
    setError('');
    try {
      await employeeRequest('/ops/replenishment/inputs/' + encodeURIComponent(row.id), token, {
        method: 'POST', body, idempotencyKey: attempt.current.key,
      });
      onSaved();
    } catch (cause) {
      setError(cause instanceof ApiError ? cause.message : '数据保存失败，请重试。');
    } finally {
      lock.current = false;
      setSaving(false);
    }
  }

  return <Modal open zIndex={1110} title={isDomestic ? '录入国内库存' : '补录近 7 天销量'}
    okText="保存" cancelText="取消" confirmLoading={saving} onOk={() => form.submit()}
    onCancel={() => { if (!saving) onClose(); }}>
    <p className="f12 dim">{row.product.title} · {row.product.internal_sku}</p>
    <p>{isDomestic ? '国内可调拨量为在库减去已占用。填写后，系统从预计可售日开始计入这批国内库存。'
      : '填写当前店铺站点核实过的每日销量。确认为零请填 0，空白日期不保存。'}</p>
    <Form form={form} layout="vertical" disabled={saving} onFinish={save}
      initialValues={{
        onHand: row.balance?.on_hand_qty, reserved: row.balance?.reserved_qty,
        arrival: row.balance?.expected_available_date ? dayjs(row.balance.expected_available_date) : undefined,
      }}>
      {isDomestic ? <>
        <Form.Item name="onHand" label="实际在库数量" rules={[{ required: true }]}>{number()}</Form.Item>
        <Form.Item name="reserved" label="已占用数量" rules={[{ required: true }]}>{number()}</Form.Item>
        <Form.Item name="arrival" label="预计到海外仓可售日期"
          extra="日期空缺、已过期或晚于本次计算范围时，这批库存不计入本次预计缺口。">
          <DatePicker className="w-full" format="YYYY-MM-DD" />
        </Form.Item>
      </> : <div className="sf-kv-grid">
        {dates.map((day) => <Form.Item key={day} name={['sold', day]} label={day}>{number()}</Form.Item>)}
      </div>}
      <Form.Item name="reason" label="数据来源或录入原因" rules={[{ required: true, whitespace: true }]}>
        <Input.TextArea rows={2} maxLength={500} />
      </Form.Item>
    </Form>
    {error && <Alert type="error" showIcon title={error} />}
  </Modal>;
}
