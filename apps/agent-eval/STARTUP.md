# Agent Eval 启动与配置说明

本文适用于当前仓库源码版本，命令以 Bun 1.3.13 为准。除了安装依赖和构建 SDK，其余命令均在 `apps/agent-eval` 目录执行。

已使用 MongoDB 的部署继续设置 `EVAL_CASE_STORAGE=mongodb`。首次启动本地评测器可选择 SQLite；两种模式是服务端配置，前端没有切换按钮。

## 1. 环境与首次准备

需要 Bun **1.3.13**、Node.js **22 或以上**。MongoDB 模式还需要可访问的副本集或分片集群；本地测试可使用 MongoDB 8.0。项目使用 MongoDB 驱动 **6.21.0**，不要未经 Bun 兼容性验证升级到 7.x。

在仓库根目录执行一次：

```sh
bun --version
node --version
bun install --filter '@cline/agent-eval' --ignore-scripts
bun run build:sdk
cd apps/agent-eval
```

SDK 包通过编译后的 `dist/` 解析。首次运行必须构建 SDK；以后更新 SDK 源码或依赖时，也要重新构建并重启评测服务。只修改本项目时，无需每次重建 SDK。

## 2. 选择存储模式

| 数据 | `EVAL_CASE_STORAGE=sqlite`（默认） | `EVAL_CASE_STORAGE=mongodb` |
| --- | --- | --- |
| 案例、模块 | 本地 `eval.sqlite` | MongoDB 案例、模块集合 |
| 用户上传的验证脚本库 | 本地 `eval.sqlite` | MongoDB 验证脚本集合 |
| 全局模型设置 | 本地 `eval.sqlite` | 本地 `eval.sqlite` |
| 评测批次、运行快照、结果和历史 | 本地 `eval.sqlite` | 本地 `eval.sqlite` |
| 工作区、证据、验证日志、SDK 会话文件 | 本地运行目录 | 本地运行目录 |

MongoDB 模式仍需配置并保留 `EVAL_DATA_DIR`。改变这个目录会让服务读取另一份本地设置和历史。MongoDB 断连不会自动回退到 SQLite；改变模式也不会自动复制数据。不要用切换模式处理数据库故障。

### 2.1 SQLite：直接启动

Windows PowerShell：

```powershell
$env:EVAL_CASE_STORAGE = 'sqlite'
$env:EVAL_DATA_DIR = 'D:\agent-eval-data'
$env:EVAL_PORT = '3130'
# 如果使用默认 cline Provider，设置其凭据；其他 Provider 见第 5 节。
$env:CLINE_API_KEY = '替换为实际密钥'
bun run web
```

Linux / macOS：

```sh
export EVAL_CASE_STORAGE=sqlite
export EVAL_DATA_DIR="$PWD/.eval-data"
export EVAL_PORT=3130
export CLINE_API_KEY='替换为实际密钥'
bun run web
```

数据目录由程序自动创建，运行账号必须有读写权限。新目录会初始化默认模型设置及四个模块。没有模型凭据也可以打开页面、整理案例；执行真实模型请求前必须配置有效凭据。

### 2.2 MongoDB：配置、准备，再启动

没有本地 DDL 权限时，将 [MongoDB 原生命令](docs/mongodb-admin/README.md) 提交管理员执行。三个集合存在后，本地跳过 `mongo:prepare`，直接配置运行账号并启动服务。新版建集合、修改集合及清空重建命令均不含自定义索引操作。

下面假设已有本机副本集 `rs0`。若已有内网 MongoDB，替换 URI、数据库名及集合名，并确保副本集公布的节点地址也能从评测机器访问。

Windows PowerShell：

```powershell
$env:EVAL_CASE_STORAGE = 'mongodb'
$env:EVAL_MONGODB_URI = 'mongodb://127.0.0.1:27017/?replicaSet=rs0'
$env:EVAL_MONGODB_DATABASE = 'agent_eval'
$env:EVAL_MONGODB_CASE_COLLECTION = 'agent_eval_cases'
$env:EVAL_MONGODB_MODULE_COLLECTION = 'agent_eval_modules'
$env:EVAL_MONGODB_VERIFIER_COLLECTION = 'agent_eval_verifiers'
$env:EVAL_DATA_DIR = 'D:\agent-eval-data'
$env:EVAL_PORT = '3130'

# 首次部署或集合合同升级时执行；已有数据不要添加 --seed-modules。
bun run mongo:prepare
bun run web
```

