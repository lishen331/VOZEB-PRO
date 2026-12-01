import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
    createRepositories: vi.fn(),
    ensureSchema: vi.fn(),
    getDatabaseProvider: vi.fn(() => "postgres"),
    getRegistration: vi.fn(),
    getRegistrations: vi.fn(),
    transaction: vi.fn(),
    moderate: vi.fn(),
}));

vi.mock("@/lib/server/database", () => ({
    createPostgresRepositories: mocks.createRepositories,
    ensurePostgresSchema: mocks.ensureSchema,
    getDatabaseProvider: mocks.getDatabaseProvider,
    withPostgresTransaction: mocks.transaction,
}));
vi.mock("@/lib/server/work-content-moderation", () => ({ moderateWorkContent: mocks.moderate }));
vi.mock("@/lib/server/local-media-registry", () => ({
    getLocalMediaRegistration: mocks.getRegistration,
    getLocalMediaRegistrations: mocks.getRegistrations,
}));

import {
    createOfficialWorkDraft,
    createWorkPublicationDraft,
    deleteWorkPublicationForAdmin,
    deleteWorkPublicationForUser,
    getPublicWorkPublication,
    getWorkPublicationSource,
    listWorkPublicationSources,
    listWorkPublicationsForAdmin,
    listWorkPublicationsForUser,
    publishOfficialWork,
    relistOfficialWork,
    relistWorkPublication,
    reviewWorkPublication,
    submitWorkPublication,
    takeDownWorkPublication,
    updateOfficialWorkDraft,
    updateWorkPublicationDraft,
} from "./work-publication-service";

const now = "2026-07-27T00:00:00.000Z";
const ownedImage = {
    storageKey: "permanent/2026/07/27/images/20260727-000000-1d87ddaa-59eb-4e6b-85ce-e03990474301.png",
    scope: "reference",
    storageClass: "permanent",
    type: "image",
    ownerUserId: "user-one",
    originalName: "work.png",
    source: "user-upload",
    mimeType: "image/png",
    bytes: 1024,
    createdAt: now,
};

