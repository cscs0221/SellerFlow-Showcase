import { App, Button, DatePicker, Descriptions, Form, Input, Modal, Segmented, Select, Space, Table, Tag, Typography } from 'antd';
import type { RangePickerProps } from 'antd/es/date-picker';
import dayjs, { type Dayjs } from 'dayjs';
import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { isMockMode } from '../../api/client';
import {
  governanceApi, type SecurityEntry, type SecurityMessageAction, type SecurityMessageRef, type SecurityReadStatus, type Severity,
} from '../../api/governance';
import { useAuth } from '../../auth/AuthContext';
import { getCurrentStore } from '../../auth/permissions';
import { PageContainer } from '../../components/PageContainer';
import { StateFeedback } from '../../components/StateFeedback';
import { formatQueryTime } from '../buyer/buyerHomeUtils';
import { GovernanceFeedback, governanceMessage, securityLabels, useGovernanceQuery } from './governanceCommon';

const severities: Record<Severity, { label: string; color: string }> = {
  info: { label: '信息', color: 'default' }, warning: { label: '警告', color: 'gold' },
  high: { label: '高', color: 'volcano' }, critical: { label: '严重', color: 'red' },
};
const statuses: Record<SecurityEntry['status'], string> = {
  open: '待关注', acknowledged: '已关注', resolved: '已记录',
};
const outcomes: Record<string, string> = {
  confirmed: '已确认', cancelled: '已取消', denied: '已拦截', locked: '已锁定', succeeded: '已完成',
};
const targetLabels: Record<string, string> = {
  employee: '员工', store: '店铺', purchase_plan: '采购方案',
  after_sales_ticket: '售后工单', service_ticket: '工单',
  purchase_receipt: '采购收货', shipment: '货件',
};
type Filters = { event_type?: string; severity?: Severity; actor?: string; from?: string; to?: string };
type SecurityForm = Omit<Filters, 'from' | 'to'> & { dates?: RangePickerProps['value'] };

function recentDates(): [Dayjs, Dayjs] {
  const today = dayjs().startOf('day');
  return [today.subtract(29, 'day'), today];
}

function dateFilters([start, end]: NonNullable<SecurityForm['dates']>): Pick<Filters, 'from' | 'to'> {
  return { from: start?.startOf('day').toISOString(), to: end?.endOf('day').toISOString() };
}

function securityActor(item: SecurityEntry) {
  return item.actor_name ?? ({ employee: '员工', system: '系统', buyer: '买家' }[item.actor_type ?? ''] ?? '—');
}

function messageKey({ source, id }: SecurityMessageRef) {
  return source + ':' + id;
}

function SecurityDetail({ token, entry, close, markRead }: {
  token: string; entry: SecurityEntry; close: () => void; markRead: (entry: SecurityEntry) => void;
}) {
  const load = useCallback(() => governanceApi.event(token, entry), [token, entry]);
  const [revision, setRevision] = useState(0);
  const resource = useGovernanceQuery(load, revision);
  const item = resource?.data;
  useEffect(() => {
    if (item && !item.is_read) markRead(item);
  }, [item, markRead]);

  return <Modal title="安全事件详情" open onCancel={close} footer={<Button onClick={close}>关闭</Button>}>
    {item ? <Descriptions column={1} size="small" bordered items={[
      { key: 'type', label: '事件类型', children: securityLabels[item.event_type] ?? item.event_type },
      { key: 'store', label: '所属店铺', children: item.store_name },
      { key: 'severity', label: '严重级别', children: severities[item.severity].label },
      { key: 'actor', label: '涉及账号', children: securityActor(item) },
      { key: 'object', label: '关联对象', children: [
        item.target_type ? targetLabels[item.target_type] ?? item.target_type : null, item.target_id,
      ].filter(Boolean).join(' · ') || '—' },
      { key: 'time', label: '发生时间', children: formatQueryTime(item.occurred_at) },
      { key: 'result', label: '结果', children: outcomes[item.result ?? ''] ?? '—' },
      { key: 'status', label: '处理状态', children: statuses[item.status] },
      { key: 'source', label: '记录来源', children: item.source === 'operation_confirmation' ? '运营确认' : '系统安全事件' },
      { key: 'id', label: '事件编号', children: <Typography.Text copyable>{item.id}</Typography.Text> },
    ]} /> : <GovernanceFeedback resource={resource} empty="未找到该事件" reload={() => setRevision(n => n + 1)} />}
  </Modal>;
}

