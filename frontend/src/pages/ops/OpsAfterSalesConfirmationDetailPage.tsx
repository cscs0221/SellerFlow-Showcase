import {
  ArrowLeftOutlined,
  ArrowRightOutlined,
  DatabaseOutlined,
  ReloadOutlined,
  SafetyCertificateOutlined,
} from '@ant-design/icons';
import {
  Alert,
  App as AntdApp,
  Button,
  Checkbox,
  Form,
  Input,
  Modal,
  Skeleton,
  Table,
  Timeline,
  type TableColumnsType,
} from 'antd';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Link, useParams } from 'react-router-dom';
import { afterSalesApi } from '../../api/afterSales';
import type {
  AfterSalesEvent,
  AfterSalesItem,
  AfterSalesPolicyCheck,
  AfterSalesResolution,
  AfterSalesTicketDetail,
  RefundRecord,
  ResolutionResult,
  ReturnRecord,
} from '../../api/afterSalesTypes';
import { formatAfterSalesMoney, moneyUnits, withinRefundBalance } from '../../api/afterSalesMoney';
import { ApiError, isMockMode } from '../../api/client';
import { newIdempotencyKey } from '../../api/idempotency';
import { useAuth } from '../../auth/AuthContext';
import { getCurrentStore } from '../../auth/permissions';
import { PageContainer } from '../../components/PageContainer';
import { StateFeedback } from '../../components/StateFeedback';
import {
  describeAfterSalesError,
  getActionableAfterSalesRefund,
  getAfterSalesActorLabel,
  getAfterSalesConfirmationPresentation,
  getAfterSalesEventLabel,
  getAfterSalesExecutionPresentation,
  getAfterSalesIssueLabel,
  getAfterSalesItemStatusLabel,
  getAfterSalesPolicyVersion,
  getAfterSalesRequestLabel, getAfterSalesResolutionLabel,
  getAfterSalesStage,
  getAfterSalesVisibilityLabel,
  getConfirmationStagePresentation,
  getEventReason,
  getPolicyCheckPresentation,
  getRefundStatusPresentation,
  getReturnStatusPresentation,
  isAfterSalesUnknown,
} from './confirmationUtils';
import {
  formatQuantity,
} from './procurementUtils';
import { formatDateTime } from './workbenchUtils';

type LoadStatus = 'loading' | 'ready' | 'error' | 'denied';
type ActionMode = 'confirm' | 'deny';

interface ResolutionValues {
  resolution: AfterSalesResolution;
  amount: string;
  reason: string;
  confirm: boolean;
}

const RESOLUTION_OPTIONS = [
  { value: 'refund', label: '部分退款' },
  { value: 'return_refund', label: '退货退款' },
  { value: 'replacement', label: '补发/换新' },
  { value: 'repair', label: '维修' },
  { value: 'deny', label: '拒绝本次方案' },
];

const REFUND_RESOLUTIONS = new Set(['refund', 'return_refund']);

function normalizeResolution(value?: string): AfterSalesResolution {
  if (
    ['refund', 'return_refund', 'replacement', 'repair', 'deny'].includes(
      value ?? '',
    )
  ) {
    return value as AfterSalesResolution;
  }
  if (value === 'return') return 'return_refund';
  return 'refund';
}

function getPayloadText(
  event: AfterSalesEvent,
): Array<{ label: string; value: string }> {
  const payload = event.payload ?? {};
  const rows: Array<{ label: string; value: string }> = [];
  if (typeof payload.confirmation_id === 'string') {
    rows.push({ label: '确认 ID', value: payload.confirmation_id });
  }
  if (typeof payload.amount === 'string') {
    rows.push({
      label: '金额',
      value: `${String(payload.currency ?? '')} ${payload.amount}`.trim(),
    });
  }
  if (typeof payload.policy_version === 'string') {
    rows.push({ label: '政策版本', value: payload.policy_version });
  }
  if (typeof payload.external_ref === 'string') {
    rows.push({ label: '渠道单号', value: payload.external_ref });
  }
  return rows;
}

