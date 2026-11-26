# Agent Eval 架构与开发

正式应用：`apps/agent-eval`，workspace 包名：`@cline/agent-eval`。源码已按业务组织；Web 使用 React + TypeScript、Vite、TanStack Query、React Router hash 路由与 Ant Design 6（中文主题）。

## 入口和命令

使用 Bun 1.3.13；Vite 开发/构建所使用的 Node 建议为 22.12 或以上。以下命令在应用目录运行：

```bash
bun run typecheck
bun run build
bun run web
```

`web` 是本地便捷入口：资源缺失或前端/应用源码或 Vite 配置更新时先构建，然后启动 API 和工作台。生产使用预先构建的资源：

```bash
export EVAL_DATA_DIR=/absolute/path/to/history
bun run start:web
```

生产入口不会构建前端，缺少资源会明确报错。静态资源位于 `dist/web`，后端编译到 `dist`；发布包包含两者。API 的 `createEvalServer` 仍可由测试注入执行器并使用隔离数据。

CLI 保留 `bun run eval <suite.json>`，编译后入口是 `dist/cli/index.js`。从仓库根目录也可以运行：

```bash
bun run agent-eval:web
bun run agent-eval <suite.json>
bun run check:agent-eval
```

开发前端热更新时，在两个终端运行 API 和 Vite：

```bash
# 终端 1
bun run start:web
# 终端 2
bun run dev:web
```

Vite 默认端口 5173，将 `/api` 代理到 `http://127.0.0.1:3130`。可通过 `EVAL_API_ORIGIN` 指定后端本机地址。代理只转换开发页面自身的 Origin，跨站请求继续由后端拒绝；生产的本机访问限制未改变。

## 业务边界

```text
src/api/                         HTTP 适配、静态资源和依赖组装
src/cli/                         CLI 参数与报告输出
src/worker/                      每个执行的子进程入口
src/contracts/                   案例、执行、目录、投影和消息等共享合同
src/modules/catalog/             案例/模块、导入、复制/移动与资源规则
src/modules/runs/                创建、快照、Attempt、调度、查询与报告
src/modules/execution/           执行模式、SDK 适配、请求与工作区
src/modules/grading/             验证器定义、验收、冻结输入和试验证
src/modules/judging/             Judge 配置、评分和试评分
src/modules/evidence/            文件与会话证据
src/modules/settings/            全局执行与 Judge 默认配置
src/infrastructure/sqlite/       记录、摘要投影及兼容案例库
src/infrastructure/mongodb/      MongoDB 目录/验证器仓储和准备/迁移
src/infrastructure/filesystem/   服务锁、路径和旧目录兼容
```

- `CatalogService` 负责写入/导入/复制的输入和依赖校验，`CatalogRepository` 是目录端口，SQLite/MongoDB 是具体实现。
- `LocalCatalogService` 承载本地案例库操作；`RunCommands` 承载批次与重试规则；SQLite `EvalStore` 保留兼容调用方法并委托业务服务，实际 SQL 与投影仍封装在基础设施中。
- `RunService` 负责提交前选取快照、固定验证脚本并预检；`RunViews` 通过查询端口读取摘要和游标；`EvalQueue` 通过队列端口调度。
- SDK 会话创建集中在执行模块的 `runtime.ts`。父进程负责归档、验收和 Judge，Worker 只执行已准备好的输入。
- `RecordRepository`、运行读写端口和目录端口让业务服务不依赖具体数据库连接。CLI 脚本资源读取的数据库组装位于 `infrastructure/verifier-source.ts`；模块不包含 SQL。
- HTTP 路由按案例、运行、查询、证据、验证器、Judge、设置分开。新增业务规则应进入模块服务，路由只处理协议与结果映射。

## 前端组织与状态

```text
web/src/app/                     页面壳、路由和 providers
web/src/api/                     请求与错误处理
web/src/components/              表单、对话框、标签、请求头等组件
web/src/features/                案例、导入、执行、结果、脚本和 Judge
web/src/hooks/                   草稿、未保存保护和会话内试验证状态
web/src/styles/                  业务布局、响应式规则及 Ant Design 适配
web/checks/                      实际浏览器验收
```

公共表单、按钮、Tabs、Modal、Collapse、Table、上传和状态标签使用 Ant Design。`components/antd-compat.tsx` 将已有声明式表格单元格适配到 Ant Design Table，保留稳定行身份、拖选事件与业务布局；Collapse 保留已挂载表单，防止跨页签/折叠丢失 JSON 校验错误。

判定规则支持单项删除及整组移除；LLM 入口启用并定位评分表单，停用保留配置，移除配置才清除已填内容，均在保存后持久化。

React 负责渲染和表单状态，不保留旧 DOM 应用。TanStack Query 管理服务端数据；输入草稿与查询缓存分开，后台刷新不会覆盖未保存修改。大文本和证据不会写入浏览器持久缓存。

案例列表读取摘要；案例与执行完整输入按需获取。运行进度使用 overview/changes 游标合并，选中项通过 progress 查询变化。任务终态或组件卸载停止对应轮询，保持大案例集已有优化。

所有会产生副作用的 mutation 都关闭自动重试，并在请求中禁用重复提交。JSON 编辑器错误在跨页签时保留并阻止保存。试验证任务身份保存在会话内缓存，关闭面板不会取消服务器任务。

