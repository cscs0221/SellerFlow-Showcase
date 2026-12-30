import {
  AlertOutlined,
  AppstoreOutlined,
  BarChartOutlined,
  CarOutlined,
  CustomerServiceOutlined,
  HomeOutlined,
  ProfileOutlined,
  RobotOutlined,
  SafetyCertificateOutlined,
  SecurityScanOutlined,
  SettingOutlined,
  ShopOutlined,
  ShoppingCartOutlined,
  ShoppingOutlined,
  TeamOutlined,
  ToolOutlined,
  UserOutlined,
} from '@ant-design/icons';
import type { ComponentType } from 'react';
import type { EmployeeRole } from '../api/types';
import { canAccessOpsPath } from '../auth/permissions';

export interface NavItem {
  id: string;
  label: string;
  path: string;
  icon: ComponentType;
}

export interface NavGroup {
  title: string;
  items: NavItem[];
}

const OPERATIONS_NAV: NavGroup[] = [
  {
    title: '工作台',
    items: [
      {
        id: 'workbench',
        label: '运营工作台',
        path: '/ops/workbench',
        icon: AppstoreOutlined,
      },
    ],
  },
  {
    title: '商品',
    items: [
      {
        id: 'products',
        label: '商品管理',
        path: '/ops/products',
        icon: ShoppingOutlined,
      },
      {
        id: 'settings',
        label: '店铺规则',
        path: '/ops/settings',
        icon: SettingOutlined,
      },
    ],
  },
  {
    title: '采购',
    items: [
      {
        id: 'inventory',
        label: '库存监控',
        path: '/ops/inventory',
        icon: AlertOutlined,
      },
      {
        id: 'purchase',
        label: '采购管理',
        path: '/ops/purchase',
        icon: ProfileOutlined,
      },
      {
        id: 'agent',
        label: 'AI 采购助手',
        path: '/ops/agent',
        icon: RobotOutlined,
      },
    ],
  },
  {
    title: '物流',
    items: [
      {
        id: 'logistics',
        label: '物流与入仓',
        path: '/ops/logistics',
        icon: CarOutlined,
      },
    ],
  },
  {
    title: '客服与售后',
    items: [
      {
        id: 'service',
        label: '客服工作台',
        path: '/ops/service',
        icon: CustomerServiceOutlined,
      },
      {
        id: 'after-sales',
        label: '售后处理',
        path: '/ops/after-sales',
        icon: SafetyCertificateOutlined,
      },
    ],
  },
];

const ADMIN_NAV: NavGroup[] = [
  {
    title: '店铺治理台',
    items: [
      {
        id: 'governance',
        label: '经营监控',
        path: '/ops/governance',
        icon: BarChartOutlined,
      },
      {
        id: 'security',
        label: '店铺安全监控',
        path: '/ops/governance/security',
        icon: SecurityScanOutlined,
      },
      {
        id: 'staff',
        label: '员工与权限',
        path: '/ops/staff',
        icon: TeamOutlined,
      },
      {
        id: 'settings',
        label: '店铺设置与规则',
        path: '/ops/settings',
        icon: SettingOutlined,
      },
    ],
  },
];

export const BUYER_NAV: NavGroup[] = [
  {
    title: '逛店',
    items: [
      {
        id: 'home',
        label: '商品首页',
        path: '/buyer/home',
        icon: HomeOutlined,
      },
      {
        id: 'ai-guide',
        label: 'AI 导购',
        path: '/buyer/ai-guide',
        icon: RobotOutlined,
      },
      {
        id: 'cart',
        label: '购物车',
        path: '/buyer/cart',
        icon: ShoppingCartOutlined,
      },
    ],
  },
  {
    title: '我的',
    items: [
      {
        id: 'orders',
        label: '我的订单',
        path: '/buyer/orders',
        icon: ProfileOutlined,
      },
      {
        id: 'after-sales',
        label: '售后进度',
        path: '/buyer/after-sales',
        icon: SafetyCertificateOutlined,
      },
      {
        id: 'messages',
        label: '消息',
        path: '/buyer/messages',
        icon: CustomerServiceOutlined,
      },
    ],
  },
  {
    title: '账号',
    items: [
      {
        id: 'account',
        label: '账号信息',
        path: '/buyer/account',
        icon: UserOutlined,
      },
    ],
  },
];

