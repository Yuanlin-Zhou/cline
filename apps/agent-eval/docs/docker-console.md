# Docker 评测运行台

首次使用可以运行[整数最大值示例](../examples/docker-quickstart/README.md)，在页面查看一次真实的容器评测、脚本退出码变化和修复补丁。

在 apps/agent-eval 运行 `bun run web`，通过主网页左侧的 Docker 案例、Agent 配置、Docker 评测运行和 Docker 结果对比进入功能。运行 `bun run package` 生成完整评测系统发布包，解压后执行 `bun install --production --ignore-scripts` 和 `bun run web`。服务默认监听 http://127.0.0.1:3130 。EVAL_PORT 可更改端口，EVAL_DATA_DIR 指向原数据目录时沿用其 docker 子目录的案例与运行历史。

MongoDB 模式使用主服务的 EVAL_CASE_STORAGE、EVAL_MONGODB_URI 和 EVAL_MONGODB_DATABASE 配置。先按主服务部署说明准备案例库；Docker 案例和 Agent 存在普通集合 agent_eval_docker_catalog（EVAL_DOCKER_COLLECTION 可覆盖），快照、队列和证据存于本地。

先在「案例」保存本地镜像、源码路径、执行目录和四份材料。只包含子路径时可列出逐行的源码相对路径，排除目录同样逐行填写。执行镜像需要 sh、git、sleep，源码或其选定范围须可读写。镜像由运行 Docker CLI 的执行器预置。

在「Agent 配置」注册 OpenCode 或自定义 CLI。每个配置有独立安装脚本、模型和凭据环境变量名。OpenCode 使用 opencode run --format json。自定义适配器的执行脚本以 stdin 接收任务，模型名为位置参数 $1；stdout 输出一个 JSON 对象，例如 {"reply":"完成","steps":2,"usage":{"input":34,"output":20,"total":54}}。可用性检查使用独立进程与同一协议。未提供的指标展示为缺失。安装脚本在每次独立解题容器执行。CLI 应等待自己的任务进程退出后再返回。

在「评测运行」选择案例、Agent 与最终策略。运行按提交顺序执行，页面可查看阶段时间、错误、两类评分、测试输出、指标及 patch；重试沿用首次运行的配置快照。运行中的任务可取消，重启后活动任务标记中断，排队项继续执行。四种策略为脚本、LLM、两者或任一；裁判使用 OpenAI 兼容 chat/completions API。密钥通过执行器环境变量注入。

独立包也可以无界面执行一次评测。在包目录运行 `bun run docker:task task.json 新输出目录`。配置格式见仓库 SPEC-058。CLI 写出 stages.jsonl、solution.patch 和 report.json。Web 服务按运行 ID 在数据目录的 runs 子目录保存 events.jsonl、solution.patch 和 report.json。终端日志含运行 ID、阶段、发生时间与耗时，长阶段每 30 秒报告一次等待状态。排查时可按运行 ID 筛选服务 stderr，与该次运行的阶段日志对照。

评测开始后先在原始代码上执行两份脚本，预期退出码分别为 1 和 0。执行器仅将任务描述传给 Agent。修复后将 patch 重放到干净容器，再分别执行脚本。退出码 1 表示断言失败，大于 1 表示测试设施异常。LLM 裁判收到 reference.txt 与实际 patch。可在「结果对比」按案例查看各次运行的模型、轮次、用量、任务耗时及两轨评分。
