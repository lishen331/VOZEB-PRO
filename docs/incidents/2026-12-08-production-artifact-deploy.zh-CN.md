# 生产构建隔离和发布门禁（2026-12-08）

## 背景与范围

生产机曾因价格热修在宿主机启动依赖安装、TypeScript 检查和 Next.js 构建，使共享系统盘读取吞吐达到上限。所有源码构建移出生产宿主机。以下门禁只管理 VOZEB-PRO app 和 Worker，不重启数据库，不变更测试跟随 develop 的约定。

## 工作流

- 正式：`production-image.yml` 在 GitHub 托管构建节点执行测试、编译并推送镜像；用 Buildx 返回的 digest、经过校验的源码 revision、Compose SHA-256 调用宿主机门禁。
- 紧急：在进程与持久配置确认当前 production image ID 和源提交后，从该源码基线只摘取必要修复。另行审核实际差异和回滚兼容性；`production-hotfix-artifact.yml` 只构建，不部署。候选 SHA 的祖先检查不是范围审查的替代。数据库迁移或部署拓扑变化不能走这条热修路径。
- 热修获得本次切换授权后，调用 `vozeb-production-deploy ghcr.io/lishen331/vozeb-pro@sha256:<digest> <candidate-sha> <compose-sha256> --hotfix --expected-baseline sha256:<observed-image-id>`。构建和发布渠道受仓库权限控制；服务器只接受该 GHCR 仓库的内容摘要，并比对 OCI revision 标签。入口不接收源码、任意仓库或可变标签，不会运行 Docker build。已加载并可按 canonical digest 寻址的镜像支持 `--local-only`。Registry 不可达时修复传输或走可信的镜像中转，不在生产现场构建。
- 两种部署争用一个宿主机文件锁。若运行中的 app/Worker 与持久配置不一致，或者现有 Compose 与审核 SHA-256 不一致，拒绝切换。Compose 变更须单独审核、安排迁移，不在热修入口内覆盖。
- 切换只操作 `app generation-worker`（`--no-build --pull never --no-deps`）。确认容器均使用指定 image ID，及本机、主站、教育站 readiness/数据库/Worker 心跳后，才原子写入 `.env` 镜像行。失败时恢复原配置和已有镜像并复查，不重新打包。宿主机级断电或强制终止可能中断事务，复工前使用 `--check-only` 核对状态；不自动假设已回滚。没有备份时不要清理旧镜像，也不要回滚数据库。
- 门禁不是针对 root 的全局命令拦截器。拥有 root 的操作员仍可绕过；必须按操作规范使用统一入口。所有 shell 或 Docker 通用权限的进一步收敛，需独立变更与验收。

## 安装和验证

将受审查的 `scripts/production-artifact-deploy.py` 以 root 所有、0750 权限安装到 `/usr/local/sbin/vozeb-production-deploy`，校对 SHA-256。不修改现有应用和 Compose。Linux 上 `python3 scripts/test-production-artifact-deploy.py` 验证输入拒绝、锁、Compose 和基线漂移、成功切换、回滚；其中 Docker 和 readiness 由 fixture 模拟。宿主机 `--check-only` 只读取线上状态，不拉取镜像或切换。真实远端工作流须待 GitHub 发布授权后验证，禁止为测试在生产故意部署坏镜像。

## 监控

保留 `atop` 每分钟每进程磁盘采样和按日轮转；阿里云云监控订阅生产 ECS 的 `Instance:StoragePerformanceReachLimit:Executed` 性能事件，通知现有「云账号报警联系人」。事件订阅不替代提前预警，单盘读吞吐阈值及联系人送达要分别验证。

2026-12-08 实际配置：已启用仅绑定生产实例的「VOZEB-PRO-生产-系统盘吞吐触顶」事件订阅，触发即通知、5 分钟抑制重复；另启用宿主实例绝对读吞吐的提前预警（连续 3 个 1 分钟平均值 ≥100 MiB/s，重复通知间隔 30 分钟）。该实例只有一块系统盘；绝对吞吐预警使用 ECS 实例维度原生指标，未用缺少设备维度数据的 Agent 指标，不授予 EBS 额外关联角色。合成 ECS 事件提交成功，但控制台通知历史未见该次发送记录，联系人实际送达尚未确认。原 85% 规则保留，不当作已验证的可靠通知手段。
