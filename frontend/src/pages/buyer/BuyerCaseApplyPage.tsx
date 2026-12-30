import { Alert, Button, Form, Input, InputNumber, Modal, Select } from 'antd';
import { useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { buyerOrdersApi } from '../../api/buyerOrders';
import type { BuyerCaseCreate } from '../../api/buyerOrderTypes';
import { ApiError } from '../../api/client';
import { useAuth } from '../../auth/AuthContext';
import { PageContainer } from '../../components/PageContainer';
import { StateFeedback } from '../../components/StateFeedback';
import { useBuyerOrderDetail } from './BuyerOrderDetailPage';
import { BuyerOrderFeedback, OrderSection, OrderStatus, PendingBuyerAction, RecordSource, useBuyerCaseAction } from './BuyerOrderCommon';
import {
  applicationLimit, canApplyItem, casePath, duplicateTicket, issueLabels, issueOptions,
  itemGate, labelOf, orderLabels, orderMoney, orderPath, resolutionLabels, resolutionOptions,
} from './buyerOrderUtils';

type FormValues = Pick<BuyerCaseCreate, 'order_item_id' | 'quantity' | 'issue_type' | 'requested_resolution' | 'description'>;

export function BuyerCaseApplyPage() {
  const { buyer } = useAuth();
  const { orderId } = useParams();
  const [params] = useSearchParams();
  if (!buyer || !orderId) return null;
  const item = params.get('item_id') ?? undefined;
  return <Apply key={`${buyer.token}:${orderId}:${item ?? ''}`} token={buyer.token} buyerId={buyer.profile.id}
    orderId={orderId} requestedItem={item} />;
}

function Apply({ token, buyerId, orderId, requestedItem }: {
  token: string; buyerId: string; orderId: string; requestedItem?: string;
}) {
  const [form] = Form.useForm<FormValues>();
  const navigate = useNavigate();
  const resource = useBuyerOrderDetail(token, orderId);
  const [preview, setPreview] = useState<FormValues>();
  const [checkedCase, setCheckedCase] = useState<{ id: string; no: string }>();
  const action = useBuyerCaseAction(`${buyerId}.application.${orderId}`, async (body: BuyerCaseCreate, key) => {
    if (body.order_id !== orderId) throw new ApiError(403, 'BUYER_DATA_FORBIDDEN', '申请订单与页面订单不一致。');
    const receipt = await buyerOrdersApi.createCase(token, body, key);
    if (receipt.order_id !== orderId) throw new ApiError(200, 'INVALID_RESPONSE', '申请回执的订单无法核对。');
    return receipt;
  }, (receipt) => {
    navigate(casePath(receipt.id), { replace: true, state: { appliedTicket: receipt.id } });
  });
  const order = resource.data;
  const selected = Form.useWatch('order_item_id', form);
  const issue = Form.useWatch('issue_type', form);
  const chosen = order?.items.find((item) => item.id === selected);
  const gate = order && chosen ? itemGate(order, chosen.id) : undefined;
  const limit = applicationLimit(gate, issue);
  const amount = gate?.options?.find((option) => option.issue_type === issue)?.refundable_amount ?? gate?.refundable_amount;
  const duplicate = action.cause ? duplicateTicket(action.cause) : undefined;
  const blocked = action.cause?.status === 403;
  const eligibleItems = order?.items.filter((item) => canApplyItem(order, item.id)) ?? [];
  const wrongItem = requestedItem && order && !order.items.some((item) => item.id === requestedItem);
  const reviewDisabled = resource.loading || action.saving || !!action.pending || blocked;

  function validate(values: FormValues) {
    if (!order || !canApplyItem(order, values.order_item_id)) {
      form.setFields([{ name: 'order_item_id', errors: ['请选择当前订单内可申请的商品。'] }]);
      return false;
    }
    const setting = itemGate(order, values.order_item_id);
    const max = applicationLimit(setting, values.issue_type);
    if (!issueOptions(setting).includes(values.issue_type) || !resolutionOptions(setting, values.issue_type).includes(values.requested_resolution)) {
      form.setFields([{ name: 'requested_resolution', errors: ['此问题不支持所选方案，请重新选择。'] }]);
      return false;
    }
    if (max === undefined || !Number.isSafeInteger(values.quantity) || values.quantity < 1 || values.quantity > max) {
      form.setFields([{ name: 'quantity', errors: [max === undefined ? '当前可申请数量未返回。' : `请输入 1 至 ${max} 件。`] }]);
      return false;
    }
    return true;
  }

  async function verifyPending() {
    const pending = action.pending;
    if (!pending) return;
    const orderResponse = await resource.refresh();
    if (!orderResponse) return;
    try {
      const recent = await buyerOrdersApi.listCases(token, { page: 1 });
      const matching = recent.items.find((record) => record.order_id === orderId &&
        !['resolved', 'closed'].includes(record.status) && record.items?.some((item) =>
          item.order_item_id === pending.payload.order_item_id && item.issue_type === pending.payload.issue_type));
      setCheckedCase(matching ? { id: matching.id, no: matching.ticket_no } : undefined);
    } catch { setCheckedCase(undefined); }
    action.setChecked(true);
  }

  return <PageContainer title="申请售后" description={order && `${order.store.name} · ${order.order_no}`}
    actions={<><Link className="btn" to={orderPath(orderId)}>返回订单详情</Link>
      <Link className="btn" to="/buyer/orders">更换订单</Link></>}>
    {!order ? <BuyerOrderFeedback resource={resource} label="售后资格" /> : <>
      {wrongItem && <Alert className="mb14" type="warning" showIcon title="链接中的商品不属于当前订单，请重新选择订单商品。" />}
      {action.pending && <PendingBuyerAction {...action} verify={verifyPending} replay={() => void action.replay()}>
        <div><Link to={checkedCase ? casePath(checkedCase.id) : '/buyer/after-sales'}>
          {checkedCase ? `查看匹配的工单 ${checkedCase.no}` : '查看售后进度'}
        </Link></div>
      </PendingBuyerAction>}
      {action.cause && <Alert className="mb14" showIcon type={duplicate ? 'warning' : 'error'}
        title={duplicate ? '该商品同一问题已有活动工单' : blocked ? '当前账号无法为此订单申请售后' : action.cause.message || '申请未提交'}
        description={duplicate ? '可查看原工单的进度，在允许补充时继续提交信息。' :
          action.cause.status === 409 || blocked ? '请刷新订单和资格后核对申请条件。' : undefined}
        action={duplicate ? <Link className="btn btn-sm" to={duplicate.id ? casePath(duplicate.id) : '/buyer/after-sales'}>
          {duplicate.no ? `查看 ${duplicate.no}` : '查看原工单'}
        </Link> : action.cause.status === 409 || blocked ?
          <Button size="small" loading={resource.loading} onClick={async () => {
            if (await resource.refresh()) action.clearError();
          }}>刷新资格</Button> : undefined} />}
      {!eligibleItems.length && !action.pending ? <div className="card">
        <StateFeedback kind="empty" title="此订单暂无可申请的商品"
          description={order.after_sales_entry?.reason ?? '未收到可用的售后资格或数量，请在订单详情刷新。'}
          action={<Link className="btn" to={orderPath(order.id)}>返回订单详情</Link>} /></div> :
        <div className="sf-order-detail-grid">
          <Form<FormValues> form={form} layout="vertical" disabled={reviewDisabled}
            initialValues={{ order_item_id: requestedItem && canApplyItem(order, requestedItem) ? requestedItem : undefined, quantity: 1 }}
            onFinish={(values) => {
              if (!validate(values)) return;
              action.clearError();
              setPreview({ ...values, description: values.description.trim() });
            }}>
            <OrderSection title="选择订单商品" extra={<div className="row gap6">
              <OrderStatus value={order.status} labels={orderLabels} /><RecordSource simulated={order.simulated} label="模拟订单" />
            </div>}>
              <Form.Item name="order_item_id" label="订单商品" rules={[{ required: true, message: '请选择订单商品' }]}>
                <Select placeholder="选择本单商品" options={order.items.map((line) => ({
                  value: line.id, label: `${line.title}${canApplyItem(order, line.id) ? '' : '（暂不可申请）'}`,
                  disabled: !canApplyItem(order, line.id),
                }))} onChange={() => form.setFieldsValue({ issue_type: undefined, requested_resolution: undefined, quantity: 1 })} />
              </Form.Item>
              <Form.Item name="quantity" label="申请数量（件）"
                extra={limit === undefined ? '可申请数量随商品及问题类型返回。' : `当前可申请 ${limit} 件`}
                rules={[{ required: true, type: 'integer', min: 1, message: '请输入正整数' }]}>
                <InputNumber min={1} max={limit && limit > 0 ? limit : undefined} style={{ width: '100%' }} />
              </Form.Item>
            </OrderSection>
            <OrderSection title="问题与期望方案">
              <Form.Item name="issue_type" label="问题类型" rules={[{ required: true, message: '请选择问题类型' }]}>
                <Select disabled={!gate || reviewDisabled} placeholder="选择问题类型"
                  options={issueOptions(gate).map((value) => ({ value, label: labelOf(issueLabels, value) }))}
                  onChange={() => form.setFieldsValue({ requested_resolution: undefined, quantity: 1 })} />
              </Form.Item>
              <Form.Item name="requested_resolution" label="期望方案" rules={[{ required: true, message: '请选择期望方案' }]}>
                <Select disabled={!issue || reviewDisabled} placeholder="选择期望方案"
                  options={resolutionOptions(gate, issue).map((value) => ({ value, label: labelOf(resolutionLabels, value) }))} />
              </Form.Item>
              <Form.Item name="description" label="问题描述" rules={[{ required: true, whitespace: true, message: '请描述商品问题' }]}>
                <Input.TextArea rows={4} maxLength={500} showCount placeholder="描述商品问题和发生时间" />
              </Form.Item>
              <Button type="primary" htmlType="submit" disabled={reviewDisabled}>核对售后申请</Button>
            </OrderSection>
          </Form>
          <OrderSection title="申请资格与金额">
            <div className="sumline"><span>当前店铺</span><b>{order.store.name}</b></div>
            <div className="sumline"><span>订单编号</span><b className="mono">{order.order_no}</b></div>
            <div className="sumline"><span>已选商品</span><b>{chosen?.title ?? '请选择'}</b></div>
            <div className="sumline"><span>可申请数量</span><b>{limit === undefined ? '未返回' : `${limit} 件`}</b></div>
            <div className="sumline total"><span>可退金额（接口返回）</span><b>{orderMoney(amount)}</b></div>
            <p className="f12 dim mt12">申请提交后由店铺核验。实际退款金额与结果以退款记录为准。</p>
          </OrderSection>
        </div>}
    </>}
    <Modal open={!!preview && !action.pending && !!order} title="确认提交售后申请"
      onCancel={() => setPreview(undefined)} confirmLoading={action.saving} closable={!action.saving}
      keyboard={!action.saving} mask={{ closable: false }} cancelButtonProps={{ disabled: action.saving }}
      okText="提交申请" okButtonProps={{ disabled: reviewDisabled || !!action.cause }}
      onOk={async () => {
        if (!preview || reviewDisabled) return;
        if (!validate(preview)) { setPreview(undefined); return; }
        await action.send({ ...preview, order_id: orderId, attachments: [] });
        setPreview(undefined);
      }}>
      {preview && <>
        <div className="sumline"><span>店铺订单</span><b>{order?.order_no}</b></div>
        <div className="sumline"><span>商品与数量</span><b>{order?.items.find((item) => item.id === preview.order_item_id)?.title} × {preview.quantity}</b></div>
        <div className="sumline"><span>问题</span><b>{labelOf(issueLabels, preview.issue_type)}</b></div>
        <div className="sumline"><span>期望方案</span><b>{labelOf(resolutionLabels, preview.requested_resolution)}</b></div>
        {action.cause && <Alert className="mt12" showIcon type="warning"
          title={duplicate ? '已存在同类售后工单' : action.cause.message || '申请未提交'} description="关闭确认卡后查看处理入口。" />}
      </>}
    </Modal>
  </PageContainer>;
}