export function getOpsNav(role: EmployeeRole): NavGroup[] {
  return role === 'store_admin' ? ADMIN_NAV : OPERATIONS_NAV;
}

export interface PageMeta {
  title: string;
  description: string;
  group: string;
}

const OPS_PAGE_META: Record<string, PageMeta> = {
  '/ops/workbench': {
    group: '工作台',
    title: '运营工作台',
    description:
      '查看本店商品销量、业务待办和补货预警，进入对应业务模块。',
  },
  '/ops/products': {
    group: '商品',
    title: '商品管理',
    description: '查看本店商品、价格、可用库存和资料版本。',
  },
  '/ops/inventory': {
    group: '采购',
    title: '库存监控',
    description:
      '查看库存快照、销量、安全库存、补货预警与数据质量标记。',
  },
  '/ops/replenishment': {
    group: '采购',
    title: '补货预警',
    description:
      '查看补货预警、风险等级、计算依据和状态，并执行确认、延后或生成补货方案。',
  },
  '/ops/purchase': {
    group: '采购',
    title: '采购管理',
    description:
      '查看补货方案、版本差异、供应商、数量、报价、金额和风险，提交待确认并由运营确认执行。',
  },
  '/ops/purchase-orders': {
    group: '采购',
    title: '采购单',
    description:
      '查看采购单、供应商确认、收货记录与执行结果；结果未知时先核对，禁止直接重试。',
  },
  '/ops/agent': {
    group: '采购',
    title: 'AI 采购助手',
    description:
      '通过运营 Agent 查询补货、预警、供应商和采购方案，解释依据并生成草稿；不自动确认或执行。',
  },
  '/ops/logistics': {
    group: '物流',
    title: '物流与入仓',
    description:
      '管理收货、发运、物流事件、ETA、签收、FBA 接收、差异和敏感纠错确认。',
  },
  '/ops/service': {
    group: '客服与售后',
    title: '客服工作台',
    description:
      '接收买家转人工咨询、阅读会话和发送回复。',
  },
  '/ops/after-sales': {
    group: '客服与售后',
    title: '售后处理',
    description:
      '受理售后申请、核对证据与政策，运营确认例外、退款或退货处理并记录审计。',
  },
  '/ops/governance': {
    group: '店铺治理台',
    title: '经营监控',
    description:
      '查看本店经营数据及运营人员的待办情况。',
  },
  '/ops/governance/security': {
    group: '店铺治理台',
    title: '店铺安全监控',
    description:
      '查看登录、授权、敏感操作与安全事件；异常信息先标记，不直接下结论。',
  },
  '/ops/governance/advice': {
    group: '店铺治理台',
    title: 'AI 管理建议',
    description:
      '查看基于本店经营与安全数据的 AI 管理建议；建议不替代人工决策和业务确认。',
  },
  '/ops/staff': {
    group: '店铺治理台',
    title: '员工与权限',
    description:
      '创建员工账号、分配固定角色、授予或撤销本店访问、处理交接与审计查询。',
  },
  '/ops/settings': {
    group: '店铺治理台',
    title: '店铺设置与规则',
    description:
      '维护优惠、售后与服务 SLA 规则；规则变更保留版本和操作审计。',
  },
};

