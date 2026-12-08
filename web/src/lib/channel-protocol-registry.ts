import type { ApiCallFormat, LogicalModelCapability, SystemChannelAdvancedConfig, SystemChannelAuthMode, SystemChannelModelConfig, SystemChannelProtocol, SystemModelChannel } from "@/lib/auth/store-types";
import { inferModelCapability, normalizeModelId } from "@/lib/model-capability";
import { SEEDANCE_SPECIAL_MODELS } from "@/lib/seedance-special";
import { normalizeYumengModelCenterBaseUrl, YUMENG_DEFAULT_IMAGE_OPERATION, YUMENG_DEFAULT_VIDEO_OPERATION, YUMENG_MODEL_CENTER_BASE_URL, YUMENG_MODEL_CENTER_MODELS } from "@/lib/yumeng-model-center";

type ProtocolOperation = Omit<SystemChannelModelConfig, "capability" | "source" | "protocol" | "apiFormat"> & {
    capability: LogicalModelCapability;
};

export type ChannelProtocolDefinition = {
    id: SystemChannelProtocol;
    label: string;
    description: string;
    apiFormat: ApiCallFormat;
    authMode: SystemChannelAuthMode;
    defaultBaseUrl?: string;
    modelCatalogPaths: string[];
    capabilities: LogicalModelCapability[];
    operations: Partial<Record<LogicalModelCapability, ProtocolOperation>>;
    builtInModels?: ReadonlyArray<{ id: string; label: string; capability: LogicalModelCapability; operation?: ProtocolOperation }>;
    strict?: boolean;
    advanced?: boolean;
};

const openAiOperations: ChannelProtocolDefinition["operations"] = {
    text: { capability: "text", createPath: "/chat/completions", requestTemplate: '{"model":"{{model}}","messages":[{"role":"user","content":"{{prompt}}"}]}', resultField: "choices[0].message.content" },
    image: {
        capability: "image",
        createPath: "/images/generations",
        editPath: "/images/edits",
        requestTemplate: '{"model":"{{model}}","prompt":"{{prompt}}","size":"{{size}}","quality":"{{quality}}"}',
        resultField: "data[0].url / data[0].b64_json",
        referenceRule: "文生图使用 /images/generations；参考图编辑使用 /images/edits multipart/form-data。",
        supportsReferenceImage: true,
    },
    video: {
        capability: "video",
        createPath: "/videos",
        imageToVideoPath: "/videos",
        queryPath: "/videos/:task_id",
        requestTemplate: "multipart/form-data: model、prompt、seconds、size、input_reference",
        resultField: "/videos/:task_id/content",
        statusField: "status",
        referenceRule: "参考图使用 multipart/form-data 的单个 input_reference 文件字段。",
        supportsReferenceImage: true,
    },
    audio: { capability: "audio", createPath: "/audio/speech", requestTemplate: '{"model":"{{model}}","input":"{{prompt}}","voice":"alloy","response_format":"mp3"}', resultField: "binary" },
};

const agnesOperations: ChannelProtocolDefinition["operations"] = {
    text: { capability: "text", createPath: "/chat/completions", requestTemplate: '{"model":"{{model}}","messages":[{"role":"user","content":"{{prompt}}"}]}', resultField: "choices[0].message.content" },
    image: {
        capability: "image",
        createPath: "/images/generations",
        editPath: "/images/generations",
        requestTemplate: '{"model":"{{model}}","prompt":"{{prompt}}","size":"{{resolution}}","ratio":"{{ratio}}","image":{{images}}}',
        resultField: "data[0].url / data[0].b64_json",
        referenceRule: "Agnes 图片协议使用 JSON；参考图写入 image URL 数组；不发送 OpenAI quality 字段。",
        supportsReferenceImage: true,
    },
    video: {
        capability: "video",
        createPath: "/videos",
        queryPath: "/agnesapi?video_id=:task_id&model_name={{model}}",
        requestTemplate:
            '{"model":"{{model}}","prompt":"{{prompt}}","seconds":"{{seconds}}","mode":"{{mode}}","size":"{{size}}","aspect_ratio":"{{aspect_ratio}}","first_frame":"{{first_frame}}","last_frame":"{{last_frame}}","images":{{images}},"audios":{{audios}}}',
        resultField: "url",
        statusField: "status",
        referenceRule: "Agnes 视频协议使用 JSON；文生视频 mode=text，首尾帧 mode=keyframe，图片/音频参考 mode=reference。",
        supportsReferenceImage: true,
        supportsReferenceAudio: true,
    },
};

// New API routes Doubao/Seedance through its task-compatible JSON endpoint.
// This is a different contract from the OpenAI `/videos` multipart endpoint:
// New API converts the request to `/api/v3/contents/generations/tasks`.
const newApiDoubaoVideoOperation: ProtocolOperation = {
    capability: "video",
    createPath: "/video/generations",
    imageToVideoPath: "/video/generations",
    queryPath: "/video/generations/:task_id",
    requestTemplate:
        '{"model":"{{model}}","prompt":"{{prompt}}","duration":"{{duration}}","seconds":"{{seconds_string}}","ratio":"{{ratio}}","aspect_ratio":"{{aspect_ratio}}","image":"{{image}}","input_reference":"{{image}}","images":"{{images}}","content":"{{content}}","metadata":{"ratio":"{{ratio}}","aspect_ratio":"{{aspect_ratio}}","duration":"{{duration}}","resolution":"{{resolution}}","generate_audio":"{{generate_audio}}","watermark":"{{watermark}}"}}',
    resultField: "metadata.url",
    statusField: "status",
    durationRange: "4-15 秒，具体范围以模型文档为准",
    referenceRule: "New API Doubao 使用 JSON；参考图写入 images 数组，分辨率、比例和音频参数写入 metadata。",
    supportsReferenceImage: true,
};