Linux / macOS：

```sh
export EVAL_CASE_STORAGE=mongodb
export EVAL_MONGODB_URI='mongodb://127.0.0.1:27017/?replicaSet=rs0'
export EVAL_MONGODB_DATABASE=agent_eval
export EVAL_MONGODB_CASE_COLLECTION=agent_eval_cases
export EVAL_MONGODB_MODULE_COLLECTION=agent_eval_modules
export EVAL_MONGODB_VERIFIER_COLLECTION=agent_eval_verifiers
export EVAL_DATA_DIR="$PWD/.eval-data"
export EVAL_PORT=3130

bun run mongo:prepare
bun run web
```

`mongo:prepare` 创建或更新三个集合及字段校验器，不创建自定义索引，不迁移案例、不改写已有文档。首次部署全新的空案例库，想初始化四个默认模块时，使用 `bun run mongo:prepare --seed-modules`；如果准备从 SQLite 迁移，**不要先初始化模块**，以免名称和 UUID 冲突。

准备账号需要建集合和修改校验器权限，不需要建索引权限；日常应用账号只需三个集合的业务读写与数据库 listCollections 权限，不需要 listIndexes 或 DDL 权限。启动只检查集合存在，不比较索引、校验器或显式检查拓扑；事务操作仍需副本集或支持事务的分片集群。可以在准备完成后换成应用账号的 URI 再启动。凭据只在服务端配置，不写入案例或提交到仓库。

以后正常启动只需加载同样的环境配置并执行 `bun run web`。上传验证脚本不需要再次准备数据库、管理员注册或重启服务。

### 2.3 没有 MongoDB 时的本地测试副本集

以下 Docker 命令仅用于本机开发测试；没有启用数据库认证，端口只映射到本机。已有 MongoDB 的部署跳过本节。Docker 数据卷保留数据库内容。

```sh
docker volume create agent-eval-mongo-data
docker run -d --name agent-eval-mongo -p 127.0.0.1:27017:27017 --mount type=volume,src=agent-eval-mongo-data,dst=/data/db mongo:8.0 --replSet rs0 --bind_ip_all
docker exec agent-eval-mongo mongosh --quiet --eval 'rs.initiate({_id:"rs0",members:[{_id:0,host:"127.0.0.1:27017"}]})'
docker exec agent-eval-mongo mongosh --quiet --eval 'db.hello().isWritablePrimary'
```

最后一条命令应返回 `true`；若仍在选举，稍后重试检查。之后按第 2.2 节准备集合并启动。已有容器再次启动使用 `docker start agent-eval-mongo`，不要重复创建或重新初始化副本集。

## 3. 访问、停止与再次启动

默认浏览器地址：**http://127.0.0.1:3130**。修改 `EVAL_PORT` 后使用相应端口。

当前服务固定监听 `127.0.0.1`，只接受本机访问，并检查同源请求。没有 `EVAL_HOST` 配置；把端口改为其他值不会开放内网访问。本文不提供尚未实现的远程托管配置。

在启动终端按 `Ctrl+C` 停止。正常停止会取消排队/运行中的批次并关闭数据库连接。异常退出后，再次启动会把遗留运行标记为中断；不会自动续跑，可从历史快照创建重跑批次。

新终端需要重新设置环境变量，或通过自己的启动脚本、服务配置加载。更改端口、存储模式、MongoDB 连接、本地数据目录或服务进程中的模型凭据后，需要重启服务才能应用新的进程配置。页面中的模型设置保存后用于后续操作；已保存案例和已提交的运行快照不会被追溯修改。

## 4. 服务端环境变量速查

