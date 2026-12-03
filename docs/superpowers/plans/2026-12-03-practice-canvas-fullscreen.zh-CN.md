# 无限练习画布全屏修复 Implementation Plan

> 使用独立 worktree，先写失败的回归测试，再修改实现。测试、生产发布另行授权。

**目标：** 无限练习项目编辑页默认占满浏览器网页可视区，隐藏站点导航；通过画布菜单返回无限练习首页。

**根因：** `AppWorkspaceShell` 通过 `isFullscreenWorkspacePath` 选择全屏外壳；`/practice/canvas/[id]` 没有被纳入该规则，因而渲染桌面侧栏和移动端导航栏。共用画布的菜单返回地址也固定为 `/canvas`，练习画布不能直接用它返回练习首页。

**实现范围：** 复用现有 `h-dvh` 全屏外壳，不引入浏览器 Fullscreen API 或额外样式。仅将有项目 ID 的练习画布路径纳入全屏规则。按当前编辑器入口的 `executionProfile` 选择返回路径，练习页为 `/practice`，普通画布保持 `/canvas`。保留画布工具栏、缩放、素材和 Agent 交互。不改数据库、鉴权、模型池、积分或生成流程。

## 文件与验收

- [x] `web/src/components/layout/app-workspace-shell.test.ts`：覆盖练习画布详情、嵌套路径及练习首页、列表、其他练习路径的负例，保留普通画布及短剧断言。先确认旧实现不能通过。
- [x] `web/src/components/layout/app-workspace-path.ts`：加入练习画布详情的精确匹配。
- [x] `web/src/app/(user)/canvas/[id]/canvas-client-page.tsx`、`web/src/app/(user)/canvas/components/canvas-top-bar.tsx`：让练习画布的菜单显示「返回无限练习」并进入 `/practice`；普通画布仍显示「我的画布」。
- [x] `web/e2e/infinite-practice-canvas.spec.ts`：用隔离学校账号创建练习项目；核对直接打开及刷新后的画布尺寸、工具栏、缩放控件、无站点导航、菜单返回后恢复普通布局。使用桌面、390px 和 430px 视口；不调用付费模型。
- [x] 运行定向与全量测试、类型检查、格式检查；记录本地构建/验收与环境限制。

## 验证结果

- 路由回归先失败后通过；全量 Vitest：6625 通过，46 跳过。
- TypeScript 类型检查、Next.js 生产构建及改动文件的 ESLint / Prettier 检查通过。
- 本地生产构建 Playwright：桌面、390px、430px 均通过从练习首页新建、全屏、刷新、菜单返回与导航恢复。普通画布的编辑、选择、连线、持久化及菜单也通过专项回归。
- 验证使用独立本地数据与夹具，未调用付费上游。本机未安装 Docker，浏览器验收使用 Next.js standalone 生产产物；未部署测试或生产环境。
