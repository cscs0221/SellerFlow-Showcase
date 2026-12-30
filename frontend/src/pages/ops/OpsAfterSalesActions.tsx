import { Alert, Checkbox, Form, Input, InputNumber, Modal, Select } from 'antd';
import { afterSalesApi } from '../../api/afterSales';
import type {
  AfterSalesTicketDetail, ChannelCheckRequest, OpsAssignRequest, OpsReturnRequest,
  OpsRefundRequest, ResolutionRequest, OpsServiceContext,
} from '../../api/afterSalesTypes';
import { ApiError } from '../../api/client';
import { getAfterSalesPolicyVersion, getAfterSalesResolutionLabel } from './confirmationUtils';
import { eligibleAssignees, caseNeedsRecheck, refundExecutionAmount } from './afterSalesWorkbenchUtils';
import { formatAfterSalesMoney } from '../../api/afterSalesMoney';

export type DeskAction =
  | { type: 'assign'; body: OpsAssignRequest }
  | { type: 'reply'; content: string }
  | { type: 'resolution'; body: ResolutionRequest }
  | { type: 'refund'; body: OpsRefundRequest }
  | { type: 'return'; body: OpsReturnRequest }
  | { type: 'channel'; body: ChannelCheckRequest }
  | { type: 'close'; body: { reason?: string } };

export interface DeskActionModal {
  type: DeskAction['type'];
  id?: string;
  recordType?: 'refund' | 'return';
  initialText?: string;
}

interface ActionFields {
  reason?: string;
  assignee?: string;
  content?: string;
  quantity?: number;
  inspected?: boolean;
  sellable?: number;
  unsellable?: number;
  retain?: boolean;
}

const actionTitle: Record<DeskAction['type'], string> = {
  assign: '指派工单', reply: '发送处理意见给买家', resolution: '确认标准处理方案',
  refund: '提交退款执行', return: '登记退货', channel: '核对渠道回执', close: '关闭售后工单',
};

function validReceipt(ok: unknown) {
  if (!ok) throw new ApiError(200, 'INVALID_RESPONSE', '服务端回执不完整，请刷新工单核对结果。');
}

export async function executeDeskAction(token: string, id: string, action: DeskAction, key: string): Promise<string> {
  switch (action.type) {
    case 'assign': {
      const result = await afterSalesApi.assign(token, id, action.body, key);
      validReceipt(result?.id === id);
      return '负责人已更新';
    }
    case 'reply': {
      const result = await afterSalesApi.reply(token, id, { content: action.content, client_message_id: key }, key);
      validReceipt(result?.id && result.visibility === 'buyer');
      return '处理意见已发送给买家';
    }
    case 'resolution': {
      const result = await afterSalesApi.confirmResolution(token, id, action.body, key);
      validReceipt(result?.ticket_id === id && result.status);
      return result.confirmation_id ? `处理方案已确认 · 确认 ID ${result.confirmation_id}` : '标准处理方案已记录';
    }
    case 'refund': {
      const result = await afterSalesApi.refund(token, id, action.body, key);
      validReceipt(result?.refund_id && result.execution_id && result.status);
      return `退款请求已受理 · ${result.refund_id} · 执行记录 ${result.execution_id}`;
    }
    case 'return': {
      const result = await afterSalesApi.registerReturn(token, id, action.body, key);
      validReceipt(result?.return_id && result.status);
      return `退货登记已回执 · ${result.return_id}`;
    }
    case 'channel': {
      const result = await afterSalesApi.checkChannel(token, id, action.body, key);
      validReceipt(result?.channel_status);
      return '渠道核对已返回，请查看对应退款或退货记录';
    }
    case 'close': {
      const result = await afterSalesApi.close(token, id, action.body, key);
      validReceipt(result?.id === id && result.status);
      return result.status === 'closed' ? '工单已关闭，历史记录已保留' : '关单请求已返回，请核对当前工单状态';
    }
  }
}