共享合同与浏览器纯函数可复用；Vite 构建边界阻止将 Node/Bun、SDK 或模型运行模块导入浏览器。

## 旧目录和持久化兼容

旧 `apps/examples/agent-eval` 只保留 README、命令转发包和必要的 Python 入口兼容文件，不保留第二套业务实现。旧 Python 导入模块转发到正式应用，JSON 样例通过相对链接保留。

**实际旧默认数据目录是 `apps/examples/.eval-data`**：旧 server 从 `src/web` 向上解析三级目录。仓库内启动继续解析到该目录，避免目录重组后意外使用空库；单独发布包默认使用包内 `.eval-data`。`EVAL_DATA_DIR` 显式配置始终优先。迁移不会自动移动、清空或重写历史数据。

SQLite 运行历史、MongoDB 集合、修订号、模块 writeVersion、外部 Java/Python 导入合同和证据格式保持不变。工作区的 copy/direct 行为、工具策略、任务中断/重试与判分语义均沿用现有实现。

## 验证

```bash
bun run typecheck
bun run build
bun test
bun run smoke:web
CHROMIUM_EXECUTABLE=/usr/bin/chromium bun run test:browser
```

`test:browser` 启动临时数据目录和本机模拟模型，验证 React 交互与实际执行，不调用外网模型。可不指定 `CHROMIUM_EXECUTABLE`，改用 Playwright 已安装的 Chromium。测试工件默认写入忽略的 `test-results/browser`，失败会保存截图和 trace。

MongoDB 集成测试沿用 `EVAL_TEST_MONGODB_URI` 等既有开关，仅使用隔离测试数据库；未配置时跳过。Windows 专属进程测试需要在 Windows 环境执行。

正式 UI 验收还需亲自查看桌面截图，检查短/长内容、空/错误/重试状态、弹窗和横向溢出。测试与实际复核记录见仓库根目录 SPEC-034/035/038/039。


## 内网构建依赖

UI 使用 `antd` 6.7.0（精确锁定） 与 `@ant-design/icons` 6.3.4，完整版本树以仓库 `bun.lock` 为准。内网源码构建需将这两个包的完整依赖同步到内网 registry 或准备好的依赖目录；仍需 TypeScript/Vite 等开发依赖。组件样式和 SVG 图标随前端资源本地提供，不使用 CDN、在线字体或外部图标服务。已预构建的生产静态资源不需要运行时联网下载 Ant Design。

macOS 的 `node_modules` 不适用于 Windows 离线构建；须按目标 Windows 架构准备 Bun、Node 和包含对应构建工具二进制的依赖。此次 UI 迁移没有新增数据库或其他后台服务。


### 多 LLM 评分器（SPEC-042）

Web 导航提供 LLM 评分器管理。评分器保存独立模型、标准、评分目标和默认阈值；案例使用 `llmJudges` 数组保存绑定 ID、来源版本及完整配置快照。修改公共评分器不会回溯更新案例，需在案例中显式更新。旧 `llmJudge` 配置和结果仍可读取，新旧字段不能同时配置。

执行器先运行一次被测任务、归档一份证据，再按绑定顺序串行调用各评分器；配置和参考答案不进入被测 worker。`result.llmJudges` 分别保存状态、分数、证据、用量及来源。只将启用“影响通过结果”的评分器用于必要判定，任一未达标则失败，无已知失败但存在评分错误/信息不足则无法判定；已有执行错误与确定性失败不被覆盖。报告按来源版本和有效配置分组，不把不同评分器总分直接平均。

JSON 导出保留完整数组；CSV 每个案例执行/评分器一行，额外包含 binding ID、评分器名称、来源 ID 和版本，执行指标可能重复，汇总执行费用应按 item_id 去重。历史试评分支持选择多个评分器并分别确认请求，记录各自身份，不更新正式结果。正式输入 API 在有多个评分器时要求 `bindingId`。

评分器在 SQLite records 中使用 `llm-scorer` 类型；MongoDB 使用 `agent_eval_llm_scorers`，由管理员运行 `bun -F @cline/agent-eval mongo:prepare` 创建/更新合同。服务不自动创建该集合。运行配置、批次和历史结果仍遵循原有存储分工。被引用评分器不能删除，可停用；本地服务串行处理案例和评分器写入，避免本服务内的引用检查竞争。多服务实例直接并发写同一 MongoDB 的跨实体删除竞态不在本次验证范围内。

界面左上角品牌为 DevAgent / Agent Eval。会话块区分正文、折叠思考记录、工具调用与返回，保留原始查看和下载；案例输入卡片与执行结果按网格内容行对齐。后续 UI 验收仅要求桌面端。

### 多条评分条目（SPEC-044）

评分器可配置 `criteria` 数组，每条有稳定 ID、名称和判定标准。案例保存完整快照。模型必须为每条返回 pass、fail 或 insufficient，附理由与有效证据；缺项、重复或未知 ID 均记为评分错误。正式结果与试评分使用表格展示逐项结论，并可展开标准和证据。JSON 和 CSV 保留条目结果。

有条目时全部通过才达标；任一失败则不达标，无失败但有信息不足则无法判定。数值总分仅展示，只有启用“影响通过结果”才参与案例结论。旧评分器无条目时仍按总分阈值判定。条目提示词版本为 `reference-judge-criteria-v2`；旧版保持 `reference-judge-v1`。MongoDB 管理员需更新现有集合合同以接受新增字段。
