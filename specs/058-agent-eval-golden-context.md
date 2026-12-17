# agent-eval ContextBench 上下文指标集成

- 状态：Approved / 已确认
- 日期：2026-12-09

## 目标与范围

将旧 ContextBench 的 Cline 日志转换、gold 标注加载、上下文指标计算接入 agent-eval。支持历史日志离线计算和新 full-task 执行后计算，输出 ContextBench 可读取的 prediction JSONL。golden_context 指与 gold_context 比较的评测能力，不从 agent 日志推导标准答案。首期不修改 SDK；新增执行详情 Golden context 页面入口，支持配置 gold 与原始仓库提交、计算和查看结果，以及 JSON/CSV 导出。

确认记录：2026-12-09 用户批准方案并明确增加页面计算入口，强调必须使用 agent 修改前的原始 repo 基准。

## 当前行为与依据

- agent-eval 的 contracts/evaluation.ts 已定义 toolCalls、execution、grading、evidence，但没有上下文评测字段。
- modules/grading/run.ts 提供隔离执行和验证流程；modules/runs/export.ts 负责结果导出。
- 旧 contextbench/convert_cline.py 从 session metadata 和 messages 中配对工具调用与返回，支持 read_files、search_codebase、部分 run_commands，生成 pred_steps/pred_files/pred_spans 和跳过原因报告。
- contextbench/parsers/gold.py 加载 gold 标注；metrics/compute.py 计算 file、symbol、span、line 的 coverage/precision，以及轨迹 AUC 和 redundancy。
- 旧转换器标记 recorded_workspace_lines，且 model_patch 为空，不能默认认为修改后行号仍对应 base_commit。
- 遵循 agent-eval-intranet-roadmap.md 和历史结果与行为判分 spec 的独立证据、独立验证状态原则。

## 方案与接口

1. 在 agent-eval 内新增独立 contextbench 模块，迁入需要的 Python 包及依赖声明、来源说明、固定版本；由 Bun 子进程通过结构化 JSON 输入输出调用。不得依赖开发机的旧项目绝对路径。先复用算法，避免 TypeScript 重写引起口径变化。
2. 案例新增可选 contextEvaluation 配置，包含 enabled、instanceId、repoUrl、baseCommit、gold 标注引用与 hash、计算粒度；运行快照冻结配置和 gold 版本。外部 golden_context 名称在导入边界统一为该配置，标注保留原始 gold_context 语义。
3. 两种输入适配器：历史 .messages.json + metadata + issues 映射；当前运行的完整工具结果证据。当前 toolCalls 不假设兼容旧 messages；实现前以真实 fixture 确认 output 结构及调用顺序，优先使用已有 EvidenceEvent 的关联 ID，不从日志摘要还原证据。
4. 统一输出 prediction：instance_id、repo_url、commit、model_patch、traj_data.pred_steps/pred_files/pred_spans、conversion。另存 conversion report，记录每种工具处理数量、跳过原因、原始证据引用和坐标语义。
5. 仅成功且实际返回的代码内容计入预测；prompt、编辑请求、压缩摘要不计入。合并同一步内重叠区间；保留跨步重复读取用于 redundancy。按事件身份去重日志重放，不把两次真实读取误去重。
6. 在执行证据持久化后、结果最终写入前运行上下文评测；CLI/Web 共用服务。支持对已有证据重算，不重新调用模型；按 run/item/attempt、输入 hash 与算法版本隔离产物。
7. EvalCaseResult 新增可选 contextEvaluation，含 status（completed/partial/error/unsupported）、reason、算法与输入版本、各粒度指标、轨迹指标、转换统计和产物引用。默认不改变现有 passed/failed；阈值判分另行设计。
8. JSON 导出完整结果，CSV 添加状态及 file/line/symbol coverage、precision、AUC、redundancy。汇总只统计有效样本并显示有效数、跳过数；沿用 latestAttempts 避免重试重复计数。

## 坐标、兼容性与异常处理

- gold 使用 base_commit 坐标；符号和字节指标使用独立只读 baseline，不能读取 agent 修改后的工作区计算。
- 改动后的读取需要逐步版本映射。首期不能可靠映射时标记 partial/unsupported，并禁用受影响的行/字节/符号结果，保留可确定的文件指标；不得使用最终 patch 假装恢复中间版本。
- 未配置功能的旧案例保持原行为；只新增可选字段，普通 MongoDB 集合无需 DDL 或回填。
- 缺少 gold 与已确认空 gold 分开处理；保留旧算法空集合约定并附有效性信息，避免将缺标注显示为满分。
- 无可提取证据、工具输出截断、不支持命令、仓库版本不一致、语言解析不支持分别报告；不得默默当作零分或满分。完整且确实未读代码的轨迹可作为空预测计算。
- Python 依赖/子进程失败、超时和取消保存诊断，不覆盖 agent 原执行结果；禁止执行历史日志中的 shell 命令。

## 验收标准

1. 固定历史 fixture 转换产物可被旧 ContextBench parser 直接读取；相同 baseline 和 gold 下各指标与旧实现一致。
2. 当前运行证据与等价历史日志得到同样预测区间；覆盖真实重复读取、重复导出、错误结果、截断、越界路径和不支持命令。
3. 覆盖空 gold、缺 gold、空预测、重叠区间、部分行读取、修改后读取和缺 baseline；未知值不伪装为有效分数。
4. CLI/Web 后处理一致，重算不调用模型；重试产物互不覆盖；JSON/CSV 可追溯算法和输入。
5. 在独立环境安装依赖后运行，不依赖 /Users/taozhu/dev_tz/ContextBench/contextbench。

## 实施步骤

1. 确认本方案范围，锁定真实日志 fixture、gold 样本与旧算法对照结果。
2. 迁入最小 Python 包和依赖，完成两类输入适配及离线命令。
3. 实现版本校验、坐标有效性、进程超时/取消与结果协议。
4. 接入案例校验、快照、执行后处理、重算和导出。
5. 执行对照测试、集成测试和回归检查，更新验证记录。

## 验证记录

本轮仅调查与设计，未修改实现代码、未执行功能测试。具体工具 output 变体与生产 Python 依赖打包方式在实施第一步验证。

## 2026-12-14 验证进展

SDK 构建、前后端类型检查、前端生产构建通过。Python 基准回归 5 项、服务桥接 2 项、schema 相关 5 项、重复运行及导出回归 11 项通过。

真实 Chrome 页面测试通过：空状态、无效输入后重试、历史轨迹上传、原始提交计算、刷新后结果保存。修改工作区后仍取得原始提交的行覆盖率 0.5。修复了测试详情页 URL，以及标签页初始状态不一致导致的空白。

已人工查看桌面截图 apps/agent-eval/test-results/browser/browser.ts-Golden-context--77eb9-l-commit-and-supports-retry/golden-context-desktop.png，表单、长路径、说明及指标表无明显溢出。

当前环境缺少 tree-sitter，符号指标明确显示不可用；完整符号计算及真实生产轨迹对照仍未验收，方案暂不标记为全部 Implemented。