export function OpsAfterSalesActionDialog({ modal, ticket, context, busy, disabled, dismiss, submit }: {
  modal: DeskActionModal; ticket: AfterSalesTicketDetail; context?: OpsServiceContext;
  busy: boolean; disabled: boolean; dismiss: () => void; submit: (action: DeskAction) => void;
}) {
  const [form] = Form.useForm<ActionFields>();
  const inspected = Form.useWatch('inspected', form);
  const policy = getAfterSalesPolicyVersion(ticket);
  const refund = refundExecutionAmount(ticket);
  const unresolved = caseNeedsRecheck(ticket);
  const requiresReason = ['resolution', 'refund', 'return', 'close'].includes(modal.type);
  const maxReturn = ticket.return_available_qty;

  function confirm(fields: ActionFields) {
    if (disabled || busy) return;
    const reason = fields.reason?.trim();
    switch (modal.type) {
      case 'assign':
        if (fields.assignee && eligibleAssignees(context).some((candidate) => candidate.id === fields.assignee)) {
          submit({ type: 'assign', body: { assignee_employee_id: fields.assignee, reason } });
        }
        break;
      case 'reply':
        if (fields.content?.trim()) submit({ type: 'reply', content: fields.content.trim() });
        break;
      case 'resolution':
        if (reason && policy && ticket.proposed_resolution && ticket.proposed_amount) submit({ type: 'resolution',
          body: { resolution: ticket.proposed_resolution, amount: ticket.proposed_amount, policy_version: policy, reason, confirm: false } });
        break;
      case 'refund':
        if (reason && refund) submit({ type: 'refund', body: { amount: refund, reason, confirmation_id: ticket.confirmation_id } });
        break;
      case 'return': {
        const quantity = fields.quantity ?? 0;
        const sellable = fields.sellable ?? 0;
        const unsellable = fields.unsellable ?? 0;
        if (!reason || !Number.isSafeInteger(quantity) || quantity < 1 || (maxReturn != null && quantity > maxReturn)) return;
        if (fields.inspected && (!Number.isSafeInteger(sellable) || !Number.isSafeInteger(unsellable) ||
          sellable < 0 || unsellable < 0 || sellable + unsellable > quantity || sellable + unsellable < 1)) {
          form.setFields([{ name: 'sellable', errors: ['两类质检数量之和须大于 0 且不超过本次实收。'] }]);
          return;
        }
        submit({ type: 'return', body: {
          quantity, reason, confirmation_id: ticket.confirmation_id,
          ...(fields.inspected ? { sellable_qty: sellable, unsellable_qty: unsellable } : {}),
        } });
        break;
      }
      case 'channel':
        if (modal.id) submit({ type: 'channel', body: {
          ...(modal.recordType === 'return' ? { return_id: modal.id } : { refund_id: modal.id }), reason,
        } });
        break;
      case 'close':
        if (reason && (!unresolved || fields.retain)) submit({ type: 'close', body: { reason } });
        break;
    }
  }

  return <Modal open title={actionTitle[modal.type]} onCancel={dismiss}
    onOk={() => form.submit()} confirmLoading={busy} closable={!busy} keyboard={!busy}
    mask={{ closable: false }} cancelButtonProps={{ disabled: busy }} okButtonProps={{ disabled }}
    okText={modal.type === 'reply' ? '确认发送' : '确认提交'}>
    <div className="sumline"><span>工单 / 订单</span><b>{ticket.ticket_no} / {ticket.order_no || ticket.order_id}</b></div>
    {modal.type === 'resolution' && <>
      <div className="sumline"><span>标准方案</span><b>{getAfterSalesResolutionLabel(ticket.proposed_resolution)}</b></div>
      <div className="sumline"><span>方案金额 / 政策版本</span><b>{formatAfterSalesMoney(ticket.proposed_amount)} / {policy ?? '未返回'}</b></div>
    </>}
    {modal.type === 'refund' && <>
      <div className="sumline"><span>退款金额</span><b>{formatAfterSalesMoney(refund)}</b></div>
      <div className="sumline"><span>确认 ID</span><b className="mono">{ticket.confirmation_id ?? '未返回'}</b></div>
    </>}
    {modal.type === 'channel' && <div className="sumline"><span>{modal.recordType === 'return' ? '退货记录' : '退款记录'}</span><b>{modal.id}</b></div>}
    {modal.type === 'close' && unresolved && <Alert className="mt12" type="warning" showIcon title="此工单仍有待核对事项"
      description="关单是否允许由服务端校验。若成功关闭，处理记录与未核对事项均保留。" />}
    <Form<ActionFields> className="mt12" form={form} layout="vertical" onFinish={confirm} disabled={busy || disabled}
      initialValues={{ content: modal.initialText, assignee: context?.assignee?.id, quantity: 1 }}>
      {modal.type === 'assign' && <Form.Item name="assignee" label="本店负责人" rules={[{ required: true, message: '请选择负责人' }]}>
        <Select options={eligibleAssignees(context).map((candidate) => ({ value: candidate.id, label: candidate.display_name }))} />
      </Form.Item>}
      {modal.type === 'reply' && <Form.Item name="content" label="发送给买家的内容"
        extra="请核对发给买家的内容，移除内部备注及资料。"
        rules={[{ required: true, whitespace: true, message: '请填写发送内容' }]}>
        <Input.TextArea rows={4} maxLength={3000} showCount />
      </Form.Item>}
      {modal.type === 'return' && <>
        <Form.Item name="quantity" label="实际收到数量（件）" extra={maxReturn != null ? `当前可登记 ${maxReturn} 件` : '可接收数量由服务端校验'}
          rules={[{ required: true, type: 'integer', min: 1, max: maxReturn, message: '请输入允许范围内的正整数' }]}>
          <InputNumber min={1} max={maxReturn} />
        </Form.Item>
        <Form.Item name="inspected" valuePropName="checked"><Checkbox>同时登记已完成的质检结果</Checkbox></Form.Item>
        {inspected && <div className="row gap8 wrap">
          <Form.Item name="sellable" label="可售件数" rules={[{ type: 'integer', min: 0 }]}><InputNumber min={0} /></Form.Item>
          <Form.Item name="unsellable" label="不可售件数" rules={[{ type: 'integer', min: 0 }]}><InputNumber min={0} /></Form.Item>
        </div>}
      </>}
      {modal.type !== 'reply' && <Form.Item name="reason" label={requiresReason ? '处理原因' : '操作说明（选填）'}
        rules={requiresReason ? [{ required: true, whitespace: true, message: '请填写处理原因' }] : undefined}>
        <Input.TextArea rows={2} maxLength={500} />
      </Form.Item>}
      {modal.type === 'close' && unresolved && <Form.Item name="retain" valuePropName="checked"
        rules={[{ validator: (_, value) => value ? Promise.resolve() : Promise.reject(new Error('请确认保留未核对事项')) }]}>
        <Checkbox>保留当前未核对事项</Checkbox>
      </Form.Item>}
    </Form>
  </Modal>;
}
