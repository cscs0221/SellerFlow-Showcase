import { describe, expect, it } from 'vitest';
import type { WorkbenchTodo } from '../api/homeTypes';
import {
  buildAlertLink,
  buildTodoLink,
  buildTodoListLink,
  filterTodos,
  getAlertStatusLabel,
  getRiskPresentation,
  getRiskTypeLabel,
  formatTimezone,
  formatShortDateTime,
} from '../pages/ops/workbenchUtils';

const todo = (overrides: Partial<WorkbenchTodo>): WorkbenchTodo => ({
  id: 'todo_1',
  module: 'purchase',
  title: '待办',
  ...overrides,
});

describe('运营工作台展示与跳转', () => {
  it('顶部更新时间使用短格式，并处理缺失值', () => {
    expect(formatShortDateTime('2026-12-03T00:09:00Z')).toMatch(/\d{2}\/\d{2}/);
    expect(formatShortDateTime()).toBe('时间未返回');
  });

  it('时区使用可读名称，未知值原样展示', () => {
    expect(formatTimezone('America/Los_Angeles')).toBe('洛杉矶时区');
    expect(formatTimezone('Europe/Berlin')).toBe('中欧时区');
    expect(formatTimezone('Custom/Zone')).toBe('Custom/Zone');
    expect(formatTimezone()).toBe('时区未返回');
  });

  it('风险等级使用统一展示文案', () => {
    expect(getRiskPresentation('urgent').label).toBe('紧急');
    expect(getRiskPresentation('high').label).toBe('高');
    expect(getRiskPresentation('watch').label).toBe('观察');
    expect(getRiskPresentation('observe').label).toBe('观察');
    expect(getRiskTypeLabel('supply_timing')).toBe('供给时点');
    expect(getRiskTypeLabel('timing_risk')).toBe('供给时点');
    expect(getAlertStatusLabel('open')).toBe('待处理');
    expect(getAlertStatusLabel('pending')).toBe('待处理');
  });

  it('按模块筛选待办，不复制或改写业务状态', () => {
    const todos = [
      todo({ id: 'p', module: 'purchase' }),
      todo({ id: 'l', module: 'logistics' }),
      todo({ id: 'a', module: 'after_sales' }),
    ];
    expect(filterTodos(todos, 'purchase').map((item) => item.id)).toEqual([
      'p',
    ]);
    expect(filterTodos(todos, 'after_sales').map((item) => item.id)).toEqual([
      'a',
    ]);
    expect(filterTodos(todos, 'service')).toEqual([]);
  });

  it('预警入口携带 alert_id', () => {
    expect(buildAlertLink({ id: 'alert_1' })).toBe(
      '/ops/inventory?tab=alerts&alert_id=alert_1',
    );
  });

  it('待办入口按模块跳到对应页面并携带目标上下文', () => {
    expect(
      buildTodoLink(
        todo({
          module: 'purchase',
          target_id: 'plan_1',
          target_type: 'purchase_plan',
        }),
      ),
    ).toBe('/ops/confirmations/purchase/plan_1');
    expect(
      buildTodoLink(
        todo({
          module: 'logistics',
          target_id: 'ship_1',
          target_type: 'shipment',
        }),
      ),
    ).toBe('/ops/logistics/ship_1');
    expect(buildTodoLink(todo({ module: 'after_sales' }))).toBe(
      '/ops/after-sales',
    );
    expect(
      buildTodoLink(
        todo({
          module: 'after_sales',
          target_id: 'afs_1',
          target_type: 'after_sales_ticket',
        }),
      ),
    ).toBe('/ops/after-sales/afs_1');
    expect(buildTodoLink(todo({ module: 'products', target_id: 'prod_1', target_type: 'product' })))
      .toBe('/ops/products?product_id=prod_1');
  });

  it('查看全部入口使用已有列表页和可确认的筛选参数', () => {
    expect(buildTodoListLink('purchase')).toBe(
      '/ops/purchase?status=pending_confirmation',
    );
    expect(buildTodoListLink('after_sales')).toBe(
      '/ops/after-sales?view=todo',
    );
    expect(buildTodoListLink('logistics')).toBe('/ops/logistics');
  });
});
