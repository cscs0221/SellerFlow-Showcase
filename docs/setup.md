# 连接开发库和真实模型

[首页](../README.md) · [免密钥演示](demo.md) · [数据库验证](verification.md)

这条路径用于开发和模型联调。默认数据库为 `sellerflow`，前后端端口为 5173 和 8000。它与演示脚本的数据和账号相互独立。

## 1　准备依赖与本地配置

需要 Python 3.11、uv、Node.js 22.12+、npm 和带 pgvector 的 PostgreSQL 16。可使用仓库的 Docker Compose 启动数据库。

```sh
cd backend
cp -n .env.example .env
uv sync --locked
```

在本机编辑 `backend/.env`，保留已有配置。请使用自己的账号和配额。

| 设置 | 用途 |
| --- | --- |
| `POSTGRES_PASSWORD` | 首次启动数据库前替换占位值。已有数据库请使用原密码。 |
| `DEEPSEEK_API_KEY` | 去掉行首注释并填写自己的密钥，启用导购模型。 |
| `DEEPSEEK_MODEL` | 填写当前账号可调用的对话模型名称。 |
| `SELLERFLOW_EMBEDDING_ENABLED` | 默认启用。设为 0 时在线检索走关键词路径。 |

不要把 API Key 放进前端、截图、示例配置或提交记录。启用外部模型后，导购请求会向模型服务发送问题和相关商品上下文，请只使用演示信息。

## 2　准备数据库和模型

在 backend 目录执行。已有数据库时跳过第一条命令，配置本地连接后再迁移。

```sh
docker compose up -d --wait db
uv run --env-file .env alembic upgrade head
```

如需完整的杯具资料向量，先启动本机 Ollama 并拉取模型。Qwen 用于向量化，本地 DeepSeek 用于部分店铺与运营任务。

```sh
ollama pull qwen3-embedding:0.6b
ollama pull deepseek-r1:1.5b
```

## 3　可选的本机样例数据

以下命令只适用于本机开发库 `sellerflow`。为新库选用一个未使用的批次。账号初始化只需执行一次，凭据保存在指定的本地文件。杯具导入会访问本机 Ollama。

```sh
uv run --env-file .env python -m app.cli.seed_auth_demo --tag shop01 --credentials-file .env.auth-demo-shop01.json
uv run --env-file .env python -m app.cli.seed_cup_catalog --store-slug auth-demo-us-shop01 --store-slug auth-demo-eu-shop01
uv run --env-file .env python -m app.cli.seed_store_operations --store-slug auth-demo-us-shop01 --store-slug auth-demo-eu-shop01
uv run --env-file .env python -m app.cli.seed_supplier_quotes --store-slug auth-demo-us-shop01 --store-slug auth-demo-eu-shop01
```

买家在注册页创建账号，使用虚构的美国或欧盟收货地址。需要直接演示已有订单的售后流程时，使用[独立演示环境](demo.md)。

## 4　启动服务

在 backend 目录执行

```sh
uv run --env-file .env uvicorn app.main:app --host 127.0.0.1 --port 8000 --no-proxy-headers
```

另开终端，从项目根目录启动前端

```sh
cd frontend
npm ci
VITE_USE_MOCK=false npm run dev -- --host 127.0.0.1
```

[买家入口](http://127.0.0.1:5173/buyer/login) · [员工入口](http://127.0.0.1:5173/ops/login) · [API 文档](http://127.0.0.1:8000/docs)

## 5　验证

在仓库根目录执行。未开启数据库测试时，相关用例会跳过。数据库测试请使用独立测试库，参考[验证说明](verification.md)。

```sh
(cd backend && uv run --locked pytest tests -q)
(cd frontend && npm test && npm run build)
```