| 变量 | 默认值 / 必需条件 | 用途 |
| --- | --- | --- |
| `EVAL_CASE_STORAGE` | `sqlite` | `sqlite` 或 `mongodb`；控制案例、模块及上传脚本库后端 |
| `EVAL_DATA_DIR` | 源码 Web 默认是仓库的 `apps/examples/.eval-data` | 本地 SQLite 与运行文件目录；建议显式设置绝对路径 |
| `EVAL_PORT` | `3130` | Web 本机监听端口 |
| `EVAL_MONGODB_URI` | MongoDB 模式必填 | MongoDB 连接字符串，含认证、副本集等连接选项 |
| `EVAL_MONGODB_DATABASE` | `agent_eval` | MongoDB 数据库名 |
| `EVAL_MONGODB_CASE_COLLECTION` | `agent_eval_cases` | 案例集合 |
| `EVAL_MONGODB_MODULE_COLLECTION` | `agent_eval_modules` | 模块集合 |
| `EVAL_MONGODB_VERIFIER_COLLECTION` | `agent_eval_verifiers` | 上传脚本集合；三个集合名称必须不同 |
| `EVAL_VERIFIERS_FILE` | 未设置时无配置注册的验证器 | 可选验证器 JSON 注册文件；与用户上传的脚本合并使用 |
| `CLINE_API_KEY` 或自定义密钥变量 | 使用相关模型时需要 | 实际模型凭据；自定义名称需在 `apiKeyEnv` 中引用 |
| `EVAL_AUTHORIZATION` 等自定义变量 | 被 `headersEnv` 引用时需要 | 网关请求头完整值，例如 `Bearer ...`；名称可自行选择 |

仓库源码 Web 保留实际旧默认数据目录 `apps/examples/.eval-data`，由 `src/infrastructure/filesystem/paths.ts` 解析，并不是当前终端目录。单独发布包默认使用包内 `.eval-data`。CLI 启用任务判分时默认使用案例集 JSON 所在目录下的 `.eval-data`；显式设置 `EVAL_DATA_DIR` 可以让 CLI 与 Web 使用同一目录。

以下是测试配置，不是日常启动必填项：`EVAL_TEST_MONGODB_URI` 用于独立测试副本集；`EVAL_PROCESS_TREE_TEST=1` 用于 Windows 进程树专项测试。`EVAL_CONTEXT` 由评测器生成并传给验证脚本，用户无需配置。

## 5. 模型、网关与凭据

模型配置在 Web 全局配置、案例配置或 CLI 案例集 `defaults` 中填写；数据库连接环境变量不会替你选择模型。

| 字段 | 含义 | 默认值 / 示例 |
| --- | --- | --- |
| `providerId` | 模型供应商 | 默认 `cline`；兼容网关用 `openai-compatible` |
| `modelId` | 供应商支持的模型 ID | 默认 `anthropic/claude-sonnet-4.6`；网关填写其真实模型 ID |
| `apiKeyEnv` | 凭据环境变量名称，不是密钥本身 | 例如 `MODEL_API_KEY` |
| `baseUrl` | 兼容网关地址 | 例如 `https://gateway.example.com/v1`，替换为实际地址 |
| `headers` | 非敏感固定请求头 | 例如 `x-session-id: {{sessionId}}` |
| `headersEnv` | 请求头值的环境变量引用 | 例如 `Authorization: EVAL_AUTHORIZATION` |
| `tools` | 工具范围 | 默认 `read-only`；可选 `none` / `read-only` / `full` |
| `maxIterations` | 迭代上限 | 默认 `10` |
| `timeoutMs` | 单次任务超时，毫秒 | 默认 `300000`（5 分钟） |
| `cwd` | 完整任务的初始 fixture 路径 | Web 填服务端绝对路径；不填时使用空工作区 |

以 OpenAI 兼容网关为例，启动服务前设置：

```powershell
$env:MODEL_API_KEY = '替换为实际密钥'
# 如果网关另需自定义 Authorization，请设置完整头值。
$env:EVAL_AUTHORIZATION = 'Bearer 替换为实际令牌'
bun run web
```

Linux / macOS 对应使用 `export MODEL_API_KEY='...'`、`export EVAL_AUTHORIZATION='Bearer ...'`。随后在全局配置中填写 `providerId=openai-compatible`、实际 `modelId`、实际 `baseUrl`、`apiKeyEnv=MODEL_API_KEY`；如果需要显式覆盖认证头，再设置 `headersEnv.Authorization=EVAL_AUTHORIZATION`。

不要把实际密钥填到 `apiKeyEnv` 或 `headersEnv` 字段，这些字段只存变量名称。`headers.Authorization` 等凭据固定值会被拒绝，必须使用 `headersEnv`。OpenAI 兼容网关支持自定义 `Authorization` 覆盖 API Key 认证头，其他 Provider 遵循各自 SDK 的认证行为。

