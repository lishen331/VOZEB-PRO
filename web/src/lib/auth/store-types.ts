export type UserRole = "admin" | "user";
export type UserStatus = "active" | "disabled";
export type { AdminPermission } from "@/lib/admin-permissions";
import type { AdminPermission } from "@/lib/admin-permissions";
import type { GlobalAiOpcPresetId } from "@/lib/globalaiopc-catalog";
import type { RegistrationPolicyConsent } from "@/lib/registration-consent";
import { VOZEB_QQ_GROUP_URL } from "@/constant/community";
import type { SystemChannelPurpose } from "@/lib/practice-domain";
import type { FeatureModuleSettings } from "@/lib/feature-modules";
import type { VoiceCustomizationConfig } from "@/lib/custom-voice-config";

export type ApiCallFormat = "openai" | "gemini";
export type SystemChannelProtocol =
    | "auto"
    | "agnes"
    | "openai"
    | "yumeng"
    | "gemini"
    | "sub2api"
    | "newapi"
    | "vozeb-recommended"
    | "globalaiopc"
    | "seedance"
    | "modelbay-seedance"
    | "tuzi-seedance"
    | "mohui-seedance"
    | "wcapis-gpt-image"
    | "wcapis-nano-image"
    | "wcapis-seedance"
    | "modelbay-image-task"
    | "tuzi-image-task"
    | "tuzi-midjourney"
    | "tuzi-suno"
    | "qwen-tts"
    | "stable-diffusion"
    | "volcengine-video"
    | "seedance-special"
    | "runninghub"
    | "custom"
    | "compatible";
export type SystemChannelAuthMode = "none" | "bearer" | "x-api-key" | "custom-header";

export type SystemChannelModelConfig = {
    capability: LogicalModelCapability;
    source?: "manual" | "provider" | "official" | "health";
    apiFormat?: ApiCallFormat;
    protocol?: SystemChannelProtocol;
    createPath?: string;
    editPath?: string;
    imageToVideoPath?: string;
    queryPath?: string;
    /** 该模型的任务查询 HTTP 方法；不声明则沿用渠道级设置，再缺省为 GET。 */
    queryMethod?: "GET" | "POST";
    /** POST 查询的请求体模板，支持 `{{taskId}}`。 */
    queryBodyTemplate?: string;
    /** 该模型声明的成功码；不声明则沿用渠道级设置。 */
    successCodes?: string[];
    cancelPath?: string;
    cancelMethod?: "POST" | "DELETE";
    requestTemplate?: string;
    /**
     * Some image upstreams take a different body for edits than for generation
     * (MiniMax sends reference images as `images:[{image_url}]` on `/images/edits`).
     * When set, edit tasks render this template instead of `requestTemplate`.
     */
    editRequestTemplate?: string;
    taskIdField?: string;
    resultField?: string;
    statusField?: string;
    durationRange?: string;
    referenceRule?: string;
    /** Whether a text model accepts an image as part of its input content. */
    supportsImageInput?: boolean;
    supportsReferenceImage?: boolean;
    supportsReferenceVideo?: boolean;
    supportsReferenceAudio?: boolean;
    /**
     * Some upstreams reject a request that mixes keyframes (`image_url`/`end_image_url`)
     * with multi-image references (`image_urls`). Setting this makes the video request
     * send exactly one of the two groups, chosen by what the task actually carries.
     */
    referenceModeExclusive?: boolean;
    imageResponseFormat?: "url" | "b64_json";
    streaming?: SystemChannelStreamingConfig;
};

export type SystemChannelStreamingConfig = {
    enabled?: boolean;
    path?: string;
    format?: "sse" | "ndjson";
};

export type RunningHubWorkflowBusinessCode = "script" | "storyboard-image" | "storyboard-video" | "dubbing" | "music" | "canvas" | "drama";
export type RunningHubWorkflowCode = string;
export type RunningHubWorkflowAdapterType = "character-main-view" | "character-multi-view" | "scene-main-view" | "prop-main-view" | "storyboard-shot" | "storyboard-dialogue-audio" | "storyboard-shot-video" | "generic";
export type RunningHubGenerationSizeOption = {
    key: string;
    label: string;
    width?: number;
    height?: number;
    value?: string;
    disabled?: boolean;
};
export type PracticeWorkflowModelBindings = Partial<Record<RunningHubWorkflowBusinessCode, string[]>>;

