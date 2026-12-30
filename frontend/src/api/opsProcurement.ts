import { isMockMode } from './client';
import { employeeRequest } from './employeeRequest';
import { newIdempotencyKey } from './idempotency';
import type {
  AlertActionRequest,
  ConfirmPlanResult,
  ConfirmPlanVersionRequest,
  CreatePlanVersionRequest,
  DailySales,
  DailySalesFilters,
  Execution,
  FbaInventorySnapshot,
  InventoryBalance,
  Page,
  OpsProductSummary,
  PurchaseOrder,
  PurchaseOrderDetail,
  PurchasePlan,
  PurchasePlanDetail,
  PurchasePlanVersion,
  ReplenishmentAlert,
  ReplenishmentCalculation,
  ReplenishmentRule,
  ScanProgress,
  ScanStartResult,
  Shipment,
  SubmitPlanVersionRequest,
  UpdatePlanVersionRequest,
  UpdateRuleRequest,
} from './opsProcurementTypes';
import {
  mockAlertAction,
  mockCancelPurchaseOrder,
  mockConfirmPlanVersion,
  mockCreatePlanFromAlert,
  mockCreatePlanVersion,
  mockGetDailySales,
  mockGetExecution,
  mockGetFbaSnapshots,
  mockGetInventoryBalances,
  mockGetPlanDetail,
  mockDeletePlan,
  mockDeleteResolvedAlert,
  mockGetPurchaseOrderDetail,
  mockGetRules,
  mockGetShipments,
  mockListAlerts,
  mockListCalculations,
  mockListPlans,
  mockListPurchaseOrders,
  mockOpsProducts,
  mockRecheckExecution,
  mockScanProgress,
  mockStartScan,
  mockSubmitPlanVersion,
  mockUpdatePlanVersion,
  mockUpdateRule,
} from './mockProcurement';

