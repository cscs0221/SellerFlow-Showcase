# SellerFlow 的三条执行路径

[返回首页](../README.md) · [按角色体验](demo.md) · [完整环境](setup.md)

## 系统架构

买家和员工共享一个 FastAPI 应用。前端按身份提供不同页面，服务端根据买家身份、员工角色和店铺授权决定可访问的数据。

```mermaid
flowchart TB
    subgraph Web["React · Ant Design"]
      B["买家端<br/>导购、店铺咨询、订单"]
      S["员工端<br/>工单、补货、经营监控"]
    end
    subgraph Server["FastAPI 模块化单体"]
      API["HTTP API · 身份与店铺授权"]
      A["LangGraph<br/>会话路由、草稿确认"]
      D["业务服务<br/>商品、交易、售后、库存"]
      T["后台任务<br/>预警扫描、会话监控"]
      R["知识检索<br/>范围过滤、排序、证据校验"]
      E["回复任务与 SSE"]
    end
    B --> API
    S --> API
    API --> A
    API --> D
    T --> D
    A --> D
    A --> R
    A --> E
    E -.->|增量事件| B
    D --> P[("PostgreSQL + pgvector")]
    R --> P
    E --> P
    R -.-> V["Ollama · 向量模型"]
    E -.-> L["ChatDeepSeek · 导购生成"]
```

在线模型和向量模型是可选依赖。后台回复任务运行在应用进程中。浏览器断线只会关闭当前 SSE 连接，服务端可以继续生成并记录快照。

## 买家会话与业务确认

```mermaid
flowchart TD
    Q["买家消息"] --> W{"会话入口"}
    W -->|AI 导购| G{"判断意图"}
    W -->|店铺咨询| S{"本店请求"}
    G -->|选品| R["读取本轮条件和偏好<br/>查在售商品与公开资料"]
    R --> A["返回推荐和商品卡片"]
    G -->|明确下单| B["定位 SKU，核对地址、库存与报价"]
    B -->|有歧义| C["追问店铺或规格"]
    B -->|信息齐全| O["下单草稿"]
    S -->|商品问题| K["核对本店证据并引用"]
    S -->|申请售后| F["校验订单归属及资格<br/>补齐商品、数量、原因"]
    S -->|查询进度| P["查询工单、退货和退款记录"]
    S -->|需要人工| H["转交本店运营"]
    F --> U["售后草稿"]
    O --> D{"买家确认"}
    U --> D
    D -->|取消| X["结束本次草稿"]
    D -->|下单确认| J["复核报价和库存<br/>创建模拟待付款订单"]
    D -->|售后确认| M["复核订单与可申请量<br/>创建售后工单"]
    M --> N["运营更新状态并通知买家"]
```

[主图](../backend/app/services/buyer_workflow.py)负责分派当前消息。[确认子图](../backend/app/services/buyer_approval.py)使用 interrupt 暂停，把检查点和确认标识写入会话草稿。买家确认时，后端核对草稿指纹并恢复流程。实际写入分别由[下单服务](../backend/app/services/buyer_guide_orders.py)与[售后服务](../backend/app/services/buyer_chat_after_sales.py)执行。

## 商品知识检索

```mermaid
flowchart LR
    subgraph Index["资料入库"]
      I["商品说明、FAQ"] --> C["整理片段<br/>关联店铺、商品、版本"]
      C --> D[("PostgreSQL<br/>正文和元数据")]
      C --> E["可选向量化"] --> V[("pgvector")]
    end
    subgraph Online["在线检索"]
      Q["问题与商品上下文"] --> F["改写查询并限定有效范围"]
      F --> K["关键词匹配"]
      F --> S["向量相似度"]
      K --> R["RRF 融合<br/>正文重排与去重"]
      S --> R
      R --> T["至多 3 条资料"]
      T --> A["导购结合候选生成回答<br/>店铺客服复核证据并引用"]
    end
    D -.-> K
    V -.-> S
```

图中的正文和向量保存在同一 PostgreSQL 实例。价格、库存和工单状态从业务记录读取。说明书与 FAQ 用来回答材质、清洗和使用限制等问题。演示模式只走关键词路径。

[评测记录](verification.md)包含完整问题和指定商品的追问。例如“那它可以冻起来吗”经查询改写后命中“勿冷冻”。这是小样本检索评测，不能据此推断线上回答准确率。
