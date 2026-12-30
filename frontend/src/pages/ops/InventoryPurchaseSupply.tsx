import { Table } from 'antd';
import { useCallback, useState } from 'react';
import { Link } from 'react-router-dom';
import { procurementApi } from '../../api/opsProcurement';
import type { PurchaseOrder } from '../../api/opsProcurementTypes';
import { LogisticsFeedback, useLogisticsQuery } from './LogisticsCommon';
import { logisticsQty } from './logisticsUtils';
import { getOrderStatus } from './procurementUtils';

export function InventoryPurchaseSupply({ token }: { token: string }) {
  const [page, setPage] = useState(1);
  const query = useLogisticsQuery(useCallback(() => procurementApi.listPurchaseOrders(token, { page }), [token, page]));
  if (!query.data) return <LogisticsFeedback query={query} title="采购未收记录" />;
  return <>
    <p className="sf-inventory-note">未收数量以采购记录为准。可在收货记录查看明细和累计实收。</p>
    <Table<PurchaseOrder> className="sf-inventory-table" size="small" rowKey="id" dataSource={query.data.items} loading={query.loading}
      scroll={{ x: 600 }}
      pagination={{ current: page, total: query.data.total, pageSize: query.data.page_size, onChange: setPage, showSizeChanger: false, hideOnSinglePage: true }}
      columns={[
        { title: '采购单号', dataIndex: 'purchase_no', render: (value) => <b className="sf-inventory-item-title">{value}</b> },
        { title: '供应商', render: (_, order) => order.supplier?.name ?? '未知' },
        { title: '采购单状态', render: (_, order) => {
          const status = getOrderStatus(order.status);
          return <span className={status.className}>{status.label}</span>;
        } },
        { title: '已确认未收（件）', render: (_, order) => logisticsQty(order.outstanding_qty) },
        { title: '收货记录', render: (_, order) => <Link to={`/ops/purchase-orders/${encodeURIComponent(order.id)}/receipts`}>查看收货</Link> },
      ]} locale={{ emptyText: '暂无采购单记录' }} />
  </>;
}
