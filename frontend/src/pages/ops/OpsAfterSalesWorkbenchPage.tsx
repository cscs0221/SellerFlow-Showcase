import { Button, Input, Select, Table } from 'antd';
import { useCallback } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { afterSalesApi } from '../../api/afterSales';
import type { AfterSalesTicket } from '../../api/afterSalesTypes';
import { useAuth } from '../../auth/AuthContext';
import { getCurrentStore } from '../../auth/permissions';
import { PageContainer } from '../../components/PageContainer';
import { LogisticsCard, LogisticsFeedback, useLogisticsQuery } from './LogisticsCommon';
import {
  buildAfterSalesConfirmationPath, getAfterSalesConfirmationPresentation, getAfterSalesIssueLabel,
  getAfterSalesRequestLabel, getAfterSalesSearchText, getRefundStatusPresentation, getReturnStatusPresentation,
  sortByUpdatedAtDesc,
} from './confirmationUtils';
import { caseNeedsRecheck, opsCasePath, opsCaseStatuses } from './afterSalesWorkbenchUtils';
import { formatDateTime } from './workbenchUtils';

const views = [
  { value: '', label: '全部工单' }, { value: 'todo', label: '待办' },
  { value: 'refund', label: '待执行退款' }, { value: 'recheck', label: '渠道待核对' },
];

export function OpsAfterSalesWorkbenchPage() {
  const { employee } = useAuth();
  const store = employee && getCurrentStore(employee.profile);
  if (!employee || !store) return null;
  return <AfterSalesWorkbench key={`${employee.token}:${store.id}`} token={employee.token} storeName={store.name} />;
}

function needsRefund(ticket: AfterSalesTicket) {
  return ticket.allowed_actions?.includes('refund') ??
    (Boolean(ticket.confirmation_id) && ['refund', 'return_refund'].includes(ticket.proposed_resolution ?? '') &&
    ['none', undefined].includes(ticket.refund_status));
}

function isTodo(ticket: AfterSalesTicket) {
  return ['waiting_assignment', 'processing', 'waiting_confirmation', 'waiting_buyer', 'transferred'].includes(ticket.status) ||
    needsRefund(ticket) || caseNeedsRecheck(ticket);
}