const geminiVideoOperation: ProtocolOperation = {
    capability: "video",
    createPath: "/models/:model:predictLongRunning",
    imageToVideoPath: "/models/:model:predictLongRunning",
    queryPath: "/models/:model/operations/:task_id",
    requestTemplate:
        '{"instances":[{"prompt":"{{prompt}}","image":"{{image}}","lastFrame":"{{last_frame}}","referenceImages":"{{references}}"}],"parameters":{"durationSeconds":"{{duration}}","aspectRatio":"{{ratio}}","resolution":"{{resolution}}","generateAudio":"{{generate_audio}}"}}',
    resultField: "response.generateVideoResponse.generatedSamples[0].video.uri",
    statusField: "done",
    durationRange: "4、6、8 秒",
    referenceRule: "服务端将参考图片转为 inlineData；支持普通参考图、首帧和尾帧，不支持参考视频或参考音频。",
    supportsReferenceImage: true,
    supportsReferenceVideo: false,
    supportsReferenceAudio: false,
};

const seedanceOperation: ProtocolOperation = {
    capability: "video",
    createPath: "/contents/generations/tasks",
    imageToVideoPath: "/contents/generations/tasks",
    queryPath: "/contents/generations/tasks/:task_id",
    requestTemplate: '{"model":"{{model}}","content":"{{content}}","ratio":"{{ratio}}","resolution":"{{resolution}}","duration":"{{duration}}","generate_audio":true,"watermark":false}',
    resultField: "content.video_url",
    statusField: "status",
    durationRange: "4-15 秒，具体范围以模型文档为准",
    referenceRule: "图片、视频和音频使用 content 多模态数组；首帧与尾帧分别使用 first_frame、last_frame 角色；媒体必须使用上游可访问的 URL 或供应商素材 ID。",
    supportsReferenceImage: true,
    supportsReferenceVideo: true,
    supportsReferenceAudio: true,
};

const modelbayOfficialSeedanceVideoOperation: ProtocolOperation = {
    capability: "video",
    createPath: "/doubao/api/v3/contents/generations/tasks",
    imageToVideoPath: "/doubao/api/v3/contents/generations/tasks",
    queryPath: "/doubao/api/v3/contents/generations/tasks/:task_id",
    requestTemplate: '{"model":"{{model}}","content":"{{content}}","ratio":"{{ratio}}","resolution":"{{resolution}}","duration":"{{duration}}","generate_audio":"{{generate_audio}}","watermark":"{{watermark}}"}',
    resultField: "content.video_url",
    statusField: "status",
    durationRange: "4-30 秒（2.5）；4-15 秒（2/fast/mini）",
    referenceRule: "ModelBay official Seedance：真人素材先经 /doubao/api/v3/assets 入库，生成请求使用 asset://<asset_id>；只有 2.5 支持参考视频。",
    supportsReferenceImage: true,
    supportsReferenceVideo: true,
    supportsReferenceAudio: true,
};

const tuziSeedanceVideoOperation: ProtocolOperation = {
    capability: "video",
    createPath: "/v1/videos",
    imageToVideoPath: "/v1/videos",
    queryPath: "/v1/videos/:task_id",
    requestTemplate: '{"model":"{{model}}","content":"{{content}}","refer_model":"{{refer_model}}","ratio":"{{ratio}}","resolution":"{{resolution}}","duration":"{{duration}}","generate_audio":"{{generate_audio}}"}',
    resultField: "content.video_url / video_url",
    statusField: "status",
    durationRange: "4-30 秒（2.5）；4-15 秒（2.0）",
    referenceRule: "兔子 Seedance 真人素材先经 /v1/seedance/assets 上传并 POST /v1/seedance/assets/:id/compliance 审核，active 后使用 asset://；参考视频延展仅 2.5 支持。",
    supportsReferenceImage: true,
    supportsReferenceVideo: true,
    supportsReferenceAudio: true,
};

const mohuiSeedanceVideoOperation: ProtocolOperation = {
    capability: "video",
    createPath: "/v1/videos/generations",
    imageToVideoPath: "/v1/videos/generations",
    queryPath: "/v1/videos/generations/:task_id",
    requestTemplate: '{"model":"{{model}}","content":"{{content}}","ratio":"{{ratio}}","resolution":"{{resolution}}","duration":"{{duration}}","generate_audio":"{{generate_audio}}","watermark":false}',
    resultField: "content.video_url",
    statusField: "status",
    durationRange: "4-15 秒",
    referenceRule: "模汇 Seedance：真人参考图直接传公网 URL；素材库 ID 不可用于生成。2.5 不支持 480p，fast/mini 不支持 1080p。",
    supportsReferenceImage: true,
    supportsReferenceVideo: true,
    supportsReferenceAudio: true,
};

const seedanceSpecialOperation: ProtocolOperation = {
    capability: "video",
    createPath: "/v1/seedance-special/videos",
    imageToVideoPath: "/v1/seedance-special/videos",
    queryPath: "/v1/result/:task_id",
    requestTemplate: '{"model":"{{model}}","ratio":"{{ratio}}","duration":"{{duration}}","generate_audio":true,"return_last_frame":false,"seed":-1,"content":"{{content}}"}',
    resultField: "video_url",
    statusField: "status",
    durationRange: "4-15 秒",
    referenceRule: "严格使用 content 数组；图片/视频/音频只能是公网 URL 或 assetId://，禁止 base64。首帧、首尾帧和多模态参考不可混用；音频不能单独输入。",
    supportsReferenceImage: true,
    supportsReferenceVideo: true,
    supportsReferenceAudio: true,
};

const vozebRecommendedVideoOperation: ProtocolOperation = {
    capability: "video",
    createPath: "/v1/videos/generations",
    imageToVideoPath: "/v1/videos/generations",
    queryPath: "/v1/videos/generations/:task_id",
    requestTemplate:
        '{"model":"{{model}}","prompt":"{{prompt}}","duration":"{{duration}}","resolution":"{{resolution}}","generate_audio":"{{generate_audio}}","aspect_ratio":"{{aspect_ratio}}","images":"{{images}}","videos":"{{videos}}","audios":"{{audios}}"}',
    resultField: "metadata.url",
    statusField: "status",
    durationRange: "5-15 秒",
    referenceRule: "使用 application/json；参考图片、视频和音频分别写入 images、videos、audios 字符串数组。Seedance 2.0-fast-720p 仅支持参考图片且不支持声音生成。",
    supportsReferenceImage: true,
    supportsReferenceVideo: true,
    supportsReferenceAudio: true,
};

