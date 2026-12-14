# VOZEB PRO 开发地图

> 基线：2026-12-14，`codex/release-v0877-lighting-fixture` 分支。当前源码包含 82 个 `page.tsx` 页面入口、463 个 API Route 文件和 152 张 PostgreSQL 表。接口逐项说明见 [VOZEB-PRO 接口索引](VOZEB-PRO-接口索引.md)，发布操作见 [VOZEB-PRO 更新与部署流程](VOZEB-PRO-更新部署流程.md)。

## 如何使用这份地图

1. 先从“业务域导航”找到要改的功能，再沿“页面 -> Route Handler -> Service/Store -> Repository/外部服务”向下追踪。
2. 改接口前先到接口索引确认权限与数据边界，不要根据 URL 名称推测权限。
3. 涉及生成任务时，同时检查 Web 请求、`generation_tasks` 状态机、Worker 和退款路径。
4. 涉及媒体时，同时检查媒体登记记录与实际文件；数据库备份不等于媒体备份。
5. 提交前按“修改风险与测试范围”选择最小测试集，再按更新流程发布。

## 文档同步门禁

- 每次拉取整合完成后、每次推送前，从仓库根目录运行 `pwsh -NoProfile -File .\过程文件\更新开发地图.ps1`，再运行 `pwsh -NoProfile -File .\过程文件\验证开发文档.ps1`。
- 验证会核对 Route、页面、PostgreSQL 表数量、接口 Handler 链接、重复路径和 UTF-8 乱码；失败时不得推送。
- 接口、页面、Service、Repository、Schema、Worker 或部署拓扑变化时，相关说明必须与代码放在同一个提交中；没有相关结构变化时不为了制造噪声修改文档。

## 技术栈与运行单元

| 层次 | 当前实现 | 开发定位 |
| --- | --- | --- |
| Web 框架 | Next.js 16 App Router、React 19、TypeScript 5 | 页面和本站 API 都在 `web/src/app` |
| UI | Ant Design 6、Tailwind CSS 4、Lucide、Motion | 全局 Provider 在 [app-providers.tsx](web/src/components/layout/app-providers.tsx) |
| 客户端数据 | TanStack Query、Zustand、`web/src/services/api` | 服务端状态用 Query，本地编辑态和偏好用 Store |
| 服务端业务 | Next.js Route Handlers + `web/src/lib/server` | 业务逻辑不应堆在页面或 Route 文件里 |
| 认证授权 | HttpOnly Session Cookie、角色和细粒度管理员权限 | 入口是 [session.ts](web/src/lib/auth/session.ts) 和 [admin-permissions.ts](web/src/lib/admin-permissions.ts) |
| 数据库 | PostgreSQL 16；保留 `file` Provider 兼容分支 | 默认是 PostgreSQL，连接与初始化在 [postgres.ts](web/src/lib/server/database/postgres.ts) |
| 后台任务 | 独立 Node.js Generation Worker | [generation-worker.mjs](web/scripts/generation-worker.mjs) 只用 Worker Token 调内部维护接口 |
| 媒体 | 本地 `.data` 持久卷或 S3 兼容对象存储 | COS、OSS、MinIO 通过 AWS S3 SDK 的兼容 Endpoint 接入 |
| 镜像 | Node.js 22 多阶段 Dockerfile、Next standalone | 同一镜像运行 `app` 和 `generation-worker` |
| 测试 | Vitest、Playwright、TypeScript、ESLint | 脚本定义在 [package.json](web/package.json) |

运行时有三个核心单元：`app`、`generation-worker`、`postgres`。浏览器只访问 `app`；Worker 不直连浏览器，也不加载完整 `.env`。它通过内部 HTTP 领取任务、发心跳并触发退款队列。

## 目录职责

| 路径 | 职责 | 修改提示 |
| --- | --- | --- |
| [web/src/app](web/src/app) | 页面、布局、Route Handlers | 页面按 `(user)`、`admin`、公开页分组；`api` 是服务端入口 |
| [web/src/components](web/src/components) | 可复用 UI、后台工作区、业务组件 | 跨页面复用放这里，页面专属组件可贴近页面 |
| [web/src/hooks](web/src/hooks) | 客户端查询与交互 Hook | 避免直接在多个组件重复请求逻辑 |
| [web/src/services/api](web/src/services/api) | 浏览器端 API Client | 统一请求、错误转换和数据类型 |
| [web/src/stores](web/src/stores) | Zustand 客户端状态 | 不用于替代服务端持久化 |
| [web/src/lib/auth](web/src/lib/auth) | 会话、用户、权益、设置与兼容数据层 | 用户身份和积分改动需重点审计并发与事务 |
| [web/src/lib/server](web/src/lib/server) | Agent、生成、媒体、计费、支付、存储等服务端逻辑 | 新业务优先落到领域 Service/Store |
| [web/src/lib/server/database](web/src/lib/server/database) | 表结构、迁移、Repository、映射 | SQL 必须参数化；跨表写入优先事务 |
| [web/scripts](web/scripts) | Worker、构建、备份恢复、管理员维护脚本 | 生产镜像只复制明确列出的运行脚本 |
| [web/public](web/public) | 静态公开资源 | 用户媒体不放这里 |
| [docs/content/docs](docs/content/docs) | 上游产品和部署文档 | 本地图补充二次开发导航，不替代产品文档 |
| [Dockerfile](Dockerfile) | 构建 standalone 生产镜像 | 构建阶段执行 typecheck 和 build |
| [docker-compose.local.yml](docker-compose.local.yml) | 本地 app、Worker、PostgreSQL | 本地镜像为 `vozeb-pro:local`，端口映射为 `3000:3000` |
| [docker-compose.yml](docker-compose.yml) | 生产容器拓扑 | 默认只绑定 `127.0.0.1:3000`，应由反向代理提供 HTTPS |

