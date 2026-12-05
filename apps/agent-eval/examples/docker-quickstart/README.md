# 快速开始 · 修复整数最大值

使用真实 Docker 容器演示完整评测。镜像中的 `sh max.sh -8 -3` 会输出 0，预期输出 -3。固定修复 CLI 会修改一行源码，便于在没有模型密钥的环境检查安装、探活、执行、patch 重放和脚本评分。该 CLI 不调用模型，模型轮次与 token 显示为不可用。

从评测系统目录启动 Web，并在第二个终端的同一目录运行以下命令。需要 Bun 和可运行 Linux 容器的 Docker。

```sh
bun run web
```

```sh
docker build -t agent-eval-quickstart:max-v1 examples/docker-quickstart
bun examples/docker-quickstart/start.ts
```

首次构建会下载已包含 Git 的 Alpine 基础镜像。已有带 sh、git、sleep 的本地 Linux 镜像时，可在 build 命令追加 `--build-arg BASE_IMAGE=本地镜像名`（放在构建目录参数前）。评测执行时只使用准备好的本地镜像。使用其他服务端口时，在 start.ts 后传入服务地址。

打开脚本打印的网址，选择「快速开始 · 修复整数最大值」的最新运行。预期最终状态为「通过」。修复测试的退出码从 1 变为 0，回归测试两次均为 0。下载 patch 可看到 `echo 0` 改为 `echo "$2"`。每次执行 start.ts 都会提交一次新运行，相同示例配置会复用。要体验真实模型，在运行页选择同一案例和已配置的 OpenCode 再次执行。

仅使用 CLI 时，构建镜像后执行以下命令，输出目录填写尚未存在的路径。

```sh
bun run docker:task examples/docker-quickstart/task.json demo-result
```