// ModelBay 任务制图片模型（如 gpt-image-2-text-to-image）拒绝同步端点，只接受 /image/submit。
const modelbayImageTaskOperation: ProtocolOperation = {
    capability: "image",
    createPath: "/image/submit",
    editPath: "/image/submit",
    queryPath: "/image/fetch/:task_id",
    taskIdField: "data.task_id",
    resultField: "data.result_urls / data.result_url",
    statusField: "data.status",
    referenceRule: "JSON：参数放在 input 对象内；参考图写入 input.input_images 公网 URL 数组。状态 NOT_START → IN_PROGRESS → SUCCESS / FAILURE。",
    supportsReferenceImage: true,
};

// 兔子“Async Image Generation”端点：复用 /v1/videos 任务接口返回图片，结果在 video_url。
const tuziImageTaskOperation: ProtocolOperation = {
    capability: "image",
    createPath: "/v1/videos",
    editPath: "/v1/videos",
    queryPath: "/v1/videos/:task_id",
    taskIdField: "id",
    resultField: "video_url",
    statusField: "status",
    referenceRule: "无参考图用 JSON；有参考图用 multipart，参考图写入可重复的 input_reference 文件字段。状态 queued → in_progress → completed / failed。",
    supportsReferenceImage: true,
};

// 兔子 Suno v1：提交返回的 data 就是任务 ID 字符串；streaming 阶段 audio_url 可能是半成品流地址，必须等 SUCCESS。
const tuziSunoOperation: ProtocolOperation = {
    capability: "audio",
    createPath: "/suno/submit/music",
    queryPath: "/suno/fetch/:task_id",
    taskIdField: "data",
    statusField: "data.status",
    resultField: "data.data[0].audio_url",
    requestTemplate: '{"model":"{{model}}","mv":"chirp-v3-5"}',
    referenceRule: "描述模式写 gpt_description_prompt 且 prompt 为空；歌词模式写 prompt。状态 NOT_START → SUBMITTED → IN_PROGRESS → SUCCESS / FAILURE。",
};

// 千问非实时合成：同步返回 output.audio.url（24 小时过期，运行时立即转存）；音色必须属于所选模型。
const qwenTtsOperation: ProtocolOperation = {
    capability: "audio",
    createPath: "/api/v1/services/audio/tts/SpeechSynthesizer",
    resultField: "output.audio.url",
    requestTemplate: '{"model":"{{model}}","input":{"text":"{{prompt}}"}}',
    referenceRule: "请求体 { model, input: { text, voice, format, sample_rate, rate, volume, pitch, instruction } }；系统音色、复刻音色、设计音色都写 input.voice。",
};

const stableDiffusionOperation: ProtocolOperation = {
    capability: "image",
    createPath: "/sdapi/v1/txt2img",
    editPath: "/sdapi/v1/img2img",
    requestTemplate: '{"prompt":"{{prompt}}","width":"{{width}}","height":"{{height}}","batch_size":1,"init_images":"{{images}}","override_settings":{"sd_model_checkpoint":"{{model}}"},"override_settings_restore_afterwards":true}',
    resultField: "images[0]",
    referenceRule: "文生图使用 txt2img；图生图使用 img2img，参考图写入 init_images 数组。",
    supportsReferenceImage: true,
};

const wcapisBase = { apiFormat: "openai", authMode: "bearer", defaultBaseUrl: "https://ai.wcapis.com", strict: true } as const;
const wcapisImagePath = "/v1/images/generations";
const wcapisVideoPath = "/v1/videos";
const wcapisTask = { queryPath: `${wcapisVideoPath}/:task_id`, taskIdField: "task_id / id / data.task_id / data.id", statusField: "status / data.status", successCodes: ["0"] };