function SecurityEvents({ token }: { token: string }) {
  const [form] = Form.useForm<SecurityForm>();
  const [initialDates] = useState(recentDates);
  const [filters, setFilters] = useState<Filters>(() => dateFilters(initialDates));
  const [page, setPage] = useState(1);
  const [revision, setRevision] = useState(0);
  const [detail, setDetail] = useState<SecurityEntry>();
  const [selection, setSelection] = useState<string[]>([]);
  const [readStatus, setReadStatus] = useState<SecurityReadStatus | 'all'>('all');
  const { modal, message } = App.useApp();
  const reload = () => setRevision(n => n + 1);
  const load = useCallback(() => governanceApi.security(token, {
    ...filters, read_status: readStatus === 'all' ? undefined : readStatus, page, page_size: 20,
  }), [token, filters, page, readStatus]);
  const resource = useGovernanceQuery(load, revision);

  const search = ({ dates, ...values }: SecurityForm) => {
    const range = dates && (dates[0] || dates[1]) ? dates : recentDates();
    if (range !== dates) form.setFieldValue('dates', range);
    setFilters({ ...values, actor: values.actor?.trim(), ...dateFilters(range) });
    setPage(1);
    setSelection([]);
  };

  const updateMessages = useCallback(async (action: SecurityMessageAction, entries: SecurityMessageRef[]) => {
    try {
      await governanceApi.updateSecurityMessages(token, action, entries);
      setSelection([]);
      if (action !== 'read' || readStatus === 'unread') setPage(1);
      setRevision((n) => n + 1);
      return true;
    } catch (error) {
      message.error(governanceMessage(error));
      return false;
    }
  }, [token, message, readStatus]);
  const markRead = useCallback((entry: SecurityEntry) => { void updateMessages('read', [entry]); }, [updateMessages]);
  const rows = resource?.data?.items ?? [];
  const checked = rows.filter((item) => selection.includes(messageKey(item)));

  return <>
    <section className="card sf-governance-panel" aria-label="安全事件">
      <Form form={form} initialValues={{ dates: initialDates }} onFinish={search} layout="vertical"
        className="sf-governance-filters">
        <Form.Item name="event_type" label="事件类型"><Select allowClear
          placeholder="全部类型" options={Object.entries(securityLabels).map(([value, label]) => ({ value, label }))} /></Form.Item>
        <Form.Item name="severity" label="严重级别"><Select allowClear
          placeholder="全部级别" options={Object.entries(severities).map(([value, item]) => ({ value, label: item.label }))} /></Form.Item>
        <Form.Item name="actor" label="涉及账号"><Input allowClear placeholder="员工姓名或用户名" maxLength={254} /></Form.Item>
        <Form.Item name="dates" label="日期范围" className="sf-security-dates">
          <DatePicker.RangePicker format="YYYY-MM-DD" placeholder={['开始日期', '结束日期']}
            allowEmpty={[true, true]} />
        </Form.Item>
        <Space className="sf-governance-filter-actions" wrap>
          <Button type="primary" htmlType="submit">查询</Button>
          <Button title="恢复最近 30 天" onClick={() => { form.resetFields(); search({}); }}>重置</Button>
        </Space>
      </Form>
      <div className="sf-governance-toolbar">
        <Segmented<SecurityReadStatus | 'all'> aria-label="阅读状态" value={readStatus}
          options={[{ label: '全部', value: 'all' }, { label: '未读', value: 'unread' }, { label: '已读', value: 'read' }]}
          onChange={(value) => { setReadStatus(value); setPage(1); setSelection([]); }} />
        <Space wrap>
          <Button disabled={!checked.some((item) => item.is_read)}
            onClick={() => void updateMessages('unread', checked)}>标为未读</Button>
          <Button danger disabled={!checked.length} onClick={() => modal.confirm({
            title: '删除所选安全消息',
            content: '从你的列表移除 ' + checked.length + ' 条消息。',
            okText: '删除',
            cancelText: '取消',
            okButtonProps: { danger: true },
            onOk: async () => { if (!await updateMessages('delete', checked)) throw new Error('删除未完成'); },
          })}>删除所选</Button>
        </Space>
      </div>
      {resource?.data && rows.length ? <Table rowKey={messageKey}
        dataSource={rows} scroll={{ x: 980 }} size="middle"
        rowSelection={{ selectedRowKeys: selection, onChange: (keys) => setSelection(keys.map(String)) }}
        pagination={{ current: page, pageSize: 20, total: resource.data.total,
          onChange: (next) => { setPage(next); setSelection([]); }, showSizeChanger: false }}
        columns={[
          { title: '发生时间', dataIndex: 'occurred_at', width: 156, render: formatQueryTime },
          { title: '事件类型', dataIndex: 'event_type', render: (value: string) => securityLabels[value] ?? value },
          { title: '严重级别', dataIndex: 'severity', width: 100, render: (value: Severity) => <Tag color={severities[value].color}>{severities[value].label}</Tag> },
          { title: '涉及账号', width: 155, render: (_, item) => securityActor(item) },
          { title: '结果', dataIndex: 'result', width: 100, render: (value: string | null) => outcomes[value ?? ''] ?? '—' },
          { title: '处理状态', dataIndex: 'status', width: 100, render: (value: SecurityEntry['status']) => statuses[value] },
          { title: '阅读状态', width: 86, render: (_, item) => <Tag color={item.is_read ? 'default' : 'blue'}>
            {item.is_read ? '已读' : '未读'}
          </Tag> },
          { title: '操作', width: 72, render: (_, item) => <Button type="link" onClick={() => setDetail(item)}>查看</Button> },
        ]}
      /> : <GovernanceFeedback resource={resource} empty="当前条件下暂无安全事件" reload={reload} />}
    </section>
    {detail && <SecurityDetail key={messageKey(detail)} token={token} entry={detail}
      markRead={markRead} close={() => setDetail(undefined)} />}
  </>;
}

export function OpsSecurityPage() {
  const { employee } = useAuth();
  const store = employee && getCurrentStore(employee.profile);
  if (!employee || !store) return null;
  return <PageContainer title="店铺安全监控"
    description={`${store.name} · 查看登录异常、授权变更与运营确认记录。`}
    actions={<Link className="btn" to="/ops/staff">管理员工与权限</Link>}>
    {isMockMode ? <section className="card"><StateFeedback kind="empty" title="安全监控需要连接本地 API" /></section>
      : <SecurityEvents key={`${employee.token}:${store.id}`} token={employee.token} />}
  </PageContainer>;
}
