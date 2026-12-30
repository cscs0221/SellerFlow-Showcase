import { PlusOutlined } from '@ant-design/icons';
import { Alert, App, Button, Form, Input, Modal, Select, Space, Table, Tabs, Tag, Typography } from 'antd';
import { useCallback, useRef, useState } from 'react';
import { isMockMode } from '../../api/client';
import { governanceApi, type AuditEntry, type EmployeeRow, type HandoverWork, type NewEmployee } from '../../api/governance';
import { newIdempotencyKey } from '../../api/idempotency';
import type { EmployeeStore } from '../../api/types';
import { useAuth } from '../../auth/AuthContext';
import { getCurrentStore, ROLE_LABELS } from '../../auth/permissions';
import { PageContainer } from '../../components/PageContainer';
import { StateFeedback } from '../../components/StateFeedback';
import { formatQueryTime } from '../buyer/buyerHomeUtils';
import { GovernanceFeedback, governanceMessage, securityLabels, useGovernanceQuery } from './governanceCommon';

type Dialog = { mode: 'create' | 'grant' } | { mode: 'enable' | 'revoke'; row: EmployeeRow };
type StaffForm = NewEmployee & { employee_id: string; reason: string; recipients?: string[] };

function StaffDialog({ dialog, store, token, close, complete }: {
  dialog: Dialog;
  store: EmployeeStore;
  token: string;
  close: () => void;
  complete: (refreshAccount: boolean) => void;
}) {
  const [form] = Form.useForm<StaffForm>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);
  const key = useRef<string>(undefined);
  const inFlight = useRef(false);
  const row = 'row' in dialog ? dialog.row : undefined;
  const id = row?.id;
  const needsWork = dialog.mode === 'revoke';
  const load = useCallback((): Promise<HandoverWork | undefined> =>
    needsWork && id ? governanceApi.work(token, id) : Promise.resolve(undefined), [token, id, needsWork]);
  const work = useGovernanceQuery(load, revision);
  const items = work?.data?.items ?? [];
  const recipientOptions = work?.data?.recipients.map(item => ({ value: item.id, label: item.display_name }));
  const title = {
    create: '创建员工', grant: '授权已有员工', enable: '恢复本店授权', revoke: '停用本店授权',
  }[dialog.mode];

  const submit = async (values: StaffForm) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError('');
    key.current ??= newIdempotencyKey(`staff-${dialog.mode}`);
    try {
      if (dialog.mode === 'create') {
        const { username, email, display_name, initial_password, role } = values;
        await governanceApi.create(token, store.id, { username, email, display_name, initial_password, role }, key.current);
      } else if (dialog.mode === 'grant' || dialog.mode === 'enable') {
        await governanceApi.grant(token, store.id, id ?? values.employee_id.trim(), key.current);
      } else if (id && items.length) {
        await governanceApi.handover(token, id, items.map(({ id, type }, index) => ({
          id, type, to_employee_id: values.recipients![index],
        })), values.reason, key.current);
      } else if (id) {
        await governanceApi.revoke(token, store.id, id, key.current);
      }
      complete(needsWork);
    } catch (cause) {
      setError(governanceMessage(cause));
    } finally {
      setBusy(false);
      inFlight.current = false;
    }
  };

  const refreshWork = () => {
    form.resetFields(['recipients']);
    key.current = undefined;
    setError('');
    setRevision(n => n + 1);
  };

  return <Modal title={title} open onCancel={busy ? undefined : close} keyboard={!busy} maskClosable={!busy}
    onOk={() => form.submit()} okText={items.length ? '交接并停用' : '确认'} cancelText="取消"
    confirmLoading={busy} cancelButtonProps={{ disabled: busy }}
    okButtonProps={{ danger: needsWork, disabled: needsWork && (!work?.data || (items.length > 0 && !recipientOptions?.length)) }}>
    <Form form={form} layout="vertical" onFinish={submit} disabled={busy}
      initialValues={{ role: 'operations' }}
      onValuesChange={() => { key.current = undefined; setError(''); }}>
      {dialog.mode === 'create' && <>
        <Form.Item label="员工姓名" name="display_name" rules={[{ required: true, whitespace: true }]}>
          <Input maxLength={80} />
        </Form.Item>
        <Form.Item label="用户名" name="username" rules={[{ required: true, pattern: /^[A-Za-z0-9_]{3,20}$/, message: '请输入 3—20 位字母、数字或下划线' }]}>
          <Input autoComplete="off" maxLength={20} />
        </Form.Item>
        <Form.Item label="邮箱" name="email" rules={[{ required: true, type: 'email' }]}>
          <Input autoComplete="off" maxLength={254} />
        </Form.Item>
        <Form.Item label="初始密码" name="initial_password" extra="员工首次登录需要修改初始密码。"
          rules={[{ required: true, pattern: /^(?=.{8,20}$)(?=.*[A-Za-z])(?=.*[0-9])\S+$/u, message: '请输入 8—20 位同时包含字母和数字的密码，不能有空格' }]}>
          <Input.Password autoComplete="new-password" />
        </Form.Item>
        <Form.Item label="固定角色" name="role" extra="员工角色在创建时确定。" rules={[{ required: true }]}>
          <Select options={Object.entries(ROLE_LABELS).map(([value, label]) => ({ value, label }))} />
        </Form.Item>
      </>}
      {dialog.mode === 'grant' && <Form.Item name="employee_id" label="员工编号"
        extra="请输入已知的员工编号。员工使用原有角色进入本店。"
        rules={[{ required: true, pattern: /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i, message: '请输入有效的员工编号' }]}>
        <Input maxLength={36} />
      </Form.Item>}
      {row && <p>{row.display_name || row.username} · {store.name}</p>}
      {needsWork && (!work?.data ? <GovernanceFeedback resource={work} empty="未读取到待办清单" reload={refreshWork} />
        : !items.length ? <p>该员工没有需要交接的本店待办。</p> : <>
          <p>{`为以下 ${items.length} 项待办选择接收人。`}</p>
          {!recipientOptions?.length && <Alert type="warning" message="当前店铺没有符合条件的接收人。" />}
          {items.map((item, index) => <Form.Item key={`${item.type}:${item.id}`} name={['recipients', index]}
            label={`${item.title} · ${item.id.slice(0, 8)}`} rules={[{ required: true, message: '请选择接收人' }]}>
            <Select placeholder="选择接收人" options={recipientOptions} />
          </Form.Item>)}
          <Form.Item label="交接原因" name="reason" rules={[{ required: true, whitespace: true }]}>
            <Input.TextArea rows={2} maxLength={500} />
          </Form.Item>
        </>)}
      {error && <Alert type="error" showIcon message={error}
        action={needsWork ? <Button size="small" onClick={refreshWork}>重新核对待办</Button> : undefined} />}
    </Form>
  </Modal>;
}