export const registeredChannelProtocolDefinitions: ChannelProtocolDefinition[] = [
    {
        id: "agnes",
        label: "Agnes AI",
        description: "Agnes 官方协议：文本 Chat Completions、图片 JSON 生成/编辑、视频异步任务与 AgnesAPI 查询。",
        apiFormat: "openai",
        authMode: "bearer",
        defaultBaseUrl: "https://apihub.agnes-ai.com/v1",
        modelCatalogPaths: [],
        capabilities: ["text", "image", "video"],
        operations: agnesOperations,
        strict: true,
    },
    {
        id: "openai",
        label: "OpenAI",
        description: "OpenAI 官方及严格兼容接口，支持文本、图片、视频和语音。",
        apiFormat: "openai",
        authMode: "bearer",
        modelCatalogPaths: ["/v1/models"],
        capabilities: ["text", "image", "video", "audio"],
        operations: openAiOperations,
        strict: true,
    },
    {
        id: "yumeng",
        label: "昱梦",
        description: "昱梦新版模型中心协议，统一提交和查询图片、视频异步任务。",
        apiFormat: "openai",
        authMode: "bearer",
        defaultBaseUrl: YUMENG_MODEL_CENTER_BASE_URL,
        modelCatalogPaths: [],
        builtInModels: YUMENG_MODEL_CENTER_MODELS,
        capabilities: ["image", "video"],
        operations: { image: YUMENG_DEFAULT_IMAGE_OPERATION, video: YUMENG_DEFAULT_VIDEO_OPERATION },
        strict: true,
    },
    {
        id: "gemini",
        label: "Google Gemini / Veo",
        description: "Google Gemini API 的 Veo 异步视频协议，使用 predictLongRunning 与 operation 轮询。",
        apiFormat: "gemini",
        authMode: "custom-header",
        defaultBaseUrl: "https://generativelanguage.googleapis.com",
        modelCatalogPaths: ["/v1beta/models"],
        capabilities: ["video"],
        operations: { video: geminiVideoOperation },
        strict: true,
    },
    {
        id: "seedance",
        label: "Seedance 2.0 / SD2",
        description: "Seedance 2.0 多模态视频协议。SD2 在这里不表示 Stable Diffusion。",
        apiFormat: "openai",
        authMode: "bearer",
        modelCatalogPaths: ["/models"],
        capabilities: ["video"],
        operations: { video: seedanceOperation },
        strict: true,
    },
    {
        id: "modelbay-seedance",
        label: "ModelBay 官方 Seedance",
        description: "ModelBay 火山原生 Seedance 2/2.5；真人素材先入库，再以 asset:// ID 引用。",
        apiFormat: "openai",
        authMode: "bearer",
        defaultBaseUrl: "https://api.modelbay.io",
        modelCatalogPaths: [],
        capabilities: ["video"],
        operations: { video: modelbayOfficialSeedanceVideoOperation },
        strict: true,
    },
    {
        id: "tuzi-seedance",
        label: "兔子 Seedance 真人协议",
        description: "兔子 /v1/videos 与 /v1/seedance/assets 真人素材审核协议。",
        apiFormat: "openai",
        authMode: "bearer",
        defaultBaseUrl: "https://api.tu-zi.com",
        modelCatalogPaths: ["/v1/models"],
        capabilities: ["video"],
        operations: { video: tuziSeedanceVideoOperation },
        strict: true,
    },
    {
        id: "mohui-seedance",
        label: "模汇 Seedance 真人协议",
        description: "模汇 /v1/videos/generations content[] 协议；真人参考图直传公网 URL。",
        apiFormat: "openai",
        authMode: "bearer",
        defaultBaseUrl: "https://api.easyart.cc",
        modelCatalogPaths: ["/v1/models"],
        capabilities: ["video"],
        operations: { video: mohuiSeedanceVideoOperation },
        strict: true,
    },
    {
        id: "modelbay-image-task",
        label: "ModelBay 异步图片任务",
        description: "ModelBay /image/submit 提交、/image/fetch/:task_id 轮询；用于只接受异步端点的图片模型。",
        apiFormat: "openai",
        authMode: "bearer",
        defaultBaseUrl: "https://api.modelbay.io",
        modelCatalogPaths: [],
        capabilities: ["image"],
        operations: { image: modelbayImageTaskOperation },
        strict: true,
    },
    {
        id: "tuzi-image-task",
        label: "兔子异步图片任务",
        description: "兔子 /v1/videos 异步图片接口提交，/v1/videos/:task_id 轮询，结果为 video_url 图片地址。",
        apiFormat: "openai",
        authMode: "bearer",
        defaultBaseUrl: "https://api.tu-zi.com",
        modelCatalogPaths: ["/v1/models"],
        capabilities: ["image"],
        operations: { image: tuziImageTaskOperation },
        strict: true,
    },
    {
        id: "tuzi-midjourney",
        label: "兔子 Midjourney",
        description: "兔子 mj_imagine 原生异步协议，支持文生图和普通参考图；任务成功后读取 imageUrl。",
        apiFormat: "openai",
        authMode: "bearer",
        defaultBaseUrl: "https://api.tu-zi.com",
        modelCatalogPaths: [],
        capabilities: ["image"],
        operations: {
            image: {
                capability: "image",
                createPath: "/mj/submit/imagine",
                editPath: "/mj/submit/imagine",
                queryPath: "/mj/task/:task_id/fetch",
                queryMethod: "GET",
                taskIdField: "result",
                statusField: "status",
                resultField: "imageUrl",
                requestTemplate: '{"prompt":"{{prompt}}"}',
                successCodes: ["1", "22"],
                referenceRule: "按顺序将可访问的 HTTPS 图片 URL 放在 prompt 开头。参考图用于引导新图，不是蒙版编辑。",
                supportsReferenceImage: true,
            },
        },
        strict: true,
    },
    {
        id: "tuzi-suno",
        label: "兔子 Suno 音乐",
        description: "兔子 Suno v1：/suno/submit/music 提交，/suno/fetch/:task_id 轮询，SUCCESS 后取 audio_url。",
        apiFormat: "openai",
        authMode: "bearer",
        defaultBaseUrl: "https://api.tu-zi.com",
        modelCatalogPaths: [],
        capabilities: ["audio"],
        operations: { audio: tuziSunoOperation },
        strict: true,
    },
    {
        id: "qwen-tts",
        label: "千问语音合成",
        description: "阿里云百炼 Qwen-Audio-TTS 非实时合成：/api/v1/services/audio/tts/SpeechSynthesizer，同步返回 output.audio.url。",
        apiFormat: "openai",
        authMode: "bearer",
        defaultBaseUrl: "https://dashscope.aliyuncs.com",
        modelCatalogPaths: [],
        capabilities: ["audio"],
        operations: { audio: qwenTtsOperation },
        strict: true,
    },
    {
        id: "stable-diffusion",
        label: "Stable Diffusion（SD）",
        description: "Automatic1111 / Forge WebUI 图片协议；与 Seedance 2.0（SD2）视频协议完全独立。",
        apiFormat: "openai",
        authMode: "none",
        modelCatalogPaths: ["/sdapi/v1/sd-models"],
        capabilities: ["image"],
        operations: { image: stableDiffusionOperation },
        strict: true,
    },
    {
        id: "volcengine-video",
        label: "火山方舟视频",
        description: "火山方舟视频生成协议，仅配置视频模型与文生视频、图生视频任务路径。",
        apiFormat: "openai",
        authMode: "bearer",
        defaultBaseUrl: "https://ark.cn-beijing.volces.com/api/v3",
        modelCatalogPaths: ["/api/v3/models"],
        capabilities: ["video"],
        operations: { video: seedanceOperation },
        strict: true,
    },
    {
        id: "sub2api",
        label: "sub2api",
        description: "sub2api 聚合接口；文本沿用 OpenAI，图生图严格使用 image_urls 字符串数组。",
        apiFormat: "openai",
        authMode: "bearer",
        modelCatalogPaths: ["/v1/models"],
        capabilities: ["text", "image", "video", "audio"],
        operations: {
            ...openAiOperations,
            image: {
                ...openAiOperations.image!,
                editPath: "/images/generations",
                requestTemplate: '{"model":"{{model}}","prompt":"{{prompt}}","image_urls":"{{images}}","size":"{{size}}"}',
                referenceRule: "图生图使用 JSON 请求体，参考图字段必须是 image_urls 字符串数组。",
            },
        },
        strict: true,
    },
    {
        id: "newapi",
        label: "New API",
        description: "New API 聚合网关，按 OpenAI 路径调用并保留独立协议身份。",
        apiFormat: "openai",
        authMode: "bearer",
        modelCatalogPaths: ["/v1/models"],
        capabilities: ["text", "image", "video", "audio"],
        operations: openAiOperations,
        strict: true,
    },
    {
        id: "runninghub",
        label: "RunningHub",
        description: "RunningHub 异步任务渠道；模型路径、上传与查询契约由管理员按官方文档配置。",
        apiFormat: "openai",
        authMode: "bearer",
        modelCatalogPaths: [],
        capabilities: ["image", "video", "audio"],
        operations: {},
        advanced: true,
    },
    {
        id: "vozeb-recommended",
        label: "VOZEB推荐",
        description: "VOZEB 推荐的 JSON 异步视频协议，支持多模态参考素材与持久结果地址。",
        apiFormat: "openai",
        authMode: "bearer",
        defaultBaseUrl: "https://new.aiym.ink/v1",
        modelCatalogPaths: ["/v1/models"],
        capabilities: ["video"],
        operations: { video: vozebRecommendedVideoOperation },
        strict: true,
    },
    {
        id: "seedance-special",
        label: "Seedance 2.0 特价版",
        description: "按特价版接口文档固定模型、参数、素材与轮询路径。",
        apiFormat: "openai",
        authMode: "bearer",
        defaultBaseUrl: "https://zcbservice.aizfw.cn/kyyReactApiServer",
        modelCatalogPaths: [],
        capabilities: ["video"],
        operations: { video: seedanceSpecialOperation },
        builtInModels: SEEDANCE_SPECIAL_MODELS.map(([id, label]) => ({ id, label, capability: "video" as const })),
        strict: true,
    },
    {
        ...wcapisBase,
        modelCatalogPaths: [],
        id: "wcapis-gpt-image",
        label: "WCAPIS GPT Image",
        description: "同步生图和 PNG 编辑；多图使用 image[]。",
        capabilities: ["image"],
        builtInModels: [{ id: "gpt-image-2", label: "GPT Image 2", capability: "image" }],
        operations: { image: { capability: "image", createPath: wcapisImagePath, editPath: "/v1/images/edits", resultField: "data", supportsReferenceImage: true } },
    },
    {
        ...wcapisBase,
        modelCatalogPaths: [],
        id: "wcapis-nano-image",
        label: "WCAPIS Nano Banana",
        description: "JSON 异步图片；支持公网 HTTPS 参考图和任务轮询。",
        capabilities: ["image"],
        builtInModels: [{ id: "nano-banana2", label: "Nano Banana 2", capability: "image" }],
        operations: {
            image: { ...wcapisTask, capability: "image", createPath: wcapisImagePath, editPath: wcapisImagePath, resultField: "metadata.url / data.metadata.url / data", supportsReferenceImage: true, referenceRule: "参考图使用公开 HTTPS URL。" },
        },
    },
    {
        ...wcapisBase,
        modelCatalogPaths: [],
        id: "wcapis-seedance",
        label: "WCAPIS Seedance",
        description: "异步视频；使用 metadata 传递首尾帧和参考素材。",
        capabilities: ["video"],
        builtInModels: [{ id: "doubao-seedance-2-0-260128", label: "Seedance 2.0", capability: "video" }],
        operations: {
            video: {
                ...wcapisTask,
                capability: "video",
                createPath: wcapisVideoPath,
                imageToVideoPath: wcapisVideoPath,
                resultField: "/v1/videos/:task_id/content",
                durationRange: "4-15 秒",
                supportsReferenceImage: true,
                supportsReferenceVideo: true,
                referenceRule: "参考素材使用公网 URL。",
                requestTemplate: '{"metadata":{"content":"{{references}}"}}',
            },
        },
    },
    {
        id: "custom",
        label: "自定义协议",
        description: "通过文档 URL、cURL 和请求/响应示例生成可复核的声明式协议。",
        apiFormat: "openai",
        authMode: "bearer",
        modelCatalogPaths: [],
        capabilities: ["text", "image", "video", "audio"],
        operations: {},
        advanced: true,
    },
    {
        id: "globalaiopc",
        label: "GlobalAiOpc",
        description: "按现有 GlobalAiOpc 模型预设执行文本、图片与视频请求。",
        apiFormat: "openai",
        authMode: "bearer",
        modelCatalogPaths: [],
        capabilities: ["text", "image", "video"],
        operations: {},
        advanced: true,
    },
    {
        id: "compatible",
        label: "通用兼容",
        description: "保留旧版兼容模式；新接口优先使用自定义协议并完成测试。",
        apiFormat: "openai",
        authMode: "bearer",
        modelCatalogPaths: ["/v1/models"],
        capabilities: ["text", "image", "video", "audio"],
        operations: {},
        advanced: true,
    },
    {
        id: "auto",
        label: "自动识别（旧配置）",
        description: "仅用于已有渠道过渡；新增渠道应明确选择协议。",
        apiFormat: "openai",
        authMode: "bearer",
        modelCatalogPaths: ["/v1/models"],
        capabilities: ["text", "image", "video", "audio"],
        operations: {},
        advanced: true,
    },
];