全局设置不会自动覆盖旧案例。需要在案例配置中更新，或在新建评测的运行配置中覆盖，并检查运行确认页的最终生效配置。单轮回放固定禁用工具、最多一次响应；文件产物验收和验证脚本使用完整任务模式。

## 6. 验证脚本配置

日常用户入口：**案例详情 → 判定规则 → Python 脚本 → 上传 .py**。

支持 UTF-8 `.js`、`.mjs`、`.ts` 单文件，最大 1 MiB。上传后自动选中，保存案例即可运行；不需要填写服务端执行命令、不需要管理员修改注册表。上传只保存代码，在任务结束后的验证阶段才执行。运行提交时固定源码及摘要；同名再次上传创建新 ID，不替换旧案例引用。

前端提供结果字段指南及两份模板下载。详细说明见 [docs/uploaded-verifiers.md](docs/uploaded-verifiers.md)。脚本默认超时 60 秒，案例验证总超时 180 秒。脚本会在评测器所在机器执行，独立工作区副本不是 OS 沙箱。

需要保留原有管理员预置命令/脚本时，可选设置：

```powershell
$env:EVAL_VERIFIERS_FILE = (Resolve-Path examples/grading/verifiers.json).Path
bun run web
```

Linux / macOS：`export EVAL_VERIFIERS_FILE="$PWD/examples/grading/verifiers.json"`。后续更新注册文件时，Web 列表和新执行会重新读取，无需重启。保持注册文件及其依赖位于 Agent fixture 之外。

## 7. CLI 执行

CLI 读取 JSON 案例集，不会因为设置 MongoDB 模式就自动运行库中所有案例。源码入口：

```sh
bun run eval --help
bun run eval examples/basic.json --output results/basic.json
bun run eval examples/custom-headers.json --output results/gateway.json
```

先根据实际服务填写案例集的 Provider、模型和网关配置，并设置所需凭据。`--provider`、`--model`、`--api-key-env`、`--cwd`、`--tools` 可覆盖配置；`--stream` 将实时文字写入 stderr。JSON 报告写到 stdout，指定 `--output` 时另外保存一份文件。

案例 JSON 的相对 `cwd` 从案例文件目录解析；CLI `--cwd` 从终端当前目录解析。完整任务初始目录和运行数据目录不能互相包含，建议使用独立 fixture。Web 同样要求这两个目录分开。

CLI 引用 Web 上传的 `uploaded-...` 验证器 ID 时，需要使用同样的存储模式、MongoDB 配置，或 SQLite 的同一 `EVAL_DATA_DIR`。普通 JSON 案例或配置注册的验证器无需 MongoDB。`tools=full` 可自动执行命令及修改文件，应使用可信的测试工作区。

## 8. 从已有 SQLite 案例迁到 MongoDB

这是显式迁移操作，不属于普通启动。先停止评测服务和其他案例写入者，备份一致的 SQLite 数据库及运行目录；准备空 MongoDB 案例库，勿使用 `--seed-modules`。

在第 2.2 节的 MongoDB 环境配置下：

```sh
bun run mongo:prepare
bun run mongo:migrate --sqlite /absolute/path/eval.sqlite
# 检查预览无冲突后才执行下面的应用步骤。
bun run mongo:migrate --sqlite /absolute/path/eval.sqlite --apply
bun run web
```

替换 SQLite 文件路径；Windows 可用 `D:\agent-eval-data\eval.sqlite`。迁移保留案例/模块 UUID 和版本，不覆盖冲突记录；**仅迁移案例与模块**，不迁移设置、批次、运行结果或用户上传的验证脚本库。已有上传脚本的案例还需单独处理脚本和引用，不能假定迁移完成后原 `uploaded-...` ID 在新库中可用。

启动时保留原来的 `EVAL_DATA_DIR`，才能继续访问旧设置和历史。详细文档见 [docs/mongodb.md](docs/mongodb.md)。

## 9. 检查与故障排查