## 系统总架构

```mermaid
flowchart LR
    Browser["浏览器"] --> Pages["Next.js 页面与组件"]
    Pages --> Api["Route Handlers /api/*"]
    Pages --> Client["Query、Hooks、Zustand"]
    Client --> Api
    Api --> Auth["Session、权限、请求安全"]
    Api --> Services["领域 Service / Store"]
    Services --> Repos["Repository 与事务"]
    Repos --> PG[("PostgreSQL 16")]
    Services --> Registry["媒体登记与引用保护"]
    Registry --> Local[("本地 .data 持久卷")]
    Registry --> S3[("S3 兼容对象存储")]
    Worker["Generation Worker"] --> Internal["维护接口：领取、心跳、退款"]
    Internal --> Services
    Services --> Providers["模型、支付、SMTP 等上游"]
    Worker --> Providers

    classDef client fill:#DBEAFE,stroke:#1D4ED8,stroke-width:2px,color:#172554
    classDef app fill:#DCFCE7,stroke:#15803D,stroke-width:2px,color:#14532D
    classDef data fill:#F3E8FF,stroke:#7E22CE,stroke-width:2px,color:#3B0764
    classDef external fill:#FEF3C7,stroke:#B45309,stroke-width:2px,color:#451A03
    class Browser,Pages,Client client
    class Api,Auth,Services,Worker,Internal app
    class Repos,PG,Registry,Local,S3 data
    class Providers external
```

边界规则：Route Handler 负责 HTTP 解析、权限、限流和响应；Service 负责业务编排；Repository/Store 负责持久化。直接从组件访问数据库或把上游密钥返回客户端都会破坏现有边界。

## 前端页面与状态

页面共 51 个入口，主要分为：

| 页面组 | 入口示例 | 外壳/状态 | 说明 |
| --- | --- | --- | --- |
| 公开页 | `/`、`/gallery`、`/share/[slug]`、`/u/[username]` | 根布局、公开 Session Store | 可匿名浏览，部分互动动作仍要求登录 |
| 认证与安装 | `/login`、`/register`、`/forgot-password`、`/install` | 独立页面 | `/login` 按请求域名展示品牌说明。`gdedu.gammablue-x.com` 显示广东基地说明，`gammatv.gammablue-x.com` 供省外渠道使用。共用登录流程，安装令牌仅用于首次初始化 |
| 用户工作区 | `/create`、`/image`、`/video`、`/canvas`、`/drama` | [app-workspace-shell.tsx](web/src/components/layout/app-workspace-shell.tsx) | `(user)` 路由组负责登录态和工作台布局 |
| 资产与账户 | `/assets`、`/my-prompts`、`/works`、`/billing`、`/profile` | Query + 用户 Store | 服务端数据以 API 为事实来源 |
| 管理后台 | `/admin`、`/admin/billing`、`/admin/generation-operations` | 管理后台 Section | 页面可见性和 API 权限都要检查，不能只隐藏菜单 |

```mermaid
flowchart TD
    Root["Root Layout"] --> Providers["AppProviders"]
    Providers --> Public["公开页面"]
    Providers --> AuthPages["登录、注册、安装"]
    Providers --> UserLayout["用户 Route Group"]
    Providers --> Admin["管理后台 /admin"]
    UserLayout --> Shell["AppWorkspaceShell"]
    Shell --> Workspaces["Create、Image、Video、Canvas、Drama"]
    Shell --> Account["Assets、Works、Billing、Profile"]
    Providers --> Query["TanStack Query"]
    Providers --> Stores["Zustand Stores"]
    Query --> ApiClient["services/api 与 hooks"]
    Stores --> Theme["theme / user / config"]
    Stores --> Drafts["asset / public-session"]
    ApiClient --> Routes["/api/*"]

    classDef root fill:#E0F2FE,stroke:#0369A1,stroke-width:2px,color:#082F49
    classDef page fill:#DCFCE7,stroke:#15803D,stroke-width:2px,color:#14532D
    classDef state fill:#FCE7F3,stroke:#BE185D,stroke-width:2px,color:#500724
    classDef api fill:#FEF3C7,stroke:#B45309,stroke-width:2px,color:#451A03
    class Root,Providers,UserLayout,Shell root
    class Public,AuthPages,Admin,Workspaces,Account page
    class Query,Stores,Theme,Drafts state
    class ApiClient,Routes api
```

主要 Store：`use-user-store` 保存当前用户投影，`use-config-store` 保存生成配置，`use-asset-store` 管理客户端资产状态，`use-theme-store` 管理主题，`use-public-session-store` 支撑匿名浏览会话。新增服务端事实数据时优先使用 Query，不要复制一份长期缓存到 Zustand。

## API 分层与权限

各一级域的路由数量与完整列表见 [接口索引](VOZEB-PRO-接口索引.md)。

权限分类不是目录规则，而是实现规则：

| 标记 | 实现证据 |
| --- | --- |
| 公开 | 操作前不要求 Session/Token；仍可能有来源校验、限流或输入限制 |
| 用户 | `getCurrentUser()` 后拒绝匿名用户，或调用的 Service 执行同等校验 |
| 管理员 | `hasAdminPermission(user, permission)` 等角色/职责权限校验 |
| Worker | `isAuthorizedWorkerRequest()` 或 Worker 上下文签名 |
| 维护 | `isAuthorizedMaintenanceRequest()`；与 Worker Token 相互独立 |
| Webhook | 渠道或支付回调签名/密钥校验及幂等记录 |
| 混合 | 同一文件的不同方法或分支采用不同身份边界 |