/**
 * 练习模型池按能力分成五个池子，与「默认模型」的五个字段一一对应。
 * vision 是 text 的子集：只收支持图片输入的文本模型。
 */
export type PracticePoolKind = "text" | "vision" | "image" | "video" | "audio";

export type PracticeModelPoolConfig = {
    /**
     * 旧的平面池，保留用于向后兼容。pools 里没有配置某个池时回退到这里。
     * - true: 显式加入池子
     * - false: 显式排除
     * - undefined: 未配置(回退到默认包含)
     */
    models?: Record<string, boolean>;

    /** 五个能力池，各自独立勾选，键为上游模型名(小写)。 */
    pools?: Partial<Record<PracticePoolKind, Record<string, boolean>>>;

    /**
     * 配置版本,用于未来迁移。
     */
    version?: number;
};
export type PracticeModuleVisibility = {
    canvas: boolean;
    drama: boolean;
    character: boolean;
    scene: boolean;
    prop: boolean;
    "storyboard-image": boolean;
    "storyboard-video": boolean;
    dubbing: boolean;
};
export type RunningHubWorkflowInputField = {
    key: string;
    label: string;
    type: "text" | "textarea" | "image" | "images" | "video" | "audio" | "number" | "enum" | "boolean";
    required: boolean;
    options?: string[];
    defaultValue?: string | number | boolean | null;
    description?: string;
    placeholder?: string;
    sampleValue?: string | number | boolean | null;
    maxLength?: number;
    min?: number;
    max?: number;
    uploadPolicy?: "IMAGE" | "VIDEO" | "AUDIO";
    group?: string;
    order?: number;
    widget?: string;
};
export type RunningHubNodeMapping = {
    paramKey: string;
    nodeId: string;
    fieldName: string;
    valueType: "STRING" | "NUMBER" | "BOOLEAN" | "JSON";
    source: "INPUT" | "INPUT_OR_DEFAULT";
    inputKey: string;
    defaultValue?: string | number | boolean | null;
    description?: string;
};
export type RunningHubOutputMapping = {
    key: string;
    label: string;
    nodeId?: string;
    assetType: "IMAGE" | "VIDEO" | "AUDIO" | "TEXT";
    required: boolean;
    primary?: boolean;
    matchMode?: "FIRST" | "BY_NODE_ID" | string;
    mirrorToOss?: boolean;
};
export type RunningHubWorkflowConfig = {
    workflowKey: string;
    workflowName: string;
    businessCode: RunningHubWorkflowBusinessCode;
    capability: LogicalModelCapability;
    providerType: "runninghub";
    channelId: string;
    workflowId: string;
    version: number;
    enabled: boolean;
    createPath: string;
    queryPath: string;
    taskIdField: string;
    statusField: string;
    resultField: string;
    requestTemplate: string;
    inputSchema: RunningHubWorkflowInputField[];
    nodeMappings: RunningHubNodeMapping[];
    outputMappings: RunningHubOutputMapping[];
    workflowCode?: RunningHubWorkflowCode;
    workflowApiJson?: string;
    generationSizeOptions?: RunningHubGenerationSizeOption[];
    remark?: string;
    source?: string;
    sourceVersion?: string;
    adapterType?: RunningHubWorkflowAdapterType;
    adapterVersion?: number;
    /** New or edited configs must pass a successful sample test before enable. */
    testRequired?: boolean;
    workflowJsonFingerprint?: string;
    lastTestConfigFingerprint?: string;
    timeoutSeconds?: number;
    runOptions?: Record<string, string | number | boolean | null>;
    lastTestAt?: string;
    lastTestResult?: "success" | "failed";
    lastTestError?: string;
};