| 现象 | 检查方式 |
| --- | --- |
| 找不到 `@cline/*` 或 SDK `dist` | 回仓库根目录安装依赖并执行 `bun run build:sdk` |
| `EVAL_CASE_STORAGE` 无效 | 只能设置为 `sqlite` 或 `mongodb` |
| MongoDB 模式缺少 URI | 给启动服务的进程设置 `EVAL_MONGODB_URI` |
| 独立 `mongod` 的事务操作失败 | 启动只检查集合存在；实际事务操作仍需副本集或分片集群 |
| 集合尚未创建 | 由管理员创建案例、模块、验证脚本三个集合；无需自定义索引 |
| MongoDB 不可用 / 503 | 检查连接、节点公布的地址和权限；不切换到旧 SQLite 数据规避错误 |
| 页面无原有案例 | 核对模式、数据库及集合名；模式变化不会迁移数据 |
| 设置、历史突然变空 | 核对 `EVAL_DATA_DIR` 是否指向原目录 |
| 模型文本预览长时间不变 | 查看执行阶段、最近活动和页面同步状态；没有新文本不代表执行停止 |
| 页面提示同步失败 | 检查服务是否可达；页面会保留已有内容并自动重试 |
| 会话记录缺失或正在写入 | 在详情“会话记录”中重试；记录位于本次运行目录 `session/sessions/<sessionId>/<sessionId>.messages.json`，SDK 保存上下文后才可见 |
| 缺少密钥变量 / 认证失败 | 核对 `apiKeyEnv`、`headersEnv` 和服务进程环境，而不是浏览器本机环境 |
| 端口占用 | 停止占用进程，或设置其他 `EVAL_PORT` 后重启 |
| 其他机器打不开页面 | 当前版本仅监听本机，改变端口不会开放远程访问 |
| 产物验收提示模式不符 | 切换案例为完整任务模式，填写正确的 fixture 和验收规则 |
| 验证脚本错误 | Python 检查 verify(ctx) 返回值、验证日志和超时；JS/TS 检查 stdout JSON 协议 |

开发验证：

```sh
bun run typecheck
bun test
bun run smoke:web
```

MongoDB 集成测试需单独设置 `EVAL_TEST_MONGODB_URI` 并执行 `bun run test:mongo`。测试会创建和删除随机数据库，并使用测试 failpoint；仅指向专用测试副本集，不用生产库。未配置时相关测试跳过。Web smoke 使用本机模拟模型，无需真实模型凭据。

## 10. 源码启动与发布包的区别

本说明的 Web/MongoDB 准备流程针对仓库源码。`bun run package` 生成的现有发布包主要提供 CLI，**不是完整 Web 服务或 Windows 单文件 EXE**；不能把源码中的 `bun run web`、`mongo:prepare` 命令直接套到该包。发布包安装和运行见 [README.release.md](README.release.md)。

更多案例与配置示例见 [examples/README.md](examples/README.md)；上传脚本协议见 [docs/uploaded-verifiers.md](docs/uploaded-verifiers.md)；MongoDB 文档合同与迁移细节见 [docs/mongodb.md](docs/mongodb.md)。

## 11. Python 验证环境

Python 上传验证需要 **Python 3.10+**，运行在评测服务所在机器。默认尝试 `python3` / `python`，也可明确指定虚拟环境：

```sh
export EVAL_PYTHON_EXECUTABLE=/absolute/path/venv/bin/python
bun run web
```

Windows PowerShell 可设置 `$env:EVAL_PYTHON_EXECUTABLE = 'D:\venv\Scripts\python.exe'`。所需第三方包事先安装到该环境，服务不会自动运行 pip。`GET /api/verifiers/runtime-status` 和规则卡片可查看运行环境状态；缺少 Python 时可上传，但执行会在调用模型前被拦截。

MongoDB 已有部署需要使用准备账号再次执行 `bun run mongo:prepare`，更新验证脚本集合校验器以接受 `.py`；旧 JS/TS 脚本继续有效。运行账号仍无需管理集合权限。存储模式无需变化，Python 支持两种模式。

案例规则上传 `.py`，入口 `verify(ctx)`，返回 verdict/message/可选 checks；print 输出进入日志。详情见 [Python 验证脚本说明](docs/python-verifiers.md)。规则卡片通过“上传 .py”弹窗上传，通过“编写指南”选择回复、产物或会话模板；“高级设置”保存参数和输入要求，“试验证”打开结果/输入/日志面板。关闭试验证面板不会停止后台任务，同一页面可重新打开查看。新执行固定保存验证输入；历史试验证不会重新调用模型或修改原结论。