export function OpsAfterSalesConfirmationDetailPage() {
  const { ticketId } = useParams<{ ticketId: string }>();
  const { employee } = useAuth();
  const { message } = AntdApp.useApp();
  const token = employee?.token;
  const currentStore = employee
    ? getCurrentStore(employee.profile)
    : undefined;
  const [status, setStatus] = useState<LoadStatus>('loading');
  const [ticket, setTicket] = useState<AfterSalesTicketDetail | null>(null);
  const [error, setErrorMessage] = useState('');
  const [pageError, setPageError] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const requestRef = useRef(0);
  const [lastConfirmation, setLastConfirmation] =
    useState<ResolutionResult | null>(null);
  const [lastActionMode, setLastActionMode] = useState<ActionMode | null>(null);

  const [actionMode, setActionMode] = useState<ActionMode | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [actionError, setActionError] = useState('');
  const resolutionKeyRef = useRef('');
  const [resolutionForm] = Form.useForm<ResolutionValues>();

  const [channelOpen, setChannelOpen] = useState(false);
  const [channelReason, setChannelReason] = useState('');
  const [channelError, setChannelError] = useState('');
  const [channelSubmitting, setChannelSubmitting] = useState(false);
  const channelKeyRef = useRef('');

  const load = useCallback(
    async (mode: 'initial' | 'refresh' = 'initial') => {
      if (!token || !ticketId) return;
      const requestId = requestRef.current + 1;
      requestRef.current = requestId;
      if (mode === 'initial') setStatus('loading');
      else setRefreshing(true);
      setPageError('');
      try {
        const detail = await afterSalesApi.getTicketDetail(token, ticketId);
        if (requestRef.current !== requestId) return;
        setTicket(detail);
        setStatus('ready');
      } catch (caught) {
        if (requestRef.current !== requestId) return;
        if (caught instanceof ApiError && caught.status === 401) return;
        setTicket(null);
        if (caught instanceof ApiError && caught.status === 403) {
          setStatus('denied');
          setErrorMessage(caught.message);
        } else {
          setStatus('error');
          setErrorMessage(
            caught instanceof ApiError
              ? caught.message
              : '售后确认详情加载失败，请稍后重试',
          );
        }
      } finally {
        if (requestRef.current === requestId) setRefreshing(false);
      }
    },
    [ticketId, token],
  );

  useEffect(() => {
    setLastConfirmation(null);
    setLastActionMode(null);
    void load('initial');
    return () => {
      requestRef.current += 1;
    };
  }, [load, ticketId]);

  const policyVersion = ticket
    ? getAfterSalesPolicyVersion(ticket)
    : undefined;
  const policyVersions = ticket
    ? Array.from(
        new Set(
          [
            ticket.policy_version,
            ...ticket.items.map((item) => item.policy_version),
          ].filter((value): value is string => Boolean(value)),
        ),
      )
    : [];
  const currency =
    ticket?.proposed_amount?.currency ||
    currentStore?.currency ||
    'USD';
  const defaultResolution = ticket
    ? normalizeResolution(
        ticket.proposed_resolution ??
          ticket.items[0]?.requested_resolution,
      )
    : 'refund';
  const defaultAmount =
    ticket?.proposed_amount?.amount ??
    ticket?.items[0]?.proposed_amount?.amount ??
    '0.00';
  const canConfirm =
    ticket?.status === 'waiting_confirmation' && Boolean(policyVersion) &&
    (ticket.allowed_actions?.includes('exception_confirmation') ?? true);
  const stage = ticket
    ? getAfterSalesStage(ticket)
    : 'waiting_execution';
  const stagePresentation = getConfirmationStagePresentation(stage);
  const confirmationPresentation = ticket
    ? getAfterSalesConfirmationPresentation(ticket)
    : null;
  const executionPresentation = ticket
    ? getAfterSalesExecutionPresentation(ticket)
    : null;
  const unknownRefund = ticket ? getActionableAfterSalesRefund(ticket) : null;

  const openAction = (mode: ActionMode) => {
    if (!canConfirm || !ticket) return;
    setActionMode(mode);
    setActionError('');
    resolutionKeyRef.current = newIdempotencyKey('afs-resolution');
  };

  const submitResolution = async (values: ResolutionValues) => {
    if (!token || !ticket || !policyVersion || submitting) return;
    if (!/^\d+(\.\d{1,4})?$/.test(values.amount.trim())) {
      setActionError('确认金额格式不正确');
      return;
    }
    const amount = { amount: values.amount.trim(), currency };
    if (REFUND_RESOLUTIONS.has(values.resolution) && !withinRefundBalance(amount, ticket.refundable_amount)) {
      setActionError('退款方案金额应大于 0，并符合接口返回的可退余额和币种');
      return;
    }
    if (values.resolution === 'deny' && moneyUnits(amount) !== 0n) {
      setActionError('拒绝方案金额必须为 0');
      return;
    }
    setSubmitting(true);
    setActionError('');
    try {
      const result = await afterSalesApi.confirmResolution(
        token,
        ticket.id,
        {
          resolution: values.resolution,
          amount,
          reason: values.reason.trim(),
          confirm: true,
          policy_version: policyVersion,
        },
        resolutionKeyRef.current,
      );
      setLastConfirmation(result);
      setLastActionMode(
        values.resolution === 'deny' ? 'deny' : 'confirm',
      );
      setActionMode(null);
      message.success(
        values.resolution === 'deny'
          ? '拒绝决定已记录；不产生退款'
          : '运营确认已记录，退款或退货执行结果以渠道回执为准',
      );
      await load('refresh');
    } catch (caught) {
      if (caught instanceof ApiError && caught.status === 401) return;
      setActionError(describeAfterSalesError(caught));
      if (
        caught instanceof ApiError &&
        ['VERSION_CONFLICT', 'STATE_CONFLICT'].includes(caught.code)
      ) {
        await load('refresh');
      }
    } finally {
      setSubmitting(false);
    }
  };

  const openChannelCheck = () => {
    if (!unknownRefund) return;
    setChannelReason('');
    setChannelError('');
    setChannelOpen(true);
    channelKeyRef.current = newIdempotencyKey('afs-channel-check');
  };

  const submitChannelCheck = async () => {
    if (!token || !ticket || !unknownRefund || channelSubmitting) return;
    setChannelSubmitting(true);
    setChannelError('');
    try {
      const result = await afterSalesApi.checkChannel(
        token,
        ticket.id,
        {
          refund_id: unknownRefund.id,
          reason: channelReason.trim() || '按退款记录核对渠道回执',
        },
        channelKeyRef.current,
      );
      setChannelOpen(false);
      message.success(
        result.channel_status === 'succeeded'
          ? '渠道结果已核对更新'
          : '渠道已查询，结果以服务端返回为准',
      );
      await load('refresh');
    } catch (caught) {
      if (caught instanceof ApiError && caught.status === 401) return;
      setChannelError(describeAfterSalesError(caught));
    } finally {
      setChannelSubmitting(false);
    }
  };

  const itemColumns: TableColumnsType<AfterSalesItem> = [
    {
      title: '商品 / SKU',
      key: 'product',
      width: 220,
      render: (_, item) => (
        <div>
          <b>{item.product?.internal_sku || item.product?.id || 'SKU 未返回'}</b>
          <div className="f11 dim">{item.product?.title || '商品名未返回'}</div>
        </div>
      ),
    },
    {
      title: '问题 / 数量',
      key: 'issue',
      width: 150,
      render: (_, item) => (
        <div>
          <div>{getAfterSalesIssueLabel(item.issue_type)}</div>
          <div className="f11 dim">{formatQuantity(item.quantity)} 件</div>
        </div>
      ),
    },
    {
      title: '期望方案',
      key: 'requested',
      width: 120,
      render: (_, item) => (
        <span>{getAfterSalesRequestLabel(item.requested_resolution)}</span>
      ),
    },
    {
      title: '政策版本',
      key: 'policy',
      width: 130,
      render: (_, item) => (
        <span className="mono f11">{item.policy_version || '未返回'}</span>
      ),
    },
    {
      title: '确认金额',
      key: 'amount',
      align: 'right',
      width: 130,
      render: (_, item) => (
        <b>{formatAfterSalesMoney(item.proposed_amount)}</b>
      ),
    },
    {
      title: '明细状态',
      key: 'status',
      width: 110,
      render: (_, item) => (
        <span className="tag gray">
          {getAfterSalesItemStatusLabel(item.status)}
        </span>
      ),
    },
  ];

  const policyColumns: TableColumnsType<AfterSalesPolicyCheck> = [
    {
      title: '核验条款',
      dataIndex: 'label',
      width: 220,
      render: (value: string) => <b>{value}</b>,
    },
    {
      title: '结果',
      key: 'result',
      width: 100,
      render: (_, check) => {
        const presentation = getPolicyCheckPresentation(check.result);
        return (
          <span className={presentation.className}>
            {presentation.label}
          </span>
        );
      },
    },
    {
      title: '依据',
      dataIndex: 'basis',
      render: (value?: string) => value || '接口未返回',
    },
    {
      title: '结论',
      dataIndex: 'conclusion',
      width: 180,
      render: (value?: string) => value || '—',
    },
  ];

  const refundColumns: TableColumnsType<RefundRecord> = [
    {
      title: '退款记录',
      key: 'refund',
      width: 180,
      render: (_, refund) => (
        <div>
          <b className="mono">{refund.id}</b>
          <div className="f11 dim">
            幂等键 {refund.idempotency_key || '未返回'}
          </div>
        </div>
      ),
    },
    {
      title: '金额',
      key: 'amount',
      align: 'right',
      width: 130,
      render: (_, refund) => <b>{formatAfterSalesMoney(refund.amount)}</b>,
    },
    {
      title: '渠道结果',
      key: 'status',
      width: 170,
      render: (_, refund) => {
        const presentation = getRefundStatusPresentation(refund.status);
        return (
          <div>
            <span className={presentation.className}>
              {presentation.label}
            </span>
            <div className="f11 dim">
              {refund.simulated ? '模拟渠道' : refund.source || '来源未返回'}
            </div>
          </div>
        );
      },
    },
    {
      title: '渠道单号',
      dataIndex: 'external_ref',
      width: 150,
      render: (value?: string) => (
        <span className="mono f11">{value || '未返回'}</span>
      ),
    },
    {
      title: '更新时间',
      dataIndex: 'updated_at',
      width: 160,
      render: (value?: string) => (
        <span className="f11 dim">{formatDateTime(value)}</span>
      ),
    },
  ];

  const returnColumns: TableColumnsType<ReturnRecord> = [
    {
      title: '退货记录',
      key: 'return',
      width: 170,
      render: (_, record) => <b className="mono">{record.id}</b>,
    },
    {
      title: '数量 / 状态',
      key: 'quantity',
      width: 170,
      render: (_, record) => {
        const presentation = getReturnStatusPresentation(record.status);
        return (
          <div>
            <span className={presentation.className}>
              {presentation.label}
            </span>
            <div className="f11 dim">
              {formatQuantity(record.quantity)} 件
            </div>
          </div>
        );
      },
    },
    {
      title: '收货 / 质检',
      key: 'inspection',
      render: (_, record) => (
        <div>
          <div className="f11">
            收货 {formatDateTime(record.received_at)}
          </div>
          <div className="f11 dim">
            质检 {record.inspection_result || '未返回'} · 可售{' '}
            {record.sellable_qty ?? '—'} / 不可售{' '}
            {record.unsellable_qty ?? '—'}
          </div>
        </div>
      ),
    },
  ];

  const eventItems = useMemo(() => {
    if (!ticket) return [];
    return [...ticket.events]
      .sort(
        (a, b) =>
          new Date(a.created_at ?? 0).getTime() -
          new Date(b.created_at ?? 0).getTime(),
      )
      .map((event) => {
        const payloadRows = getPayloadText(event);
        return {
          color:
            event.event_type === 'confirmed' ||
            event.event_type === 'channel_checked'
              ? 'green'
              : event.event_type === 'refund_requested'
                ? 'blue'
                : event.event_type === 'closed'
                  ? 'gray'
                  : 'blue',
          content: (
            <div>
              <b>{getAfterSalesEventLabel(event.event_type)}</b>
              <div className="f11 dim">
                {formatDateTime(event.created_at)} ·{' '}
                {event.actor_name || getAfterSalesActorLabel(event.actor_type)}{' '}
                · {getAfterSalesVisibilityLabel(event.visibility)}
              </div>
              {getEventReason(event.payload) ? (
                <div className="f11 dim">{getEventReason(event.payload)}</div>
              ) : null}
              {payloadRows.length > 0 ? (
                <div className="sf-confirmation-payload">
                  {payloadRows.map((row) => (
                    <span key={`${event.id}-${row.label}`}>
                      {row.label}：{row.value}
                    </span>
                  ))}
                </div>
              ) : null}
            </div>
          ),
        };
      });
  }, [ticket]);

  if (!employee) return null;

  return (
    <PageContainer
      title={ticket?.ticket_no ?? '售后确认详情'}
      description={
        ticket
          ? `${ticket.id} · ${stagePresentation.label} · 政策 ${
              policyVersion || '未返回'
            }。${
              ticket.proposed_resolution === 'deny'
                ? '拒绝决定以确认记录为准，不产生退款。'
                : '确认只代表允许处理，退款以渠道回执为准。'
            }`
          : '售后确认详情'
      }
      actions={
        <>
          <Link className="btn" to="/ops/after-sales?status=waiting_confirmation">
            <ArrowLeftOutlined />
            返回售后处理
          </Link>
          <Button
            icon={<ReloadOutlined />}
            loading={refreshing}
            onClick={() => void load('refresh')}
          >
            刷新
          </Button>
          <Link className="btn" to={ticketId ? `/ops/after-sales/${encodeURIComponent(ticketId)}` : "/ops/after-sales"}>
            查看售后处理
            <ArrowRightOutlined />
          </Link>
        </>
      }
    >
      {status === 'loading' ? (
        <div className="card">
          <div className="card-body">
            <Skeleton active paragraph={{ rows: 10 }} />
          </div>
        </div>
      ) : status === 'denied' ? (
        <div className="card">
          <StateFeedback
            kind="denied"
            title="无售后确认权限"
            description={`${error}特殊售后确认只对授权店铺的运营开放；店铺管理员不参与售后确认。`}
            action={
              <Link className="btn" to="/ops/stores">
                返回选择店铺
              </Link>
            }
          />
        </div>
      ) : status === 'error' || !ticket ? (
        <div className="card">
          <StateFeedback
            kind="error"
            title="售后确认详情加载失败"
            description={`${error || '工单不存在'}。页面不展示缓存确认或退款状态。`}
            action={
              <Link className="btn" to="/ops/after-sales?status=waiting_confirmation">
                返回售后处理
              </Link>
            }
          />
        </div>
      ) : (
        <>
          {pageError ? (
            <Alert
              type="error"
              showIcon
              className="mb14"
              title={pageError}
              action={
                <Button size="small" onClick={() => void load('refresh')}>
                  刷新
                </Button>
              }
            />
          ) : null}

          {lastConfirmation ? (
            <Alert
              type={
                lastActionMode === 'deny' ||
                ticket.proposed_resolution === 'deny'
                  ? 'info'
                  : 'success'
              }
              showIcon
              className="mb14"
              title={
                lastActionMode === 'deny' ||
                ticket.proposed_resolution === 'deny'
                  ? '拒绝决定已记录，不产生退款'
                  : '运营确认已记录'
              }
              description={`确认 ID ${
                lastConfirmation.confirmation_id || '未返回'
              } · 工单状态 ${
                lastConfirmation.status
              }。${
                lastActionMode === 'deny' ||
                ticket.proposed_resolution === 'deny'
                  ? '拒绝记录会保留在售后历史，后续如有变更必须重新处理。'
                  : '确认只放行售后处理，退款成功与否以退款记录和渠道回执为准。'
              }`}
            />
          ) : null}

          {ticket.status === 'waiting_confirmation' ? (
            <Alert
              type="warning"
              showIcon
              className="mb14"
              title="该售后方案待运营确认"
              description="超出标准售后政策的方案，例如超出常规退款条件或涉及额外补偿，需要运营复核金额与政策并记录原因。退款结果以渠道回执为准。"
            />
          ) : isAfterSalesUnknown(ticket) ? (
            <Alert
              type="error"
              showIcon
              className="mb14"
              title="退款结果未知，禁止直接重复发起"
              description="请先按退款记录或渠道单号核对回执。页面不会把未知结果显示为成功或失败。"
              action={
                <Button size="small" onClick={openChannelCheck}>
                  核对渠道结果
                </Button>
              }
            />
          ) : ticket.refund_status === 'succeeded' ? (
            <Alert
              type="success"
              showIcon
              className="mb14"
              title={ticket.simulated || isMockMode ? "模拟退款执行成功" : "退款执行成功"}
              description={`${
                ticket.simulated || isMockMode ? '模拟渠道结果；' : ''
              }退款成功不自动增加库存，退货收货也不会自动变为可售。`}
            />
          ) : ticket.refund_status === 'failed' ? (
            <Alert
              type="error"
              showIcon
              className="mb14"
              title="退款执行明确失败"
              description="请按渠道失败原因处理；不要在未知状态下重复提交。"
            />
          ) : ticket.status === 'resolved' ||
            ticket.status === 'closed' ? (
            <Alert
              type="info"
              showIcon
              className="mb14"
              title={
                ticket.status === 'closed' ? '工单已关闭' : '工单已解决'
              }
              description="关闭或解决保留确认、退款、退货和未核对事项；新问题应创建新工单。"
            />
          ) : (
            <Alert
              type="info"
              showIcon
              className="mb14"
              title="运营确认已记录，等待后续执行"
              description="请以退款、退货和渠道记录为准；当前工单不会因确认而自动显示退款成功。"
            />
          )}

          {!policyVersion ? (
            <Alert
              type="warning"
              showIcon
              className="mb14"
              title="接口未返回政策版本，不能确认"
              description="售后确认必须绑定政策版本。请先在后端或售后协同页补齐政策上下文，页面不会自行选择政策版本。"
            />
          ) : null}

          {policyVersions.length > 1 ? (
            <Alert
              type="warning"
              showIcon
              className="mb14"
              title="工单存在多个政策版本"
              description={`当前明细政策版本：${policyVersions.join(
                '、',
              )}。确认前请核对最终适用版本；页面不会自动合并政策。`}
            />
          ) : null}

          <div className="sf-plan-layout">
            <div>
              <div className="card">
                <div className="card-head">
                  <b>售后申请与商品</b>
                  <span className="tag gray">
                    {ticket.items.length} 个申请项
                  </span>
                  <span className="tag gray sf-card-head-link">
                    金额以服务端为准
                  </span>
                </div>
                <div className="card-body">
                  <div className="sf-confirmation-identity">
                    <div>
                      <span>申请人</span>
                      <b>{ticket.buyer?.display_name || '未返回'}</b>
                    </div>
                    <div>
                      <span>订单</span>
                      <b className="mono">
                        {ticket.order_no || ticket.order_id}
                      </b>
                    </div>
                    <div>
                      <span>负责人</span>
                      <b>{ticket.assignee?.display_name || '未分配'}</b>
                    </div>
                    <div>
                      <span>创建 / 更新</span>
                      <b>
                        {formatDateTime(ticket.created_at)} /{' '}
                        {formatDateTime(ticket.updated_at)}
                      </b>
                    </div>
                  </div>
                  <div className="sf-detail-block mt14">
                    <div className="f12 dim">
                      {ticket.buyer_visible_summary || '买家摘要未返回'}
                    </div>
                  </div>
                </div>
                <div className="card-body tight">
                  <Table<AfterSalesItem>
                    rowKey={(item) => item.id}
                    size="small"
                    pagination={false}
                    columns={itemColumns}
                    dataSource={ticket.items}
                    scroll={{ x: 850 }}
                    locale={{
                      emptyText: (
                        <StateFeedback
                          kind="empty"
                          compact
                          title="接口未返回售后明细"
                          description="缺少申请明细时不能做例外或金额确认。"
                        />
                      ),
                    }}
                  />
                </div>
              </div>

              <div className="card mt14">
                <div className="card-head">
                  <b>政策与方案依据</b>
                  <span className="tag gray">
                    政策 {policyVersion || '未返回'}
                  </span>
                </div>
                <div className="card-body">
                  <div className="sf-confirm-card">
                    <div>
                      <span>拟确认方案</span>
                      <b>
                        {getAfterSalesResolutionLabel(
                          ticket.proposed_resolution ?? defaultResolution,
                        )}
                      </b>
                    </div>
                    <div>
                      <span>待确认金额</span>
                      <b>{formatAfterSalesMoney(ticket.proposed_amount)}</b>
                    </div>
                    <div>
                      <span>退款 / 退货状态</span>
                      <b>
                        {getRefundStatusPresentation(ticket.refund_status).label}{' '}
                        / {getReturnStatusPresentation(ticket.return_status).label}
                      </b>
                    </div>
                    <div>
                      <span>确认 ID</span>
                      <b className="mono">
                        {ticket.confirmation_id || '尚未确认'}
                      </b>
                    </div>
                  </div>

                  {ticket.policy_checks?.length ? (
                    <div className="mt14">
                      <Table<AfterSalesPolicyCheck>
                        rowKey={(check) =>
                          `${check.label}-${check.result}-${check.basis ?? ''}`
                        }
                        size="small"
                        pagination={false}
                        columns={policyColumns}
                        dataSource={ticket.policy_checks}
                        scroll={{ x: 680 }}
                      />
                    </div>
                  ) : (
                    <StateFeedback
                      kind="empty"
                      compact
                      title="接口未返回政策核验明细"
                      description="页面不推断受理资格、金额上限或例外结论；请以服务端政策校验结果为准。"
                    />
                  )}

                  {ticket.risk_flags?.length ? (
                    <div className="alert warn mt12">
                      <SafetyCertificateOutlined />
                      <div>
                        <b>确认风险</b>
                        <div className="sf-rule-lines mt4">
                          {ticket.risk_flags.map((flag) => (
                            <span key={flag}>· {flag}</span>
                          ))}
                        </div>
                      </div>
                    </div>
                  ) : (
                    <div className="alert neutral mt12">
                      <div>
                        <b>接口未返回风险摘要</b>
                        <div className="sf-page-note-desc">
                          仍需核对明细、金额、政策和渠道状态；无风险字段不代表无风险。
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              </div>

              <div className="card mt14">
                <div className="card-head">
                  <b>退款与退货执行</b>
                  <span className="tag gray">确认与执行分开</span>
                  {unknownRefund ? (
                    <Button
                      size="small"
                      icon={<ReloadOutlined />}
                      className="sf-card-head-link"
                      onClick={openChannelCheck}
                    >
                      核对渠道结果
                    </Button>
                  ) : null}
                </div>
                <div className="card-body tight">
                  <Table<RefundRecord>
                    rowKey="id"
                    size="small"
                    pagination={false}
                    columns={refundColumns}
                    dataSource={ticket.refunds}
                    scroll={{ x: 780 }}
                    locale={{
                      emptyText: (
                        <StateFeedback
                          kind="empty"
                          compact
                          title="暂无退款执行记录"
                          description="运营确认只允许处理；退款必须由单独的退款执行接口创建并等待渠道回执。"
                        />
                      ),
                    }}
                  />
                </div>
                {ticket.returns.length > 0 ? (
                  <div className="card-body tight">
                    <Table<ReturnRecord>
                      rowKey="id"
                      size="small"
                      pagination={false}
                      columns={returnColumns}
                      dataSource={ticket.returns}
                      scroll={{ x: 620 }}
                    />
                  </div>
                ) : null}
              </div>

              <div className="card mt14">
                <div className="card-head">
                  <b>处理与确认记录</b>
                  <span className="tag gray">接口事件</span>
                </div>
                <div className="card-body">
                  {eventItems.length > 0 ? (
                    <Timeline items={eventItems} />
                  ) : (
                    <StateFeedback
                      kind="empty"
                      compact
                      title="接口未返回处理事件"
                      description="页面不补写确认历史；请刷新或检查后端事件契约。"
                    />
                  )}
                  <div className="note-box">
                    售后事件包含买家可见与仅内部记录。确认 ID、政策版本、金额和原因以服务端事件与工单字段为准；本页不追加虚构审计。
                  </div>
                </div>
              </div>
            </div>

            <div className="sf-plan-side">
              <div className="card">
                <div className="card-head">
                  <b>确认与执行状态</b>
                  <span className={stagePresentation.className}>
                    {stagePresentation.label}
                  </span>
                </div>
                <div className="card-body">
                  <div className="sf-plan-total">
                    <span>待确认 / 已确认金额</span>
                    <b>{formatAfterSalesMoney(ticket.proposed_amount)}</b>
                    <small>
                      政策 {policyVersion || '未返回'} ·{' '}
                      {confirmationPresentation?.label ?? '确认状态未知'}
                    </small>
                  </div>

                  <div className="sf-detail-list">
                    <div>
                      <span>确认状态</span>
                      <b>
                        {confirmationPresentation ? (
                          <span
                            className={confirmationPresentation.className}
                          >
                            {confirmationPresentation.label}
                          </span>
                        ) : (
                          '—'
                        )}
                      </b>
                    </div>
                    <div>
                      <span>执行结果</span>
                      <b>
                        {executionPresentation ? (
                          <span className={executionPresentation.className}>
                            {executionPresentation.label}
                          </span>
                        ) : (
                          '—'
                        )}
                      </b>
                    </div>
                    <div>
                      <span>退款状态</span>
                      <b>
                        {getRefundStatusPresentation(ticket.refund_status).label}
                      </b>
                    </div>
                    <div>
                      <span>退货状态</span>
                      <b>
                        {getReturnStatusPresentation(ticket.return_status).label}
                      </b>
                    </div>
                    <div>
                      <span>确认 ID</span>
                      <b className="mono">
                        {ticket.confirmation_id || '尚未确认'}
                      </b>
                    </div>
                    <div>
                      <span>申请人 / 负责人</span>
                      <b>
                        {ticket.buyer?.display_name || '买家未返回'} /{' '}
                        {ticket.assignee?.display_name || '未分配'}
                      </b>
                    </div>
                    <div>
                      <span>模拟来源</span>
                      <b>
                        {ticket.simulated || isMockMode
                          ? 'Mock / 模拟售后渠道'
                          : '以接口来源为准'}
                      </b>
                    </div>
                  </div>

                  {canConfirm ? (
                    <>
                      <Button
                        type="primary"
                        block
                        className="mt14"
                        onClick={() => openAction('confirm')}
                      >
                        运营确认售后方案
                      </Button>
                      <Button
                        danger
                        block
                        className="mt8"
                        onClick={() => openAction('deny')}
                      >
                        拒绝并记录
                      </Button>
                    </>
                  ) : (
                    <div className="alert neutral mt14">
                      <div>
                        <b>当前无待确认动作</b>
                        <div className="sf-page-note-desc">
                          只有“待运营确认”状态的工单可执行确认或拒绝。已确认后的金额、退货或退款变更需要按服务端状态另行处理。
                        </div>
                      </div>
                    </div>
                  )}

                  {unknownRefund ? (
                    <Button
                      block
                      icon={<ReloadOutlined />}
                      className="mt8"
                      onClick={openChannelCheck}
                    >
                      核对退款渠道结果
                    </Button>
                  ) : null}
                </div>
              </div>

              <div className="card mt14">
                <div className="card-head">
                  <b>操作边界</b>
                  <SafetyCertificateOutlined />
                </div>
                <div className="card-body">
                  <div className="f12 sf-rule-lines">
                    <span>· 确认只代表允许执行，不代表退款、退货或补发成功。</span>
                    <span>· 金额、可退余额、政策资格由服务端校验，前端不自行计算理赔结果。</span>
                    <span>· 退款成功不增加库存；退货收货不自动转为可售。</span>
                    <span>· 结果未知必须先核对渠道，不盲目重试。</span>
                    <span>· Agent 不能自动确认、退款、改金额或改库存。</span>
                    <span>· 不设审批角色或审批流；店铺管理员不参与售后确认。</span>
                  </div>
                </div>
              </div>

              <div className="alert warn mt14">
                <div>
                  <b>售后契约说明</b>
                  <div className="sf-page-note-desc">
                    API 文档只定义了售后列表、详情和确认的最小字段。
                    本页展示的申请人、政策核验、风险、拟确认金额和确认 ID 属于后端需在 OpenAPI 中补齐的展示字段；缺失时页面明确提示，不推断结果。
                  </div>
                </div>
              </div>
            </div>
          </div>

          <div className="sf-data-source-line">
            <DatabaseOutlined />
            <div>
              <b>数据来源</b>
              <span>
                工单、明细、政策版本、事件、退款和退货来自售后详情接口；确认写入售后确认接口，退款执行和渠道核对分别由独立接口记录。
                页面不修改金额、不显示未经渠道确认的退款成功，也不把确认当作审批。
              </span>
            </div>
          </div>
        </>
      )}

      <Modal
        open={actionMode !== null}
        title={
          actionMode === 'deny'
            ? '拒绝售后方案 · 二次确认'
            : '特殊售后方案确认'
        }
        width={680}
        okText={actionMode === 'deny' ? '确认拒绝并记录' : '二次确认并提交'}
        cancelText="取消"
        okButtonProps={{
          danger: actionMode === 'deny',
        }}
        confirmLoading={submitting}
        onOk={() => resolutionForm.submit()}
        onCancel={() => {
          if (!submitting) setActionMode(null);
        }}
        destroyOnHidden
      >
        {actionError ? (
          <Alert
            type="error"
            showIcon
            title={actionError}
            className="mb12"
          />
        ) : null}
        {ticket ? (
          <>
            <div className="sf-confirm-card">
              <div>
                <span>工单 / 政策版本</span>
                <b>
                  {ticket.ticket_no} · {policyVersion || '政策未返回'}
                </b>
              </div>
              <div>
                <span>申请人 / 订单</span>
                <b>
                  {ticket.buyer?.display_name || '买家未返回'} /{' '}
                  {ticket.order_no || ticket.order_id}
                </b>
              </div>
              <div>
                <span>拟确认金额</span>
                <b>{formatAfterSalesMoney(ticket.proposed_amount)}</b>
              </div>
            </div>
            <Alert
              type="warning"
              showIcon
              className="mt12"
              title={
                actionMode === 'deny'
                  ? '拒绝将写入售后历史，不产生退款'
                  : '确认只允许执行，不代表退款成功'
              }
              description={
                actionMode === 'deny'
                  ? '拒绝原因会保留；已确认后的方案变更必须遵循服务端状态，不能复用旧确认 ID。'
                  : '金额、政策资格与可退余额由服务端最终校验。退款、退货结果分别记录，渠道未知时必须先核对。'
              }
            />
            <Form<ResolutionValues>
              form={resolutionForm}
              layout="vertical"
              preserve={false}
              className="mt14"
              initialValues={{
                resolution:
                  actionMode === 'deny' ? 'deny' : defaultResolution,
                amount: actionMode === 'deny' ? '0.00' : defaultAmount,
                reason: '',
                confirm: false,
              }}
              onValuesChange={(changed) => {
                if (
                  Object.prototype.hasOwnProperty.call(changed, 'resolution') &&
                  changed.resolution === 'deny'
                ) {
                  resolutionForm.setFieldsValue({ amount: '0.00' });
                }
              }}
              onFinish={(values) => void submitResolution(values)}
            >
              <Form.Item
                name="resolution"
                label="确认处理方案"
                rules={[{ required: true, message: '请选择处理方案' }]}
              >
                <select className="select">
                  {RESOLUTION_OPTIONS.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </Form.Item>
              <Form.Item
                name="amount"
                label={`确认金额（${currency}）`}
                rules={[
                  { required: true, message: '请填写确认金额' },
                  {
                    validator: async (_, value: string) => {
                      if (!/^\d+(\.\d{1,4})?$/.test(value ?? '')) {
                        throw new Error('金额只能是非负十进制数，最多 4 位小数');
                      }
                      const resolution =
                        resolutionForm.getFieldValue('resolution');
                      if (
                        REFUND_RESOLUTIONS.has(resolution) &&
                        Number(value) <= 0
                      ) {
                        throw new Error('退款方案金额必须大于 0');
                      }
                      if (resolution === 'deny' && Number(value) !== 0) {
                        throw new Error('拒绝方案金额必须为 0');
                      }
                    },
                  },
                ]}
              >
                <Input
                  inputMode="decimal"
                  placeholder="以服务端可退余额与政策校验为准"
                />
              </Form.Item>
              <div className="note-box">
                本次确认绑定政策版本 {policyVersion || '未返回'}。
                例外/超限、金额变更或政策变化会使原确认失效，必须遵循服务端返回的版本与状态。
              </div>
              <Form.Item
                name="confirm"
                valuePropName="checked"
                className="mt12"
                rules={[
                  {
                    validator: async (_, value: boolean) => {
                      if (!value) {
                        throw new Error('请完成二次确认');
                      }
                    },
                  },
                ]}
              >
                <Checkbox>
                  我已核对政策、申请明细、金额与风险；知悉确认只允许执行，
                  不代表退款成功；金额与资格以服务端校验为准。
                </Checkbox>
              </Form.Item>
              <Form.Item
                name="reason"
                label={actionMode === 'deny' ? '拒绝原因' : '确认原因'}
                rules={[
                  { required: true, message: '请填写原因' },
                  { min: 4, message: '原因至少 4 个字符' },
                ]}
              >
                <Input.TextArea
                  rows={3}
                  maxLength={300}
                  showCount
                  placeholder={
                    actionMode === 'deny'
                      ? '说明拒绝依据，例如：买家未提供必要证据或方案超出可退范围'
                      : '说明确认依据，例如：已核对政策与金额，同意此特殊售后方案'
                  }
                />
              </Form.Item>
            </Form>
          </>
        ) : null}
      </Modal>

      <Modal
        open={channelOpen}
        title="核对退款渠道结果"
        okText="执行核对"
        cancelText="取消"
        confirmLoading={channelSubmitting}
        onOk={() => void submitChannelCheck()}
        onCancel={() => {
          if (!channelSubmitting) setChannelOpen(false);
        }}
        destroyOnHidden
      >
        {channelError ? (
          <Alert
            type="error"
            showIcon
            title={channelError}
            className="mb12"
          />
        ) : null}
        <Alert
          type="warning"
          showIcon
          title="结果未知，禁止盲目重试"
          description="请按幂等键、退款记录或渠道单号查询外部系统，确认结果后再更新状态。"
        />
        {unknownRefund ? (
          <div className="sf-confirm-card mt14">
            <div>
              <span>退款记录</span>
              <b className="mono">{unknownRefund.id}</b>
            </div>
            <div>
              <span>金额</span>
              <b>{formatAfterSalesMoney(unknownRefund.amount)}</b>
            </div>
            <div>
              <span>幂等键</span>
              <b className="mono">
                {unknownRefund.idempotency_key || '未返回'}
              </b>
            </div>
          </div>
        ) : null}
        <div className="field mt14">
          <label className="label">核对依据</label>
          <Input.TextArea
            rows={3}
            value={channelReason}
            onChange={(event) => setChannelReason(event.target.value)}
            maxLength={300}
            showCount
            placeholder="例如：已按退款记录 ID 在模拟渠道查询，确认回执状态"
          />
        </div>
        <div className="note-box">
          核对不会创建第二笔退款；页面只刷新服务端返回的退款状态和渠道单号。
        </div>
      </Modal>
    </PageContainer>
  );
}