export type SystemChannelAdvancedConfig = {
    protocol: SystemChannelProtocol;
    authMode?: SystemChannelAuthMode;
    authHeader?: string;
    authPrefix?: string;
    documentationUrl?: string;
    globalAiOpcPreset?: GlobalAiOpcPresetId;
    globalAiOpcPresets?: GlobalAiOpcPresetId[];
    textModel: string;
    imageModel: string;
    videoModel: string;
    createPath: string;
    editPath?: string;
    imageToVideoPath?: string;
    queryPath: string;
    /**
     * 任务查询的 HTTP 方法。**不声明即 GET**，存量渠道行为不变。
     * 少数网关（如自建 blue-cloud）只接受 POST body 里的 taskId，GET 返回 500。
     */
    queryMethod?: "GET" | "POST";
    /** POST 查询时的请求体模板，支持 `{{taskId}}` 占位。缺省 `{"taskId":"{{taskId}}"}`。 */
    queryBodyTemplate?: string;
    /**
     * 渠道声明的成功码（如 `["1"]`）。命中即判定成功并短路，不走默认白名单。
     * **不声明即沿用现有白名单**，存量渠道行为不变。
     */
    successCodes?: string[];
    cancelPath?: string;
    cancelMethod?: "POST" | "DELETE";
    requestTemplate: string;
    /** Channel-level fallback for the per-model edit template; see `SystemChannelModelConfig.editRequestTemplate`. */
    editRequestTemplate?: string;
    taskIdField?: string;
    resultField: string;
    statusField: string;
    durationRange: string;
    referenceRule: string;
    supportsReferenceImage: boolean;
    supportsReferenceVideo: boolean;
    supportsReferenceAudio: boolean;
    modelCatalogPaths?: string[];
    modelCapabilities?: Record<string, LogicalModelCapability>;
    modelConfigs?: Record<string, SystemChannelModelConfig>;
    operationConfigs?: Partial<Record<LogicalModelCapability, SystemChannelModelConfig>>;
    workflowConfigs?: Record<string, RunningHubWorkflowConfig>;
    imageResponseFormat?: "url" | "b64_json";
    streaming?: SystemChannelStreamingConfig;
    requestIdHeader?: string;
    // D6 步骤6：按"上游请求 ID"追回任务的查询路径模板，与按任务 ID 查询的 queryPath 并列、语义不同。
    // 用于上游已接单并回显请求 ID、但本地没有任务 ID 的场景。含 {{requestId}} 占位符，
    // 渲染规则同 queryPath 的 {{taskId}}。
    //
    // 这是本功能的渠道开关：**未声明即关闭**，恢复接口行为与改动前完全一致（直接 409）。
    // 只有实际支持按请求 ID 查询、且已人工验证过的渠道才应配置。不要对未验证渠道默认开启。
    requestIdQueryPath?: string;
    contextWindowTokens?: number;
    voiceCustomization?: VoiceCustomizationConfig;
};

export type LegacyUserQuota = {
    imageDaily: number;
    videoDaily: number;
    textDaily: number;
    audioDaily: number;
};

export type ModelPointCosts = Record<string, number>;
export type PointUsageKind = "api" | "image" | "video" | "audio" | "text";

export type SystemModelChannel = {
    id: string;
    name: string;
    baseUrl: string;
    apiKey: string;
    webhookSecret?: string;
    apiFormat: ApiCallFormat;
    models: string[];
    /** 正式生产启用。 */
    enabled: boolean;
    /** 无限练习启用。未设置时回落 enabled，保持存量渠道行为不变。 */
    practiceEnabled?: boolean;
    purpose?: SystemChannelPurpose;
    advancedConfig?: SystemChannelAdvancedConfig;
    hasApiKey?: boolean;
    clearApiKey?: boolean;
    hasWebhookSecret?: boolean;
    clearWebhookSecret?: boolean;
};

export type LogicalModelCapability = "text" | "image" | "video" | "audio";

export type LogicalModelCapabilityProfile = {
    supportsImageInput?: boolean;
    supportsReferenceImage?: boolean;
    supportsReferenceVideo?: boolean;
    supportsReferenceAudio?: boolean;
    supportsAudioGeneration?: boolean;
    maxReferenceImages?: number;
    aspectRatios?: string[];
    resolutions?: string[];
    durationSeconds?: number[];
    minDurationSeconds?: number;
    maxDurationSeconds?: number;
    maxBatchSize?: number;
    /**
     * How the upstream treats the aspect ratio when the request carries keyframes.
     * `adaptive_in_keyframe` means the ratio is decided by the input frames, so the
     * request must send `adaptive` instead of the user's picked ratio (MiniMax H3).
     */
    videoRatioMode?: "adaptive_in_keyframe";
    /**
     * The upstream rejects keyframes (`first_frame`/`last_frame`) mixed with reference
     * materials (`reference_image`/`reference_video`/`reference_audio`). Only the family
     * the task actually carries may be sent.
     */
    keyframeReferenceExclusive?: boolean;
    /** Prompt-expansion levels the upstream accepts, e.g. `disabled` / `balanced` / `quality`. */
    promptExpansionModes?: string[];
    /** Reference audio may drive a cloned voice / spoken line, not just background sound. */
    supportsVoiceReference?: boolean;
    supportsAsync?: boolean;
    supportsCancel?: boolean;
    supportsWebhook?: boolean;
    /** Force HTTP/1.1 only for this logical-model/channel binding. */
    http1Compatibility?: boolean;
    timeoutMs?: number;
    concurrencyLimit?: number;
    requestsPerMinute?: number;
    burstLimit?: number;
    unitCost?: number;
    unitCostCurrency?: string;
};