```mermaid
flowchart TD
    Request["HTTP 请求"] --> Size["请求体与媒体大小限制"]
    Size --> Origin["来源、代理与出站 URL 安全"]
    Origin --> Identity{"需要哪种身份"}
    Identity -->|Session| Session["当前用户"]
    Identity -->|Admin| Permission["管理员职责权限"]
    Identity -->|Worker / Maintenance| Token["独立 Bearer Token"]
    Identity -->|Webhook| Signature["渠道签名与幂等"]
    Identity -->|Public| Limit["匿名限流"]
    Session --> Service["领域服务编排"]
    Permission --> Service
    Token --> Service
    Signature --> Service
    Limit --> Service
    Service --> Tx["事务 / Repository / Store"]
    Tx --> Ok["JSON、流或重定向响应"]
    Size --> Error["4xx 输入错误"]
    Identity --> Error
    Service --> Error
    Tx --> Error
    Error --> Rate["统一错误、审计或 Retry-After"]

    classDef gate fill:#FEF3C7,stroke:#B45309,stroke-width:2px,color:#451A03
    classDef action fill:#DCFCE7,stroke:#15803D,stroke-width:2px,color:#14532D
    classDef result fill:#DBEAFE,stroke:#1D4ED8,stroke-width:2px,color:#172554
    classDef error fill:#FEE2E2,stroke:#B91C1C,stroke-width:2px,color:#450A0A
    class Request,Size,Origin,Identity,Session,Permission,Token,Signature,Limit gate
    class Service,Tx action
    class Ok result
    class Error,Rate error
```

管理员权限定义在 [admin-permissions.ts](web/src/lib/admin-permissions.ts)，常见职责包括用户、内容、财务、商业、生成和上游管理。添加后台 API 时，必须同时配置后端权限检查、前端入口可见性和审计记录。

## 生成任务时序

图像、视频、音频、文本和 Agent 任务共用 `generation_tasks` 调度骨架，各类型仍有自己的配置、运行时、结果持久化和退款模块。

```mermaid
sequenceDiagram
    autonumber
    actor User as 用户
    participant Route as 任务 Route
    participant Billing as 权益与积分
    participant Scheduler as Scheduler / Store
    participant DB as PostgreSQL
    participant Worker as Generation Worker
    participant Provider as 模型上游
    participant Media as 媒体登记与存储

    User->>Route: 提交生成参数
    Route->>Billing: 校验套餐、并发与积分
    Billing-->>Route: 预扣或记录成本
    Route->>Scheduler: 创建并调度任务
    Scheduler->>DB: 写入任务、阶段、租约时间
    Worker->>Route: Worker Token 领取到期任务
    Route->>DB: 事务锁定并签发租约
    Route-->>Worker: 返回任务上下文
    Worker->>Provider: 提交或查询上游任务
    Provider-->>Worker: 状态、结果或错误
    Worker->>Route: 更新任务阶段
    Route->>Media: 下载、校验、登记结果
    Media->>DB: 写媒体和生成日志引用
    alt 成功
        Route->>DB: 标记 success 并结算成本
    else 失败、取消或租约恢复
        Route->>DB: 标记终态或重新调度
        Worker->>Route: 退款队列领取
        Route->>Billing: 幂等退款
    end
    User->>Route: 轮询任务
    Route-->>User: 状态与可访问媒体 URL
```

关键文件：调度和租约在 [generation-task-scheduler.ts](web/src/lib/server/generation-task-scheduler.ts)，统一存储在 [generation-task-store.ts](web/src/lib/server/generation-task-store.ts)，恢复逻辑在 [generation-task-recovery-service.ts](web/src/lib/server/generation-task-recovery-service.ts)，Worker 在 [generation-worker.mjs](web/scripts/generation-worker.mjs)。修改状态名、阶段或租约时必须同时检查四处。

## 媒体与对象存储

项目没有腾讯 COS 或阿里云 OSS 专用 SDK。它使用 `@aws-sdk/client-s3` 和可配置 Endpoint，因此可接 AWS S3、腾讯 COS 的 S3 兼容接口、阿里云 OSS 的 S3 兼容接口、MinIO 等。

后台配置字段为：启用状态、Endpoint、Region、Bucket、Prefix、Access Key、Secret Key、Path-style。设置保存在 `object_storage_settings`，Access Key 与 Secret Key 通过 `VOZEB_PRO_ENCRYPTION_KEY` 加密；前端只收到“是否已配置”，不会收到明文。

```mermaid
flowchart TD
    Write["媒体写入请求"] --> Config{"外部存储已启用且配置完整"}
    Config -->|否| LocalWrite["写入 VOZEB_PRO_DATA_DIR"]
    Config -->|是| ObjectWrite["S3 PutObject"]
    LocalWrite --> Registry["local_media_assets 登记 provider=local"]
    ObjectWrite --> RegistryObject["登记 provider=object 与 object key"]
    Registry --> Read{"读取登记的 Provider"}
    RegistryObject --> Read
    Read -->|local| Stream["本站 Route 校验后流式响应"]
    Read -->|object| Signed["短时签名 URL 或图片预览代理"]
    LocalWrite --> Migration["后台迁移批次"]
    Migration --> ObjectWrite
    Migration --> Cleanup["登记成功后删除本地原件"]

    classDef decision fill:#FEF3C7,stroke:#B45309,stroke-width:2px,color:#451A03
    classDef local fill:#DBEAFE,stroke:#1D4ED8,stroke-width:2px,color:#172554
    classDef object fill:#F3E8FF,stroke:#7E22CE,stroke-width:2px,color:#3B0764
    classDef registry fill:#DCFCE7,stroke:#15803D,stroke-width:2px,color:#14532D
    class Config,Read decision
    class Write,LocalWrite,Stream local
    class ObjectWrite,Signed object
    class Registry,RegistryObject,Migration,Cleanup registry
```

