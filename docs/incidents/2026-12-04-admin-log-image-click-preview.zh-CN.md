# 生成日志结果图点击放大 · 生产热更新

- 范围：管理中心 → 调用记录 → 生成日志详情 → 生成结果，仅影响图片缩略图。保留原有权限和媒体地址，不改视频、音频、列表缩略图或数据库。
- 原因：详情原先使用与列表共用的静态图片组件，只负责缩略图与加载失败提示，没有点击放大入口。
- 修复：详情缩略图使用可聚焦按钮，复用 Gamma Modal 展示较大预览，等比完整显示；关闭后回到同一条日志。预览沿用站内已登记图片 URL，不改媒体接口。
- 生产基线：v0.8.62（3801c1fa），BUILD_ID `rR49NNIfBMEqmnOXs8wHZ`。补丁只更新 admin 客户端资源引用和对应 SSR 文件，使用内容哈希的新资源名。仅重启 app 生效，Worker 未重建。
- 证据：Vitest 定向先失败后通过（7 项）；TypeScript、改动文件 ESLint / Prettier 通过。生产教育站使用现有 MiniMax 记录实测已加载大图，关闭后日志详情仍打开；教育站、主站均就绪，Worker 心跳正常。未触发生成任务。
- 备份：`/opt/vozeb-pro/production/hotpatches/admin-log-image-preview-20261204/`。`original/` 留存原 manifest 与 SSR，`record.json` 记录哈希；同镜像和哈希匹配时运行 `bash /opt/vozeb-pro/production/hotpatches/admin-log-image-preview-20261204/hotpatch.sh rollback`，保留新静态地址避免影响已打开页面。
- 状态：本地源码补丁和回归测试留在隔离 worktree，未推送 GitHub、未更新测试环境。正式镜像替换会移除临时补丁，后续需经授权将源码纳入正式发布。
