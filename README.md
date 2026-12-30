# SellerFlow · 跨境电商智能导购与运营平台

买家说“帮我选个 30 美元以内的通勤杯”，系统根据配送地区、预算和在售商品给出候选。买家选定规格后，导购列出店铺、数量和应付金额，等买家确认再创建待付款订单。收到破损商品时，买家可以在对应店铺的会话中提交售后申请，跟进运营处理进度。

[快速体验](#快速体验) · [分角色演示](docs/demo.md) · [系统架构与工作流](docs/architecture.md) · [接入真实模型](docs/setup.md) · [检索评测](docs/verification.md)

![买家在导购会话里选择容量，核对商品和价格后确认下单](docs/images/order.png)

## 快速体验

适用于 macOS 和 Linux。准备 Python 3.11、uv、Node.js 22.12+、npm 和运行中的 Docker Compose。首次安装依赖和拉取数据库镜像需要网络。首次运行

```sh
git clone https://github.com/cscs0221/SellerFlow-Showcase.git
cd SellerFlow-Showcase
python3 scripts/demo.py
```

已有带 pgvector 的 PostgreSQL 16 时，也可以直接运行 `python3 scripts/demo.py --pg-bin "$(pg_config --bindir)"`。脚本会启动独立的本地数据库实例。两种方式均使用独立于开发库的演示数据。

| 入口 | 用户名 | 可以试什么 |
| --- | --- | --- |
| [买家](http://127.0.0.1:5188/buyer/login) | `buyer` | 选杯子、确认下单、向店铺发送已完成订单并申请售后 |
| [运营](http://127.0.0.1:5188/ops/login) | `ops` | 进入美国店，处理工单、查看库存预警和采购计划 |
| [店铺管理员](http://127.0.0.1:5188/ops/login) | `admin` | 查看经营概览、员工授权和店铺规则 |

密码首次启动时随机生成。按终端提示打开本机 `.sellerflow-local/docker/accounts.json`，原生 PostgreSQL 模式对应 `.sellerflow-local/native/accounts.json`。请勿分享这些文件。按 Ctrl+C 停止，再次启动沿用本机数据。

**演示模式不需要 API Key 或 Ollama。** 页面连接 FastAPI 和 PostgreSQL，导购按商品目录和预算筛选，店铺问答从有依据的公开资料中摘录。完整模式可启用 DeepSeek 和本地向量检索。两种模式下，支付、退款、物流和海外仓入库都使用模拟流程。

## 从售后申请到运营处理

| 买家核对申请 | 运营处理工单 |
| --- | --- |
| [![店铺会话中的申请摘要](docs/images/after.png)](docs/images/after.png) | [![店铺运营受理同一张工单](docs/images/handling.png)](docs/images/handling.png) |
| **买家收到通知并查询进度** | **运营查看库存风险** |
| [![通知及查到的最新工单状态](docs/images/progress.png)](docs/images/progress.png) | [![按 SKU 查看库存和补货风险](docs/images/stock.png)](docs/images/stock.png) |

## 关键实现

| 业务问题 | 实现与代码 |
| --- | --- |
| 如何区分咨询、下单和售后？ | [LangGraph 会话路由](backend/app/services/buyer_workflow.py)先区分导购和店铺咨询。交易与售后分别维护草稿，[确认节点](backend/app/services/buyer_approval.py)校验会话及草稿内容，业务服务再复核权限与当前状态。 |
| 怎样避免引用其他店铺或错误规格的说明书？ | [检索服务](backend/app/services/buyer_knowledge.py)按场景限定店铺、商品、市场与文档有效期。关键词和 pgvector 各召回至多 12 个片段，RRF 融合后重排去重。[客服证据校验](backend/app/services/store_evidence.py)核对容量和正文依据。 |
| 回复时断网怎么办？ | [导购后台任务](backend/app/services/buyer_guide.py)保存回复状态和文本快照。[SSE 接口](backend/app/api/guide_events.py)根据 Last-Event-ID 补发缺失文字，重连时无需重新提问。 |
| 卖家如何决定补货？ | [补货服务](backend/app/services/ops_replenishment.py)结合近期销量、可履约库存和预计可售日计算缺口。国内实收、发运和海外仓接收分别更新库存，运营可查看复算结果。 |

**技术栈**　Python · FastAPI · LangGraph · LangChain · SQLAlchemy · PostgreSQL / pgvector · React · TypeScript · Ant Design · SSE

## 开发与验证

- [开发环境与模型配置](docs/setup.md) · [前端开发](frontend/README.md) · [API 路由清单](docs/api.md)
- [运行自动化测试与检索评测](docs/verification.md) · [按角色体验完整流程](docs/demo.md)