export const inventoryApi = {
  async getProducts(
    token: string,
    query?: { page?: number; page_size?: number; keyword?: string; status?: OpsProductSummary['status'] },
  ): Promise<Page<OpsProductSummary>> {
    if (isMockMode) return mockOpsProducts(token, query);
    return employeeRequest<Page<OpsProductSummary>>('/ops/products', token, {
      query: query ?? { page: 1, page_size: 100 },
    });
  },

  async getBalances(token: string): Promise<Page<InventoryBalance>> {
    if (isMockMode) return mockGetInventoryBalances(token);
    return employeeRequest<Page<InventoryBalance>>(
      '/ops/inventory/balances',
      token,
      { query: { page: 1, page_size: 100 } },
    );
  },

  async getFbaSnapshots(token: string): Promise<Page<FbaInventorySnapshot>> {
    if (isMockMode) return mockGetFbaSnapshots(token);
    return employeeRequest<Page<FbaInventorySnapshot>>(
      '/ops/fba-inventory',
      token,
      { query: { page: 1, page_size: 100 } },
    );
  },

  async getDailySales(token: string, filters: DailySalesFilters = {}): Promise<Page<DailySales>> {
    const query = { page: 1, page_size: 100, ...filters };
    if (isMockMode) return mockGetDailySales(token, query);
    return employeeRequest<Page<DailySales>>('/ops/daily-sales', token, { query });
  },

  async getShipments(token: string): Promise<Page<Shipment>> {
    if (isMockMode) return mockGetShipments(token);
    return employeeRequest<Page<Shipment>>('/ops/shipments', token, {
      query: { page: 1, page_size: 100 },
    });
  },

  async getRules(token: string): Promise<Page<ReplenishmentRule>> {
    if (isMockMode) return mockGetRules(token);
    return employeeRequest<Page<ReplenishmentRule>>(
      '/ops/replenishment/rules',
      token,
      { query: { page: 1, page_size: 100 } },
    );
  },

  async updateRule(
    token: string,
    productId: string,
    payload: UpdateRuleRequest,
  ): Promise<ReplenishmentRule> {
    const key = newIdempotencyKey('rule-update');
    if (isMockMode) {
      return mockUpdateRule(token, productId, payload, key);
    }
    return employeeRequest<ReplenishmentRule>(
      `/ops/replenishment/rules/${encodeURIComponent(productId)}`,
      token,
      {
        method: 'PUT',
        body: payload,
        idempotencyKey: key,
      },
    );
  },

  async startScan(token: string, productId?: string): Promise<ScanStartResult> {
    const key = newIdempotencyKey('scan');
    if (isMockMode) return mockStartScan(token, key);
    return employeeRequest<ScanStartResult>('/ops/replenishment/scan', token, {
      method: 'POST',
      body: productId ? { scope: 'product', product_id: productId } : { scope: 'all' },
      idempotencyKey: key,
    });
  },

  async getScanProgress(
    token: string,
    batchId: string,
  ): Promise<ScanProgress> {
    if (isMockMode) return mockScanProgress(token, batchId);
    return employeeRequest<ScanProgress>(
      `/ops/replenishment/scans/${encodeURIComponent(batchId)}`,
      token,
    );
  },

  async getCalculations(
    token: string,
    productId: string,
    limit = 5,
  ): Promise<Page<ReplenishmentCalculation>> {
    if (isMockMode) return mockListCalculations(token, productId, limit);
    return employeeRequest<Page<ReplenishmentCalculation>>(
      `/ops/replenishment/calculations/${encodeURIComponent(productId)}`,
      token,
      { query: { limit } },
    );
  },

  async listAlerts(
    token: string,
    filters: { status?: string; risk_level?: string; page?: number } = {},
  ): Promise<Page<ReplenishmentAlert>> {
    if (isMockMode) return mockListAlerts(token, filters);
    return employeeRequest<Page<ReplenishmentAlert>>(
      '/ops/replenishment/alerts',
      token,
      { query: { ...filters, page: filters.page ?? 1, page_size: 100 } },
    );
  },

  async deleteResolvedAlert(token: string, alertId: string) {
    if (isMockMode) return mockDeleteResolvedAlert(token, alertId);
    return employeeRequest<{ deleted: boolean }>(
      `/ops/replenishment/alerts/${encodeURIComponent(alertId)}`, token, { method: 'DELETE' },
    );
  },

  async alertAction(
    token: string,
    alertId: string,
    payload: AlertActionRequest,
  ): Promise<ReplenishmentAlert> {
    const key = newIdempotencyKey('alert-action');
    if (isMockMode) return mockAlertAction(token, alertId, payload, key);
    return employeeRequest<ReplenishmentAlert>(
      `/ops/replenishment/alerts/${encodeURIComponent(alertId)}/actions`,
      token,
      {
        method: 'POST',
        body: payload,
        idempotencyKey: key,
      },
    );
  },

  async createPlanFromAlert(
    token: string,
    alertId: string,
    note?: string,
  ): Promise<PurchasePlan> {
    const key = newIdempotencyKey('alert-plan');
    if (isMockMode) {
      return mockCreatePlanFromAlert(token, alertId, note, key);
    }
    return employeeRequest<PurchasePlan>(
      `/ops/replenishment/alerts/${encodeURIComponent(alertId)}/create-plan`,
      token,
      {
        method: 'POST',
        body: { note },
        idempotencyKey: key,
      },
    );
  },


};

