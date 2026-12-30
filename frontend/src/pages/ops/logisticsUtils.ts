import { ApiError } from '../../api/client';
import type { PurchaseOrder, Shipment } from '../../api/opsProcurementTypes';

export const SHIPMENT_STATUSES: Record<string, string> = {
  created: '待发运', shipped: '已发运', in_transit: '运输中', customs: '清关中',
  delivered: '已送达', fba_signed: '物流已签收', signed: '物流已签收',
  fba_received: 'FBA 已接收', fulfillable: '可履约', exception: '异常', cancelled: '已取消',
};

export function shipmentStage(shipment: Shipment) {
  if (shipment.can_edit_quantities && (shipment.fba_received_qty ?? 0) > 0 &&
      (shipment.fba_received_qty ?? 0) < (shipment.planned_qty ?? 0)) return '部分接收';
  return SHIPMENT_STATUSES[shipment.status] ?? shipment.status;
}

export const TRANSIT_STATUSES = ['shipped', 'in_transit', 'customs'];

const SOURCE_LABELS: Record<string, string> = {
  manual: '人工登记', demo: '模拟数据', imported: '导入记录', platform: '平台记录',
  carrier: '承运商回传', historical: '历史样本', configuration: '配置值',
};

export function logisticsSource(source?: string) {
  return source ? SOURCE_LABELS[source] ?? source : '未知';
}

export function logisticsDate(value?: string, timezone?: string) {
  if (!value) return '未知';
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  const date = new Date(value);
  if (Number.isNaN(date.getTime()) || !timezone) return '未知';
  try {
    return new Intl.DateTimeFormat('zh-CN', {
      timeZone: timezone, dateStyle: 'medium', timeStyle: 'short', hourCycle: 'h23',
    }).format(date);
  } catch {
    return '未知';
  }
}

export function logisticsQty(quantity?: number | null) {
  return typeof quantity === 'number' && Number.isFinite(quantity) ? quantity.toLocaleString('zh-CN') : '未知';
}

export function localDateTimeInput() {
  const date = new Date();
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60_000);
  return local.toISOString().slice(0, 16);
}

export function canReceiveOrder(order: PurchaseOrder) {
  return ['confirmed', 'executing', 'partially_received'].includes(order.status);
}

export function describeLogisticsError(error: unknown) {
  if (!(error instanceof ApiError)) return '操作未完成，请核对记录后重试。';
  switch (error.code) {
    case 'OVER_RECEIPT_REQUIRES_CONFIRMATION':
      return '实收超过最新未收量。请刷新采购明细，核对超收数量后由运营确认。';
    case 'INSUFFICIENT_STOCK': {
      const qty = error.details && typeof error.details === 'object' && 'available_qty' in error.details
        ? error.details.available_qty : undefined;
      return typeof qty === 'number'
        ? `发运数量超过可调拨量，接口返回当前可调拨 ${qty} 件。请刷新后调整数量。`
        : '发运数量超过当前可调拨量，请刷新库存后调整数量。';
    }
    case 'STATE_CONFLICT':
    case 'VERSION_CONFLICT':
    case 'DATA_STALE':
      return `${error.message}。请刷新并核对当前业务状态后重新确认。`;
    case 'IDEMPOTENCY_CONFLICT':
    case 'DUPLICATE_ACTION':
      return '该批次或请求已登记。请核对已有记录后处理。';
    default:
      return error.message;
  }
}

export const milestoneLabels = {
  purchase_receipt_completed: '采购收货完成',
  shipped: '国内发运',
  departure: '离港',
  arrival: '到港',
  customs: '清关完成',
  delivered: '送达 FBA',
  fba_signed: '物流签收',
  fba_received: 'FBA 接收',
  fulfillable: 'FBA 可履约',
};

export const timingSegments: Record<string, string> = {
  domestic: '国内段 · 收货完成 → 国内发运',
  export: '出口段 · 国内发运 → 离港',
  international: '国际段 · 离港 → 到港',
  customs: '清关段 · 到港 → 清关完成',
  delivery: '送仓段 · 清关完成 → 签收',
  receipt: '接收段 · 签收 → FBA 接收',
  listing: '上架段 · FBA 接收 → 可履约',
  total: '总时效 · 国内发运 → 可履约',
  purchase_total: '补充口径 · 采购收货 → 可履约',
};

export const discrepancyLabels: Record<string, string> = {
  short: '短收', over: '超收', damaged: '破损', lost: '丢失', rejected: '拒收',
  receipt_difference: '接收差异', listing_difference: '上架差异',
};