判定规则页面的操作路径、模式限制与结果说明见 [如何配置判定规则](docs/grading-ui.md)。

## 单轮函数调用格式评测

新增“单轮函数调用”，一次请求模型并固定保存原始响应，不执行工具。首期配置 providerId 为 `openai-compatible`，填写模型 ID、兼容服务 `baseUrl` 和密钥环境变量。六个验证器、上传绑定与可导入案例见 [function-calls/README.md](examples/function-calls/README.md)。

已有 MongoDB 部署升级时运行 `bun run mongo:prepare` 更新案例集合校验器，允许 `function-call` 回放方式及工具配置；SQLite 无需结构迁移。旧文字单轮和完整任务方式保持原语义。

## 完整任务工作区选项

案例“配置”及全局“运行配置”中可选择复制后执行（默认）或直接在指定目录执行。复制方式可指定副本保存根目录；直接方式修改保留在原目录，重复运行不恢复初始状态。同一进程内相同/重叠目录任务串行。新历史产物使用固定归档。详见 [工作区执行说明](docs/workspace-execution.md)。已有 MongoDB 部署升级需运行 `bun run mongo:prepare` 更新 workspace 配置合同，SQLite 无需迁移。

## 每次模型请求携带独立 ID

在“请求头”中添加固定值，例如头名 `request_id`、值 `{{requestId}}`。每次发送模型 HTTP 请求（含重试）都会生成新的 UUID；同一请求内所有引用使用相同值。适用于 Web 和 CLI 的三个评测模式。`{{sessionId}}` 关联会话，`{{evaluationId}}` 标识案例执行，两者在同次执行中保持不变。请求 ID 与 SDK 消息 ID 不同。环境变量值不做模板展开。

```json
{
  "headers": {
    "session_id": "{{sessionId}}",
    "request_id": "{{requestId}}"
  }
}
```

运行快照保留模板，最终请求 ID 在发送时填入，不额外写入结果日志。无需修改数据库配置或运行 `mongo:prepare`。

## 单轮函数调用：粘贴历史对话

在案例“输入 → 历史对话 → 粘贴 JSON 导入”粘贴 Cline 原生 `.messages.json`、标准 `messages` 或 `type/data` 包装，先解析预览，再导入到草稿并保存。示例见 [examples/history-import](examples/history-import/README.md)。

默认仅替换历史、保留本轮输入；可以选择最后一条或指定的纯文本用户消息作为本轮输入。选择中间消息时，此前作为历史、此后的助手答案等内容不导入。原生 user/tool_result 不算用户问题，不能作为本轮输入。

Cline 的 `tool_use`/`tool_result` 会转换为兼容服务的标准工具消息，调用 ID 和结果一一关联；结构化工具返回编码为 JSON 文本。使用导入的系统指令时，不重复叠加配置中的系统提示词。历史工具不会执行，原 sessionId 不覆盖本次执行 ID。转换提示和来源索引随案例/快照保存，完整粘贴文件及排除的后续内容不额外持久化。

首期仅支持文本和工具轨迹；思考块需明确选择不发送，图片/媒体会阻止导入。压缩导致调用缺失、未闭合工具链等会给出具体路径错误，不补造结果。上限 1 MiB、500 条消息；取消或失败不改变草稿。切换其他评测模式保留配置，但不使用这份原生历史。

Python 验证器的 `ctx["case"]["history"]` 是固定的有效历史，`ctx["case"]["function_call"]` 包含原生历史及来源信息；`ctx["diagnostics"]["tool_calls"]` 仍只包含本轮响应，不混入历史调用。历史试验证继续读取本次执行冻结的输入。

SQLite 无需表迁移；已有 MongoDB 部署升级后运行 `bun run mongo:prepare`，更新 functionCall.history/historySource 集合校验合同。旧案例继续使用原来的纯文本历史。

历史导入也接受助手消息的 `reasoning_content` 字符串或 null：空白值直接省略，非空思考需明确选择“不发送思考块”。其内容不拼入助手正文，也不随请求发送或持久化；不影响原工具调用和结果。示例见 `examples/history-import/openai-reasoning-messages.json`。

