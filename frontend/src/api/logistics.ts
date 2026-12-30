import { ApiError, isMockMode } from './client';
import { employeeRequest } from './employeeRequest';
import {
  mockCreatePurchaseReceipt,
  mockCreateShipment,
  mockGetShipmentDetail,
  mockGetShipments,
  mockGetShipmentTimeline,
  mockListPurchaseReceipts,
  mockUpdateShipmentQuantities,
} from './mockProcurement';
import type {
  ReceiptRequest,
  ReceiptResult,
  ShipmentCreateRequest,
  ShipmentDetail,
  ShipmentQuery,
  ShipmentQuantitiesRequest,
  ShipmentTimeline,
} from './logisticsTypes';
import type { Page, PurchaseReceipt, Shipment } from './opsProcurementTypes';

const shipmentPath = (id: string) => `/ops/shipments/${encodeURIComponent(id)}`;
const receiptsPath = (id: string) => `/ops/purchase-orders/${encodeURIComponent(id)}/receipts`;

export const logisticsApi = {
  listShipments(token: string, filters: ShipmentQuery = {}) {
    const query = { page_size: 20, ...filters };
    if (isMockMode) return mockGetShipments(token, query);
    return employeeRequest<Page<Shipment>>('/ops/shipments', token, { query });
  },

  getShipment(token: string, id: string) {
    if (isMockMode) return mockGetShipmentDetail(token, id);
    return employeeRequest<ShipmentDetail>(shipmentPath(id), token);
  },

  getTimeline(token: string, id: string) {
    if (isMockMode) return mockGetShipmentTimeline(token, id);
    return employeeRequest<ShipmentTimeline>(`${shipmentPath(id)}/timeline`, token);
  },

  updateQuantities(token: string, id: string, body: ShipmentQuantitiesRequest, idempotencyKey: string) {
    if (isMockMode) return mockUpdateShipmentQuantities(token, id, body, idempotencyKey);
    return employeeRequest<ShipmentDetail>(`${shipmentPath(id)}/quantities`, token, {
      method: 'PUT', body, idempotencyKey,
    });
  },

  listReceipts(token: string, orderId: string, page = 1) {
    if (isMockMode) return mockListPurchaseReceipts(token, orderId, page);
    return employeeRequest<Page<PurchaseReceipt>>(receiptsPath(orderId), token, {
      query: { page, page_size: 20 },
    });
  },

  async createReceipt(token: string, orderId: string, payload: ReceiptRequest, idempotencyKey: string) {
    const body = { ...payload, idempotency_key: idempotencyKey };
    if (isMockMode) return mockCreatePurchaseReceipt(token, orderId, body);
    const result = await employeeRequest<ReceiptResult>(receiptsPath(orderId), token, {
      method: 'POST', body, idempotencyKey,
    });
    if (!result?.receipt_id || !result.status) throw new ApiError(200, 'INVALID_RESPONSE', '收货回执缺少记录标识或状态');
    return result;
  },

  async createShipment(token: string, body: ShipmentCreateRequest, idempotencyKey: string) {
    if (isMockMode) return mockCreateShipment(token, body, idempotencyKey);
    const result = await employeeRequest<Shipment>('/ops/shipments', token, {
      method: 'POST', body, idempotencyKey,
    });
    if (!result?.id || !result.status) throw new ApiError(200, 'INVALID_RESPONSE', '发运回执缺少货件标识或状态');
    return result;
  },
};