const retiredProtocolIds = new Set<SystemChannelProtocol>(["vozeb-recommended", "seedance-special", "globalaiopc"]);

export const channelProtocolDefinitions = registeredChannelProtocolDefinitions.filter((definition) => !retiredProtocolIds.has(definition.id));

export function channelProtocolDefinition(protocol: SystemChannelProtocol) {
    return registeredChannelProtocolDefinitions.find((item) => item.id === protocol) || registeredChannelProtocolDefinitions.at(-1)!;
}

export function channelProtocolOptions() {
    return channelProtocolDefinitions.map(({ id: value, label, description, advanced }) => ({ value, label, description, advanced }));
}

export function channelSupportsModelCatalog(channel: Pick<SystemModelChannel, "advancedConfig">) {
    const advanced = channel.advancedConfig;
    const paths = advanced?.modelCatalogPaths ?? channelProtocolDefinition(advanced?.protocol || "auto").modelCatalogPaths;
    return paths.some((path) => Boolean(path.trim()));
}

export function protocolCatalogCapability(protocol: SystemChannelProtocol): LogicalModelCapability | undefined {
    const definition = channelProtocolDefinition(protocol);
    return definition.strict && definition.capabilities.length === 1 ? definition.capabilities[0] : undefined;
}

export function protocolModelConfig(protocol: SystemChannelProtocol, capability: LogicalModelCapability, model?: string): SystemChannelModelConfig | undefined {
    const definition = channelProtocolDefinition(protocol);
    if (protocol === "agnes" && capability === "video") {
        return {
            ...agnesOperations.video!,
            capability,
            source: "manual",
            protocol,
            apiFormat: "openai",
            taskIdField: "video_id",
            queryPath: `/agnesapi?video_id=:task_id${model ? `&model_name=${encodeURIComponent(model.trim())}` : ""}`,
            supportsReferenceVideo: Boolean(model && !/flash$/i.test(model)),
        };
    }
    if (protocol === "newapi" && capability === "video" && model && isLegacyDoubaoSeedanceModel(model)) {
        return { ...newApiDoubaoVideoOperation, capability, source: "manual", protocol, apiFormat: definition.apiFormat };
    }
    const builtIn = model ? definition.builtInModels?.find((item) => normalizeModelId(item.id) === normalizeModelId(model)) : undefined;
    const operation = builtIn?.capability === capability && builtIn.operation ? builtIn.operation : definition.operations[capability];
    if (!operation) return undefined;
    return { ...operation, capability, source: "manual", protocol, apiFormat: definition.apiFormat };
}