const BUYER_PAGE_META: Record<string, PageMeta> = {
  '/buyer/home': {
    group: '逛店',
    title: '商品首页',
    description:
      '浏览多店铺商品、推荐、类目与最近搜索，可进入 AI 导购或店铺详情。',
  },
  '/buyer/ai-guide': {
    group: '逛店',
    title: 'AI 导购',
    description:
      '按用途、预算与安装条件获取商品组合建议；AI 结论需标注依据，库存和价格由服务端校验。',
  },
  '/buyer/cart': {
    group: '逛店',
    title: '购物车',
    description:
      '跨店铺购物车，按店铺拆单结算；价格、库存和优惠以下单前服务端校验为准。',
  },
  '/buyer/orders': {
    group: '我的',
    title: '我的订单',
    description: '查看本人跨店订单、店铺拆单、模拟支付与履约进度。',
  },
  '/buyer/after-sales': {
    group: '我的',
    title: '售后进度',
    description: '查看本人售后申请、补充材料、处理进度与按店铺的沟通记录。',
  },
  '/buyer/messages': {
    group: '我的',
    title: '消息',
    description:
      '查看各店铺的咨询会话、未读消息和客服回复。',
  },
  '/buyer/account': {
    group: '账号',
    title: '账号信息',
    description: '查看当前买家账号与会话状态，并安全退出登录。',
  },
};

export function getOpsPageMeta(pathname: string): PageMeta | undefined {
  return OPS_PAGE_META[pathname];
}

export function getBuyerPageMeta(pathname: string): PageMeta | undefined {
  return BUYER_PAGE_META[pathname];
}

function findTrail(groups: NavGroup[], pathname: string): string[] | undefined {
  const candidates = groups
    .flatMap((group) =>
      group.items.map((item) => ({ group: group.title, item })),
    )
    .filter(
      ({ item }) =>
        pathname === item.path || pathname.startsWith(`${item.path}/`),
    )
    .sort((a, b) => b.item.path.length - a.item.path.length);

  if (candidates.length === 0) return undefined;
  return [candidates[0].group, candidates[0].item.label];
}

export function opsNavigationPath(pathname: string): string {
  if (pathname === '/ops/replenishment') return '/ops/inventory';
  if (pathname.startsWith('/ops/confirmations/purchase/')) return '/ops/purchase';
  if (pathname.startsWith('/ops/confirmations/after-sales/')) return '/ops/after-sales';
  if (pathname === '/ops/purchase-orders' || pathname.startsWith('/ops/purchase-orders/')) return '/ops/purchase';
  return pathname;
}

export function getOpsTrail(
  role: EmployeeRole,
  pathname: string,
): string[] {
  if (pathname === '/ops/stores') return ['店铺', '选择店铺'];
  if (pathname === '/ops/forbidden' || !canAccessOpsPath(role, pathname)) {
    return ['安全', '访问受限'];
  }
  if (pathname === '/ops/governance/advice') return ['店铺治理台', 'AI 管理助手'];
  const trail = findTrail(getOpsNav(role), opsNavigationPath(pathname));
  return trail ?? [];
}

export function getBuyerTrail(pathname: string): string[] {
  if (pathname === '/buyer/search') return ['逛店', '商品搜索'];
  if (pathname.startsWith('/buyer/products/')) {
    return ['逛店', '商品详情'];
  }
  return findTrail(BUYER_NAV, pathname) ?? [];
}

export const BUYER_FEATURE_LINKS = [
  {
    title: 'AI 导购',
    path: '/buyer/ai-guide',
    icon: RobotOutlined,
    description: '说清场景与预算，获得可核验的选购建议。',
  },
  {
    title: '购物车',
    path: '/buyer/cart',
    icon: ShoppingCartOutlined,
    description: '跨店加购，按店铺拆单结算。',
  },
  {
    title: '消息',
    path: '/buyer/messages',
    icon: CustomerServiceOutlined,
    description: '按店铺隔离的咨询记录。',
  },
];

export const SHOP_ICON = ShopOutlined;
export const TOOL_ICON = ToolOutlined;