function AuditTable({ token, revision }: { token: string; revision: number }) {
  const [page, setPage] = useState(1);
  const [retry, setRetry] = useState(0);
  const load = useCallback(() => governanceApi.audit(token, page), [token, page]);
  const resource = useGovernanceQuery(load, revision + retry);
  if (!resource?.data?.items.length) return <GovernanceFeedback resource={resource}
    empty="本店暂无审计记录" reload={() => setRetry(n => n + 1)} />;
  return <Table<AuditEntry> rowKey="id" dataSource={resource.data.items} size="middle" scroll={{ x: 880 }}
    pagination={{ current: page, pageSize: 20, total: resource.data.total, onChange: setPage, showSizeChanger: false }}
    columns={[
      { title: '时间', dataIndex: 'created_at', width: 160, render: formatQueryTime },
      { title: '操作人', dataIndex: 'actor_name', width: 150, render: (name: string | null) => name ?? '—' },
      { title: '操作', dataIndex: 'action', width: 170, render: (action: string) => securityLabels[action] ?? action },
      { title: '关联对象', dataIndex: 'target_id', width: 190, render: (id: string | null) => id ? <Typography.Text copyable={{ text: id }}>{id.slice(0, 8)}</Typography.Text> : '—' },
      { title: '原因', dataIndex: 'reason', render: (reason: string | null) => reason ?? '—' },
    ]}
    expandable={{
      rowExpandable: row => !!(row.before_data || row.after_data),
      expandedRowRender: row => <div className="sf-governance-audit-detail">
        {row.before_data?.authorization_status && <p>变更前 · {row.before_data.authorization_status === 'active' ? '已授权' : '已停用'}</p>}
        {row.after_data?.authorization_status && <p>变更后 · {row.after_data.authorization_status === 'active' ? '已授权' : '已停用'}</p>}
        {row.request_id && <p>请求编号 · <Typography.Text copyable={{ text: row.request_id }}>{row.request_id.slice(0, 12)}</Typography.Text></p>}
        {row.after_data?.transfers?.map(item => <p key={`${item.type}:${item.id}`}>
          待办 {item.id.slice(0, 8)} · 原处理人 {item.from_employee_id.slice(0, 8)} → 接收人 {item.to_employee_id.slice(0, 8)}
        </p>)}
      </div>,
    }} />;
}