写入入口见 [object-storage-service.ts](web/src/lib/server/object-storage-service.ts)，S3 Client 见 [object-storage-client.ts](web/src/lib/server/object-storage-client.ts)，加密配置见 [object-storage-config.ts](web/src/lib/server/object-storage-config.ts)，本地和对象媒体统一登记见 [local-media-registry.ts](web/src/lib/server/local-media-registry.ts)。开启外部存储只影响新媒体；历史媒体仍按登记的 Provider 读取，迁移必须通过后台批次执行。

## 数据层边界

`VOZEB_PRO_DATABASE_PROVIDER` 为 `file` 时走兼容文件存储，否则默认为 PostgreSQL。Docker 环境固定使用 PostgreSQL。二次开发应把 PostgreSQL 当主路径，同时保持现有 Provider 分支不被无意破坏。

59 张表按职责大致分组：

| 数据域 | 代表表 | 主要入口 |
| --- | --- | --- |
| 账号与安全 | `users`、`sessions`、`email_codes`、`rate_limits`、`audit_logs` | `web/src/lib/auth`、用户 Repository |
| 权益与积分 | `entitlement_plans`、`user_plan_assignments`、`point_records`、`quota_usage` | Auth Store、Points Wallet Service |
| 生成 | `generation_tasks`、`generation_logs`、`generation_log_assets`、`generation_webhook_events`、`generation_worker_heartbeats` | Generation Store、Scheduler；RunningHub workflow context 和 `admin-workflow-test` origin 复用同一任务骨架 |
| 创作 | `creative_*`、`canvas_projects`、`drama_projects`、`drama_project_versions`、`library_assets` | 对应领域 Service/Store |
| 商业化 | `billing_*`、`payment_*`、`coupon_*`、`promotion_*`、`cdk_*` | Billing/Coupon/Promotion Service |
| 社区作品 | `published_works`、`published_work_*`、`user_follows`、`user_blocks`、`user_notifications` | Work Publication/Governance/Community Service |
| 媒体与配置 | `local_media_assets`、`object_storage_settings`、`app_settings`、`system_model_channels` | Media Registry、Object Storage Repository、Settings Store；RunningHub 工作流版本保存在渠道 `advancedConfig.workflowConfigs`，无限练习按 `workflowCode` 直接调用工作流；`app_settings.practice_workflow_models` 已退役，归一化后恒为空对象，仅作为迁移残留列保留 |

Schema 初始化在 [schema.ts](web/src/lib/server/database/schema.ts)、[schema-commercial-features.ts](web/src/lib/server/database/schema-commercial-features.ts)、[schema-oidc.ts](web/src/lib/server/database/schema-oidc.ts) 和 [schema-triggers.ts](web/src/lib/server/database/schema-triggers.ts)。不要只加 TypeScript 类型而不更新 Schema，也不要把破坏性 SQL 塞进普通请求路径。

## 业务域导航

