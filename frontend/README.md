# SellerFlow 前端

React、TypeScript 和 Ant Design 实现买家与员工两个入口。首次体验可直接使用[项目演示脚本](../README.md#快速体验)，它会同时启动前端、后端和独立数据库。

## 本地开发

准备 Node.js 22.12+ 和 npm。按[开发说明](../docs/setup.md)启动 FastAPI，在 frontend 目录运行

```sh
npm ci
VITE_USE_MOCK=false npm run dev -- --host 127.0.0.1
```

[买家登录](http://127.0.0.1:5173/buyer/login) · [员工登录](http://127.0.0.1:5173/ops/login)

开发服务器将 `/api` 请求转发到本机 8000 端口。演示脚本使用 showcase 模式，前端和后端端口分别是 5188、8108。仅调试模拟页面时可将 `VITE_USE_MOCK` 改为 `true`。模型密钥只配置在后端。

## 验证

```sh
npm test
npm run build
```

跨端流程见[浏览器回归说明](../docs/verification.md)。