export type LogicalModelBinding = {
    id: string;
    channelId: string;
    upstreamModel: string;
    enabled: boolean;
    priority: number;
    weight?: number;
    capabilityProfile?: LogicalModelCapabilityProfile;
};

export type LogicalModel = {
    id: string;
    name: string;
    capability: LogicalModelCapability;
    enabled: boolean;
    bindings: LogicalModelBinding[];
};

export type SystemDefaultModels = {
    imageModel: string;
    videoModel: string;
    textModel: string;
    /** Text-capability model that can accept an image input for Canvas analysis. */
    visionModel?: string;
    audioModel: string;
};

export type AgentSkillWorkspace = "image" | "video" | "canvas" | "drama";
export type AgentSkillMediaKind = "text" | "image" | "video" | "audio";
export type AgentSkillCapability = {
    inputs: AgentSkillMediaKind[];
    outputs: AgentSkillMediaKind[];
};

export type AgentSkill = {
    id: string;
    name: string;
    description: string;
    plannerSummary?: string;
    instructions: string;
    enabled: boolean;
    keywords: string[];
    workspaces?: AgentSkillWorkspace[];
    capabilities?: AgentSkillCapability[];
    action?: "generate" | "edit";
    requiresReference?: boolean;
    defaultConfig?: Record<string, string | number | boolean>;
    sourceUrl?: string;
    sourceRepository?: string;
    sourcePath?: string;
    sourceVersion?: string;
    sourceCommit?: string;
    sourceContentHash?: string;
    license?: string;
};

export type GenerationConcurrencySettings = {
    agent: number;
    image: number;
    video: number;
    audio: number;
    text: number;
    render: number;
};

export type GenerationDefaultSettings = {
    canvasImageCount: number;
    imageSize: string;
    imageQuality: string;
    imageCount: number;
    videoQuality: string;
    videoSeconds: number;
    audioVoice: string;
    audioFormat: string;
    /**
     * Legacy Short Drama Lab controls retained in the global settings JSON
     * during migration. Generic image/video task routes intentionally ignore
     * these fields; the compatibility admin API still exposes their old names.
     */
    dramaMaxBatchSize?: number;
    dramaImageTimeoutSeconds?: number;
    dramaVideoTimeoutSeconds?: number;
};

export type GenerationPointMultipliers = {
    imageQuality: Record<string, number>;
    /** 清晰度倍率（1k/2k/4k），与画质倍率相乘。 */
    imageResolution?: Record<string, number>;
    videoQuality: Record<string, number>;
    videoSeconds: Record<string, number>;
};

export type GenerationCostControlSettings = {
    maxPointsPerTask: number;
    dailyUserPointSpend: number;
    dailyTotalPointSpend: number;
    /** needs_review 任务超过 2 小时无人工处理时，是否自动判定失败并退款。默认关闭。 */
    needsReviewAutoRefundEnabled: boolean;
};

export type DataLifecycleSettings = {
    cleanupExpiredSessions: boolean;
    cleanupExpiredEmailCodes: boolean;
    cleanupExpiredGenerationTasks: boolean;
    cleanupExpiredTemporaryMedia: boolean;
    maintenanceBatchSize: number;
};

export type EntitlementPlanLimits = {
    dailyPointSpend: number;
    dailyApiCalls: number;
    dailyImages: number;
    dailyVideos: number;
    dailyAudio: number;
    dailyText: number;
};

export type EntitlementPlan = {
    id: string;
    name: string;
    enabled: boolean;
    dailyPoints: number;
    limits: EntitlementPlanLimits;
    features: string[];
};

