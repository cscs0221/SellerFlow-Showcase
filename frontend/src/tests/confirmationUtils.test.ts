import { describe, expect, it } from 'vitest';
import { ApiError } from '../api/client';
import type { AfterSalesTicket } from '../api/afterSalesTypes';
import type {
  PurchaseOrder,
  PurchasePlan,
} from '../api/opsProcurementTypes';
import {
  buildAfterSalesConfirmationPath,
  buildPurchaseConfirmationPath,
  describeAfterSalesError,
  getAfterSalesConfirmationPresentation,
  getAfterSalesExecutionPresentation,
  getAfterSalesPolicyVersion,
  getAfterSalesRequestLabel,
  getAfterSalesResolutionLabel,
  getAfterSalesStage,
  getConfirmationStagePresentation,
  getPurchaseConfirmationPresentation,
  getPurchaseExecutionPresentation,
  getPurchaseStage,
  isAfterSalesConfirmationTicket,
  sortByUpdatedAtDesc,
} from '../pages/ops/confirmationUtils';

function plan(status: string): Pick<PurchasePlan, 'status'> {
  return { status };
}

function order(status: string): Pick<PurchaseOrder, 'status'> {
  return { status };
}

function ticket(
  overrides: Partial<AfterSalesTicket> = {},
): AfterSalesTicket {
  return {
    id: 'afs_1',
    ticket_no: 'SF-AFS-2026-0001',
    order_id: 'order_1',
    status: 'waiting_confirmation',
    items: [],
    updated_at: '2026-12-03T00:00:00Z',
    ...overrides,
  };
}

describe('确认工作台阶段映射', () => {
  it('采购确认、执行与待核对分别展示', () => {
    expect(getPurchaseConfirmationPresentation(plan('pending_confirmation'))).toEqual({
      label: '待确认',
      className: 'tag warn',
    });
    expect(getPurchaseConfirmationPresentation(plan('executing'))).toEqual({
      label: '已确认',
      className: 'tag ok',
    });
    expect(getPurchaseExecutionPresentation(plan('confirmed'))).toEqual({
      label: '等待执行',
      className: 'tag info',
    });
    expect(
      getPurchaseExecutionPresentation(plan('unknown'), order('unknown')),
    ).toEqual({
      label: '结果未知 · 待核对',
      className: 'tag bad',
    });
    expect(
      getPurchaseExecutionPresentation(plan('executing'), order('received')),
    ).toEqual({
      label: '执行成功 · 已收货',
      className: 'tag ok',
    });
  });

  it('采购阶段不会把确认直接映射为执行成功', () => {
    expect(getPurchaseStage(plan('pending_confirmation'))).toBe('pending');
    expect(getPurchaseStage(plan('confirmed'))).toBe('waiting_execution');
    expect(
      getPurchaseStage(plan('confirmed'), order('executing')),
    ).toBe('executing');
    expect(getPurchaseStage(plan('executing'), order('unknown'))).toBe(
      'recheck',
    );
    expect(getPurchaseStage(plan('executing'), order('received'))).toBe(
      'succeeded',
    );
    expect(getPurchaseStage(plan('failed'), order('failed'))).toBe('failed');
    expect(getPurchaseStage(plan('cancelled'))).toBe('cancelled');
  });

  it('售后确认状态区分待确认、已确认与关闭', () => {
    expect(
      getAfterSalesConfirmationPresentation(ticket()).label,
    ).toBe('待确认');
    expect(
      getAfterSalesConfirmationPresentation(
        ticket({ status: 'processing', confirmation_id: 'cf_1' }),
      ).label,
    ).toBe('已确认');
    expect(
      getAfterSalesConfirmationPresentation(
        ticket({ status: 'closed', confirmation_id: undefined }),
      ).label,
    ).toBe('已关闭');
  });

  it('退款成功、执行中、失败和未知分别展示', () => {
    expect(
      getAfterSalesExecutionPresentation(
        ticket({ refund_status: 'succeeded', confirmation_id: 'cf_1' }),
      ).label,
    ).toBe('退款执行成功');
    expect(
      getAfterSalesExecutionPresentation(
        ticket({ refund_status: 'executing', confirmation_id: 'cf_1' }),
      ).label,
    ).toBe('退款执行中');
    expect(
      getAfterSalesExecutionPresentation(
        ticket({ refund_status: 'failed', confirmation_id: 'cf_1' }),
      ).label,
    ).toBe('退款执行失败');
    expect(
      getAfterSalesExecutionPresentation(
        ticket({ refund_status: 'unknown', confirmation_id: 'cf_1' }),
      ).label,
    ).toBe('退款结果未知 · 待核对');
  });

  it('售后阶段区分确认、等待执行、执行成功、待核对与无退款解决', () => {
    expect(getAfterSalesStage(ticket())).toBe('pending');
    expect(
      getAfterSalesStage(
        ticket({
          status: 'processing',
          confirmation_id: 'cf_1',
          proposed_resolution: 'refund',
        }),
      ),
    ).toBe('waiting_execution');
    expect(
      getAfterSalesStage(
        ticket({
          status: 'processing',
          confirmation_id: 'cf_1',
          refund_status: 'unknown',
          proposed_resolution: 'refund',
        }),
      ),
    ).toBe('recheck');
    expect(
      getAfterSalesStage(
        ticket({
          status: 'resolved',
          confirmation_id: 'cf_1',
          refund_status: 'succeeded',
          proposed_resolution: 'refund',
        }),
      ),
    ).toBe('succeeded');
    expect(
      getAfterSalesStage(
        ticket({
          status: 'processing',
          confirmation_id: 'cf_1',
          refund_status: 'succeeded',
          return_status: 'in_transit',
          proposed_resolution: 'return_refund',
        }),
      ),
    ).toBe('executing');
    expect(
      getAfterSalesStage(
        ticket({
          status: 'resolved',
          confirmation_id: 'cf_1',
          proposed_resolution: 'deny',
        }),
      ),
    ).toBe('resolved');
    expect(
      getAfterSalesStage(
        ticket({
          status: 'closed',
          confirmation_id: 'cf_1',
        }),
      ),
    ).toBe('closed');
  });

  it('阶段展示文案不含审批通过', () => {
    expect(getConfirmationStagePresentation('pending').label).toBe('待确认');
    expect(getConfirmationStagePresentation('succeeded').label).toBe(
      '执行成功',
    );
    expect(getConfirmationStagePresentation('recheck').label).toContain(
      '待核对',
    );
    expect(getConfirmationStagePresentation('succeeded').label).not.toContain(
      '审批',
    );
  });
});

