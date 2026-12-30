import { describe, expect, it } from 'vitest';
import { ApiError } from '../api/client';
import type {
  PurchasePlanLine,
  PurchasePlanVersion,
  ReplenishmentCalculation,
} from '../api/opsProcurementTypes';
import {
  buildOrderPath,
  buildPlanPath,
  calculationRows,
  describeProcurementError,
  formatMoney,
  getCurrentVersion,
  getExecutionStatus,
  isPurchaseOrderExecution,
  getOrderStatus,
  getPlanStatus,
  getSupplierConfirmationStatus,
  getVersionStatus,
  snapshotToRows,
} from '../pages/ops/procurementUtils';

describe('采购页面展示工具', () => {
  it('采购方案与采购单状态使用明确标签', () => {
    expect(getPlanStatus('pending_confirmation')).toEqual({
      label: '待确认',
      className: 'tag warn',
    });
    expect(getPlanStatus('unknown').label).toBe('结果未知');
    expect(getVersionStatus('superseded').label).toBe('已替代');
    expect(getOrderStatus('partially_received').label).toBe('部分收货');
    expect(getExecutionStatus('unknown').label).toBe('结果未知');
  });

  it('执行回执必须绑定当前采购单和执行编号', () => {
    const execution = {
      id: 'exec-1', target_type: 'purchase_order', target_id: 'po-1',
      action_type: 'purchase_execute', request_id: 'request-1', status: 'unknown',
      updated_at: '2026-12-03T00:00:00Z',
    };
    expect(isPurchaseOrderExecution(execution, 'po-1', 'exec-1')).toBe(true);
    expect(isPurchaseOrderExecution(execution, 'po-2', 'exec-1')).toBe(false);
    expect(isPurchaseOrderExecution(execution, 'po-1', 'exec-2')).toBe(false);
    expect(isPurchaseOrderExecution({ ...execution, target_type: 'after_sales' }, 'po-1')).toBe(false);
  });

  it('供应商确认缺失时明确显示接口未返回', () => {
    expect(getSupplierConfirmationStatus(undefined).label).toBe(
      '接口未返回',
    );
    expect(
      getSupplierConfirmationStatus({ status: 'confirmed' }).label,
    ).toBe('供应商已确认');
  });

  it('金额与快照字段只做展示格式化', () => {
    const money = formatMoney({ amount: '186400.0000', currency: 'CNY' });
    expect(money).toContain('186,400.00');

    const rows = snapshotToRows({
      daily_sales_avg: 20.7,
      lead_time_days: 30,
      unknown_key: 'raw',
    });
    expect(rows.find((row) => row.key === 'daily_sales_avg')?.label).toBe(
      '日均有效销量',
    );
    expect(rows.find((row) => row.key === 'unknown_key')?.label).toBe(
      'unknown_key',
    );
  });

  it('计算依据合并输入与结果快照，结果字段优先', () => {
    const calculation: ReplenishmentCalculation = {
      id: 'c1',
      product_id: 'p1',
      calculation_batch: 'b1',
      data_as_of: '2026-12-03T02:00:00Z',
      formula_version: 'rpl-v1',
      risk_level: 'urgent',
      inputs_snapshot: { suggested_qty: 1, available_qty: 8, safety_stock_qty: '64.0000000000000000000000' },
      result_snapshot: { suggested_qty: 1020, missing_inputs: ['缺少国内库存余额', '未配置补货参数'] },
    };
    const rows = calculationRows(calculation);
    expect(
      rows.find((row) => row.key === 'suggested_qty')?.value,
    ).toBe('1020');
    expect(
      rows.find((row) => row.key === 'available_qty')?.value,
    ).toBe('8');
    expect(rows.find((row) => row.key === 'safety_stock_qty')?.value).toBe('64');
    expect(rows.find((row) => row.key === 'missing_inputs')).toMatchObject({
      label: '缺少的数据', value: '缺少国内库存余额、未配置补货参数',
    });
  });

  it('入口路径对 ID 编码，当前版本优先取显式 current_version', () => {
    expect(buildPlanPath('plan 1')).toBe('/ops/purchase/plan%201');
    expect(buildOrderPath('po/1')).toBe(
      '/ops/purchase-orders/po%2F1',
    );

    const version = { id: 'v2', version_no: 2 } as PurchasePlanVersion;
    expect(
      getCurrentVersion(
        { current_version: version, current_version_no: 2 },
        [],
      )?.id,
    ).toBe('v2');
    expect(
      getCurrentVersion(
        { current_version: null, current_version_no: 1 },
        [{ id: 'v1', version_no: 1 } as PurchasePlanVersion],
      )?.id,
    ).toBe('v1');
  });

  it('版本冲突和未知结果错误有明确恢复提示', () => {
    expect(
      describeProcurementError(
        new ApiError(409, 'VERSION_CONFLICT', '版本已变化'),
      ),
    ).toContain('刷新');
    expect(
      describeProcurementError(
        new ApiError(409, 'STATE_CONFLICT', '状态不允许'),
      ),
    ).toContain('刷新当前状态');
    expect(
      describeProcurementError(
        new ApiError(0, 'NETWORK_ERROR', '网络连接失败'),
      ),
    ).toContain('避免重复提交');
  });

  it('方案行金额使用服务端返回值，不重新计算', () => {
    const line: PurchasePlanLine = {
      product_id: 'p1',
      supplier_id: 's1',
      supplier_quote_id: 'q1',
      quantity: 1020,
      unit_price: { amount: '182.750000', currency: 'CNY' },
      amount: { amount: '186400.0000', currency: 'CNY' },
      moq: 200,
      carton_qty: 20,
    };
    expect(formatMoney(line.amount)).toContain('186,400.00');
    expect(line.quantity).toBe(1020);
  });
});
