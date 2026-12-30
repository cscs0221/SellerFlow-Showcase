# 测试与检索评测

[返回首页](../README.md) · [开发环境](setup.md) · [API 路由清单](api.md)

## 不连接模型和数据库

在仓库根目录运行。普通 pytest 会跳过依赖数据库的用例。Agent 回归覆盖固定证据选段和导购草稿，检索评测使用内置样例。

```sh
(cd frontend && npm ci && npm test && npm run build)
(cd backend && uv run --locked pytest tests -q)
(cd backend && uv run --locked python -m app.cli.evaluate_agent)
(cd backend && uv run --locked python -m app.cli.evaluate_retrieval --offline --lexical-only)
```

### 为什么要补全追问中的商品信息

买家问“那它可以冻起来吗”，只搜这句话很难定位具体商品。在已知当前 SKU 时，可以把商品标题加入查询，再检索对应资料。

| 测试集 | 关键词基线 Hit@3 | 改写后 Hit@3 | 基线 MRR@3 | 改写后 MRR@3 |
| --- | --- | --- | --- | --- |
| 12 个独立问题 | 12/12 | 12/12 | 0.958 | 0.958 |
| 12 个已指定商品的追问 | 2/12 | 12/12 | 0.167 | 1.000 |

对比输出中的 `baseline` 和 `rewrite`，两组均关闭向量召回。Hit@3 看前三条里有没有正确资料，MRR@3 还考虑第一条正确结果排在第几位。追问测试预先给定商品，不能据此推断实际对话中识别商品的准确率或线上回答质量。

如需比较向量与混合检索，请按[模型配置](setup.md)启动本机 Ollama 并准备向量模型，再去掉 `--lexical-only` 运行。

## 数据库、接口与浏览器回归

先安装前端依赖。按[开发环境](setup.md)准备本机带 pgvector 的 PostgreSQL 和 backend/.env 中的数据库配置。仅使用本机开发库 sellerflow，账号需能创建和清理临时测试库。无需配置模型密钥。

脚本默认查找 macOS 上的 Google Chrome。其他安装位置请设置环境变量 `SELLERFLOW_QA_CHROME` 指向浏览器可执行文件。在仓库根目录执行

```sh
cd backend
PYTHONPATH=. uv run --locked --env-file .env python ../test/run_qa.py --evidence-dir "../.sellerflow-local/qa-$(date +%s)"
```

脚本创建独立测试库，验证迁移、接口和浏览器操作，结束后清理测试库。只跑后端时加 `--skip-browser`。测试报告、日志和截图仅供本机排查，请勿提交。