| 业务域 | 页面/组件 | API 前缀 | 主要服务 | 数据或外部边界 | 最小验证 |
| --- | --- | --- | --- | --- | --- |
| 安装与健康 | `/install` | `/api/install`、`/api/health` | `install-status`、数据库初始化 | PostgreSQL、安装令牌 | 安装状态、live/ready |
| 认证与账户 | 登录、注册、Profile | `/api/auth` | `lib/auth`、Profile/Deletion Service | 用户、Session、SMTP | 注册登录、Cookie、并发修改 |
| 创建工作台 | `/create` | `/api/create`、`/api/agent` | Agent Executor、Creative Runtime、`agent-planner-media.ts`（授权媒体读取及多模态输入） | 生成任务、模型上游 | Agent run、事件流、重试；`agent-run-recheck.ts` 仅恢复原子任务，未知提交不重新生成 |
| 图像/视频/音频/文本 | `/image`、`/video` | `/*-tasks`、`/video-generation-tasks` | 各类型 config/runtime/store/refund | 积分、Worker、模型、媒体 | 创建、轮询、取消、退款 |
| Canvas | `/canvas` | `/api/canvas` | Canvas Project Service/Store、Canvas Video Job Service | `canvas_projects`、媒体登记、OSS | 普通画布 CRUD、所有权、短剧专属画布隔离、视频本机超分和补帧 |
| 短剧 | `/drama`、`/drama-lab`、`/drama-canvas/[id]` | `/api/drama`、`/api/drama-lab` | Drama Project、Episode Canvas、Analysis、Render、Jianying | `drama_projects`、按集隔离的 `canvas_projects`、FFmpeg、生成任务 | 分析、版本、一集一画布、剧集切换、渲染、导出 |
| 素材与媒体 | `/assets` | `/api/library-assets`、`/api/reference-assets`、`/api/media-*` | Library/Reference/Media Service、School Domain Repository | 本地卷、对象存储、课程资料关系 | 我的素材按账号和类型分页，文本仅展示公共提示词收藏；上传、读取、删除引用保护；课程效果中的已发布课程资料按学校分配、授课关系和班级成员关系授权读取，历史资料缺少媒体登记时仍安全回读 |
| 提示词 | `/prompts`、`/my-prompts`、`/admin?section=prompts` | `/api/prompts`、`/api/my-prompts`、`/api/admin/prompts/[id]` | Prompt Store、Prompts Repository | PostgreSQL | 公共列表仅显示已上架内容，后台可编辑、下架和恢复上架；详情显示缩略图，点击通过 `/api/public/prompt-images?format=original` 查看图库原件 |
| 作品与社区 | `/works`、`/gallery`、分享页 | `/api/works`、`/api/public`、`/api/community` | Publication/Governance/Community | 作品版本、互动、媒体授权 | 发布、审核、互动、匿名读取；作品详情与分享页按 Agent 开关和账号权限显示做同款，独立创作入口和新生成提交复核访问权限 |
| 官方作品批量运营 | `/admin?section=works` | `/api/admin/works`、`/api/admin/works/media`、`/api/admin/works/[id]/publish` | Official Work Import、Work Publication、Official Work Media | 复用永久媒体、作品和版本 | 新版十列 CSV 支持官方和模拟用户混合导入，共用作者名；模板说明随文件提供，按文件名关联媒体并幂等创建草稿；选中并确认后发布指定版本 |
| 官方作品编辑与媒体选择 | `/admin?section=works` | `/api/admin/works/media`、`/api/admin/works/[id]` | Work Publication、Official Work Media | 作品当前版本、封面和媒体顺序 | 在独立弹窗跨页多选永久媒体；编辑抽屉在添加入口下方展示作品媒体，按作品详情恢复封面和顺序 |
| 后台作品展示身份 | `/admin?section=works`、`/gallery`、`/share/[slug]` | `/api/admin/works`、`/api/admin/works/[id]`、`/api/public/gallery` | Work Publication、Public Work View | `published_work_versions.presentation_identity` | 保留实际发布来源及审计；已发布版本决定官方角标或模拟用户自填昵称的公开署名 |
| 作品置顶与展示数据 | `/admin?section=works`、`/gallery` | `/api/admin/works/[id]/presentation`、`/api/public/gallery` | Work Governance、Work Publication、Work Community | `published_works` 置顶时间和展示计数偏移 | 默认列表和分页优先展示置顶作品；真实计数用于排序和统计；展示调整可恢复并记录审计；后台按置顶与展示调整状态在数据库筛选后分页 |
| 删除官方草稿 | `/admin?section=works` | `/api/admin/works/[id]` | Work Publication | 草稿记录、版本及发布关联 | 内容管理员按确认版本删除从未发布的单条官方草稿；保留源媒体；记录审计 |
| 批量下架与删除已下架作品 | `/admin?section=works` | `/api/admin/works`、`/api/admin/works/[id]/take-down`、`/api/admin/works/[id]` | Work Publication | 作品、版本、审核与互动 | 按当前页勾选，分别确认下架或永久删除；逐项校验确认时的状态并反馈成功与失败 |
| 计费与增长 | `/billing` | `/api/billing`、`/api/cdk`、`/api/referrals` | Billing/Coupon/Promotion/Referral | 支付上游、积分事务 | 下单、回调、退款、幂等 |
| 管理后台 | `/admin`（上游配置 / RunningHub 工作流） | `/api/admin`、`/api/admin/runninghub/workflows` | RunningHub Workflow Service/Test Service、各管理 Service | 渠道配置、generation_tasks、审计日志、RunningHub | 渠道只存凭据且固定无限练习用途；工作流按 workflowCode 直连；启用硬门槛（JSON + 映射 + 当前指纹测试成功 + 渠道启用）；独立测试 origin、敏感字段脱敏 |
| 按学校范围调账 | `/admin?section=schools` | `/api/admin/schools/[id]/points-batches`、`/api/maintenance/school-points-batches/run` | School Points Batch Service、School Points Batch Repository、Points Wallet Service | `school_points_batches`、`school_points_batch_items`、`point_records` | 预览固定名单，支持增加、扣减和按执行时个人永久积分余额清零。平台管理员确认后发出入队通知。学校积分 Worker 通过 `?wait=1` 空闲等待，有积压时连续取单并逐账号提交，钱包与明细同事务 |
| 学校成员积分 | `/admin?section=schools` | `/api/admin/schools/[id]/members`、`/api/admin/schools/[id]/members/[membershipId]/points-adjustments` | Admin School Member Points Service、Points Wallet Service | 成员、个人永久积分流水、审计日志 | 产教运营和财务管理双权限；批量调账事务、学校归属校验和请求幂等 |
| 后台维护 | 无用户页面 | `/api/maintenance` | Recovery、Refund、Lifecycle | Worker/维护 Token | 未授权拒绝、领取幂等、心跳 |
| 上游代理 | 创作页面间接使用 | `/api/ai/system`、`/api/generation-webhooks` | Channel Router、Proxy Policy | 模型渠道、Webhook | SSRF、凭据隔离、签名 |

### 画布本机视频处理

- 选中已保存的视频节点后，从节点上方工具栏打开视频超分或补帧。确认参数后，画布在原视频右侧空位创建结果节点并自动连线。站点级任务运行时通过 Web Locks 串行使用浏览器显卡，独立 Worker 用 WebCodecs 与 WebGPU 处理，使用 OPFS 保存片段和断点。刷新后由同账号、同浏览器恢复本地断点。
- 结果分片经过有登录态的 Canvas Video Job Service 写入配置的 S3 兼容存储。画布只记录稳定站内媒体 URL，对象存储应配置未完成分片的生命周期清理。正在处理的任务在关掉浏览器后等待重开。

### 短剧实验室 Phase 3 边界

Phase 3 的四条主线均位于 `drama-lab` 领域，不改变普通 Canvas 或平台账户体系：

| 主线 | Route | Service | 事实源/边界 |
| --- | --- | --- | --- |
| 一键全流程 | `/api/drama-lab/projects/[id]/workflow`、`workflow/export/*` | `drama-lab-workflow-task-service`、`drama-lab-workflow-review-service` | 父/子任务复用 `generation_tasks(task_type=render)`；Worker、取消、恢复、审核和导出均按项目成员授权 |
| 团队协作与审批 | `/api/drama-lab/projects/[id]/collaboration/*`、`/api/drama-lab/invites/*` | `drama-lab-collaboration-service` | 六张 `drama_lab_*` 协作/审批表；邀请 token 只存哈希，成员/管理员关系决定项目访问和阶段门禁 |
| Canvas 显式回写 | `/api/drama-lab/canvas-projects/[id]/writeback` | `drama-lab-canvas-writeback-service` | Canvas 是 staging；仅显式目标写回短剧项目，并校验 handoff、节点绑定、媒体所有权和乐观版本 |
| 完整项目归档 | `/api/drama-lab/projects/[id]/export`、`/api/drama-lab/projects/import` | `drama-lab-project-archive` | 项目 JSON + ZIP 媒体；导入重映射业务 ID、清除旧任务引用，失败回滚并清理已写媒体 |