export function applyModelProtocol(config: SystemChannelModelConfig, protocol: SystemChannelProtocol, model?: string): SystemChannelModelConfig {
    const preset = protocolModelConfig(protocol, config.capability, model);
    if (!preset) return { ...config, source: "manual", protocol };
    // Image input is an explicit model capability, not a generic OpenAI protocol capability.
    // Keep an administrator's model-level declaration when a strict preset is reapplied.
    return {
        ...preset,
        ...(typeof config.supportsImageInput === "boolean" ? { supportsImageInput: config.supportsImageInput } : {}),
        ...(config.imageResponseFormat ? { imageResponseFormat: config.imageResponseFormat } : {}),
    };
}

export function normalizeStrictProtocolModelConfig(config: SystemChannelModelConfig, fallbackProtocol: SystemChannelProtocol, model?: string): SystemChannelModelConfig {
    const protocol = config.protocol || fallbackProtocol;
    if (!channelProtocolDefinition(protocol).strict) return config;
    return applyModelProtocol(config, protocol, model);
}

export function normalizeStrictChannelModelConfigs(channel: SystemModelChannel): SystemModelChannel {
    const advanced = channel.advancedConfig;
    if (!advanced?.modelConfigs) return channel;
    const modelConfigs = Object.fromEntries(Object.entries(advanced.modelConfigs).map(([model, config]) => [model, normalizeStrictProtocolModelConfig(config, advanced.protocol, model)]));
    return { ...channel, advancedConfig: { ...advanced, modelConfigs } };
}

export function resolveChannelModelConfig(config: SystemChannelAdvancedConfig | undefined, model: string) {
    if (!config) return undefined;
    const key = normalizeModelId(model);
    const modelConfig = config.modelConfigs?.[key];
    const configuredProtocol = modelConfig?.protocol || config.protocol;
    // Earlier releases applied the Doubao Seedance JSON operation to generic
    // Seedance 2.5 names. Repair that persisted shape at read time so existing
    // channels no longer require an unrelated admin settings save before use.
    if (isGenericSeedance25Model(model) && configuredProtocol === "newapi" && isStaleGenericSeedance25Config(modelConfig || operationConfigsFor(config, key))) {
        return protocolModelConfig("newapi", "video", model);
    }
    // New API exposes Doubao/Seedance through `/video/generations`, while
    // generic New API video models continue to use the OpenAI `/videos` route.
    // Repair older saved Doubao entries that still contain the generic preset.
    if (isLegacyDoubaoSeedanceModel(model) && configuredProtocol === "newapi" && isStaleNewApiVideoConfig(modelConfig || operationConfigsFor(config, key))) {
        return protocolModelConfig("newapi", "video", model);
    }
    if (isLegacyDoubaoSeedanceModel(model) && isLegacyVideoProtocol(configuredProtocol) && (modelConfig?.capability === "video" || !modelConfig)) {
        return protocolModelConfig("seedance", "video", model);
    }
    // New API 的 OpenAI 图片接口只转换 imagen 模型，gemini-*-image 会报 "only imagen models are supported"
    //（2026-10-28 staging 实测）；同一 key 走原生 /v1beta generateContent 可用。读取时纠正为 Gemini 格式。
    if (modelConfig && configuredProtocol === "newapi" && isGeminiImageModel(model) && modelConfig.apiFormat !== "gemini") return { ...modelConfig, apiFormat: "gemini" as const };
    if (modelConfig) return resolveLegacyMidjourneyModelConfig(key, modelConfig);
    const capability = protocolCatalogCapability(config.protocol) || config.modelCapabilities?.[key] || inferModelCapability(model);
    const operation = config.operationConfigs?.[capability];
    if (isLegacyDoubaoSeedanceModel(model) && isLegacyVideoProtocol(operation?.protocol || config.protocol) && capability === "video") {
        return protocolModelConfig("seedance", "video", model);
    }
    return operation;
}