export const procurementApi = {
  async listPlans(
    token: string,
    filters: { status?: string; page?: number; page_size?: number } = {},
  ): Promise<Page<PurchasePlan>> {
    if (isMockMode) return mockListPlans(token, filters);
    return employeeRequest<Page<PurchasePlan>>('/ops/purchase-plans', token, {
      query: { ...filters, page: filters.page ?? 1, page_size: filters.page_size ?? 100 },
    });
  },

  async deletePlan(token: string, planId: string) {
    if (isMockMode) return mockDeletePlan(token, planId);
    return employeeRequest<{ deleted: boolean }>(`/ops/purchase-plans/${encodeURIComponent(planId)}`, token, { method: 'DELETE' });
  },

  async getPlanDetail(
    token: string,
    planId: string,
  ): Promise<PurchasePlanDetail> {
    if (isMockMode) return mockGetPlanDetail(token, planId);
    return employeeRequest<PurchasePlanDetail>(
      `/ops/purchase-plans/${encodeURIComponent(planId)}`,
      token,
    );
  },

  async createPlanVersion(
    token: string,
    planId: string,
    payload: CreatePlanVersionRequest,
  ): Promise<PurchasePlanVersion> {
    const key = newIdempotencyKey('plan-version');
    if (isMockMode) return mockCreatePlanVersion(token, planId, payload, key);
    return employeeRequest<PurchasePlanVersion>(
      `/ops/purchase-plans/${encodeURIComponent(planId)}/versions`,
      token,
      {
        method: 'POST',
        body: payload,
        idempotencyKey: key,
      },
    );
  },

  async updatePlanVersion(
    token: string,
    versionId: string,
    payload: UpdatePlanVersionRequest,
  ): Promise<PurchasePlanVersion> {
    const key = newIdempotencyKey('plan-draft-edit');
    if (isMockMode) {
      return mockUpdatePlanVersion(token, versionId, payload, key);
    }
    return employeeRequest<PurchasePlanVersion>(
      `/ops/purchase-plan-versions/${encodeURIComponent(versionId)}`,
      token,
      {
        method: 'PATCH',
        body: payload,
        idempotencyKey: key,
      },
    );
  },

  async submitPlanVersion(
    token: string,
    versionId: string,
    payload: SubmitPlanVersionRequest,
  ): Promise<PurchasePlanVersion> {
    const key = newIdempotencyKey('plan-submit');
    if (isMockMode) {
      return mockSubmitPlanVersion(token, versionId, payload, key);
    }
    return employeeRequest<PurchasePlanVersion>(
      `/ops/purchase-plan-versions/${encodeURIComponent(versionId)}/submit`,
      token,
      {
        method: 'POST',
        body: payload,
        idempotencyKey: key,
      },
    );
  },

  async confirmPlanVersion(
    token: string,
    versionId: string,
    payload: ConfirmPlanVersionRequest,
  ): Promise<ConfirmPlanResult> {
    if (isMockMode) return mockConfirmPlanVersion(token, versionId, payload);
    return employeeRequest<ConfirmPlanResult>(
      `/ops/purchase-plan-versions/${encodeURIComponent(versionId)}/confirm`,
      token,
      {
        method: 'POST',
        body: payload,
        idempotencyKey: payload.idempotency_key,
      },
    );
  },

  async listPurchaseOrders(
    token: string,
    filters: { status?: string; page?: number; page_size?: number } = {},
  ): Promise<Page<PurchaseOrder>> {
    if (isMockMode) return mockListPurchaseOrders(token, filters);
    return employeeRequest<Page<PurchaseOrder>>('/ops/purchase-orders', token, {
      query: { ...filters, page: filters.page ?? 1, page_size: filters.page_size ?? 100 },
    });
  },

  async getPurchaseOrderDetail(
    token: string,
    orderId: string,
  ): Promise<PurchaseOrderDetail> {
    if (isMockMode) return mockGetPurchaseOrderDetail(token, orderId);
    return employeeRequest<PurchaseOrderDetail>(
      `/ops/purchase-orders/${encodeURIComponent(orderId)}`,
      token,
    );
  },

  async cancelPurchaseOrder(
    token: string,
    orderId: string,
    reason: string,
  ): Promise<PurchaseOrder> {
    const key = newIdempotencyKey('po-cancel');
    if (isMockMode) {
      return mockCancelPurchaseOrder(token, orderId, reason, key);
    }
    return employeeRequest<PurchaseOrder>(
      `/ops/purchase-orders/${encodeURIComponent(orderId)}/cancel`,
      token,
      {
        method: 'POST',
        body: { reason },
        idempotencyKey: key,
      },
    );
  },

  async getExecution(token: string, executionId: string): Promise<Execution> {
    if (isMockMode) return mockGetExecution(token, executionId);
    return employeeRequest<Execution>(
      `/ops/executions/${encodeURIComponent(executionId)}`,
      token,
    );
  },

  async recheckExecution(
    token: string,
    executionId: string,
    reason: string,
  ): Promise<Execution> {
    const key = newIdempotencyKey('execution-recheck');
    if (isMockMode) {
      return mockRecheckExecution(token, executionId, reason, key);
    }
    return employeeRequest<Execution>(
      `/ops/executions/${encodeURIComponent(executionId)}/recheck`,
      token,
      {
        method: 'POST',
        body: { reason },
        idempotencyKey: key,
      },
    );
  },
};