详细实现和人工验收项见 [短剧实验室 Phase 3 交付报告](docs/superpowers/reports/2026-09-02-drama-lab-phase-3.md)。

## 常见二次开发落点

| 目标 | 必改位置 | 同步检查 |
| --- | --- | --- |
| 新增普通页面 | `web/src/app/<route>/page.tsx`，复用 `components` | 元数据、导航、登录边界、移动端 |
| 新增用户 API | `web/src/app/api/<domain>/route.ts` + `lib/server/<domain>-service.ts` | `getCurrentUser`、所有权、限流、Client 类型、测试 |
| 新增管理员 API 和权限 | Route + [admin-permissions.ts](web/src/lib/admin-permissions.ts) + 后台菜单/组件 | `hasAdminPermission`、审计日志、不能只靠前端隐藏 |
| 新增模型渠道 | 管理后台 Channel 配置、协议定义、Logical Model Router、Provider Runtime | API Key 加密、能力约束、健康检查、代理安全 |
| 新增生成任务类型 | `*-task-config/runtime/store/refund` + 通用 Scheduler/Store + Worker 执行分支 | 状态机、租约、并发、积分、取消、恢复、媒体持久化 |
| 新增 PostgreSQL Repository 操作 | `database/*-repository.ts` + Schema/Mapper | 参数化 SQL、事务、迁移、file Provider 兼容 |
| 接入 COS/OSS/MinIO | 后台“外部存储”填 S3 Endpoint、Region、Bucket、密钥 | CORS/Endpoint、Path-style、连接测试、读写与迁移；通常无需改代码 |
| 修改套餐、积分或支付逻辑 | Auth 权益、Points Wallet、Billing/Payment Service | 金额精度、幂等、事务、退款、Webhook、审计 |
| 修改 Worker 调度和恢复 | Scheduler、Store、Recovery Service、Worker 脚本、维护 Route | 租约竞争、重试退避、心跳、重复执行、退款 |
| 新增远程环境变量 | `.env.example`、读取代码、Compose 传递、部署文档 | 默认值、是否需要 app/worker、密钥日志、重建或仅重启 |

## 修改风险与测试范围

| 风险级别 | 典型修改 | 最低测试 |
| --- | --- | --- |
| 低 | 文案、无逻辑样式、独立文档 | 目标页面检查、`git diff --check` |
| 中 | 页面交互、单域 API、普通 Repository 查询 | 相关 Vitest、`pnpm typecheck`、接口正反例 |
| 高 | 认证、管理员权限、积分、支付、生成状态机、媒体删除、Schema | 相关单测和集成测试、全量 `pnpm test`、typecheck、Docker build、关键人工流程 |
| 生产关键 | Compose、密钥、数据库迁移、对象存储切换、恢复流程 | 备份、`docker compose config --quiet`、隔离环境恢复演练、健康检查、回滚验证 |

共同检查项：

- API 是否在认证前读取或改变了敏感数据。
- 动态 ID 是否验证所有权或管理员职责权限。
- 外部 URL 是否经过安全出站校验，避免 SSRF。
- 积分、订单、Webhook 和退款是否具备事务与幂等性。
- 媒体删除是否先检查引用，迁移是否先登记成功再删本地文件。
- Worker 重试是否可能重复扣费、重复提交或覆盖成功结果。
- PostgreSQL 和 `file` Provider 的行为差异是否有意且有测试。

## 相关文档

```mermaid
flowchart LR
    Local["本地 develop 与测试"] --> GitHub["私人仓库 origin/develop"]
    GitHub --> Actions["GitHub Actions staging-image"]
    Actions --> Registry["GHCR sha-<commit>"]
    Registry --> Remote["/opt/vozeb-pro/staging"]
    Remote --> Compose["Docker Compose"]
    Compose --> App["app：127.0.0.1:3001"]
    Compose --> Worker["generation-worker"]
    Compose --> PG[("postgres")]
    App --> Data[("媒体持久卷")]
    PG --> PGData[("数据库持久卷")]

    classDef source fill:#DBEAFE,stroke:#1D4ED8,stroke-width:2px,color:#172554
    classDef artifact fill:#FEF3C7,stroke:#B45309,stroke-width:2px,color:#451A03
    classDef runtime fill:#DCFCE7,stroke:#15803D,stroke-width:2px,color:#14532D
    classDef data fill:#F3E8FF,stroke:#7E22CE,stroke-width:2px,color:#3B0764
    class Local,GitHub,Actions source
    class Registry artifact
    class Compose,App,Worker runtime
    class PG,Data,PGData data
```

- [VOZEB-PRO 接口索引](VOZEB-PRO-接口索引.md)：当前源码 Route 文件逐项权限、服务和边界。
- [VOZEB-PRO 更新与部署流程](VOZEB-PRO-更新部署流程.md)：本地验证、develop 推送、测试镜像、远程 Compose 更新与健康检查。
- [README](README.md)：产品能力、安装方式和上游项目说明。
- [项目结构与流程](docs/content/docs/overview/project-structure.mdx)：上游维护的结构说明。
- [配置说明](docs/content/docs/overview/configuration.mdx)：环境变量和后台配置。
- [Docker 部署](docs/content/docs/overview/docker.mdx)：官方 Compose 部署说明。


### 多角度练习工作台与历史（2026-11-26）