// The text-only preset was persisted in production before the runtime gained reference support.
// Repair only its old reference fields; an explicit logical-binding capability still takes precedence.
function resolveLegacyMidjourneyModelConfig(key: string, config: SystemChannelModelConfig): SystemChannelModelConfig {
    if (key !== "mj_imagine" || config.protocol !== "tuzi-midjourney" || config.capability !== "image" || config.editPath || config.supportsReferenceImage !== false) return config;
    const preset = protocolModelConfig("tuzi-midjourney", "image", key)!;
    return { ...config, editPath: preset.editPath, referenceRule: preset.referenceRule, supportsReferenceImage: preset.supportsReferenceImage };
}

function operationConfigsFor(config: SystemChannelAdvancedConfig, key: string) {
    const capability = config.modelCapabilities?.[key] || inferModelCapability(key);
    return config.operationConfigs?.[capability];
}

function isStaleNewApiVideoConfig(config: SystemChannelModelConfig | undefined) {
    if (!config || config.capability !== "video") return false;
    const template = config.requestTemplate || "";
    return (
        config.protocol === "newapi" &&
        (config.createPath !== "/video/generations" ||
            !template.trim().startsWith("{") ||
            !template.includes("{{seconds_string}}") ||
            !template.includes("{{duration}}") ||
            !template.includes("{{aspect_ratio}}") ||
            !template.includes("{{image}}") ||
            !template.includes("{{content}}"))
    );
}

function isStaleGenericSeedance25Config(config: SystemChannelModelConfig | undefined) {
    return config?.capability === "video" && config.protocol === "newapi" && config.createPath === "/video/generations" && config.requestTemplate?.includes("{{seconds_string}}") === true;
}

function isLegacyVideoProtocol(protocol: SystemChannelProtocol | undefined) {
    // New API exposes Doubao/Seedance models through its OpenAI-compatible
    // `/v1/videos` multipart contract. Treating every New API model name as
    // native Volcengine would incorrectly route it to `/contents/...`, which
    // is the dashboard HTML route on New API relays.
    return protocol === "auto" || protocol === "openai" || protocol === "sub2api" || protocol === "compatible";
}

function isGeminiImageModel(model: string) {
    return /^gemini-[\w.-]*image/i.test(normalizeModelId(model));
}

export function isLegacyDoubaoSeedanceModel(model: string) {
    const value = normalizeModelId(model);
    // Only the explicitly named Doubao/Seedance 2.0 family uses the legacy
    // New API JSON contract. Generic models such as `seedance2.5` may expose
    // the standard `/videos` contract and must keep their model-level config.
    return /(?:^|[-_.])doubao[-_.]?seedance(?:[-_.]|$)/i.test(value) || /^seedance(?:[-_.]?2[-_.]?0)(?:[-_.]|$)/i.test(value);
}

function isGenericSeedance25Model(model: string) {
    return /^seedance(?:[-_.]?2[-_.]?5)(?:[-_.]|$)/i.test(normalizeModelId(model));
}

export function resolveChannelModelAdvancedConfig(config: SystemChannelAdvancedConfig | undefined, model: string) {
    if (!config) return undefined;
    const modelConfig = resolveChannelModelConfig(config, model);
    if (!modelConfig) return config;
    const { capability: _capability, apiFormat: _apiFormat, ...modelAdvanced } = modelConfig;
    return { ...config, ...modelAdvanced };
}

export function applyChannelProtocol(channel: SystemModelChannel, protocol: SystemChannelProtocol): SystemModelChannel {
    const definition = channelProtocolDefinition(protocol);
    const advanced = channel.advancedConfig || emptyAdvancedConfig();
    const builtInModels = definition.builtInModels?.map((item) => item.id) || [];
    const models = builtInModels.length ? builtInModels : channel.models;
    const modelConfigs = { ...(advanced.modelConfigs || {}) };
    const modelCapabilities = { ...(advanced.modelCapabilities || {}) };
    const operationConfigs = definition.strict
        ? Object.fromEntries(definition.capabilities.flatMap((capability) => (protocolModelConfig(protocol, capability) ? [[capability, protocolModelConfig(protocol, capability)!] as const] : [])))
        : protocol === "custom"
          ? advanced.operationConfigs || {}
          : {};
    for (const model of models) {
        const key = normalizeModelId(model);
        const builtIn = definition.builtInModels?.find((item) => normalizeModelId(item.id) === key);
        const capability = builtIn?.capability || protocolCatalogCapability(protocol) || modelConfigs[key]?.capability || modelCapabilities[key] || inferModelCapability(model);
        const strict = applyModelProtocol({ ...modelConfigs[key], capability }, protocol, model);
        if (strict) modelConfigs[key] = strict;
        modelCapabilities[key] = capability;
    }
    const primary = definition.capabilities.length === 1 ? definition.operations[definition.capabilities[0]] : undefined;
    const primaryAdvanced = primary ? Object.fromEntries(Object.entries(primary).filter(([key]) => key !== "capability")) : {};
    return {
        ...channel,
        baseUrl: protocol === "yumeng" ? normalizeYumengModelCenterBaseUrl(channel.baseUrl) : channel.baseUrl.trim() || definition.defaultBaseUrl || "",
        apiFormat: definition.apiFormat,
        models,
        advancedConfig: {
            ...advanced,
            protocol,
            authMode: definition.authMode,
            modelCatalogPaths: definition.modelCatalogPaths,
            ...primaryAdvanced,
            modelConfigs,
            modelCapabilities,
            operationConfigs,
        },
    };
}

export function protocolAuthHeaders(apiKey: string, input: Pick<SystemChannelAdvancedConfig, "protocol" | "authMode" | "authHeader" | "authPrefix"> | undefined, fallback: ApiCallFormat = "openai"): Record<string, string> {
    if (input?.protocol === "gemini") return { "x-goog-api-key": apiKey };
    const mode = resolveChannelAuthMode(input);
    if (mode === "none") return {};
    if (fallback === "gemini" && !input?.authMode) return { "x-goog-api-key": apiKey };
    if (mode === "x-api-key") return { "x-api-key": apiKey };
    if (mode === "custom-header") {
        const name = input?.authHeader?.trim() || "x-api-key";
        const prefix = input?.authPrefix?.trim();
        return { [name]: prefix ? `${prefix} ${apiKey}` : apiKey };
    }
    return { authorization: `Bearer ${apiKey}` };
}

