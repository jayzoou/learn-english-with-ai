# 英语学习后端

后端与 React 前端统一维护于本项目，接口路径保持 `/api/english/v1`。不依赖原博客仓库、知识库或简历数据。

## 目录与运行

- `server/app.ts`：HTTP 装配、来源校验、CORS、请求大小限制与请求 ID。
- `server/server.ts`：服务启动、队列停止及数据库关闭。
- `server/platform/bailian.ts`：百炼连接，使用 `enable_thinking=false`。
- `server/platform/database.ts`：Node 内置 SQLite 和命名空间文档存储。
- `server/platform/tasks.ts`：任务、进度、事件、取消、手动重试和完成状态。
- `server/platform/errors.ts`：可控业务错误。
- `server/english/`：学习业务、分句与验证、模型任务、Mock 及 HTTP 路由。
- `shared/contracts.ts`：前后端直接共用的契约，无需生成副本。

使用 Node 22.22.2 和 npm 10.9.7，`npm run dev` 同时启动前后端；`npm run dev:server` 只启动后端。`npm run build` 编译两个部分，`npm start` 启动编译后的后端。默认端口为 8788，`/health` 返回 `status`、`mode`、`contractVersion`。生产通过反向代理提供 `dist/` 和转发 `/api`。

Node 22.22.2 的 `node:sqlite` 会输出 ExperimentalWarning。没有新增原生编译依赖。数据库路径相对于项目运行目录解析，默认 `data/english.sqlite`；初始化失败会终止后端启动。后续 Schema 变更应增加版本化迁移，不覆盖已有数据库。

## 配置

后端从本项目 `.env` 读取 `AI_MODE` 与 `BAILIAN_*`。迁移时复制了原有模型配置，此后两个应用独立维护。所有模型凭证仅供服务端使用，不可命名为 `VITE_*`。学习任务使用 `Output.json` 与 Zod 校验，截断或非法结构会失败，不展示未校验结果。

| 配置 | 默认值 | 说明 |
| --- | --- | --- |
| HOST、PORT | 127.0.0.1、8788 | 后端监听地址，与博客 API 端口分开 |
| AI_MODE | mock | live 需配置 BAILIAN_API_KEY |
| BAILIAN_BASE_URL | 百炼兼容接口 | 沿用迁移前配置 |
| BAILIAN_MODEL | qwen-plus | 本机 `.env` 保留迁移前实际模型 |
| LLM_TIMEOUT_MS | 60000 | 单次模型请求时限 |
| ALLOWED_ORIGINS | 本机前端地址 | 生产环境使用精确来源白名单 |
| ENGLISH_DATABASE | data/english.sqlite | 可写、持久化的数据库路径 |
| ENGLISH_ACCESS_TOKEN | 无 | 生产接口必填，至少 24 字符 |
| ENGLISH_MAX_OUTPUT_TOKENS | 6000 | 单次输出上限 |
| ENGLISH_MONTHLY_BUDGET_CNY | 30 | 估算额度和在途预留之和的限制 |
| ENGLISH_INPUT_PRICE_PER_MILLION | 0.8 | 元／百万 token，按实际模型调整 |
| ENGLISH_OUTPUT_PRICE_PER_MILLION | 2.7 | 元／百万 token，按实际模型调整 |

本机未设置访问令牌时，接口只接受 localhost、127.0.0.1 或回环 IPv6 的请求 URL。生产环境缺少令牌时，学习接口返回 503。配置令牌后使用 Bearer 认证，CORS 支持 PATCH、DELETE、Authorization 和 Last-Event-ID。单个应用令牌对应单所有者数据空间，尚无多用户账号。

## 数据与任务

材料原文进行 LF 与 NFC 规范化，所有坐标为从零开始、结束不包含的 UTF-16 偏移。服务端生成固定句子和 token ID；模型只引用 ID，不自行生成坐标。复杂嵌套经过引用、覆盖与环路校验。

材料内容修改生成新版本；历史分析与练习保留旧版本。写作每次保存生成版本，修改建议只能应用于原始 revision。应用建议在一个事务中验证范围并创建新版本，旧建议不能覆盖后来的文字。

任务状态为 queued、running、succeeded、partial、failed、cancelled。刷新页面不取消后台任务；停止操作显式取消。成功解析的每句独立保存，重试默认跳过已完成句子。

服务重启时，原 running 任务标记为 failed，明确提示手动重试；queued 任务继续排队。这样避免在不清楚上游是否已计费时自动重复调用。业务结果可以去重，但不保证供应商端恰好计费一次。

GET /jobs/:id/events 使用普通 SSE 并支持事件游标；它不使用博客的 AI SDK UI Message Stream 协议。前端当前使用轮询恢复任务。