describe('售后确认辅助信息', () => {
  it('优先使用工单政策版本，缺失时回退到明细', () => {
    expect(
      getAfterSalesPolicyVersion(
        ticket({
          policy_version: 'policy-v3',
          items: [
            {
              id: 'item_1',
              quantity: 1,
              issue_type: 'damaged',
              requested_resolution: 'refund',
              status: 'pending',
              policy_version: 'policy-v2',
            },
          ],
        }),
      ),
    ).toBe('policy-v3');
    expect(
      getAfterSalesPolicyVersion(
        ticket({
          items: [
            {
              id: 'item_1',
              quantity: 1,
              issue_type: 'damaged',
              requested_resolution: 'refund',
              status: 'pending',
              policy_version: 'policy-v2',
            },
          ],
        }),
      ),
    ).toBe('policy-v2');
    expect(getAfterSalesPolicyVersion(ticket())).toBeUndefined();
  });

  it('处理方案使用业务中文文案', () => {
    expect(getAfterSalesRequestLabel('refund')).toBe('仅退款');
    expect(getAfterSalesRequestLabel('return_refund')).toBe('退货退款');
    expect(getAfterSalesResolutionLabel('refund')).toBe('部分退款');
    expect(getAfterSalesResolutionLabel('return_refund')).toBe('退货退款');
    expect(getAfterSalesResolutionLabel('replacement')).toBe('补发/换新');
    expect(getAfterSalesResolutionLabel('deny')).toBe('拒绝');
  });

  it('只纳入确认工作台相关的售后工单', () => {
    expect(isAfterSalesConfirmationTicket(ticket())).toBe(true);
    expect(
      isAfterSalesConfirmationTicket(
        ticket({ status: 'waiting_buyer' }),
      ),
    ).toBe(false);
    expect(
      isAfterSalesConfirmationTicket(
        ticket({ status: 'processing', confirmation_id: 'cf_1' }),
      ),
    ).toBe(true);
    expect(
      isAfterSalesConfirmationTicket(
        ticket({ status: 'processing', refund_status: 'unknown' }),
      ),
    ).toBe(true);
  });

  it('确认路径对 ID 编码', () => {
    expect(buildPurchaseConfirmationPath('plan 1')).toBe(
      '/ops/confirmations/purchase/plan%201',
    );
    expect(buildAfterSalesConfirmationPath('afs/1')).toBe(
      '/ops/confirmations/after-sales/afs%2F1',
    );
  });

  it('版本、状态和网络异常有明确恢复提示', () => {
    expect(
      describeAfterSalesError(
        new ApiError(409, 'VERSION_CONFLICT', '政策版本已变化'),
      ),
    ).toContain('刷新');
    expect(
      describeAfterSalesError(
        new ApiError(409, 'CONFIRMATION_REQUIRED', '缺少二次确认'),
      ),
    ).toContain('二次确认');
    expect(
      describeAfterSalesError(
        new ApiError(0, 'NETWORK_ERROR', '网络连接失败'),
      ),
    ).toContain('避免重复执行');
  });

  it('按更新时间倒序排序且缺失时间排后', () => {
    const rows = [
      { id: 'old', updated_at: '2026-12-01T00:00:00Z' },
      { id: 'new', updated_at: '2026-12-03T00:00:00Z' },
      { id: 'none', updated_at: undefined },
    ];
    expect(
      sortByUpdatedAtDesc(rows, (row) => row.updated_at).map(
        (row) => row.id,
      ),
    ).toEqual(['new', 'old', 'none']);
  });
});
