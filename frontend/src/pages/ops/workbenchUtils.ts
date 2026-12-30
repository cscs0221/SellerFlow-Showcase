import type {
  WorkbenchAlert,
  WorkbenchModule,
  WorkbenchTodo,
} from '../../api/homeTypes';

export function formatDateTime(value?: string): string {
  if (!value) return '时间未返回';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

export function formatShortDateTime(value?: string): string {
  if (!value) return '时间未返回';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

export function formatDate(value?: string): string {
  if (!value) return '日期未返回';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleDateString('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
}


export function formatTimezone(value?: string): string {
  if (!value) return '时区未返回';
  const labels: Record<string, string> = {
    'America/Los_Angeles': '洛杉矶时区',
    'Europe/Berlin': '中欧时区',
    'Europe/London': '英国时区',
    'Asia/Tokyo': '日本时区',
    'Asia/Shanghai': '中国时区',
  };
  return labels[value] ?? value;
}

export function getRiskPresentation(level: string): {
  label: string;
  className: string;
} {
  switch (level) {
    case 'urgent':
      return { label: '紧急', className: 'tag bad' };
    case 'high':
      return { label: '高', className: 'tag warn' };
    case 'medium':
      return { label: '中', className: 'tag warn' };
    case 'watch':
    case 'observe':
      return { label: '观察', className: 'tag gray' };
    default:
      return { label: level || '未知', className: 'tag gray' };
  }
}

export function getRiskTypeLabel(type: string): string {
  switch (type) {
    case 'quantity_gap':
      return '数量缺口';
    case 'supply_timing':
    case 'timing_risk':
      return '供给时点';
    case 'data_quality':
      return '数据异常';
    default:
      return type || '风险类型未返回';
  }
}

export function getAlertStatusLabel(status: string): string {
  switch (status) {
    case 'open':
    case 'pending':
      return '待处理';
    case 'acknowledged':
      return '已确认';
    case 'deferred':
      return '已延后';
    case 'processing':
      return '处理中';
    case 'resolved':
      return '已解决';
    case 'invalid':
    case 'expired':
      return '已失效';
    default:
      return status || '状态未返回';
  }
}

export function getTodoPriorityLabel(priority?: string): {
  label: string;
  className: string;
} {
  switch (priority) {
    case 'urgent':
      return { label: '紧急', className: 'tag bad' };
    case 'warn':
    case 'high':
      return { label: '待关注', className: 'tag warn' };
    case 'normal':
    case 'low':
      return { label: '常规', className: 'tag gray' };
    default:
      return { label: '待处理', className: 'tag gray' };
  }
}

export function getTodoStatusLabel(status?: string): string {
  switch (status) {
    case 'pending_confirmation':
      return '待运营确认';
    case 'eta_changed':
      return 'ETA 变更';
    case 'waiting_assignment':
    case 'pending_assignment':
      return '待接入';
    case 'waiting_buyer':
      return '待买家补充';
    case 'pending':
      return '待处理';
    default:
      return status || '待处理';
  }
}

export const TODO_MODULE_LABELS: Record<WorkbenchModule, string> = {
  products: '商品',
  purchase: '采购',
  logistics: '物流',
  service: '客服',
  after_sales: '售后',
};

export function filterTodos(
  todos: WorkbenchTodo[],
  module: WorkbenchModule,
): WorkbenchTodo[] {
  return todos.filter((todo) => todo.module === module);
}

export function buildAlertLink(alert: Pick<WorkbenchAlert, 'id'>): string {
  return `/ops/inventory?tab=alerts&alert_id=${encodeURIComponent(alert.id)}`;
}

export function buildTodoLink(todo: WorkbenchTodo): string {
  if (todo.target_type === 'replenishment_alert' && todo.target_id) return buildAlertLink({ id: todo.target_id });
  if (todo.module === 'service' && todo.target_type === 'service_queue') return buildTodoListLink('service');
  if (
    todo.module === 'purchase' &&
    todo.target_type === 'purchase_plan' &&
    todo.target_id
  ) {
    return `/ops/confirmations/purchase/${encodeURIComponent(todo.target_id)}`;
  }
  if (
    todo.module === 'after_sales' &&
    todo.target_type === 'after_sales_ticket' &&
    todo.target_id
  ) {
    return `/ops/after-sales/${encodeURIComponent(todo.target_id)}`;
  }
  if (todo.module === 'logistics' && todo.target_type === 'shipment' && todo.target_id) {
    return `/ops/logistics/${encodeURIComponent(todo.target_id)}`;
  }
  if (todo.module === 'service' && todo.target_type === 'service_ticket' && todo.target_id) {
    return `/ops/service/${encodeURIComponent(todo.target_id)}`;
  }
  if (todo.module === 'products' && todo.target_type === 'product' && todo.target_id) {
    return `/ops/products?product_id=${encodeURIComponent(todo.target_id)}`;
  }
  const params = new URLSearchParams();
  if (todo.target_id) params.set('target_id', todo.target_id);
  if (todo.target_type) params.set('target_type', todo.target_type);
  const query = params.toString();

  const basePath: Record<WorkbenchModule, string> = {
    products: '/ops/products',
    purchase: '/ops/purchase',
    logistics: '/ops/logistics',
    service: '/ops/service',
    after_sales: '/ops/after-sales',
  };
  const base = basePath[todo.module];
  return query ? `${base}?${query}` : base;
}

export function buildTodoListLink(module: WorkbenchModule): string {
  switch (module) {
    case 'products':
      return '/ops/products';
    case 'purchase':
      return '/ops/purchase?status=pending_confirmation';
    case 'logistics':
      return '/ops/logistics';
    case 'service':
      return '/ops/service?status=waiting_assignment';
    case 'after_sales':
      return '/ops/after-sales?view=todo';
  }
}