- `/practice/multi-angle`：桌面首屏为等大的操作台和结果区，加独立滚动的右侧历史栏。取景、示例、拖放和粘贴入口位于左侧主体画面内，实时取景位于操作画面右上角，结果卡内箭头切换图片与下方提示词。未上传时仍展示工作台，上传和示例入口置于左侧主体画面内；历史仍在右侧，窄屏通过顶部入口打开历史。
- `/api/practice/sessions?history=multi-angle`：按学校和用户查询完整批次，使用 `practice_sessions.input_json.multiAngle` 存储界面快照，不进入生成请求。查看历史不会发起生成。

### 无限练习工作台（2026-09-08）

- 首页「累计练习」从 `GET /api/practice/stats` 读取当前账号在当前学校的总数。普通练习沿用会话计数，多角度按成功批次、剧情推演按已出图草稿、3D 导演台按成功保存的截图批次各计一次。反推成功按分析记录计一次，三种独立生图工具按成功任务计数。
- 表情参考、局部编辑、AI 扩图的成功日志写入 `generation_logs.practice_image_tool` 和既有 `school_id`，任务清理后可继续统计。旧数据在仍有可识别任务和学校关联时补入，3D 导演台旧截图没有批次记录。
- `web/src/app/(user)/practice/components/practice-module-workbench.tsx`：六模块共用桌面输入/结果双栏，窄屏上下排列，使用平台主题。
- `practice-character-panel.tsx`：主形象/多视图按选中模型和 workflowCode 独立选择参数及默认尺寸，不合并两条 Schema。
- `practice-media-input.tsx`、`practice-prompt-editor.tsx`：复用真实素材上传与后台默认文本模型提示词优化；优化结果可编辑，不自动提交生成。
- `/api/practice/modules`：workflowOptions 携带对应工作流的公开 inputSchema；角色模型选项携带自身工作流列表；自动内部模型展示渠道与能力名称，不冒充某一工作流。


### RunningHub 无限练习最小闭环（2026-09-10）

- RunningHub 只服务无限练习：渠道归一化固定 `purpose=open-source-practice`、`models=[]`，不再有上游模型目录、逻辑模型绑定或 `practiceWorkflowModels`；`runninghub-practice-routing.ts` 已删除，`/api/admin/settings` 忽略客户端提交的旧绑定字段。
- 后台减法：渠道表单只有名称、Base URL、API Key、启用；工作流编辑器不再展示创建/查询路径、任务 ID/状态/结果字段和请求模板，这些由 `normalizeRunningHubWorkflowConfig` 按 Demo 固定协议填充。
- 启用硬门槛：`setWorkflowEnabled` 要求渠道已启用、已拉取 API JSON、输入/节点/输出映射非空、最近测试成功且 fingerprint 与当前配置一致；`copyWorkflowVersion` 拒绝 `activateVersion`，新版本必须重新测试。
- 运行链路：`resolvePracticeGenerationCandidates`（[runninghub-workflow-runtime.ts](web/src/lib/server/runninghub-workflow-runtime.ts)）是图片/视频/音频/文本任务 Route 的统一候选入口——正式生产走逻辑模型；练习图片/视频/音频只按精确 `workflowCode` 选启用工作流，不回退普通模型；练习文本（剧本）继续走练习用途逻辑模型。`/api/practice/modules` 的 `models` 只是由启用工作流即时投影的兼容 DTO。
- 系统代理：`/api/ai/system/[channelId]` 对练习工作流按 workflowKey/workflowCode 解析固定端点并放行，不再要求 `channel.models` 或逻辑模型绑定，但仍校验请求能力与工作流能力一致。
- 回归：`runninghub-workflow-runtime.test.ts` 覆盖七条 Demo 工作流按 workflowCode 精确路由；`runninghub-demo-workflow-e2e-contract.test.ts` 断言 Workflow ID、nodeInfoList 与输出类型；e2e `admin-runninghub-workflow-discovery.spec.ts` 覆盖“拉取 → 测试 → 启用 → 修改后 409”。

### 无限练习参数与 Demo 页面对齐（2026-09-10）

- `/api/practice/modules` 新增 `sizeOptions`（`{ key, label, width, height }`，label 如 `16:9 · 1280×720`）和 `durationOptions`（视频 5/8/10 秒）：优先使用工作流 `generationSizeOptions`（跳过 disabled），没有时沿用 Demo `index.html` 的“尺寸比例”默认项；场景 `outputPreset` 投影为 enum（`2048 x 1024` / `4096 x 2048`）。规则见 [practice-module-service.ts](web/src/lib/server/practice-module-service.ts) 的 `practiceSizeOptions`。
- 练习前端 `practice-panel-types.tsx` 提供 `PracticeSizeField` / `PracticeDurationField`，角色/道具/分镜图/分镜视频面板用下拉代替裸 `width/height/duration` 数字框；没有预设时保持原数字框。
- 自建 blue-cloud 视频沿用自定义渠道配置的成功码和任务 ID 路径，按提交/详情端点契约映射 [参考素材和音频水印](web/src/lib/server/custom-video-request.ts)，[轮询](web/src/lib/server/video-task-runtime.ts)使用固定 POST 路径和原任务 ID；未变更用户 API 或数据库表结构。
- 天翼云 Seedance 2.0 参考视频：[`tokenhub-reference-video`](web/src/lib/server/tokenhub-reference-video.ts) 在本地任务和上游提交前读取实测规格，返回确认请求；用户同意后转临时副本、复检、用签名 URL 提交。其他渠道与素材类型保持原流程。
- 练习会话派发时图片/视频任务也携带 `input`（工作流参数）；`image-tasks` 只对受信任练习请求接收并持久化为 `ImageTask.workflowInput`，提交 RunningHub 时并入 `businessInput`；`video-generation-tasks` 把练习 `input` 合并进 `raw` 后再构造工作流 payload。此前图片/视频任务会丢弃练习选择的尺寸，始终使用工作流默认宽高。
- 提示词优化（`/api/agent/prompt-optimization`）在没有正式生产默认文本模型时回退到无限练习默认文本模型；两者都缺失才返回 503。