export function resolveChannelAuthMode(input: Pick<SystemChannelAdvancedConfig, "protocol" | "authMode"> | undefined): SystemChannelAuthMode {
    const definition = channelProtocolDefinition(input?.protocol || "auto");
    return definition.strict ? definition.authMode : input?.authMode || definition.authMode;
}

export function channelRequiresApiKey(channel: Pick<SystemModelChannel, "advancedConfig">) {
    return resolveChannelAuthMode(channel.advancedConfig) !== "none";
}

export function channelCredentialsReady(channel: Pick<SystemModelChannel, "apiKey" | "hasApiKey" | "advancedConfig">) {
    return !channelRequiresApiKey(channel) || Boolean(channel.apiKey.trim() || channel.hasApiKey);
}

export function channelConnectionReady(channel: Pick<SystemModelChannel, "baseUrl" | "apiKey" | "hasApiKey" | "advancedConfig">) {
    return Boolean(channel.baseUrl.trim() && channelCredentialsReady(channel));
}

export function channelProtocolValidationErrors(channel: SystemModelChannel) {
    const advanced = channel.advancedConfig;
    if (!advanced) return [];
    const errors: string[] = [];
    const definition = channelProtocolDefinition(advanced.protocol);
    if (definition.strict && advanced.authMode && advanced.authMode !== definition.authMode) errors.push(`${channel.name || "渠道"} 的鉴权方式必须使用 ${definition.label} 协议预设`);
    if (advanced.authMode === "custom-header" && !isSafeAuthHeaderName(advanced.authHeader)) errors.push(`${channel.name || "渠道"} 的自定义鉴权请求头名称无效`);
    for (const model of channel.models) {
        const key = normalizeModelId(model);
        // Validate the persisted shape itself. Runtime compatibility repairs
        // must not hide invalid admin paths. The known old MJ reference fields are the only exception.
        const stored = advanced.modelConfigs?.[key];
        const config = stored ? resolveLegacyMidjourneyModelConfig(key, stored) : advanced.operationConfigs?.[advanced.modelCapabilities?.[key] || inferModelCapability(model)];
        const protocol = config?.protocol || advanced.protocol;
        const definition = channelProtocolDefinition(protocol);
        if (protocol === "custom") {
            if (!config?.createPath) errors.push(`${model} 的自定义协议缺少创建路径`);
            if (!config?.requestTemplate) errors.push(`${model} 的自定义协议缺少请求模板`);
            if (!config?.resultField && config?.capability !== "audio") errors.push(`${model} 的自定义协议缺少结果字段`);
            continue;
        }
        if (!definition.strict) continue;
        const capability = config?.capability || advanced.modelCapabilities?.[key] || inferModelCapability(model);
        const expected = protocolModelConfig(protocol, capability, model);
        if (!expected) {
            errors.push(`${definition.label} 不支持 ${capability} 模型 ${model}`);
            continue;
        }
        if (definition.builtInModels && !definition.builtInModels.some((item) => normalizeModelId(item.id) === key)) errors.push(`${model} 不在 ${definition.label} 文档模型列表中`);
        if (!config) {
            errors.push(`${model} 缺少 ${definition.label} 的严格模型配置`);
            continue;
        }
        if (config.protocol !== protocol) errors.push(`${model} 的协议必须为 ${protocol}`);
        if ((config.apiFormat || definition.apiFormat) !== expected.apiFormat) errors.push(`${model} 的 API 格式必须为 ${expected.apiFormat}`);
        if (config.createPath !== expected.createPath) errors.push(`${model} 的创建路径必须为 ${expected.createPath}`);
        if ((config.editPath || "") !== (expected.editPath || "")) errors.push(`${model} 的图生图路径必须为 ${expected.editPath || "空"}`);
        if ((config.imageToVideoPath || "") !== (expected.imageToVideoPath || "")) errors.push(`${model} 的图生视频路径必须为 ${expected.imageToVideoPath || "空"}`);
        if ((config.queryPath || "") !== (expected.queryPath || "")) errors.push(`${model} 的查询路径必须为 ${expected.queryPath || "空"}`);
        if ((config.requestTemplate || "") !== (expected.requestTemplate || "")) errors.push(`${model} 的请求参数必须使用 ${definition.label} 协议预设`);
        if ((config.resultField || "") !== (expected.resultField || "")) errors.push(`${model} 的结果字段必须使用 ${definition.label} 协议预设`);
        if ((config.statusField || "") !== (expected.statusField || "")) errors.push(`${model} 的状态字段必须使用 ${definition.label} 协议预设`);
        if (Boolean(config.supportsReferenceImage) !== Boolean(expected.supportsReferenceImage)) errors.push(`${model} 的参考图片能力必须使用 ${definition.label} 协议预设`);
        if (Boolean(config.supportsReferenceVideo) !== Boolean(expected.supportsReferenceVideo)) errors.push(`${model} 的参考视频能力必须使用 ${definition.label} 协议预设`);
        if (Boolean(config.supportsReferenceAudio) !== Boolean(expected.supportsReferenceAudio)) errors.push(`${model} 的参考音频能力必须使用 ${definition.label} 协议预设`);
    }
    return errors;
}

function isSafeAuthHeaderName(value: string | undefined) {
    const name = value?.trim() || "";
    return /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(name) && !["connection", "content-length", "cookie", "host", "transfer-encoding"].includes(name.toLowerCase());
}

export function emptyAdvancedConfig(): SystemChannelAdvancedConfig {
    return {
        protocol: "auto",
        textModel: "",
        imageModel: "",
        videoModel: "",
        createPath: "",
        editPath: "",
        imageToVideoPath: "",
        queryPath: "",
        requestTemplate: "",
        resultField: "",
        statusField: "",
        durationRange: "",
        referenceRule: "",
        supportsReferenceImage: false,
        supportsReferenceVideo: false,
        supportsReferenceAudio: false,
    };
}