function AfterSalesWorkbench({ token, storeName }: { token: string; storeName: string }) {
  const [params, setParams] = useSearchParams();
  const page = Math.max(1, Number.parseInt(params.get('page') ?? '', 10) || 1);
  const requestedStatus = params.get('status') ?? '';
  const status = Object.hasOwn(opsCaseStatuses, requestedStatus) ? requestedStatus : '';
  const view = params.get('view') ?? (requestedStatus === 'pending' ? 'todo' : '');
  const keyword = params.get('q') ?? '';
  const issue = params.get('issue') ?? '';
  const query = useLogisticsQuery(useCallback(() => afterSalesApi.listTickets(token, { status: status || undefined, page }, 20),
    [token, status, page]));
  const entries = query.data?.items ?? [];
  const rows = sortByUpdatedAtDesc(entries.filter((ticket) =>
    (!keyword || getAfterSalesSearchText(ticket).includes(keyword.toLowerCase())) &&
    (!issue || ticket.items?.some((item) => item.issue_type === issue)) &&
    (view === 'todo' ? isTodo(ticket) : view === 'refund' ? needsRefund(ticket) :
      view === 'recheck' ? caseNeedsRecheck(ticket) : true)), (ticket) => ticket.updated_at);
  const next = rows.find(isTodo);
  const issues = [...new Set(entries.flatMap((ticket) => ticket.items?.map((row) => row.issue_type) ?? []))];

  function filter(name: string, value: string) {
    setParams((current) => {
      const result = new URLSearchParams(current);
      if (name !== 'page') result.delete('page');
      if (result.get('status') === 'pending') {
        result.delete('status');
        if (name !== 'view') result.set('view', 'todo');
      }
      if (value) result.set(name, value); else result.delete(name);
      return result;
    });
  }

  return <PageContainer title="售后处理" description={`${storeName} · 处理买家的仅退款、退货退款申请及渠道回执`}
    actions={<>
      {status !== 'waiting_confirmation' && <Link className="btn" to="/ops/after-sales?status=waiting_confirmation">待确认的售后方案</Link>}
      <Button loading={query.loading} onClick={() => void query.refresh()}>刷新列表</Button>
      {next && <Link className="btn btn-primary" to={opsCasePath(next.id)}>处理本页待办</Link>}</>}>
    <LogisticsCard title="售后工单" extra={query.data && <span className="f12 dim">
      {query.data.total} 条服务端记录 · 本页 {entries.filter(isTodo).length} 条待办 · {entries.filter(caseNeedsRecheck).length} 条渠道待核对
    </span>}>
      <div className="row gap8 wrap mb14 sf-afs-filters">
        <Select aria-label="工单视图" value={view} options={views} onChange={(value) => filter('view', value)} />
        <Select aria-label="工单状态" value={status} options={[{ value: '', label: '全部状态' }, ...Object.entries(opsCaseStatuses).map(
          ([value, label]) => ({ value, label }))]} onChange={(value) => filter('status', value)} />
        <Select aria-label="问题类型" value={issue} options={[{ value: '', label: '全部问题' },
          ...[...new Set([...issues, ...(issue ? [issue] : [])])].map((value) => ({ value, label: getAfterSalesIssueLabel(value) }))]}
          onChange={(value) => filter('issue', value)} />
        <Input.Search aria-label="搜索本页工单" allowClear key={keyword} defaultValue={keyword}
          placeholder="搜索本页工单号、订单号或买家" onSearch={(value) => filter('q', value.trim())} />
      </div>
      {(view || keyword || issue) && <p className="f12 dim mb12">待办视图、问题类型和关键词筛选当前页。</p>}
      {query.data ? <Table<AfterSalesTicket> rowKey="id" size="small" dataSource={rows} loading={query.loading}
        scroll={{ x: 1050 }} pagination={{ current: page, pageSize: query.data.page_size,
          total: query.data.total, onChange: (value) => filter('page', String(value)), showSizeChanger: false }}
        locale={{ emptyText: '该页没有符合条件的售后工单' }} columns={[
          { title: '工单 / 更新', render: (_, row) => <><Link className="link mono" to={opsCasePath(row.id)}>{row.ticket_no}</Link>
            <div className="f11 dim">{formatDateTime(row.updated_at)}{row.simulated && ' · 模拟'}</div></> },
          { title: '买家 / 店铺订单', render: (_, row) => <>{row.buyer?.display_name || '未返回'}
            <div className="f11 dim mono">{row.order_no || row.order_id}</div></> },
          { title: '问题 / 期望方案', render: (_, row) => <>{row.items?.map((item) => <div key={item.id}>
            {getAfterSalesIssueLabel(item.issue_type)} · {getAfterSalesRequestLabel(item.requested_resolution)}
          </div>) ?? '未返回'}</> },
          { title: '工单状态 / 负责人', render: (_, row) => <><span className="tag info">{opsCaseStatuses[row.status] ?? row.status}</span>
            <div className="f11 dim">{row.assignee?.display_name || '未指派'}</div></> },
          { title: '处理确认', render: (_, row) => {
            const badge = getAfterSalesConfirmationPresentation(row);
            return <span className={badge.className}>{badge.label}</span>;
          } },
          { title: '退款 / 退货', render: (_, row) => <>{getRefundStatusPresentation(row.refund_status).label}
            <div className="f11 dim">{getReturnStatusPresentation(row.return_status).label}</div>
            {caseNeedsRecheck(row) && <span className="tag warn mt4">待核对</span>}</> },
          { title: '操作', render: (_, row) => row.status === 'waiting_confirmation'
            ? <Link className="btn btn-sm" to={buildAfterSalesConfirmationPath(row.id)}>确认特殊售后方案</Link>
            : <Link className="btn btn-sm" to={opsCasePath(row.id)}>查看工单</Link> },
        ]} /> : <LogisticsFeedback query={query} title="售后工单" />}
    </LogisticsCard>
  </PageContainer>;
}
