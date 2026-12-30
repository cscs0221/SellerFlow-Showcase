# API 路由清单

[返回首页](../README.md) · [测试说明](verification.md)

下表保留设计编号，供接口回归测试对照。标为「未注册」的设计路径不可直接调用。参数、响应和鉴权要求以启动服务后的 OpenAPI 文档为准。

| 编号 | 请求 | 用途 | 当前状态 |
| --- | --- | --- | --- |
| A1 | `POST /api/v1/buyer/auth/register` | 买家注册 | 已注册 |
| A2 | `POST /api/v1/buyer/auth/login` | 买家登录 | 已注册 |
| A3 | `POST /api/v1/buyer/auth/logout` | 买家退出 | 已注册 |
| A4 | `GET /api/v1/buyer/me` | 买家当前信息 | 已注册 |
| A5 | `POST /api/v1/employee/auth/login` | 员工登录 | 已注册 |
| A6 | `POST /api/v1/employee/auth/logout` | 员工退出 | 已注册 |
| A7 | `GET /api/v1/employee/me` | 员工当前信息 | 已注册 |
| A8 | `POST /api/v1/employee/session/store` | 选择当前店铺 | 已注册 |
| A9 | `POST /api/v1/employee/me/password` | 修改密码/首次改密 | 已注册 |
| A10 | `GET /api/v1/ops/employees` | 员工列表 | 已注册 |
| A11 | `POST /api/v1/ops/employees` | 创建员工并授权本店 | 已注册 |
| A12 | `POST /api/v1/ops/employees/{employee_id}/store-authorizations` | 授权本店访问 | 已注册 |
| A13 | `DELETE /api/v1/ops/employees/{employee_id}/store-authorizations/{store_id}` | 撤销本店访问 | 已注册 |
| A14 | `GET /api/v1/ops/employees/{employee_id}/handover-items` | 查询待交接事项 | 已注册 |
| A15 | `POST /api/v1/ops/employees/{employee_id}/handover` | 交接后停用本店授权 | 已注册 |
| A16 | `GET /api/v1/ops/audit-logs` | 本店审计查询 | 已注册 |
| B1 | `GET /api/v1/buyer/home` | 商品首页：推荐、最近搜索、类目、店铺 | 已注册 |
| B2 | `GET /api/v1/buyer/search` | 跨店搜索/筛选/排序 | 已注册 |
| B3 | `GET /api/v1/buyer/stores` | 店铺目录 | 已注册 |
| B4 | `GET /api/v1/buyer/stores/{store_id}` | 店铺详情与商品 | 已注册 |
| B5 | `GET /api/v1/buyer/products/{product_id}` | 商品详情（含店铺、版本、评分） | 已注册 |
| B6 | `DELETE /api/v1/buyer/recent-searches` | 清除本人搜索历史 | 已注册 |
| B7 | `GET /api/v1/buyer/cart` | 本人跨店购物车 | 已注册 |
| B8 | `POST /api/v1/buyer/cart/items` | 加购 | 已注册 |
| B9 | `PATCH /api/v1/buyer/cart/items/{item_id}` | 修改数量 | 已注册 |
| B10 | `DELETE /api/v1/buyer/cart/items/{item_id}` | 删除购物车项 | 已注册 |
| B11 | `POST /api/v1/buyer/checkouts/preview` | 结算预校验/试算 | 已注册 |
| B12 | `POST /api/v1/buyer/checkouts` | 创建结算单+店铺订单+模拟支付 | 已注册 |
| B13 | `POST /api/v1/buyer/checkouts/{checkout_id}/payments` | 按币种模拟支付 | 已注册 |
| B14 | `GET /api/v1/buyer/orders` | 本人多店订单列表 | 已注册 |
| B15 | `GET /api/v1/buyer/orders/{order_id}` | 店铺订单详情 | 已注册 |
| B16 | `POST /api/v1/buyer/orders/{order_id}/cancel` | 取消未发货店铺订单 | 已注册 |
| B17 | `GET /api/v1/buyer/after-sales` | 本人售后列表 | 已注册 |
| B18 | `POST /api/v1/buyer/after-sales` | 提交售后申请 | 已注册 |
| B19 | `GET /api/v1/buyer/after-sales/{ticket_id}` | 售后详情/进度 | 已注册 |
| B20 | `POST /api/v1/buyer/after-sales/{ticket_id}/supplements` | 补充信息/证据 | 已注册 |
| B21 | `GET /api/v1/buyer/conversations` | 本人会话：店铺消息/AI 导购 | 已注册 |
| B22 | `POST /api/v1/buyer/conversations` | 创建店铺咨询或 AI 导购会话 | 已注册 |
| B23 | `GET /api/v1/buyer/conversations/{conversation_id}/messages` | 会话历史 | 已注册 |
| B24 | `POST /api/v1/buyer/conversations/{conversation_id}/messages` | 发送消息（AI 回复走 SSE） | 已注册 |
| B25 | `POST /api/v1/buyer/conversations/{conversation_id}/handoff` | 请求人工/指定店铺 | 已注册 |
| B26 | `POST /api/v1/buyer/conversations/{conversation_id}/read` | 标记消息已读 | 已注册 |
| B27 | `GET /api/v1/buyer/shipping-addresses` | 本人收货地址列表 | 已注册 |
| B28 | `POST /api/v1/buyer/shipping-addresses` | 保存并使用收货地址 | 已注册 |
| B29 | `PUT /api/v1/buyer/shipping-addresses/{address_id}/selection` | 切换当前收货地址 | 已注册 |
| C1 | `GET /api/v1/ops/workbench` | 工作台汇总 | 已注册 |
| C2 | `GET /api/v1/ops/analytics` | 经营/服务质量/团队分析 | 已注册 |
| C3 | `GET /api/v1/ops/advice` | AI 管理建议 | 已注册 |
| C4 | `GET /api/v1/ops/security/events` | 安全消息列表 | 已注册 |
| C5 | `GET /api/v1/ops/security/events/{event_id}` | 安全消息详情 | 已注册 |
| C6 | `PATCH /api/v1/ops/security/inbox` | 更新个人阅读状态或删除消息 | 已注册 |
| D1 | `GET /api/v1/ops/products` | 本店商品列表 | 已注册 |
| D2 | `GET /api/v1/ops/products/{product_id}` | 商品详情（含渠道、内容摘要） | 已注册 |
| D3 | `GET /api/v1/ops/products/{product_id}/content` | 当前/草稿内容 | 已注册 |
| D4 | `PUT /api/v1/ops/products/{product_id}/content` | 保存内容草稿/新版本 | 未注册 |
| D5 | `POST /api/v1/ops/products/{product_id}/content/publish` | 发布内容版本 | 未注册 |
| D6 | `GET /api/v1/ops/channel-listings` | 渠道映射列表 | 未注册 |
| D7 | `POST /api/v1/ops/channel-listings` | 新增/绑定渠道映射 | 未注册 |
| D8 | `PATCH /api/v1/ops/channel-listings/{listing_id}` | 更新渠道映射/状态 | 未注册 |
| E1 | `GET /api/v1/ops/suppliers` | 供应商列表 | 未注册 |
| E2 | `POST /api/v1/ops/suppliers` | 创建供应商 | 未注册 |
| E3 | `GET /api/v1/ops/suppliers/{supplier_id}` | 供应商详情 | 未注册 |
| E4 | `PATCH /api/v1/ops/suppliers/{supplier_id}` | 更新供应商 | 未注册 |
| E5 | `GET /api/v1/ops/suppliers/{supplier_id}/products` | 供货关系列表 | 未注册 |
| E6 | `POST /api/v1/ops/suppliers/{supplier_id}/products` | 建立供货关系 | 未注册 |
| E7 | `GET /api/v1/ops/supplier-products/{supplier_product_id}/quotes` | 报价列表 | 未注册 |
| E8 | `POST /api/v1/ops/supplier-products/{supplier_product_id}/quotes` | 新增报价 | 未注册 |
| E9 | `PATCH /api/v1/ops/supplier-quotes/{quote_id}` | 更新报价/失效 | 未注册 |
| F1 | `GET /api/v1/ops/inventory/balances` | 国内库存余额 | 已注册 |
| F2 | `GET /api/v1/ops/inventory/ledger` | 库存流水 | 未注册 |
| F3 | `GET /api/v1/ops/fba-inventory` | FBA 快照 | 已注册 |
| F4 | `GET /api/v1/ops/daily-sales` | 日销量 | 已注册 |
| F5 | `GET /api/v1/ops/replenishment/rules` | 补货规则列表 | 已注册 |
| F6 | `PUT /api/v1/ops/replenishment/rules/{product_id}` | 更新规则 | 已注册 |
| F7 | `POST /api/v1/ops/replenishment/scan` | 手动触发扫描 | 已注册 |
| F8 | `GET /api/v1/ops/replenishment/scans/{batch_id}` | 扫描/计算进度 | 已注册 |
| F9 | `GET /api/v1/ops/replenishment/calculations/{product_id}` | 最近计算依据 | 已注册 |
| F10 | `GET /api/v1/ops/replenishment/alerts` | 预警列表 | 已注册 |
| F11 | `POST /api/v1/ops/replenishment/alerts/{alert_id}/actions` | 确认/延后预警 | 已注册 |
| F12 | `POST /api/v1/ops/replenishment/alerts/{alert_id}/create-plan` | 从预警创建采购方案草稿 | 已注册 |
| G1 | `GET /api/v1/ops/purchase-plans` | 采购方案列表 | 已注册 |
| G2 | `POST /api/v1/ops/purchase-plans` | 创建方案 | 未注册 |
| G3 | `GET /api/v1/ops/purchase-plans/{plan_id}` | 方案详情/版本 | 已注册 |
| G4 | `POST /api/v1/ops/purchase-plans/{plan_id}/versions` | 生成新方案版本 | 未注册 |
| G5 | `PATCH /api/v1/ops/purchase-plan-versions/{version_id}` | 修改草稿版本 | 未注册 |
| G6 | `POST /api/v1/ops/purchase-plan-versions/{version_id}/submit` | 提交待确认 | 已注册 |
| G7 | `POST /api/v1/ops/purchase-plan-versions/{version_id}/confirm` | 运营确认并创建采购单/执行 | 已注册 |
| G8 | `GET /api/v1/ops/purchase-orders` | 采购单列表 | 已注册 |
| G9 | `GET /api/v1/ops/purchase-orders/{purchase_order_id}` | 采购单详情/明细/收货 | 已注册 |
| G10 | `POST /api/v1/ops/purchase-orders/{purchase_order_id}/cancel` | 取消未执行/未收货采购单 | 已注册 |
| G11 | `GET /api/v1/ops/executions/{execution_id}` | 执行状态/未知结果 | 已注册 |
| G12 | `POST /api/v1/ops/executions/{execution_id}/recheck` | 核对未知执行结果 | 未注册 |
| G13 | `GET /api/v1/ops/purchase-orders/{purchase_order_id}/receipts` | 收货记录 | 已注册 |
| G14 | `POST /api/v1/ops/purchase-orders/{purchase_order_id}/receipts` | 分批收货/超收确认 | 已注册 |
| H1 | `GET /api/v1/ops/shipments` | 货件列表 | 已注册 |
| H2 | `POST /api/v1/ops/shipments` | 创建发运（预留/扣减一致性） | 已注册 |
| H3 | `GET /api/v1/ops/shipments/{shipment_id}` | 货件详情 | 已注册 |
| H4 | `POST /api/v1/ops/shipments/{shipment_id}/events` | 登记物流事件/ETA | 未注册 |
| H5 | `POST /api/v1/ops/logistics-events/{event_id}/corrections` | 敏感纠错（二次确认） | 未注册 |
| H6 | `POST /api/v1/ops/shipments/{shipment_id}/fba-receipts` | 登记 FBA 接收/差异 | 未注册 |
| H7 | `GET /api/v1/ops/shipments/{shipment_id}/timeline` | 物流时间线/时效 | 已注册 |
| I1 | `GET /api/v1/ops/service/tickets` | 客服队列 | 已注册 |
| I2 | `GET /api/v1/ops/service/tickets/{ticket_id}` | 工单详情/上下文 | 已注册 |
| I3 | `POST /api/v1/ops/service/tickets/{ticket_id}/assign` | 指派/转交 | 未注册 |
| I4 | `POST /api/v1/ops/service/tickets/{ticket_id}/messages` | 人工回复买家 | 已注册 |
| I5 | `POST /api/v1/ops/service/tickets/{ticket_id}/reply-drafts` | AI 草稿/润色/换一换 | 已注册 |
| I6 | `POST /api/v1/ops/service/tickets/{ticket_id}/close` | 关闭会话 | 未注册 |
| I7 | `GET /api/v1/ops/after-sales` | 售后工单列表 | 已注册 |
| I8 | `GET /api/v1/ops/after-sales/{ticket_id}` | 售后详情/处理记录 | 已注册 |
| I9 | `POST /api/v1/ops/after-sales/{ticket_id}/resolution` | 标准/例外方案确认 | 未注册 |
| I10 | `POST /api/v1/ops/after-sales/{ticket_id}/refunds` | 发起退款执行 | 未注册 |
| I11 | `POST /api/v1/ops/after-sales/{ticket_id}/returns` | 登记退货/质检/可售 | 未注册 |
| I12 | `POST /api/v1/ops/after-sales/{ticket_id}/channel-check` | 核对渠道结果 | 未注册 |
| I13 | `POST /api/v1/ops/after-sales/{ticket_id}/close` | 关闭售后 | 未注册 |
| J1 | `GET /api/v1/ops/knowledge/documents` | 文档列表 | 未注册 |
| J2 | `POST /api/v1/ops/knowledge/documents` | 创建文档/版本 | 未注册 |
| J3 | `GET /api/v1/ops/knowledge/documents/{document_id}` | 文档详情/分块状态 | 未注册 |
| J4 | `POST /api/v1/ops/knowledge/documents/{document_id}/reindex` | 重新分块/向量化 | 未注册 |
| J5 | `POST /api/v1/ops/knowledge/imports` | 批量导入 | 未注册 |
| J6 | `GET /api/v1/ops/knowledge/imports/{import_id}` | 导入进度 | 未注册 |
| K1 | `GET /api/v1/conversations/{conversation_id}/events` | SSE 对话/工具进度 | 已注册 |
| K2 | `POST /api/v1/conversations/{conversation_id}/cancel-generation` | 取消当前模型生成 | 已注册 |