### 无限练习查询与历史恢复（2026-09-08）

- `/practice/storyboard` 提供镜头衔接和故事推演。`/api/practice/storyboard` 按用户与学校保存草稿及历史，解析和编排复用 `/api/text-tasks`，确认提示词后逐板通过 `/api/image-tasks` 提交双图编辑任务。

- 图片 `image-task-custom.ts`、视频 `video-task-runtime.ts`、音频 `audio-task-runtime.ts` 的 RunningHub 官方查询复用 `queryRunningHubTask`，POST body 传 taskId，系统代理注入渠道 apiKey；继续原站内代理鉴权，不重新创建任务。
- `practice-module-workbench.tsx` 分离目录/历史读取与选中任务查询；按稳定 sessionId 恢复结果，URL切换不卸载输入表单，历史支持加载更多。
- 视频输入增加已完成配音选择及去配音入口；配音使用六维情绪滑杆，主文本对应首行的参考音色与情绪一起提交。


## 2026-09-12 练习字段传递修复

练习 Session 创建及重试向生成任务传递服务端 schoolId；项目 Identity / 列表查询支持 schoolId，保留旧 owner 项目。Schema 仅幂等新增 canvas_projects、drama_projects 的可空学校字段。详细边界见 `docs/incidents/2026-09-12-staging-ci-repair.md`。

### 局部编辑练习回看（2026-11-26）

- `/practice/reverse-prompt` 在三栏工作台左栏提供历史抽屉入口。历史通过 `GET /api/practice/reverse-prompt/history` 和 `GET /api/practice/reverse-prompt/history/[id]` 按学校/账号只读查询；`practice_reverse_prompt_history` 和 `generation_tasks` 终态触发器保存分析与最近成功试生成快照，媒体保留与删除纳入既有素材引用流程。试生成请求仍只发文字。
- 五项独立 AI 练习由服务端标记用途，按视觉输入、文生图、参考图编辑或原生蒙版能力从无限练习池随机路由，局部修改独立识别 MiniMax H3 和千问 2.1 的参考图编辑协议：提交原图与黑白引导，再在图片任务落盘前用原图恢复蒙版外像素；不把参考图能力等同于原生蒙版。AI 扩图另校验比例与分辨率。多角度首次生成和会话重试共用该规则，短剧工作流保持独立。
- `/practice/local-edit` 通过 `GET /api/practice/image-tools` 获取当前学校内本人最近 5 条成功的局部编辑，沿用生成任务保留周期；查询在截取前筛选练习档案、工具、学校、所有者、状态和过期时间。
- `/practice/expression-reference` 通过 `GET /api/practice/image-tools?history=expression-reference` 读取当前学校内本人的表情练习快照，复用生成任务保留周期；提交由服务端根据已验证的框选和情绪设置组装业务提示词。
- `/practice/ai-outpainting` 替换练习首页超分卡片（保留旧超分页面），用 `/api/practice/image-tools` 提交蒙版扩图与查阅本人当前学校的历史；结构化提示词与任务使用同一份指令，扩图成品在图片任务落盘前校验输出尺寸及新增区域是否留空，然后恢复原图区域。
- `/practice/image-lighting` 每次进入或刷新时显示空白工作区。在新建工作区上传原图并调整光位、亮度、光色、轮廓光、风格和光影描述，经 `/api/practice/image-tools` 校验后由支持参考图的练习图片模型执行单图编辑。原图和参数写入图片任务，打光历史按本人及当前学校展示任务状态、只读参数与结果。切换记录或离开时，已入队任务由后台继续执行。提交回执丢失时从历史查看已入队的任务，下一次生成从「新建打光」开始。结果沿用图片生成资产与外部存储配置，完成记录计入练习统计。
- `practice-local-edit-learning.tsx` 展示历史、选区与教学提示词；工作台按任务绑定原图、蒙版和成品。查看历史、填回提示词或恢复设置都不会自动发起生成或写入素材库。
- 局部编辑的 MiniMax H3 / 千问 2.1 参考引导成品允许原图与上游栅格之间的像素取整误差，继续拒绝不同画幅，并逐像素恢复选区外原图。扩图在原生蒙版之外，可使用具备两张参考图及显式尺寸模板的同系列练习渠道；单独发送等尺寸扩图画布与引导，校验补全后按所选尺寸还原原图位置。

- 局部编辑绘制面使用 `render=canvas` 读取未经 WebP 缩略的原图。画布像素尺寸与解码后的原图一致，可视区与实际图片对齐；原图未加载完禁止绘制及提交。普通媒体展示仍走缩略预览，服务端仍严格校验原图与蒙版的像素尺寸。

- 局部编辑宽屏按输入、结果、历史三栏排列；窄屏历史移到结果下方，始终独立于输入草稿。

### 视频反推提示词

- `/practice/video-reverse-prompt` 复用参考素材上传及当前存储配置。用户通过 `/api/practice/video-reverse-prompt` 提交和查询本人当前学校的任务。
- 文本 Worker 从已登记的素材读取视频，用 FFmpeg 识别切镜和抽取关键帧，再调用练习图片理解模型。按原片时间范围校验逐镜结果，镜头分析保存在 `generation_tasks`，沿用其保留期限。累计练习从成功的 `generation_logs` 统计。
- 已保存上游任务 ID 的异步分析超出自动查询时间后，历史记录保留「待检查」状态。页面通过 `POST /api/text-tasks/[id]` 检查原任务。