export type EntitlementSettings = {
    enabled: boolean;
    defaultPlanId: string;
    plans: EntitlementPlan[];
};

export type CdkStatus = "active" | "disabled";

export type PublicCdkRedemption = {
    userId: string;
    accountId?: string;
    username: string;
    displayName: string;
    redeemedAt: string;
};

export type PublicCdkCode = {
    id: string;
    codePreview: string;
    code?: string;
    points: number;
    maxRedemptions: number;
    redeemedCount: number;
    redemptions: PublicCdkRedemption[];
    status: CdkStatus;
    note: string;
    expiresAt?: string;
    createdAt: string;
    updatedAt: string;
};

export type CreatedCdkCode = PublicCdkCode & {
    code: string;
};

export type StoredCdkRedemption = {
    userId: string;
    redeemedAt: string;
};

export type StoredCdkCode = Omit<PublicCdkCode, "redemptions"> & {
    codeHash: string;
    redemptions: StoredCdkRedemption[];
};

export type PublicAnnouncement = {
    id: string;
    title: string;
    content: string;
    enabled: boolean;
    popupHome: boolean;
    popupAfterLogin: boolean;
    startsAt?: string;
    endsAt?: string;
    createdAt: string;
    updatedAt: string;
};

export type AnnouncementPageInput = {
    page?: number;
    pageSize?: number;
};

export type AnnouncementPage = {
    items: PublicAnnouncement[];
    total: number;
    page: number;
    pageSize: number;
};

export type LoginPageSettings = {
    heroVideoUrl: string;
    heroPosterUrl: string;
    jointBrandUrl: string;
    slogan: string;
    platformName: string;
    footerOrganization: string;
    servicePhone: string;
    serviceHours: string;
};

export type SiteSettings = {
    title: string;
    logoUrl: string;
    iconUrl: string;
    seoTitle: string;
    seoDescription: string;
    seoKeywords: string;
    footerCopyright: string;
    termsUrl: string;
    termsVersion: string;
    privacyUrl: string;
    privacyVersion: string;
    loginPage: LoginPageSettings;
    friendLinks: SiteFriendLink[];
    socials: SiteSocialSettings;
};

export type SiteFriendLink = {
    id: string;
    label: string;
    url: string;
    enabled: boolean;
};

export type SiteSocialKey = "email" | "telegram" | "x" | "instagram";

export type SiteSocialSettings = Record<
    SiteSocialKey,
    {
        enabled: boolean;
        label: string;
        url: string;
    }
>;

export const DEFAULT_SITE_SOCIALS: SiteSocialSettings = {
    email: { enabled: true, label: "邮箱联系", url: "mailto:csyqlz@gmail.com" },
    telegram: { enabled: false, label: "Telegram", url: "" },
    x: { enabled: false, label: "X", url: "" },
    instagram: { enabled: false, label: "Instagram", url: "" },
};

export const DEFAULT_SITE_FRIEND_LINKS: SiteFriendLink[] = [
    { id: "vozeb-pro-home", label: "VOZEB PRO", url: "https://www.vozeb.com/", enabled: true },
    { id: "qq-vozeb-open-source", label: "VOZEB 开源交流 QQ 群", url: VOZEB_QQ_GROUP_URL, enabled: true },
    { id: "linux-do", label: "Linux.do", url: "https://linux.do/", enabled: true },
];

export type MailSettings = {
    provider: string;
    host: string;
    port: number;
    secure: boolean;
    username: string;
    password: string;
    fromEmail: string;
    fromName: string;
};

export type PublicUser = {
    id: string;
    accountId: string;
    username: string;
    email?: string;
    displayName: string;
    bio: string;
    avatarUrl?: string;
    role: UserRole;
    adminPermissions: AdminPermission[];
    adminMenuPermissions?: string[];
    status: UserStatus;
    planId: string;
    planName: string;
    hasActivePlan: boolean;
    pointsBalance: number;
    permanentPointsBalance: number;
    dailyPointsBalance: number;
    dailyPointsExpiresAt: string;
    mfaEnabled: boolean;
    createdAt: string;
    updatedAt: string;
    lastLoginAt?: string;
    /** Read-only tenant identity for platform user operations. */
    schoolName?: string;
};

export type PublicUserSummary = {
    total: number;
    active: number;
    disabled: number;
    admins: number;
    activeAdmins: number;
    usersWithPlan: number;
    totalPointsBalance: number;
};

