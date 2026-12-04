# SPEC-056 隔离评测 worker 的终止协议

状态：Implemented，2026-12-04。用户确认“实施并验证”。

## 现象与范围

Windows 完整任务的诊断已收到 done，worker 仍存活。实际现场是否已交付 result 未知。Linux 对照使用同一个本地模拟模型与真实 SDK，空目录和 Cline 仓库均正常退出。在另一个 Git 工作区通过 Bun 的工作区 preload 启动长期文件监听，隔离 worker 写出完整 passed 结果后超过 12 秒仍未退出。监听器是可控的复现条件，用户仓库的具体句柄尚未验证。

worker 入口在 runEvalSuite（包含 SDK dispose）返回后写 result 并销毁 stdin。销毁 stdin 不能释放其他活动句柄。父进程等待 stdout、stderr 和 close，超时路径可以覆盖已收到的结果。完整任务的最终工作区扫描位于 session.ended 之后。

## 修复方案与兼容性

1. 修改 agent-eval 独立 worker 的终止协议。在 SDK 处理完成后，等最终 result 或 error 的 stdout 写入回调成功，再结束专用进程。处理输出通道失败，沿用已有错误结果和父进程取消、超时语义。
2. 父进程仍消费完整消息并确认执行进程结束，再评分和归档。SDK 的 done 只记录模型活动。分别记录 SDK 返回、SDK 清理结束、父进程接收结果及进程退出阶段，确保未到 result 的现场也能定位。诊断只含阶段和时间，不复制模型内容。
3. 检查子进程继承管道及清理失败的路径。不得在仍有任务子进程改写工作区时宣告完成。保留真实执行错误、取消和证据不完整状态。

公共 API、历史运行和数据库结构沿用现有合同。改动限于 agent-eval。

## 验收

通过真实 worker 和父进程验证普通仓库、持有监听句柄、长结果跨管道写入、执行错误、取消与真超时；覆盖父进程获得且只获得一个完整终态，成功时进入证据归档，失败不能变成成功。以 Linux 模拟模型运行，Windows 现场验证单独记录。

## 父进程对照记录

在相同监听 fixture 上通过正式 runIsolated 入口运行（用例超时 5 秒，加外层 30 秒）。session.started 于 06:25:48.054Z 持久化，SDK 于 06:25:48.191Z 报 done/completed。在外层超时前 events.jsonl 只有 session.started。最终父进程记录 execution.error 和 session.ended/error，返回 task_timeout。同一 fixture 的独立 worker 对照在强制终止前已写出 result/passed。以上由本地模拟模型完成。

## 实施与验证

独立执行的 worker 等待终帧写入后退出。评测器启动的托管 worker 在交付终帧时保留 stdin，父进程读完结果后清理子进程树，等管道关闭再归档。这使 Windows 的 taskkill 在清理时仍有活的根 PID。超时或清理失败时关闭父端管道。diagnostics.jsonl 的 worker_stage 记录 sdk_returned、sdk_disposed、result_received（或 error_received）、worker_exited 和 worker_closed，沿用诊断文件容量上限。

Linux 同一监听 fixture 在修复后约 0.75 秒从 session.started 到 session.ended/completed。空目录对照也通过。额外的子进程继承 stdout/stderr 时，子进程已终止且父进程成功归档。20 万字符模拟回复逐字符验证完整；模拟慢请求触发 5 秒真超时，执行原因仍是 task_timeout；模拟 HTTP 400 的用例仍标记 failed。graded HTTP/CLI 集成测试覆盖复现条件、评分、导出和取消，52 项断言通过；Web 冒烟通过。Windows 专项测试在 Linux 跳过，现场具体句柄未验证。