Windows 上 Python 上传/测试出现 GBK 解码错误：更新后测试文件显式使用 UTF-8，服务端语法检查按 UTF-8 解码 stdin 字节；更新后需重启 Web 服务。旧测试可临时用 `python -X utf8 examples/function-calls/test_verifiers.py`。客户端 UTF-8 开关不能代替服务端修复，服务端 Python -I 也不会读取 PYTHONUTF8。prepare.py 现在显示 HTTP 错误正文，排查步骤见 [六工具验证器说明](examples/function-calls/README.md#windowsgbk-解码错误或上传返回-http-400)。


## 单轮函数调用：批量导入历史对话文件

进入 **案例集 → 导入案例 → 历史对话 JSON（批量生成案例）**，选择目标模块并多选独立 JSON 文件，校验预览后确认导入。每份文件生成一个单轮函数调用案例，可统一选择本轮工具、绑定已上传的 Python 验证器，逐文件修改案例 ID 和续接文案。同名案例可跳过或创建新版本。

以文件实际末尾为准：普通文本用户消息直接作为本轮输入；助手回复或已闭合工具结果结尾则保留完整历史，追加用户“继续”（可修改）。不会向前搜索用户问题并截断其后的原始历史；未闭合工具链须先补齐结果。非空思考内容须明确选择不发送。

有错误文件时整批不写入，须修复或明确移除后重新预览。单批最多 100 文件，单文件 1 MiB/500 条消息，内容合计和请求各限 20 MiB，仅支持 UTF-8 JSON。预览和导入不请求模型或执行工具；运行配置在打开导入页时固定，更新配置后需重新打开页面。MongoDB/SQLite 复用现有事务，无新增数据库迁移。

示例及说明见 [examples/batch-conversations](examples/batch-conversations/README.md)。原“案例集 JSON / JSONL”导入方式保持可用。


## 指定工具与多次函数调用

单轮函数调用只请求模型一次，响应可以返回多条调用。要指定 editor，在输入配置只勾选 editor，调用选择方式设为“必须调用任意所选工具”；也可选择“强制调用 editor”（取决于网关支持）。提示词描述实际任务并说明允许多次调用。

上传新版 `examples/function-calls/verify_editor.py`，判定规则参数填 `{"min_count":1,"allowed_tools":["editor"]}` 即接受一次或多次；可以加 `max_count` 限制范围。不要同时填写 `expected_count`；未填写新范围参数仍默认准确一次。每条调用都检查，最多处理 15 项，超过报告证据不足。旧上传脚本须重新上传并选择新 ID，历史运行快照不变。

可导入示例：`examples/importable/function-call-editor-flexible.json`，准备及绑定命令见 [六工具验证器说明](examples/function-calls/README.md#指定一个工具允许调用多次)。


## 模块、案例与 Python 验证脚本管理

- **删除模块及全部案例**：案例集侧栏的模块操作区点击“删除”。确认框展示该模块全部案例数量（含归档），输入完整模块名后确认永久删除。确认期间新增、修改或移动案例会使清单失效，须刷新清单重新确认。已归档模块从侧栏“已归档模块”入口删除。
- **批量删除案例**：在案例列表勾选案例，点击“删除所选”。确认框展示名称、模块及总数；筛选后隐藏的已选案例仍算在内，会显式提示。可取消选择再重新勾选。单批 1–1000 个，错误或数据库失败整批回滚。
- **管理 Python 验证脚本**：顶部“验证脚本”进入管理页，可搜索、上传、查看/编辑、下载和删除用户上传的 .py 文件。案例判定规则与批量历史导入页也有管理入口，在新标签打开以保留草稿；返回时刷新脚本列表。
- **编辑与版本**：支持直接编辑源码、名称和文件名，或选择 UTF-8 .py 替换源码（最多 1 MiB）。保存前检查 Python 语法和 def verify(ctx) 入口，不执行脚本、不安装依赖；服务端 Python 不可用时无法保存修改。保留脚本 ID，因此引用它的案例新提交的运行会使用新源码；旧运行继续使用已固定快照。其他页面已修改时保存会被拒绝，关闭后重新打开核对，避免覆盖。
- **删除引用保护**：脚本仍被任意案例引用（含归档）时禁止删除。确认框列出引用并提供“编辑案例”或“恢复并编辑案例”；先替换脚本或移除对应规则，再回管理页刷新引用、确认删除。配置注册程序只读，需在原配置文件维护；JS/TS 保留原兼容使用方式，不提供此次 Python 编辑/删除入口。

永久删除模块/案例不删除历史评测、已提交任务、验证器源码快照或归档产物，也不删除用户指定工作区。删除当前脚本同样不清理历史快照。未保存草稿可能仍引用已删除脚本，保存/运行时会明确提示缺失，不会自动省略验证。网络中断时先刷新核对操作结果，再决定是否重试。

MongoDB 与 SQLite 均支持这些操作，沿用现有集合/数据格式，无需为本功能运行数据库迁移。脚本引用检查与案例写入不提供跨仓库全局锁；并发写入产生的失效引用会在保存/运行前阻止执行，需重新选择有效脚本。


## 当前批次重试与配置副本

更新后重启 Web 服务以加载界面代码，无需迁移 SQLite 或 MongoDB 案例库。已结束评测可按“断言失败、执行错误、无法判定、已取消”选择原因，在原批次中重试对应的最新执行；数量、轮次和历史记录不会合并或覆盖。多轮案例按各失败轮次分别重试，界面同时显示案例数和执行次数。

副本配置可在复制预览前编辑，批量覆盖仅作用于勾选字段；原案例不会改变。新建副本仍需通过与普通案例相同的模型、请求头、路径及判定规则校验。已有数据无需重建或导入。


## LLM Judge 模型配置

Web 的 **运行配置 → 全局 Judge 默认模型** 独立于被测模型设置。填写实际 Judge Provider、模型、网关及密钥环境变量名称，在案例判定规则中主动选择该配置并保存。例：服务启动前设置 `JUDGE_API_KEY`，Judge 密钥字段填写变量名而非实际值；也可使用自定义请求头的环境变量引用。

默认只评分；勾选“影响通过结果”才按及格线影响最终结论。无有效凭据时，启动评测前给出配置错误；模型请求失败或所选材料不足时有独立评分状态。历史试评分只调用 Judge，并不覆盖原执行结果。详见 [LLM Judge 使用指南](docs/llm-judge.md)。

SQLite 无需重建数据。已有 MongoDB 在新版本启动前执行 `bun run mongo:prepare` 更新可选 llmJudge 字段校验，再使用同一数据目录正常启动。

## 大案例集版本升级

更新后首次启动会为本地 SQLite 运行库自动备份并构建性能摘要/索引（MongoDB 案例模式也使用本地运行库）。先停止旧实例，预留备份空间，等待迁移完成；不要用旧版本继续写迁移后的目录。MongoDB 本次无需新增 prepare 合同。迁移失败、重建和回退步骤见 [性能说明](docs/performance.md)。

## 用终端日志定位一次评测

Web 模式从启动服务的终端收集日志。独立 CLI 使用同样的 `[agent-eval]` 前缀写入 stderr，stdout 仍可用于保存 JSON 报告。在 PowerShell 的仓库根目录运行：

```powershell
bun run agent-eval:web 2>&1 | ForEach-Object { "$_" } | Tee-Object -FilePath .\agent-eval.log
```

复现后，从另一个 PowerShell 窗口筛选需要分享的用例。把示例值替换成此次运行目录末级的 itemId：

```powershell
$itemId = '本次用例的 itemId'
Get-Content -LiteralPath .\agent-eval.log |
    Select-String -SimpleMatch '[agent-eval]' |
    Select-String -SimpleMatch $itemId |
    ForEach-Object { $_.Line }
```

要查看同批次的排队、取消和保存状态，把筛选值换成 runId。默认记录 UTC 时间、当前阶段和上阶段耗时。某阶段持续等待时，每 30 秒输出一次 waiting；elapsedMs 是在该阶段已等待的毫秒数。出现 agent.done 后，依次检查 sdk_returned、sdk_disposed、worker.result_received、worker.exit 和 worker.closed，再看证据归档、评分和 queue.saved。比较同一个 itemId 的记录，可以把问题定位到最后进入的阶段。仅分享带前缀的诊断行即可；这些行不包含模型正文或工具参数。