模型费用采用配置的单价估算，并为在途调用预留输出上界与保守输入量；缺失 usage 或上游中断的调用保留预留，不当作免费。供应商实际计费和同一密钥在其他应用的用量不由该模块控制。

切换到 `qwen4-max` 或 `qwen4-max-preview` 时，英语模块通过百炼的 JSON Schema 模式约束输出，再在服务端校验词语编号和从句关系。遇到返回格式或引用校验错误时，当前句或导学各最多自动校正一次。已成功保存的句子可以继续复用。模型错误会区分格式、超时、额度和权限。

## 主要接口

所有以下路径位于 /api/english/v1。写操作要求 Idempotency-Key，相同键同内容返回先前结果，相同键不同内容返回 409。

| 接口 | 功能 |
| --- | --- |
| GET /status | 模式、模型、目标目录和示例，不调用模型 |
| GET、POST /materials | 读取材料和目录列表，或导入材料。可传 folderId 归类 |
| POST /material-folders | 新建材料目录 |
| PATCH、DELETE /material-folders/:id | 重命名或删除目录。删除时材料回到未归类 |
| GET、PATCH /materials/:id | 正文、解析、全文导学、本课词组句型及作业、移动目录、归档或材料新版本 |
| POST /analysis-jobs | 指定句子或全文解析。传入全文句子并设置 includeStudyGuide=true 后，在解析完成时生成导学、提取词组和句型并布置课后作业 |
| GET /materials/:id/lesson/:exerciseId | 读取本课指定作业的历次作答和批注 |
| GET /materials/:id/backtranslation | 当前材料版本的可练句子和批注进度 |
| GET、POST /materials/:id/backtranslation/:sentenceId | 读取句子的作答与批注，或生成并保存中文题面和 AI 引导 |
| GET /exercise-sets、/exercise-sets/:id | 读取历史关联训练 |
| POST /exercises/:id/attempts | 创建作答，传入父作答可沿用上一稿内容开始修改 |
| GET、PATCH /attempts/:id | 作答、草稿与评价 |
| POST /attempts/:id/submit | 冻结答案并创建评分任务 |
| POST /attempts/:id/reference、reconsider | 对照英文原句和重评。材料回译提交后可查看原句 |
| POST /explanations | 结合选中内容进行解释 |
| GET、POST /drafts | 草稿列表与创建 |
| GET、PATCH /drafts/:id | 草稿、版本、建议及自动保存 |
| POST /drafts/:id/restore | 用历史内容创建新版本 |
| POST /revision-suggestions、continuation-suggestions | 修改与续写任务 |
| POST /suggestions/:id/apply、/continuations/:id/apply | 校验版本后应用 |
| GET、POST /records | 学习记录 |
| GET /reviews/due | 到期复习记录 |
| GET /jobs、/jobs/:id、/jobs/:id/events | 任务状态与事件 |
| POST /jobs/:id/cancel、retry | 停止与重试 |
| GET /usage、/export | 用量摘要与全量业务导出 |

材料目录属于材料元信息。PATCH 中的 folderId 可指定目录或传 null 取消归类，移动时保留材料版本、句子 ID 和训练记录。旧材料默认未归类。目录和分类都会随学习数据导出。

## 评分行为

意义、语法、自然度、拼写标点分别采用 0—4 档，权重为 40、30、20、10。总分由程序计算，意义 0、1、2 档时最高为 39、59、79。普通回译评分默认不提供参考译文，避免把逐字接近当作质量。

语言判断来自模型。引用不匹配、语义点缺失或关键错误与档位矛盾时，任务失败或标记需复核，不推进学习记录。AI 会给出具体用词或语法片段的批注、语义要点和完整的优化译文。每次提交和批注单独保留。

提示、参考和修改后尝试均不计为独立作答。查看过参考或已经获得反馈的同题后续尝试不会重新变成独立。Mock 的解析与分数始终 simulated=true，不推进独立合格记录。

## 检查与契约

```sh
npm run check
npm run test:server
npm run test:e2e
```

`check` 运行前后端类型检查、构建、后端回归测试与页面联动测试。测试使用临时或内存数据库、离线规则或模型接口替身，不消耗真实模型额度。所有测试直接启动本项目后端。

契约统一在 `shared/contracts.ts` 维护，前后端共用同一版本的 Zod。迁移保留了 API 路径、SQLite 表结构、命名空间和记录 ID。

## 后续工作

首版已实现核心学习闭环。尚需真实模型语言质量评测、较大样本与故障压力测试、数据库正式迁移策略、在线备份与 JSON 导入恢复、多用户身份和更深入的掌握度建模。当前只有 JSON 导出与基础复习，不把它们描述为完整课程系统。