## 其他已注册接口

| 请求 | 操作 |
| --- | --- |
| `DELETE /api/v1/buyer/conversations/{conversation_id}` | Delete Conversation |
| `DELETE /api/v1/ops/advice/conversations/{thread_id}` | Delete Advice Thread |
| `DELETE /api/v1/ops/purchase-plans/{plan_id}` | Remove Purchase Plan |
| `DELETE /api/v1/ops/replenishment/alerts/{alert_id}` | Remove Resolved Alert |
| `GET /api/v1/buyer/conversations/{conversation_id}/shareable-orders` | Shareable Orders |
| `GET /api/v1/buyer/guide/preferences` | Read Preferences |
| `GET /api/v1/buyer/product-families/{family}` | Product Family |
| `GET /api/v1/ops/advice/conversations` | Advice Threads |
| `GET /api/v1/ops/advice/conversations/{thread_id}` | Advice Turns |
| `GET /api/v1/ops/advice/daily` | Daily Advice |
| `GET /api/v1/ops/monitoring` | Monitoring |
| `GET /api/v1/ops/procurement-assistant/conversations` | List Threads |
| `GET /api/v1/ops/procurement-assistant/conversations/{thread_id}/messages` | Messages |
| `GET /api/v1/ops/products/categories` | Product Categories |
| `GET /api/v1/ops/store-policies/{kind}` | Shop Policies |
| `GET /api/v1/product-images/{image_id}` | Product Image |
| `PATCH /api/v1/ops/products/{product_id}` | Save Listing Details |
| `PATCH /api/v1/ops/products/{product_id}/status` | Set Product Status |
| `POST /api/v1/buyer/auth/activity` | Buyer Activity |
| `POST /api/v1/buyer/conversations/{conversation_id}/guide-orders/{message_id}/cancel` | Cancel Guide Order |
| `POST /api/v1/buyer/conversations/{conversation_id}/human-service` | Human Service |
| `POST /api/v1/ops/advice/ask` | Ask Advice |
| `POST /api/v1/ops/after-sales/{ticket_id}/progress` | Update After Sales |
| `POST /api/v1/ops/knowledge/probe` | Probe Knowledge |
| `POST /api/v1/ops/procurement-assistant/conversations` | Create Thread |
| `POST /api/v1/ops/procurement-assistant/conversations/{thread_id}/messages` | Send |
| `POST /api/v1/ops/products` | Publish New Product |
| `POST /api/v1/ops/products/copy-draft` | Listing Copy |
| `POST /api/v1/ops/products/images` | Upload Product Image |
| `POST /api/v1/ops/replenishment/inputs/{product_id}` | Record Replenishment Inputs |
| `POST /api/v1/ops/service/tickets/{ticket_id}/reply-polish` | Polish Service Reply |
| `POST /api/v1/ops/shipments/{shipment_id}/simulate-next` | Simulate Shipment Next |
| `POST /api/v1/ops/store-policies/discount/{policy_id}/disable` | Disable Discount |
| `POST /api/v1/ops/store-policies/{kind}/drafts` | Save Policy Draft |
| `POST /api/v1/ops/store-policies/{kind}/{policy_id}/publish` | Publish Policy |
| `PUT /api/v1/buyer/conversations/{conversation_id}/guide-preferences/{message_id}` | Decide Preferences |
| `PUT /api/v1/buyer/guide/preferences` | Replace Preferences |
| `PUT /api/v1/ops/shipments/{shipment_id}/quantities` | Update Shipment Quantities |