describe("work publication service", () => {
    let state: { work?: Record<string, unknown>; version?: Record<string, unknown>; assets: Array<Record<string, unknown>> };
    let workPublications: Record<string, ReturnType<typeof vi.fn>>;

    beforeEach(() => {
        vi.clearAllMocks();
        state = { assets: [] };
        workPublications = {
            listWorks: vi.fn(async (input) => ({ items: [], total: 0, page: input.page || 1, pageSize: input.pageSize || 20 })),
            listSourceSummaries: vi.fn(async (_userId, input) => ({ items: [], total: 0, page: input.page || 1, pageSize: input.pageSize || 20 })),
            getSourceJson: vi.fn(async () => ({ title: "来源作品", value: { data: { storageKey: ownedImage.storageKey }, metadata: { prompt: "用户可见提示词" } } })),
            createWork: vi.fn(async (work) => {
                state.work = work;
                return work;
            }),
            createVersion: vi.fn(async (version) => {
                state.version = version;
                return version;
            }),
            replaceVersionAssets: vi.fn(async (_versionId, assets) => {
                state.assets = assets;
                return assets;
            }),
            setCurrentVersion: vi.fn(async (_workId, versionId) => {
                state.work = { ...state.work, currentVersionId: versionId };
                return state.work;
            }),
            getWorkSummaryById: vi.fn(async () => ({ ...state.work, currentVersion: state.version })),
            listVersionAssets: vi.fn(async () => state.assets),
            getWorkById: vi.fn(async () => state.work),
            getVersionById: vi.fn(async () => state.version),
            getNextVersionNumber: vi.fn(async () => 2),
            updateDraftVersion: vi.fn(),
            setModerationSignal: vi.fn(async () => state.version),
            approveOfficialVersion: vi.fn(async (_id, patch) => {
                state.version = { ...state.version, moderationStatus: "approved", submittedAt: patch.reviewedAt, reviewedAt: patch.reviewedAt, reviewedByUserId: patch.reviewedByUserId };
                return state.version;
            }),
            reviewVersion: vi.fn(async (_id, patch) => {
                state.version = { ...state.version, moderationStatus: patch.status, rejectionReason: patch.reason };
                return state.version;
            }),
            takeDownOfficialWork: vi.fn(async () => {
                state.work = { ...state.work, lifecycleStatus: "revoked", publishedVersionId: undefined };
                return state.work;
            }),
            clearPublishedVersion: vi.fn(async () => state.work),
            setPublishedVersion: vi.fn(async (_workId, versionId) => {
                state.work = { ...state.work, publishedVersionId: versionId };
                return state.work;
            }),
            getLatestApprovedPublicVersion: vi.fn(async () => state.version),
            relistWork: vi.fn(async (_workId, versionId) => {
                state.work = { ...state.work, lifecycleStatus: "active", publishedVersionId: versionId };
                return state.work;
            }),
            hasTakenDownVersion: vi.fn(async () => false),
            hasProtectedDraftVersion: vi.fn(async () => false),
            deleteWorkCompletely: vi.fn(async () => "work-one"),
            getPublicWork: vi.fn(),
        };
        mocks.createRepositories.mockReturnValue({
            users: { getById: vi.fn(async () => ({ id: "user-one", username: "author", displayName: "作者", status: "active" })) },
            workPublications,
        });
        mocks.transaction.mockImplementation(async (handler) => handler({ query: vi.fn() }));
        mocks.getRegistrations.mockResolvedValue([ownedImage]);
        mocks.moderate.mockResolvedValue({ provider: "manual", signal: { riskLevel: "review", labels: [], summary: "review", checkedAt: now } });
    });

    it("accepts a custom simulated nickname inside the platform publication workflow", async () => {
        const result = await createOfficialWorkDraft("user-one", { title: "平台示例", presentationIdentity: "example", authorName: "  山海造物  ", assetStorageKeys: [ownedImage.storageKey] });
        expect(result).toMatchObject({ publicationOrigin: "official", currentVersion: { presentationIdentity: "example", authorDisplay: "custom", authorName: "山海造物" } });
    });

    it("rejects unrecognized presentation modes and invalid simulated nicknames", async () => {
        const input = { title: "平台示例", assetStorageKeys: [ownedImage.storageKey] };
        await expect(createOfficialWorkDraft("user-one", { ...input, presentationIdentity: "user_submission" })).rejects.toMatchObject({ status: 400 });
        for (const authorName of [undefined, " \t ", "山".repeat(81)]) {
            await expect(createOfficialWorkDraft("user-one", { ...input, presentationIdentity: "example", authorName })).rejects.toMatchObject({ status: 400 });
        }
        expect(workPublications.createWork).not.toHaveBeenCalled();
    });

    it("creates an official public media draft while allowing an empty prompt", async () => {
        const result = await createOfficialWorkDraft("user-one", { title: "官方案例", publicPrompt: "", assetStorageKeys: [ownedImage.storageKey], coverStorageKey: ownedImage.storageKey });
        expect(workPublications.createWork).toHaveBeenCalledWith(expect.objectContaining({ ownerUserId: "user-one", sourceType: "media", publicationOrigin: "official", sourceId: expect.stringMatching(/^official:/) }));
        expect(workPublications.createVersion).toHaveBeenCalledWith(expect.objectContaining({ visibility: "public", authorDisplay: "custom", authorName: "平台官方", publicPrompt: "", moderationStatus: "draft" }));
        expect(result.currentVersion).toMatchObject({ title: "官方案例" });
    });

    it("reuses an imported draft after a lost response, even if the draft has since been edited", async () => {
        workPublications.getWorkById.mockImplementation(async (id) => (state.work?.id === id ? state.work : undefined));
        const input = { title: "导入草稿", coverStorageKey: ownedImage.storageKey, assetStorageKeys: [ownedImage.storageKey], importKey: randomUUID() };
        const first = await createOfficialWorkDraft("user-one", input);
        state.version = { ...state.version, title: "运营已编辑" };
        const retry = await createOfficialWorkDraft("user-one", { ...input, presentationIdentity: "official" });
        expect(retry.id).toBe(first.id);
        expect(retry.currentVersion?.title).toBe("运营已编辑");
        expect(workPublications.createWork).toHaveBeenCalledTimes(1);
        await expect(createOfficialWorkDraft("user-one", { ...input, title: "变化后的请求" })).rejects.toMatchObject({ status: 409 });
    });

    it("imports simulated users and treats the normalized nickname and identity as part of the retry contract", async () => {
        workPublications.getWorkById.mockImplementation(async (id) => (state.work?.id === id ? state.work : undefined));
        const input = { title: "模拟导入", coverStorageKey: ownedImage.storageKey, assetStorageKeys: [ownedImage.storageKey], importKey: randomUUID(), presentationIdentity: "example", authorName: " 山海造物 " };
        const draft = await createOfficialWorkDraft("user-one", input);
        expect(draft).toMatchObject({ publicationOrigin: "official", currentVersion: { presentationIdentity: "example", authorName: "山海造物", authorDisplay: "custom", moderationStatus: "draft" } });
        expect(draft.publishedVersionId).toBeFalsy();
        const retry = await createOfficialWorkDraft("user-one", { ...input, authorName: "山海造物", authorDisplay: "custom" });
        expect(retry.id).toBe(draft.id);
        await expect(createOfficialWorkDraft("user-one", { ...input, authorName: "改后的昵称" })).rejects.toMatchObject({ status: 409 });
        await expect(createOfficialWorkDraft("user-one", { ...input, presentationIdentity: "official" })).rejects.toMatchObject({ status: 409 });
        expect(workPublications.createWork).toHaveBeenCalledTimes(1);
    });

    it("rejects invalid permanent-media paths and audio for imported drafts", async () => {
        const importKey = randomUUID();
        await expect(createOfficialWorkDraft("user-one", { title: "无效路径", importKey, assetStorageKeys: ["official-import/fake.png"], coverStorageKey: ownedImage.storageKey })).rejects.toThrow("永久媒体路径");
        const audio = { ...ownedImage, storageKey: ownedImage.storageKey.replace("images/", "audio/").replace(".png", ".mp3"), type: "audio", mimeType: "audio/mpeg" };
        mocks.getRegistrations.mockResolvedValueOnce([ownedImage, audio]);
        await expect(createOfficialWorkDraft("user-one", { title: "包含音频", importKey, assetStorageKeys: [audio.storageKey], coverStorageKey: ownedImage.storageKey })).rejects.toThrow("图片和视频");
        expect(workPublications.createWork).not.toHaveBeenCalled();
    });

    it("rejects foreign or temporary official media and requires an image cover", async () => {
        mocks.getRegistrations.mockResolvedValueOnce([{ ...ownedImage, storageClass: "temporary" }]);
        await expect(createOfficialWorkDraft("user-one", { title: "临时素材", assetStorageKeys: [ownedImage.storageKey] })).rejects.toThrow("永久媒体");
        const audio = { ...ownedImage, storageKey: "permanent/audio.mp3", type: "audio", mimeType: "audio/mpeg" };
        mocks.getRegistrations.mockResolvedValueOnce([audio]);
        await expect(createOfficialWorkDraft("user-one", { title: "音频作品", assetStorageKeys: [audio.storageKey] })).rejects.toThrow("图片封面");
    });

    it("publishes the current official version directly and keeps review signals out of the queue", async () => {
        await createOfficialWorkDraft("user-one", { title: "官方案例", assetStorageKeys: [ownedImage.storageKey], coverStorageKey: ownedImage.storageKey });
        const versionId = String(state.version?.id);
        const result = await publishOfficialWork({ adminUserId: "user-one", workId: state.work?.id, versionId });
        expect(workPublications.approveOfficialVersion).toHaveBeenCalledWith(versionId, expect.objectContaining({ reviewedByUserId: "user-one" }));
        expect(workPublications.setPublishedVersion).toHaveBeenCalledWith(state.work?.id, versionId);
        expect(result.publicPath).toMatch(/^\/share\//);
    });

    it("blocks direct publication only when moderation explicitly blocks", async () => {
        await createOfficialWorkDraft("user-one", { title: "官方案例", assetStorageKeys: [ownedImage.storageKey], coverStorageKey: ownedImage.storageKey });
        mocks.moderate.mockResolvedValueOnce({ provider: "keywords", signal: { riskLevel: "block", labels: ["risk"], summary: "命中风险", checkedAt: now } });
        await expect(publishOfficialWork({ adminUserId: "user-one", workId: state.work?.id, versionId: state.version?.id })).rejects.toThrow("命中风险");
        expect(workPublications.setPublishedVersion).not.toHaveBeenCalled();
    });

    it("requires the confirmed draft snapshot for a batch publish", async () => {
        const work = await createOfficialWorkDraft("user-one", { title: "待发布作品", assetStorageKeys: [ownedImage.storageKey], coverStorageKey: ownedImage.storageKey });
        const versionId = work.currentVersionId;
        await expect(publishOfficialWork({ adminUserId: "user-one", workId: work.id, versionId, expectedUpdatedAt: now })).rejects.toMatchObject({ status: 409 });
        expect(mocks.moderate).not.toHaveBeenCalled();
        expect(workPublications.setPublishedVersion).not.toHaveBeenCalled();
    });

    it("creates a new official draft version without replacing the live version", async () => {
        await createOfficialWorkDraft("user-one", { title: "第一版", assetStorageKeys: [ownedImage.storageKey], coverStorageKey: ownedImage.storageKey });
        const firstVersionId = String(state.version?.id);
        state.version = { ...state.version, moderationStatus: "approved" };
        state.work = { ...state.work, publishedVersionId: firstVersionId };
        await updateOfficialWorkDraft("user-one", state.work.id, { title: "第二版", assetStorageKeys: [ownedImage.storageKey], coverStorageKey: ownedImage.storageKey });
        expect(workPublications.createVersion).toHaveBeenLastCalledWith(expect.objectContaining({ versionNumber: 2, title: "第二版", moderationStatus: "draft" }));
        expect(state.work.publishedVersionId).toBe(firstVersionId);
    });

    it("rejects official operations for user submissions and re-lists only official works", async () => {
        state.work = { id: "work-one", ownerUserId: "user-one", publicationOrigin: "user_submission", lifecycleStatus: "active", currentVersionId: "version-one" };
        state.version = { id: "version-one", workId: "work-one", moderationStatus: "draft" };
        await expect(publishOfficialWork({ adminUserId: "user-one", workId: "work-one", versionId: "version-one" })).rejects.toThrow("官方作品");
        state.work = { ...state.work, publicationOrigin: "official", lifecycleStatus: "revoked" };
        state.version = { ...state.version, moderationStatus: "approved", visibility: "public" };
        await expect(relistOfficialWork("user-one", "work-one")).resolves.toBeTruthy();
    });

    it("does not let official works enter the ordinary submission or review flow", async () => {
        state.work = { id: "work-one", ownerUserId: "user-one", publicationOrigin: "official", lifecycleStatus: "active", currentVersionId: "version-one" };
        state.version = { id: "version-one", workId: "work-one", moderationStatus: "draft", publicPrompt: "", title: "官方", description: "", category: "其他", tags: [] };
        await expect(submitWorkPublication("user-one", "work-one")).rejects.toThrow("官方作品");
        await expect(reviewWorkPublication({ reviewerUserId: "admin-one", workId: "work-one", versionId: "version-one", decision: "approved" })).rejects.toThrow("官方作品");
    });

    it("takes down an official work without invalidating its approved version", async () => {
        state.work = { id: "work-one", ownerUserId: "user-one", publicationOrigin: "official", lifecycleStatus: "active", currentVersionId: "version-one", publishedVersionId: "version-one" };
        state.version = { id: "version-one", workId: "work-one", moderationStatus: "approved", visibility: "public" };
        workPublications.revokeWork = vi.fn(async () => {
            state.work = { ...state.work, lifecycleStatus: "revoked", publishedVersionId: undefined };
            return state.work;
        });
        await takeDownWorkPublication({ reviewerUserId: "admin-one", workId: "work-one", reason: "运营下架" });
        expect(workPublications.takeDownOfficialWork).toHaveBeenCalled();
        expect(workPublications.reviewVersion).not.toHaveBeenCalled();
        await expect(relistOfficialWork("admin-one", "work-one")).resolves.toBeTruthy();
    });

    it("forwards source type, search, and pagination to the repository", async () => {
        await expect(listWorkPublicationSources("user-one", { sourceType: "canvas", keyword: " 分镜 ", page: 3, pageSize: 40 })).resolves.toEqual({ items: [], total: 0, page: 3, pageSize: 40 });
        expect(workPublications.listSourceSummaries).toHaveBeenCalledWith("user-one", { sourceType: "canvas", keyword: "分镜", page: 3, pageSize: 40 });
    });

    it("creates one immutable source snapshot and selects only registered permanent media", async () => {
        mocks.getRegistrations.mockReset().mockResolvedValue([ownedImage]);
        const result = await createWorkPublicationDraft("user-one", {
            sourceType: "media",
            sourceId: "asset-one",
            title: "公开作品",
            publicPrompt: "用户可见提示词",
            visibility: "public",
            assetStorageKeys: [ownedImage.storageKey],
            coverStorageKey: ownedImage.storageKey,
        });

        expect(workPublications.createWork).toHaveBeenCalledWith(expect.objectContaining({ ownerUserId: "user-one", sourceType: "media", sourceId: "asset-one", lifecycleStatus: "active" }));
        expect(workPublications.createVersion).toHaveBeenCalledWith(expect.objectContaining({ versionNumber: 1, title: "公开作品", authorName: "作者", moderationStatus: "draft" }));
        expect(workPublications.replaceVersionAssets).toHaveBeenCalledWith(
            expect.any(String),
            expect.arrayContaining([expect.objectContaining({ storageKey: ownedImage.storageKey, role: "cover", mediaType: "image" }), expect.objectContaining({ storageKey: ownedImage.storageKey, role: "content", mediaType: "image" })]),
        );
        expect(result.currentVersion).toMatchObject({ title: "公开作品" });
    });

    it("preserves every explicitly selected source asset beyond the former media limit", async () => {
        const registrations = Array.from({ length: 21 }, (_, index) => ({
            ...ownedImage,
            storageKey: `permanent/2026/07/27/images/work-${index}.png`,
            originalName: `work-${index}.png`,
        }));
        workPublications.getSourceJson.mockResolvedValueOnce({
            title: "多图画布",
            value: { nodes: registrations.map((item) => ({ metadata: { storageKey: item.storageKey, prompt: "用户可见提示词" } })) },
        });
        mocks.getRegistrations.mockResolvedValueOnce(registrations);

        await createWorkPublicationDraft("user-one", {
            sourceType: "canvas",
            sourceId: "canvas-many",
            title: "多图作品",
            publicPrompt: "用户可见提示词",
            visibility: "public",
            assetStorageKeys: registrations.map((item) => item.storageKey),
        });

        const savedAssets = workPublications.replaceVersionAssets.mock.calls[0]?.[1] as Array<{ storageKey: string; role: string }>;
        const contentAssets = savedAssets.filter((item) => item.role === "content");
        expect(contentAssets).toHaveLength(21);
        expect(contentAssets.at(-1)?.storageKey).toBe(registrations.at(-1)?.storageKey);
    });

    it("rejects media that is returned by storage but is not referenced by the selected source", async () => {
        const unrelated = { ...ownedImage, storageKey: "permanent/2026/07/27/images/unrelated.png" };
        mocks.getRegistrations.mockResolvedValue([ownedImage, unrelated]);

        await expect(
            createWorkPublicationDraft("user-one", {
                sourceType: "media",
                sourceId: "asset-one",
                publicPrompt: "用户可见提示词",
                assetStorageKeys: [unrelated.storageKey],
            }),
        ).rejects.toMatchObject({ status: 400, message: "选择的媒体不属于当前来源" });
        expect(workPublications.createWork).not.toHaveBeenCalled();
    });

    it("rejects audio even when it belongs to the selected source", async () => {
        const ownedAudio = {
            ...ownedImage,
            storageKey: "permanent/2026/07/27/audio/work.mp3",
            type: "audio",
            mimeType: "audio/mpeg",
            originalName: "work.mp3",
        };
        workPublications.getSourceJson.mockResolvedValueOnce({
            title: "来源作品",
            value: { data: { storageKey: ownedImage.storageKey }, audioUrl: ownedAudio.storageKey, metadata: { prompt: "用户可见提示词" } },
        });
        mocks.getRegistrations.mockResolvedValueOnce([ownedImage, ownedAudio]);

        await expect(
            createWorkPublicationDraft("user-one", {
                sourceType: "media",
                sourceId: "asset-one",
                publicPrompt: "用户可见提示词",
                assetStorageKeys: [ownedAudio.storageKey],
            }),
        ).rejects.toMatchObject({ status: 400, message: "选择的媒体不属于当前来源" });
        expect(workPublications.createWork).not.toHaveBeenCalled();
    });

    it("rejects temporary or foreign-owned source media", async () => {
        mocks.getRegistrations.mockResolvedValue([
            { ...ownedImage, storageClass: "temporary" },
            { ...ownedImage, ownerUserId: "user-two" },
        ]);

        await expect(createWorkPublicationDraft("user-one", { sourceType: "media", sourceId: "asset-one", publicPrompt: "用户可见提示词" })).rejects.toMatchObject({ status: 409, message: "该来源没有可公开的永久媒体" });
    });

    it("suggests only a user-visible source prompt", async () => {
        await expect(getWorkPublicationSource("user-one", "media", "asset-one")).resolves.toMatchObject({ suggestedPrompt: "用户可见提示词" });

        workPublications.getSourceJson.mockResolvedValueOnce({
            title: "画布来源",
            value: {
                resolvedPrompt: "隐藏规划提示词",
                nodes: [{ metadata: { storageKey: ownedImage.storageKey, prompt: "画布节点可见提示词" } }, { metadata: { resolvedPrompt: "另一个隐藏规划提示词" } }],
            },
        });
        await expect(getWorkPublicationSource("user-one", "canvas", "canvas-one")).resolves.toMatchObject({ suggestedPrompt: "画布节点可见提示词" });

        workPublications.getSourceJson.mockResolvedValueOnce({
            title: "短剧来源",
            value: {
                resolvedPrompt: "隐藏短剧规划",
                episodes: [{ shots: [{ videoUrl: ownedImage.storageKey, imagePrompt: "分镜可见提示词", resolvedPrompt: "隐藏镜头规划" }] }],
            },
        });
        await expect(getWorkPublicationSource("user-one", "drama", "drama-one")).resolves.toMatchObject({ suggestedPrompt: "分镜可见提示词" });

        workPublications.getSourceJson.mockResolvedValueOnce({ title: "画布来源", value: { resolvedPrompt: "隐藏规划提示词", nodes: [{ metadata: { storageKey: ownedImage.storageKey, resolvedPrompt: "隐藏节点规划" } }] } });
        await expect(getWorkPublicationSource("user-one", "canvas", "canvas-two")).resolves.toMatchObject({ suggestedPrompt: "" });
    });

    it("requires a public prompt for every draft", async () => {
        await expect(createWorkPublicationDraft("user-one", { sourceType: "media", sourceId: "asset-one" })).rejects.toMatchObject({ status: 400, message: "请填写公开提示词" });
        expect(workPublications.createWork).not.toHaveBeenCalled();
    });

    it("keeps approved and taken-down user filters in their correct lifecycle groups", async () => {
        await listWorkPublicationsForUser("user-one", { status: "approved", page: 2, pageSize: 10 });
        expect(workPublications.listWorks).toHaveBeenLastCalledWith(expect.objectContaining({ ownerUserId: "user-one", moderationStatus: "approved", lifecycleStatus: "active", userStatus: undefined, page: 2, pageSize: 10 }));

        await listWorkPublicationsForUser("user-one", { status: "taken_down" });
        expect(workPublications.listWorks).toHaveBeenLastCalledWith(expect.objectContaining({ ownerUserId: "user-one", moderationStatus: undefined, lifecycleStatus: undefined, userStatus: "taken_down" }));
    });

    it("uses the same approved and taken-down grouping in administration", async () => {
        await listWorkPublicationsForAdmin({ status: "approved", lifecycleStatus: "all" });
        expect(workPublications.listWorks).toHaveBeenLastCalledWith(expect.objectContaining({ moderationStatus: "approved", lifecycleStatus: "active", userStatus: undefined }));

        await listWorkPublicationsForAdmin({ status: "taken_down", lifecycleStatus: "all" });
        expect(workPublications.listWorks).toHaveBeenLastCalledWith(expect.objectContaining({ moderationStatus: undefined, lifecycleStatus: undefined, userStatus: "taken_down" }));

        await listWorkPublicationsForAdmin({ status: "taken_down", lifecycleStatus: "revoked" });
        expect(workPublications.listWorks).toHaveBeenLastCalledWith(expect.objectContaining({ moderationStatus: undefined, lifecycleStatus: "revoked", userStatus: "taken_down" }));
    });

    it("applies both presentation filters and the selected origin before pagination", async () => {
        await listWorkPublicationsForAdmin({ origin: "official", pinnedOnly: true, adjustedOnly: true, page: 2, pageSize: 12 });
        expect(workPublications.listWorks).toHaveBeenCalledWith(expect.objectContaining({ publicationOrigin: "official", pinnedOnly: true, adjustedOnly: true, page: 2, pageSize: 12 }));
    });

    it("returns the registered generation url for an admin work preview", async () => {
        const generationImage = { ...ownedImage, scope: "generation" as const };
        workPublications.listWorks.mockResolvedValueOnce({
            items: [{ id: "work-one", currentPreview: { id: "preview-one", storageKey: generationImage.storageKey, mediaType: "image" } }],
            total: 1,
            page: 1,
            pageSize: 20,
        });
        mocks.getRegistrations.mockResolvedValueOnce([generationImage]);

        const result = await listWorkPublicationsForAdmin();

        expect(mocks.getRegistrations).toHaveBeenCalledWith([generationImage.storageKey]);
        expect(result.items[0]?.currentPreview).toMatchObject({ previewUrl: `/api/generation-log-assets/${generationImage.storageKey}` });
    });

    it("creates a new draft version when editing an approved work without replacing the live version", async () => {
        state.work = {
            id: "work-one",
            ownerUserId: "user-one",
            sourceType: "media",
            sourceId: "asset-one",
            lifecycleStatus: "active",
            currentVersionId: "version-one",
            publishedVersionId: "version-one",
        };
        state.version = {
            id: "version-one",
            workId: "work-one",
            versionNumber: 1,
            title: "线上版本",
            description: "",
            publicPrompt: "线上提示词",
            category: "其他",
            tags: [],
            visibility: "public",
            authorDisplay: "profile",
            authorName: "作者",
            moderationStatus: "approved",
            createdAt: now,
            updatedAt: now,
        };
        state.assets = [{ id: "asset-one", versionId: "version-one", storageKey: ownedImage.storageKey, mediaType: "image", mimeType: "image/png", role: "content", sortOrder: 0, metadata: {}, createdAt: now }];

        await updateWorkPublicationDraft("user-one", "work-one", { title: "候选版本", publicPrompt: "候选提示词" });

        expect(workPublications.updateDraftVersion).not.toHaveBeenCalled();
        expect(workPublications.createVersion).toHaveBeenCalledWith(expect.objectContaining({ workId: "work-one", versionNumber: 2, title: "候选版本", moderationStatus: "draft" }));
        expect(workPublications.setCurrentVersion).toHaveBeenCalledWith("work-one", expect.any(String));
        expect(workPublications.setPublishedVersion).not.toHaveBeenCalled();
        expect(state.work?.publishedVersionId).toBe("version-one");
    });

    it("atomically points the work at an approved current version", async () => {
        state.work = { id: "work-one", ownerUserId: "user-one", lifecycleStatus: "active", currentVersionId: "version-two" };
        state.version = { id: "version-two", workId: "work-one", moderationStatus: "pending" };

        await reviewWorkPublication({ reviewerUserId: "admin-one", workId: "work-one", versionId: "version-two", decision: "approved" });

        expect(workPublications.reviewVersion).toHaveBeenCalledWith("version-two", expect.objectContaining({ status: "approved", reviewedByUserId: "admin-one" }));
        expect(workPublications.setPublishedVersion).toHaveBeenCalledWith("work-one", "version-two");
    });

    it("requires the owner to take down a work before permanently deleting it", async () => {
        state.work = { id: "work-one", ownerUserId: "user-one", lifecycleStatus: "active", currentVersionId: "version-one" };

        await expect(deleteWorkPublicationForUser("user-one", "work-one")).rejects.toMatchObject({ status: 409, message: "请先下架作品再删除" });
        expect(workPublications.deleteWorkCompletely).not.toHaveBeenCalled();
    });

    it("permanently deletes an owner's publication records after take-down", async () => {
        state.work = { id: "work-one", ownerUserId: "user-one", lifecycleStatus: "revoked", currentVersionId: "version-one" };
        state.version = { id: "version-one", workId: "work-one", title: "待删除作品" };

        await expect(deleteWorkPublicationForUser("user-one", "work-one")).resolves.toEqual({ id: "work-one", title: "待删除作品" });
        expect(workPublications.getWorkById).toHaveBeenCalledWith("work-one", "user-one", true);
        expect(workPublications.deleteWorkCompletely).toHaveBeenCalledWith("work-one");
    });

    it("re-lists the latest approved public version after an owner take-down", async () => {
        state.work = { id: "work-one", ownerUserId: "user-one", lifecycleStatus: "revoked", currentVersionId: "version-two" };
        state.version = { id: "version-one", workId: "work-one", title: "已通过作品", moderationStatus: "approved", visibility: "public" };

        await relistWorkPublication("user-one", "work-one");

        expect(workPublications.getLatestApprovedPublicVersion).toHaveBeenCalledWith("work-one", true);
        expect(workPublications.relistWork).toHaveBeenCalledWith("work-one", "version-one");
    });

    it("does not let an owner bypass review after an administrator take-down", async () => {
        state.work = { id: "work-one", ownerUserId: "user-one", lifecycleStatus: "active", currentVersionId: "version-one" };

        await expect(relistWorkPublication("user-one", "work-one")).rejects.toMatchObject({ status: 409, message: "该作品需要重新审核后才能上架" });
        expect(workPublications.relistWork).not.toHaveBeenCalled();
    });

    describe("administrator official draft deletion", () => {
        const snapshot = { versionId: "version-one", versionUpdatedAt: now };

        beforeEach(() => {
            state.work = { id: "work-one", ownerUserId: "user-one", publicationOrigin: "official", lifecycleStatus: "active", currentVersionId: "version-one" };
            state.version = { id: "version-one", workId: "work-one", moderationStatus: "draft", title: "官方草稿", updatedAt: now };
        });

        it("deletes a confirmed official draft under the work and version locks", async () => {
            await expect(deleteWorkPublicationForAdmin("admin-one", "work-one", snapshot)).resolves.toMatchObject({ id: "work-one", publicationOrigin: "official" });
            expect(workPublications.getWorkById).toHaveBeenCalledWith("work-one", undefined, true);
            expect(workPublications.getVersionById).toHaveBeenCalledWith("version-one", true);
            expect(workPublications.deleteWorkCompletely).toHaveBeenCalledWith("work-one");
        });

        it.each(["user submission", "modified version", "pending version", "published work", "other protected version"])("rejects %s", async (scenario) => {
            if (scenario === "user submission") state.work!.publicationOrigin = "user_submission";
            if (scenario === "modified version") state.version!.updatedAt = "2026-07-28T00:00:00.000Z";
            if (scenario === "pending version") state.version!.moderationStatus = "pending";
            if (scenario === "published work") state.work!.publishedVersionId = "version-two";
            if (scenario === "other protected version") workPublications.hasProtectedDraftVersion.mockResolvedValueOnce(true);

            await expect(deleteWorkPublicationForAdmin("admin-one", "work-one", snapshot)).rejects.toMatchObject({ status: 409 });
            expect(workPublications.deleteWorkCompletely).not.toHaveBeenCalled();
        });
    });

    it("requires administrators to take down a live work before permanently deleting it", async () => {
        state.work = { id: "work-one", ownerUserId: "user-one", lifecycleStatus: "active", currentVersionId: "version-one", publishedVersionId: "version-one" };

        await expect(deleteWorkPublicationForAdmin("admin-one", "work-one")).rejects.toMatchObject({ status: 409, message: "请先下架作品再删除" });
        expect(workPublications.deleteWorkCompletely).not.toHaveBeenCalled();
    });

    it("rejects deletion of an online work even if its lifecycle snapshot is revoked", async () => {
        state.work = { id: "work-one", publicationOrigin: "official", lifecycleStatus: "revoked", currentVersionId: "version-one", publishedVersionId: "version-one" };
        state.version = { id: "version-one", workId: "work-one", moderationStatus: "approved" };
        workPublications.hasTakenDownVersion.mockResolvedValue(true);
        await expect(deleteWorkPublicationForAdmin("admin-one", "work-one")).rejects.toMatchObject({ status: 409 });
        expect(workPublications.deleteWorkCompletely).not.toHaveBeenCalled();
    });

    it("takes down the confirmed version of a user submission and records the common reason", async () => {
        state.work = { id: "work-one", publicationOrigin: "user_submission", lifecycleStatus: "active", currentVersionId: "version-two", publishedVersionId: "version-one" };
        state.version = { id: "version-one", workId: "work-one", moderationStatus: "approved" };
        await takeDownWorkPublication({ reviewerUserId: "admin-one", workId: "work-one", reason: "批量下架", expectedPublishedVersionId: "version-one" });
        expect(workPublications.reviewVersion).toHaveBeenCalledWith("version-one", expect.objectContaining({ status: "taken_down", reason: "批量下架", reviewedByUserId: "admin-one" }));
        expect(workPublications.clearPublishedVersion).toHaveBeenCalledWith("work-one");
    });

    it("rejects a changed offline snapshot even when the work is eligible for deletion again", async () => {
        state.work = { id: "work-one", publicationOrigin: "official", lifecycleStatus: "revoked", updatedAt: now };
        await expect(deleteWorkPublicationForAdmin("admin-one", "work-one", "2026-01-01T00:00:00.000Z")).rejects.toMatchObject({ status: 409 });
        expect(workPublications.deleteWorkCompletely).not.toHaveBeenCalled();
    });

    it("does not take down a different online version than the one confirmed", async () => {
        state.work = { id: "work-one", publicationOrigin: "official", lifecycleStatus: "active", currentVersionId: "version-two", publishedVersionId: "version-two" };
        state.version = { id: "version-two", workId: "work-one", moderationStatus: "approved" };
        await expect(takeDownWorkPublication({ reviewerUserId: "admin-one", workId: "work-one", reason: "运营下架", expectedPublishedVersionId: "version-one" })).rejects.toMatchObject({ status: 409 });
        expect(workPublications.takeDownOfficialWork).not.toHaveBeenCalled();
    });

    it("lets administrators delete all publication records after a moderation take-down", async () => {
        state.work = { id: "work-one", ownerUserId: "user-one", lifecycleStatus: "active", currentVersionId: "version-two" };
        state.version = { id: "version-two", workId: "work-one", title: "待删除作品" };
        workPublications.hasTakenDownVersion.mockResolvedValue(true);

        await expect(deleteWorkPublicationForAdmin("admin-one", "work-one")).resolves.toEqual({ id: "work-one", title: "待删除作品" });
        expect(workPublications.deleteWorkCompletely).toHaveBeenCalledWith("work-one");
    });

    it("returns a public contract without owner ids, source ids, or storage keys", async () => {
        workPublications.getPublicWork.mockResolvedValue({
            id: "work-one",
            ownerUserId: "user-one",
            sourceType: "canvas",
            sourceId: "private-canvas-id",
            slug: "publicwork123",
            viewCount: 3,
            publishedVersion: {
                id: "version-one",
                title: "公开作品",
                description: "公开说明",
                category: "插画",
                tags: ["精选"],
                visibility: "public",
                authorDisplay: "profile",
                authorName: "作者",
                pullFilmEnabled: true,
                pullFilmSnapshot: { privatePrompt: "不得公开" },
                updatedAt: now,
            },
            assets: [{ id: "asset-one", storageKey: ownedImage.storageKey, mediaType: "image", mimeType: "image/png", role: "content", sortOrder: 0, metadata: {}, createdAt: now }],
        });

        const result = await getPublicWorkPublication("publicwork123");
        const serialized = JSON.stringify(result);

        expect(result.assets[0]?.url).toBe("/api/public/works/publicwork123/media/asset-one");
        expect(result).toMatchObject({ hasProcess: true, processVersionId: "version-one" });
        expect(serialized).not.toContain("user-one");
        expect(serialized).not.toContain("private-canvas-id");
        expect(serialized).not.toContain(ownedImage.storageKey);
        expect(serialized).not.toContain("privatePrompt");
    });
});
