import { SettingOutlined } from '@ant-design/icons';
import { Alert, Button, Form, InputNumber, Modal, Select, Spin, message } from 'antd';
import { useEffect, useState } from 'react';
import type { GuidePreferencesData as Preferences, GuideSuggestion } from '../../api/buyerChatTypes';
import { ApiError, request } from '../../api/client';
import { chatError } from './buyerChatUtils';

type PreferenceProps = { token: string; onSaved: () => void };
const path = '/buyer/guide/preferences';

export function GuidePreferences({ token, onSaved }: PreferenceProps) {
  const [open, setOpen] = useState(false);
  return <>
    <Button size="small" icon={<SettingOutlined />} onClick={() => setOpen(true)}>导购偏好</Button>
    {open && <PreferenceEditor token={token} onSaved={onSaved} onClose={() => setOpen(false)} />}
  </>;
}

function PreferenceEditor({ token, onClose, onSaved }: PreferenceProps & { onClose: () => void }) {
  const [form] = Form.useForm<Preferences>();
  const [loading, setLoading] = useState(true);
  const [ready, setReady] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [hadSaved, setHadSaved] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    request<Preferences>(path, { token, portal: 'buyer', signal: controller.signal }).then((data) => {
      if (controller.signal.aborted) return;
      form.setFieldsValue(data);
      setHadSaved(Object.keys(data).length > 0);
      setReady(true);
    }).catch((e) => {
      if (!controller.signal.aborted) setError(chatError(e, '暂时无法读取偏好，请稍后重试。'));
    }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [form, token]);

  async function save(values: Preferences) {
    if (!ready || saving) return;
    setSaving(true);
    setError('');
    try {
      const saved = await request<Preferences>(path, { token, portal: 'buyer', method: 'PUT', body: values });
      void message.success(Object.keys(saved).length ? '已保存，下次提问时生效' : '已清空导购偏好');
      onSaved();
      onClose();
    } catch (e) {
      setError(chatError(e, '保存失败，请重试。'));
      setSaving(false);
    }
  }

  return <Modal open title="导购偏好" width={440} closable={!saving} keyboard={!saving}
    onCancel={() => { if (!saving) onClose(); }}
    footer={<div className="row gap8 wrap">
      <Button danger type="text" disabled={!ready || saving || !hadSaved} style={{ marginRight: 'auto' }}
        onClick={() => form.resetFields()}>清空选项</Button>
      <Button disabled={saving} onClick={onClose}>取消</Button>
      <Button type="primary" disabled={!ready} loading={saving} onClick={() => form.submit()}>保存</Button>
    </div>}>
    <p className="dim">你也可以告诉导购“我平时喜欢玻璃杯”，确认后下次推荐会参考它。临时要求只在本轮生效，店铺客服看不到你的偏好。</p>
    <Spin spinning={loading}>
      <Form form={form} layout="vertical" disabled={!ready || saving} onFinish={save}>
        <Form.Item label="常用容量（mL）" name="capacity_ml"
          rules={[{ type: 'integer', min: 1, max: 10000, message: '请输入 1 至 10000 的整数' }]}>
          <InputNumber min={1} max={10000} placeholder="不限，例如 450" style={{ width: '100%' }} />
        </Form.Item>
        <Form.Item label="偏好材质" name="material">
          <Select allowClear placeholder="不限" options={['玻璃', '陶瓷', '不锈钢', '塑料'].map(value => ({ value }))} />
        </Form.Item>
        <Form.Item label="常用场景" name="usage">
          <Select allowClear placeholder="不限" options={['通勤', '运动', '居家', '户外'].map(value => ({ value }))} />
        </Form.Item>
      </Form>
    </Spin>
    {error && <Alert type="error" title={error} showIcon />}
    <small className="dim">清空选项并保存即可删除偏好，已有聊天记录会保留。</small>
  </Modal>;
}

const fields = { capacity_ml: '常用容量', material: '偏好材质', usage: '常用场景' };
const formatValue = (value: number | string | null) =>
  typeof value === 'number' ? `${value} mL` : value ?? '不限';

export function PreferenceSuggestion({ token, conversationId, suggestion, busy, onComplete }: {
  token: string; conversationId: string; suggestion: GuideSuggestion; busy: boolean; onComplete: () => void;
}) {
  const [pending, setPending] = useState<'accept' | 'dismiss'>();
  const [error, setError] = useState('');
  const removing = Object.values(suggestion.changes).every(value => value === null);

  async function decide(action: 'accept' | 'dismiss') {
    if (pending || busy) return;
    setPending(action);
    setError('');
    try {
      const chat = encodeURIComponent(conversationId);
      const turn = encodeURIComponent(suggestion.message_id);
      await request(`/buyer/conversations/${chat}/guide-preferences/${turn}`, {
        method: 'PUT', token, portal: 'buyer', body: { action },
      });
      if (action === 'accept') void message.success(removing ? '已删除所选偏好' : '导购偏好已更新');
      onComplete();
    } catch (cause) {
      if (cause instanceof ApiError && cause.status === 409) {
        void message.info('这条建议已失效，可在「导购偏好」中核对最新设置。');
        onComplete();
        return;
      }
      setError(chatError(cause, '暂时无法更新，请稍后重试。'));
      setPending(undefined);
    }
  }

  return <section className="sf-guide-suggestion" aria-label="导购偏好建议">
    <b>{removing ? '删除以下偏好？' : '下次推荐时也参考这些偏好？'}</b>
    <dl>
      {(Object.keys(fields) as (keyof Preferences)[]).map(key => {
        const next = suggestion.changes[key], previous = suggestion.previous[key];
        if (next === undefined) return null;
        return <div key={key}>
          <dt>{fields[key]}</dt>
          <dd>{previous !== undefined && <span className="dim">{formatValue(previous)} → </span>}
            <b>{formatValue(next)}</b></dd>
        </div>;
      })}
    </dl>
    <div className="f12 dim">{removing ? '只删除列出的偏好，保留聊天记录。' : '仅 AI 导购使用，可在「导购偏好」中修改或删除。'}</div>
    {error && <div role="alert">{error}</div>}
    <div className="row gap8 wrap mt12">
      <Button type="primary" size="small" danger={removing} loading={pending === 'accept'}
        disabled={busy || !!pending} onClick={() => void decide('accept')}>{removing ? '确认删除' : '保存偏好'}</Button>
      <Button size="small" disabled={busy || !!pending} loading={pending === 'dismiss'}
        onClick={() => void decide('dismiss')}>{removing ? '保留原设置' : '暂不保存'}</Button>
    </div>
  </section>;
}
