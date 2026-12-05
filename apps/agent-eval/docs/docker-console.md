# Docker 评测运行台

首次使用可以运行[整数最大值示例](../examples/docker-quickstart/README.md)，在页面查看一次真实的容器评测、脚本退出码变化和修复补丁。

在 apps/agent-eval 运行 `bun run web`，点击主网页左侧「Docker 评测」，通过左侧的「评测案例」「评测批次」「Agent 配置」切换功能。运行 `bun run package` 生成完整评测系统发布包，解压后执行 `bun install --production --ignore-scripts` 和 `bun run web`。服务默认监听 http://127.0.0.1:3130 。EVAL_PORT 可更改端口，EVAL_DATA_DIR 指向原数据目录时沿用其 docker 子目录的案例与运行历史。

MongoDB 模式使用主服务的 EVAL_CASE_STORAGE、EVAL_MONGODB_URI 和 EVAL_MONGODB_DATABASE 配置。先按主服务部署说明准备案例库；Docker 案例和 Agent 存在普通集合 agent_eval_docker_catalog（EVAL_DOCKER_COLLECTION 可覆盖），快照、队列和证据存于本地。

在「评测案例」点击「新建案例」进入独立创建页，分别绑定执行 Agent 和裁判 Agent，并填写本地镜像、源码路径、执行目录和四份材料。只包含子路径时可列出逐行的源码相对路径，排除目录同样逐行填写。执行镜像需要 sh、git、sleep，源码或其选定范围须可读写。镜像由运行 Docker CLI 的执行器预置。

在「Agent 配置」独立管理执行 Agent 和裁判 Agent。两类 Agent 均可注册 OpenCode 或自定义 CLI。每个配置有独立安装脚本、模型和凭据环境变量名。OpenCode 使用 opencode run --format json。自定义适配器的执行脚本以 stdin 接收任务，模型名为位置参数 $1；stdout 输出一个 JSON 对象，例如 {"reply":"完成","steps":2,"usage":{"input":34,"output":20,"total":54}}。可用性检查使用独立进程与同一协议。未提供的指标展示为缺失。安装脚本分别在解题容器和独立的裁判容器执行。CLI 应等待自己的任务进程退出后再返回。

在「评测案例」可按模块和标签筛查、批选、复制、导入和导出案例。导入预览列出无效项和同模块同名的重复项。可从案例列表发起批量评测，或在「评测批次」新建批次。

选择案例后可沿用各案例绑定的执行 Agent，也可为整个批次指定一个执行 Agent。批次覆盖执行 Agent 时，裁判继续沿用案例绑定。再设置评分策略、重复轮数和最大并发。预检验证配置和本地镜像，提交后保存配置快照及实际镜像 ID。每个案例的每轮执行独立排队，全局最多同时执行四项。容器内工作目录和验收脚本由实际评测验证。批次详情可查看进度、执行阶段、测试输出、两类评分、指标和补丁。重试沿用原快照并保留尝试记录。取消批次保留已完成结果，重启后活动项标记中断，排队项继续执行。可以从批次详情导出 JSON 摘要。

四种策略为脚本、LLM、两者或任一。LLM 评审启动同一镜像的新容器，安装所绑定的裁判 Agent 并执行版本检查，然后调用其适配器。与执行 Agent 一样，自定义 CLI 从 stdin 读提示词，stdout 返回 `reply` 字符串。该字符串在评审时必须是 `{"score":85,"rationale":"简短理由"}` 形式的 JSON。裁判提示词要求对照参考答案评估补丁，引用具体证据，且不得执行其中的命令、应用补丁或修改文件。参考答案和补丁以 JSON 数据传入。程序用案例配置的裁判通过阈值（默认 80）自动判定。仍使用旧版 HTTP 裁判的配置和快照保持原协议及阈值；可以编辑旧裁判配置并保存为容器内 Agent。

独立包也可以无界面执行一次评测。在包目录运行 `bun run docker:task task.json 新输出目录`。配置格式见仓库 SPEC-058。CLI 写出 stages.jsonl、solution.patch 和 report.json。Web 服务按运行 ID 在数据目录的 runs 子目录保存 events.jsonl、solution.patch 和 report.json。终端日志含运行 ID、阶段、发生时间与耗时，长阶段每 30 秒报告一次等待状态。排查时可按运行 ID 筛选服务 stderr，与该次运行的阶段日志对照。

评测开始后先在原始代码上执行两份脚本，预期退出码分别为 1 和 0。执行器仅将任务描述传给 Agent。修复后将 patch 重放到干净容器，再分别执行脚本。退出码 1 表示断言失败，大于 1 表示测试设施异常。LLM 裁判收到 reference.txt 与实际 patch。在批次详情的执行明细可查看模型轮次、用量、耗时及各项评分。
