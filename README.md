# 句间 英语文字学习工作台

React、TypeScript 与 Vite 前端，配套 Hono、Node SQLite 和百炼模型后端。前后端在同一项目、同一 package.json 中维护，接口位于 /api/english/v1，模型调用与密钥留在服务端。

## 启动

使用 Node 22.22.2 和 npm 10.9.7。

首次安装并配置：

```sh
npm ci
cp .env.example .env  # 已有 .env 时保留原文件
npm run dev
```

`npm run dev` 同时启动前端与后端，并在退出时关闭两个进程。前端默认 http://127.0.0.1:5174 ，后端默认 http://127.0.0.1:8788 。开发请求通过 Vite 代理转发，保留浏览器 Origin。8788 与博客 API 的 8787 分开，避免端口冲突。前端端口冲突时，以 Vite 终端输出为准。

启动时会先检查后端端口，并等待后端就绪后启动前端。后端端口被占用时，命令会提示并退出；请停止已有开发服务或修改 `.env` 中的 `PORT`，然后重新运行。使用 `Ctrl+C` 可同时关闭本次启动的前后端。

也可以在两个终端分别运行 `npm run dev:server` 和 `npm run dev:client`。

修改 `.env` 的 `PORT` 后，`npm run dev` 会自动同步代理目标。单独运行前端且后端不在默认地址时：

```sh
API_PROXY_TARGET=http://127.0.0.1:8891 npm run dev:client
```

需要跨域部署时配置 VITE_API_BASE_URL，并在后端 ALLOWED_ORIGINS 中列出实际来源。模型密钥禁止配置为 VITE_*。

## 本轮可用功能

- 导入和归档英文材料、分句、原文版本与数据库保存。
- 创建和重命名材料目录，按目录筛选，导入时归类或在材料详情中移动。删除目录时，材料回到「未归类」。
- 逐句或全文 AI 解析，词性、句子成分、从句与主干可视化。
- 全文解析后提取带原文出处的词组和实用句型，生成句型替换与独立造句作业。提交后可查看 AI 批注和建议修改稿，并继续修改。
- 选词查看语境义、词元、形态及搭配；对当前句子继续提问。
- 每份材料均可按句回译。AI 提供中文题面和简短提示，提交后可对照英文原句。
- 自动保存回译草稿，提交后显示 AI 批注、语义要点、评分和优化译文。可以查看上一稿的反馈、修改并重新提交。
- 自由写作、自动保存、必要修正、可选润色、续写与逐项接受。
- 修改版本冲突保护、历史恢复、学习笔记及 JSON 导出。历史训练数据仍包含在导出中。

本轮没有加入音频、朗读或口语功能。

## 模型和访问方式

后端从当前项目的 `.env` 读取 `AI_MODE`、`BAILIAN_API_KEY`、`BAILIAN_BASE_URL` 和 `BAILIAN_MODEL`，使用非思考模式。迁移时已将原有模型配置复制到本项目的私有 `.env`，后续配置独立维护。数据库在 `data/english.sqlite`，不纳入版本管理。详细接口、任务、持久化和费用配置见 [后端说明](docs/english-learning.md)。

AI_MODE=mock 是离线流程演示。页面会明确提示，示例解析和分数不代表真实语言评价，演示结果不计入独立合格记录。演示材料的结构是预设内容；任意文本需要 live 模式。

本机开发可以不配置应用访问令牌。生产环境必须在后端设置至少 24 字符的 ENGLISH_ACCESS_TOKEN；在前端“连接与设置”填入相同值。令牌只存于当前浏览器 sessionStorage，它与百炼 API Key 不同。

后端 /api/english/v1/status 可用于检查模块连接状态；它不会调用真实模型。显示连接正常不代表已经验证供应商额度或模型语言质量。

## 项目组织与接口契约

```text
src/                  React 前端
server/app.ts         HTTP、CORS、请求限制与学习路由装配
server/server.ts      后端启动与关闭
server/english/       学习业务、AI 任务、分句与 Mock
server/platform/      SQLite、任务队列、百炼连接及业务错误
shared/contracts.ts   前后端共用的 Zod Schema 和 TypeScript 类型
scripts/dev.mjs       前后端统一开发启动
tests/backend/       后端回归测试
tests/dom.test.mjs    页面与真实 HTTP 后端联动测试
```

`src/contracts.ts` 仅重新导出 `shared/contracts.ts`。修改共用契约后直接运行检查，无需生成或跨项目同步。所有开发、测试和构建命令都在当前目录执行。

## 检查

```sh
npm run check
npm run test:e2e
```

`check` 包含前后端类型检查、生产构建、后端回归测试、开发启动测试和页面 DOM 与真实 HTTP 后端联动测试。也可分别执行 `npm run test:server`、`npm run test:dev`、`npm run test:ui`。测试只启动本项目的隔离 Mock 后端，使用内存或临时数据库，不改动个人学习数据，不消耗模型额度。

`test:e2e` 包含 Chromium 下的核心流程、刷新恢复和手机宽度溢出检查。首次使用需安装 Playwright 对应浏览器：`npx playwright install chromium`。浏览器测试需要环境允许 Chromium 启动。

## 生产构建

```sh
npm run build
```

`dist/` 为静态前端，`dist-server/` 为编译后的后端与共用契约。使用 `npm start` 启动后端（仍读取当前项目的 `.env`）；反向代理提供静态前端，并将 `/api` 转发到 8788。生产需设置 `NODE_ENV=production`、`ENGLISH_ACCESS_TOKEN` 和 `ALLOWED_ORIGINS`，Node 服务和 SQLite 文件需要持久化磁盘。

原有学习数据库已通过 SQLite 一致性备份迁入 `data/english.sqlite`，包含材料、解析、作答、写作、任务与用量记录。原博客项目不再提供英语学习接口。

## 后续完善

这是一版完整核心流程的起点。接下来需要用真实千问和实际学习材料校准解析与评分；补充更大的语言评测集、数据恢复入口、自动备份、材料管理及复习策略。当前提供 JSON 导出，尚未实现导入恢复与自动备份。当前的成功次数和复习建议不会被显示为经过验证的整体英语等级。