function Staff({ token, store, ownId }: { token: string; store: EmployeeStore; ownId: string }) {
  const { message } = App.useApp();
  const { refreshEmployee } = useAuth();
  const [keyword, setKeyword] = useState('');
  const [page, setPage] = useState(1);
  const [revision, setRevision] = useState(0);
  const [dialog, setDialog] = useState<Dialog>();
  const load = useCallback(() => governanceApi.employees(token, page, keyword), [token, page, keyword]);
  const data = useGovernanceQuery(load, revision);

  return <>
    <section className="card sf-governance-panel">
      <Tabs items={[
        { key: 'staff', label: '本店员工', children: <>
          <div className="sf-governance-toolbar">
            <Input.Search allowClear placeholder="搜索用户名、姓名或邮箱" maxLength={254} aria-label="搜索员工"
              onSearch={value => { setKeyword(value.trim()); setPage(1); }} />
            <Space wrap>
              <Button onClick={() => setDialog({ mode: 'grant' })}>授权已有员工</Button>
              <Button type="primary" icon={<PlusOutlined />} onClick={() => setDialog({ mode: 'create' })}>创建员工</Button>
            </Space>
          </div>
          {data?.data?.items.length ? <Table rowKey="id" size="middle" dataSource={data.data.items} scroll={{ x: 860 }}
            pagination={{ current: page, pageSize: 20, total: data.data.total, showSizeChanger: false, onChange: setPage }}
            columns={[
              { title: '员工', width: 180, render: (_, row) => <div><b>{row.display_name ?? row.username}</b><div className="dim">{row.username}</div></div> },
              { title: '固定角色', width: 120, dataIndex: 'role', render: (role: EmployeeRow['role']) => ROLE_LABELS[role] },
              { title: '本店授权', width: 140, render: (_, row) => row.stores[0]?.authorization_status === 'active'
                ? <Tag color={row.status === 'active' ? 'green' : 'orange'}>{row.status === 'active' ? '已授权' : '账号已停用'}</Tag>
                : <Tag>授权已停用</Tag> },
              { title: '待办', dataIndex: 'pending_count', width: 76 },
              { title: '员工编号', width: 144, dataIndex: 'id', render: (id: string) => <Typography.Text copyable={{ text: id }}>{id.slice(0, 8)}</Typography.Text> },
              { title: '操作', width: 140, render: (_, row) => row.stores[0]?.authorization_status === 'active'
                ? <Button type="link" onClick={() => setDialog({ mode: 'revoke', row })}>{row.pending_count ? '交接与停用' : '停用授权'}</Button>
                : <Button type="link" onClick={() => setDialog({ mode: 'enable', row })}>恢复授权</Button> },
            ]} /> : <GovernanceFeedback resource={data} empty="没有符合条件的员工" reload={() => setRevision(n => n + 1)} />}
        </> },
        { key: 'audit', label: '授权审计', children: <AuditTable token={token} revision={revision} /> },
      ]} />
    </section>
    {dialog && <StaffDialog dialog={dialog} token={token} store={store} close={() => setDialog(undefined)}
      complete={refreshAccount => {
        setDialog(undefined);
        setRevision(n => n + 1);
        void message.success('操作已完成');
        if (refreshAccount && 'row' in dialog && dialog.row.id === ownId) {
          void refreshEmployee().catch((cause: unknown) => message.error(governanceMessage(cause)));
        }
      }} />}
  </>;
}

export function OpsStaffPage() {
  const { employee } = useAuth();
  const store = employee && getCurrentStore(employee.profile);
  if (!employee || !store) return null;
  return <PageContainer title="员工与权限" description={`${store.name} · 创建员工、管理本店授权与交接待办。`}>
    {isMockMode ? <section className="card"><StateFeedback kind="empty" title="员工管理需要连接本地 API" /></section>
      : <Staff key={`${employee.token}:${store.id}`} token={employee.token} store={store} ownId={employee.profile.id} />}
  </PageContainer>;
}