export type StoredUser = Omit<PublicUser, "avatarUrl" | "planName" | "hasActivePlan" | "permanentPointsBalance" | "dailyPointsBalance" | "dailyPointsExpiresAt" | "mfaEnabled"> & {
    avatarStorageKey?: string;
    passwordHash: string;
    mfaSecretCiphertext?: string;
    mfaEnabledAt?: string;
    registrationConsent?: RegistrationPolicyConsent;
};

export type StoredSession = {
    id: string;
    userId: string;
    tokenHash: string;
    createdAt: string;
    expiresAt: string;
};

export type PublicPointRecord = {
    id: string;
    userId: string;
    type: "consume" | "refund" | "credit" | "admin-adjust";
    amount: number;
    balanceAfter: number;
    permanentAmount: number;
    dailyAmount: number;
    permanentBalanceAfter: number;
    dailyBalanceAfter: number;
    description: string;
    model?: string;
    idempotencyKey?: string;
    sourceRecordId?: string;
    sourceDate?: string;
    createdAt: string;
};

export type StoredPointRecord = PublicPointRecord & {
    requestFingerprint?: string;
};

export type StoredDailyPlanPointWallet = {
    userId: string;
    date: string;
    planId: string;
    assignmentId?: string;
    grantedPoints: number;
    remainingPoints: number;
    createdAt: string;
    updatedAt: string;
};

export type StoredQuotaUsage = {
    userId: string;
    date: string;
    usageKind: PointUsageKind;
    pointsSpent: number;
    units: number;
    updatedAt: string;
};

export type EmailCodePurpose = "register" | "email-change" | "password-reset";

export type StoredEmailCode = {
    id: string;
    purpose: EmailCodePurpose;
    email: string;
    userId?: string;
    codeHash: string;
    createdAt: string;
    expiresAt: string;
    consumedAt?: string;
    attempts?: number;
};

export type PracticeScriptSettings = {
    enabled: boolean;
    defaultModelId: string;
    fallbackModelId?: string;
    endpointId?: string;
    defaultLanguage: string;
    defaultFormat: "structured" | "fountain";
    enabledSkills: string[];
    enabledTools: string[];
    agentWorkflowVersion: number;
    writeConfirmation: "always" | "high-risk-only";
    creativeControlsEnabled: boolean;
};

export type AuthSettings = {
    settingsRevision?: number;
    site: SiteSettings;
    registrationEnabled: boolean;
    emailRegistrationEnabled: boolean;
    freeDailyPointsEnabled: boolean;
    freeDailyPoints: number;
    mail: MailSettings;
    allowUserApiConfig: boolean;
    modelPointCosts: ModelPointCosts;
    generationPointMultipliers: GenerationPointMultipliers;
    generationCostControl: GenerationCostControlSettings;
    dataLifecycle: DataLifecycleSettings;
    entitlements: EntitlementSettings;
    generationConcurrency: GenerationConcurrencySettings;
    generationDefaults: GenerationDefaultSettings;
    systemChannels: SystemModelChannel[];
    logicalModels: LogicalModel[];
    defaultModels: SystemDefaultModels;
    practiceDefaultModels: SystemDefaultModels;
    practiceWorkflowModels: PracticeWorkflowModelBindings;
    practiceModelPool?: PracticeModelPoolConfig;
    practiceModuleVisibility?: PracticeModuleVisibility;
    practiceScriptSettings: PracticeScriptSettings;
    agentSkills: AgentSkill[];
    /** Global enablement for built-in user-facing modules. */
    featureModules: FeatureModuleSettings;
    /** Voice customization pricing: CNY/USD exchange rate and points per CNY. pointsPerYuan=0 disables custom voice creation. */
    voicePricing: { usdToCny: number; pointsPerYuan: number };
};

export type AuthDatabase = {
    version: 1;
    nextUserAccountId: number;
    users: StoredUser[];
    sessions: StoredSession[];
    quotaUsage: StoredQuotaUsage[];
    pointRecords: StoredPointRecord[];
    dailyPlanPointWallets: StoredDailyPlanPointWallet[];
    emailCodes: StoredEmailCode[];
    cdkCodes: StoredCdkCode[];
    announcements: PublicAnnouncement[];
    settings: AuthSettings;
};
