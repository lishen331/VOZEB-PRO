"use client";

import { FileAudio, FileDown, FileUp, Film, Plus, Search, Upload } from "lucide-react";
import { useRef, useState, type DragEvent as ReactDragEvent } from "react";
import { Form } from "@/components/gamma-ui/gamma-ant-form";
import { App } from "@/components/gamma-ui/gamma-ant-app";
import { Select } from "@/components/gamma-ui/gamma-ant-select";
import { Modal } from "@/components/gamma-ui/gamma-ant-modal";
import { Space, Typography } from "@/components/gamma-ui/gamma-ant-display";
import { Tooltip } from "@/components/gamma-ui/gamma-ant-overlay";
import { Input } from "@/components/gamma-ui/gamma-ant-input";
import { Button, Pagination, Segmented, Spin, Tag } from "@/components/gamma-ui/gamma-ant";
import { saveAs } from "file-saver";
import { useRouter } from "next/navigation";

import { useCopyText } from "@/hooks/use-copy-text";
import { CompactEmptyState } from "@/components/compact-empty-state";
import { droppedFiles, leftDropTarget, preventFileDragEvent } from "@/lib/file-drop";
import { formatBytes } from "@/lib/image-utils";
import { mediaDownloadFileName } from "@/lib/media-file";
import { imagePreviewUrl, originalImageDownloadUrl, originalImageExtension, originalMediaDownloadUrl } from "@/lib/media-image-url";
import { uploadImage } from "@/services/image-storage";
import { uploadMediaFile } from "@/services/file-storage";
import { isPermanentServerMedia, serverMediaUrl } from "@/services/server-media-storage";
import { listAllLibraryAssets } from "@/services/api/library-assets";
import { cn } from "@/lib/utils";
import { useAssetStore, type Asset, type AssetKind, type AudioAsset, type ImageAsset, type VideoAsset } from "@/stores/use-asset-store";
import { useUserStore } from "@/stores/use-user-store";
import { exportAssets, readAssetPackage } from "./asset-transfer";

type AssetFormValues = {
    kind: AssetKind;
    title: string;
    coverUrl: string;
    tags: string[];
    source?: string;
    note?: string;
    content?: string;
};

type MediaDraft = ImageAsset["data"] | VideoAsset["data"] | AudioAsset["data"] | null;

const kindOptions = [
    { label: "全部", value: "all" },
    { label: "提示词", value: "text" },
    { label: "图片", value: "image" },
    { label: "视频", value: "video" },
    { label: "音频", value: "audio" },
];

import { AssetCard, AssetPreviewModal } from "./asset-elements";
import { useAssetPage } from "./use-asset-page";

export default function AssetsPage() {
    const { message } = App.useApp();
    const router = useRouter();
    const copyText = useCopyText();
    const [form] = Form.useForm<AssetFormValues>();
    const coverInputRef = useRef<HTMLInputElement>(null);
    const imageInputRef = useRef<HTMLInputElement>(null);
    const assetInputRef = useRef<HTMLInputElement>(null);
    const userId = useUserStore((state) => state.user?.id || "");
    const addAsset = useAssetStore((state) => state.addAsset);
    const updateAsset = useAssetStore((state) => state.updateAsset);
    const removeAsset = useAssetStore((state) => state.removeAsset);
    const [keyword, setKeyword] = useState("");
    const [kindFilter, setKindFilter] = useState<AssetKind | "all">("all");
    const [page, setPage] = useState(1);
    const [pageSize, setPageSize] = useState(10);
    const [editingAsset, setEditingAsset] = useState<Asset | null>(null);
    const [isAssetOpen, setIsAssetOpen] = useState(false);
    const [previewAsset, setPreviewAsset] = useState<Asset | null>(null);
    const [deletingAsset, setDeletingAsset] = useState<Asset | null>(null);
    const [isCoverDragActive, setIsCoverDragActive] = useState(false);
    const [isImageDragActive, setIsImageDragActive] = useState(false);
    const [formKind, setFormKind] = useState<AssetKind>("text");
    const [mediaDraft, setMediaDraft] = useState<MediaDraft>(null);
    const [saving, setSaving] = useState(false);
    const [deleting, setDeleting] = useState(false);
    const [importing, setImporting] = useState(false);
    const coverUrl = Form.useWatch("coverUrl", form) || "";
    const title = Form.useWatch("title", form) || "";
    const tags = Form.useWatch("tags", form) || [];
    const content = Form.useWatch("content", form) || "";
    const { assets, total, loading, error, reload } = useAssetPage({ userId, page, pageSize, kind: kindFilter, keyword });
    const ready = Boolean(userId);

    const openCreate = () => {
        setEditingAsset(null);
        setMediaDraft(null);
        setFormKind("image");
        form.setFieldsValue({ kind: "image", title: "", coverUrl: "", tags: [], source: "手动添加", note: "", content: "" });
        setIsAssetOpen(true);
    };

    const openEdit = (asset: Asset) => {
        setEditingAsset(asset);
        setFormKind(asset.kind);
        setMediaDraft(asset.kind === "text" ? null : asset.data);
        form.setFieldsValue({
            kind: asset.kind,
            title: asset.title,
            coverUrl: asset.coverUrl,
            tags: asset.tags || [],
            source: asset.source,
            note: asset.note,
            content: asset.kind === "text" ? asset.data.content : "",
        });
        setIsAssetOpen(true);
    };

    const saveAsset = async () => {
        setSaving(true);
        try {
            const values = await form.validateFields();
            let nextCover = values.coverUrl?.trim() || (values.kind === "image" && mediaDraft && "dataUrl" in mediaDraft ? mediaDraft.dataUrl : "");
            if (nextCover && !isPermanentServerMedia(undefined, nextCover)) nextCover = (await uploadImage(nextCover)).url;
            else nextCover = serverMediaUrl(undefined, nextCover);
            const base = {
                title: values.title.trim(),
                coverUrl: nextCover,
                tags: values.tags || [],
                source: values.source?.trim(),
                note: values.note?.trim(),
                metadata: editingAsset?.metadata || { source: "manual" },
            };

            if (values.kind === "text") {
                const asset = { ...base, kind: "text" as const, data: { content: (values.content || "").trim() } };
                await (editingAsset ? updateAsset(editingAsset.id, asset) : addAsset(asset));
            } else {
                if (!mediaDraft) throw new Error(`请选择${values.kind === "image" ? "图片" : values.kind === "video" ? "视频" : "音频"}文件`);
                const asset = { ...base, kind: values.kind, data: mediaDraft } as Parameters<typeof addAsset>[0];
                await (editingAsset ? updateAsset(editingAsset.id, asset) : addAsset(asset));
            }

            message.success(editingAsset ? "素材已更新" : "素材已保存");
            setIsAssetOpen(false);
            reload();
        } catch (error) {
            message.error(error instanceof Error ? error.message : "素材保存失败");
        } finally {
            setSaving(false);
        }
    };

    const readCoverFile = async (file?: File) => {
        if (!file) return;
        const image = await uploadImage(file);
        form.setFieldValue("coverUrl", image.url);
    };

    const readMediaFile = async (file?: File) => {
        if (!file || formKind === "text" || !file.type.startsWith(`${formKind}/`)) return message.warning(`请选择${formKind === "image" ? "图片" : formKind === "video" ? "视频" : "音频"}格式文件`);
        const media = formKind === "image" ? await uploadImage(file) : await uploadMediaFile(file, formKind);
        const draft: MediaDraft =
            formKind === "image"
                ? { dataUrl: media.url, storageKey: media.storageKey, serverUrl: media.url, width: media.width || 0, height: media.height || 0, bytes: media.bytes, mimeType: media.mimeType }
                : formKind === "video"
                  ? { url: media.url, storageKey: media.storageKey, serverUrl: media.url, width: media.width || 0, height: media.height || 0, bytes: media.bytes, mimeType: media.mimeType }
                  : { url: media.url, storageKey: media.storageKey, serverUrl: media.url, durationMs: "durationMs" in media ? media.durationMs : undefined, bytes: media.bytes, mimeType: media.mimeType };
        setMediaDraft(draft);
        if (formKind === "image" && !form.getFieldValue("coverUrl") && "dataUrl" in draft) form.setFieldValue("coverUrl", draft.dataUrl);
        if (!form.getFieldValue("title")) form.setFieldValue("title", file.name);
    };

    const handleCoverDragOver = (event: ReactDragEvent<HTMLDivElement>) => {
        if (!preventFileDragEvent(event)) return;
        setIsCoverDragActive(true);
    };

    const handleCoverDragLeave = (event: ReactDragEvent<HTMLDivElement>) => {
        if (!preventFileDragEvent(event) || !leftDropTarget(event)) return;
        setIsCoverDragActive(false);
    };

    const handleCoverDrop = (event: ReactDragEvent<HTMLDivElement>) => {
        if (!preventFileDragEvent(event)) return;
        setIsCoverDragActive(false);
        const [file] = droppedFiles(event, (item) => item.type.startsWith("image/"));
        if (file) void readCoverFile(file);
    };

    const handleImageDragOver = (event: ReactDragEvent<HTMLDivElement>) => {
        if (!preventFileDragEvent(event)) return;
        setIsImageDragActive(true);
    };

    const handleImageDragLeave = (event: ReactDragEvent<HTMLDivElement>) => {
        if (!preventFileDragEvent(event) || !leftDropTarget(event)) return;
        setIsImageDragActive(false);
    };

    const handleImageDrop = (event: ReactDragEvent<HTMLDivElement>) => {
        if (!preventFileDragEvent(event)) return;
        setIsImageDragActive(false);
        const [file] = droppedFiles(event, (item) => formKind !== "text" && item.type.startsWith(`${formKind}/`));
        if (file) void readMediaFile(file);
    };

    const copyAssetText = async (asset: Asset) => {
        if (asset.kind !== "text") return;
        copyText(asset.data.content, "文本已复制");
    };

    const downloadImage = (asset: Asset) => {
        if (asset.kind === "text") return;
        const url = asset.kind === "image" ? originalImageDownloadUrl(asset.data.dataUrl) : originalMediaDownloadUrl(asset.data.url);
        const mediaUrl = asset.kind === "image" ? asset.data.dataUrl : asset.data.url;
        const media = asset.data;
        saveAs(url, mediaDownloadFileName(asset.id, media.mimeType, media.storageKey || media.serverUrl || mediaUrl));
    };

    const exportAllAssets = async () => {
        try {
            const exportable = await listAllLibraryAssets();
            if (!exportable.length) {
                message.warning("暂无素材可导出");
                return;
            }
            await exportAssets(exportable);
        } catch (error) {
            message.error(error instanceof Error ? error.message : "素材导出失败");
        }
    };

    const importAssetZip = async (file?: File) => {
        if (!file) return;
        setImporting(true);
        try {
            const importedAssets = await readAssetPackage(file);
            await Promise.all(
                importedAssets.map((asset) => {
                    const payload = { ...asset } as Record<string, unknown>;
                    delete payload.id;
                    delete payload.createdAt;
                    delete payload.updatedAt;
                    return addAsset(payload as Parameters<typeof addAsset>[0]);
                }),
            );
            message.success(`已导入 ${importedAssets.length} 个素材`);
            reload();
        } catch {
            message.error("导入失败，请选择有效的素材压缩包");
        } finally {
            setImporting(false);
            if (assetInputRef.current) assetInputRef.current.value = "";
        }
    };

    const confirmDelete = async () => {
        if (!deletingAsset) return;
        setDeleting(true);
        try {
            await removeAsset(deletingAsset.id);
            message.success("素材已删除");
            setDeletingAsset(null);
            if (assets.length === 1 && page > 1) setPage((value) => Math.max(1, value - 1));
            else reload();
        } catch (error) {
            message.error(error instanceof Error ? error.message : "素材删除失败");
        } finally {
            setDeleting(false);
        }
    };

    return (
        <div className="h-full min-h-0 overflow-hidden bg-[var(--gm-bg)] text-[var(--gm-text)]">
            <main className="h-full min-h-0 overflow-y-auto px-3 py-3 sm:px-6 sm:py-6">
                <div className="mx-auto max-w-[1560px]">
                    <header className="border-b border-[var(--gm-border)] pb-3 sm:pb-4">
                        <div className="flex items-start justify-between gap-3">
                            <div className="min-w-0">
                                <h1 className="text-lg font-semibold sm:text-xl">我的素材</h1>
                                <p className="mt-0.5 text-xs text-[var(--gm-text-3)]">{total ? `${total} 项素材` : "集中管理创作中复用的内容"}</p>
                            </div>
                            <div className="flex shrink-0 items-center gap-1">
                                <Tooltip title="导出素材">
                                    <Button type="text" shape="circle" icon={<FileDown className="size-4" />} aria-label="导出素材" onClick={() => void exportAllAssets()} />
                                </Tooltip>
                                <Tooltip title={importing ? "正在导入" : "导入素材"}>
                                    <Button type="text" shape="circle" icon={<FileUp className="size-4" />} aria-label="导入素材" disabled={!ready || importing} loading={importing} onClick={() => assetInputRef.current?.click()} />
                                </Tooltip>
                                <Tooltip title="新增素材">
                                    <Button type="primary" shape="circle" icon={<Plus className="size-4" />} aria-label="新增素材" disabled={!ready} onClick={openCreate} />
                                </Tooltip>
                            </div>
                        </div>

                        <div className="mt-3 grid gap-2 lg:grid-cols-[minmax(260px,520px)_auto] lg:items-center lg:justify-between">
                            <Input.Search
                                className="w-full"
                                size="middle"
                                allowClear
                                prefix={<Search className="size-4 text-[var(--gm-text-3)]" />}
                                value={keyword}
                                placeholder="搜索标题、内容、标签或来源"
                                onChange={(event) => {
                                    setPage(1);
                                    setKeyword(event.target.value);
                                }}
                                onSearch={(value) => {
                                    setPage(1);
                                    setKeyword(value);
                                }}
                            />
                            <div className="min-w-0 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
                                <div className="w-max">
                                    <Segmented
                                        aria-label="筛选我的素材"
                                        value={kindFilter}
                                        options={kindOptions}
                                        onChange={(value) => {
                                            setPage(1);
                                            setKindFilter(value as AssetKind | "all");
                                        }}
                                    />
                                </div>
                            </div>
                        </div>
                    </header>

                    <div className="flex flex-col gap-3 pt-3 sm:gap-5 sm:pt-5">
                        <div className={cn("grid grid-cols-1 gap-3 transition-opacity sm:grid-cols-[repeat(auto-fill,minmax(240px,280px))] sm:justify-start", loading && assets.length && "opacity-60")} aria-busy={loading}>
                            {assets.map((asset) => (
                                <AssetCard
                                    key={asset.id}
                                    asset={asset}
                                    onOpen={() => setPreviewAsset(asset)}
                                    onEdit={() => openEdit(asset)}
                                    onCopy={copyAssetText}
                                    onDownload={downloadImage}
                                    onDelete={() => setDeletingAsset(asset)}
                                    onPublish={asset.kind === "text" ? undefined : () => router.push(`/works?sourceType=media&sourceId=${encodeURIComponent(asset.id)}`)}
                                />
                            ))}
                        </div>

                        {loading && !assets.length ? (
                            <section className="flex min-h-32 items-center justify-center sm:min-h-56">
                                <Spin description="正在加载素材" />
                            </section>
                        ) : error ? (
                            <section className="flex min-h-32 flex-col items-center justify-center gap-3 border-y border-[var(--gm-border)] px-4 text-center sm:min-h-56">
                                <p className="text-sm text-[var(--gm-text-2)]">{error}</p>
                                <Button size="small" onClick={reload}>
                                    重新加载
                                </Button>
                            </section>
                        ) : !assets.length ? (
                            <CompactEmptyState title="没有找到素材" description="调整筛选条件，或新增一条常用素材。" />
                        ) : null}

                        <div className="flex justify-center overflow-x-auto pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
                            <Pagination
                                current={page}
                                pageSize={pageSize}
                                total={total}
                                showSizeChanger
                                pageSizeOptions={[10, 20, 50, 100]}
                                onChange={(nextPage, nextPageSize) => {
                                    setPage(nextPage);
                                    setPageSize(nextPageSize);
                                }}
                            />
                        </div>
                    </div>
                </div>
            </main>

            <Modal title={editingAsset ? "编辑素材" : "新增素材"} open={isAssetOpen} width={980} onCancel={() => setIsAssetOpen(false)} onOk={() => void saveAsset()} confirmLoading={saving} okText="保存" cancelText="取消" destroyOnHidden>
                <div className="grid gap-3 pt-1 sm:gap-4 lg:grid-cols-[minmax(0,1fr)_320px]">
                    {/* 不用 initialValues：Modal 是 destroyOnHidden，每次打开 Form 都会重新挂载，
                        mount 时 seed(initialValues) 会把 openEdit/openCreate 刚写入的值全部重置掉，
                        表现就是「保存过再打开，里面是空的」。初值统一由两个 open 函数显式 setFieldsValue。 */}
                    <Form form={form} layout="vertical" requiredMark={false}>
                        <Form.Item name="kind" label="类型">
                            <Select<AssetKind>
                                options={[
                                    ...(editingAsset?.kind === "text" ? [{ label: "提示词", value: "text" as const }] : []),
                                    { label: "图片", value: "image" },
                                    // 视频 / 音频：实现全部保留，现阶段先不露出。
                                    // { label: "视频", value: "video" },
                                    // { label: "音频", value: "audio" },
                                ]}
                                onChange={(value: AssetKind) => {
                                    setFormKind(value);
                                    setMediaDraft(null);
                                }}
                            />
                        </Form.Item>
                        <Form.Item name="title" label="标题" rules={[{ required: true, message: "请输入标题" }]}>
                            <Input size="large" placeholder="给素材起一个容易检索的名字" />
                        </Form.Item>
                        {/* 封面 URL：只在非图片类型显示（图片类型直接用图片内容作封面） */}
                        {formKind !== "image" ? (
                            <Form.Item label="封面 URL">
                                <div
                                    className={cn("rounded-md transition", isCoverDragActive && "ring-2 ring-[var(--gm-accent)] ring-offset-2 ring-offset-[var(--gm-surface)]")}
                                    onDragEnter={handleCoverDragOver}
                                    onDragOver={handleCoverDragOver}
                                    onDragLeave={handleCoverDragLeave}
                                    onDrop={handleCoverDrop}
                                >
                                    <Form.Item name="coverUrl" noStyle>
                                        <Input
                                            placeholder="可粘贴图片 URL，也可以上传本地封面"
                                            addonAfter={
                                                <button type="button" className="-mx-2.5 inline-flex h-full items-center gap-1.5 px-2.5 transition-colors hover:text-[var(--gm-accent)]" onClick={() => coverInputRef.current?.click()}>
                                                    <Upload className="size-3.5" />
                                                    上传
                                                </button>
                                            }
                                        />
                                    </Form.Item>
                                </div>
                            </Form.Item>
                        ) : null}
                        <Form.Item name="tags" label="标签">
                            <Select mode="tags" tokenSeparators={[",", "，"]} placeholder="输入标签后回车" />
                        </Form.Item>
                        <div className="grid gap-4 sm:grid-cols-2">
                            <Form.Item name="source" label="来源">
                                <Input placeholder="手动添加 / 画布 / 提示词库" />
                            </Form.Item>
                            <Form.Item name="note" label="备注">
                                <Input placeholder="可选" />
                            </Form.Item>
                        </div>
                        {formKind === "text" ? (
                            <Form.Item name="content" label="文本内容" rules={[{ required: true, message: "请输入文本内容" }]}>
                                <Input.TextArea rows={8} placeholder="保存提示词、说明文案、参考描述等文本素材" />
                            </Form.Item>
                        ) : formKind === "image" ? (
                            <Form.Item label="图片内容" required>
                                <div
                                    className={cn(
                                        "relative overflow-hidden rounded-lg border border-dashed border-[var(--gm-border-strong)] transition",
                                        isImageDragActive && "border-[var(--gm-accent)] bg-[var(--gm-accent-soft)] ring-1 ring-[var(--gm-accent-ring)]",
                                    )}
                                    onDragEnter={handleImageDragOver}
                                    onDragOver={handleImageDragOver}
                                    onDragLeave={handleImageDragLeave}
                                    onDrop={handleImageDrop}
                                >
                                    {mediaDraft && "dataUrl" in mediaDraft ? (
                                        <div className="relative group cursor-pointer" onClick={() => imageInputRef.current?.click()}>
                                            <img src={imagePreviewUrl(mediaDraft.dataUrl, 960)} alt="" className="aspect-[4/3] w-full object-cover" />
                                            <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-black/50 opacity-0 transition group-hover:opacity-100">
                                                <Upload className="size-6 text-white" />
                                                <span className="text-xs text-white">重新上传</span>
                                            </div>
                                        </div>
                                    ) : (
                                        <button type="button" className="flex w-full flex-col items-center justify-center gap-3 py-10 text-[var(--gm-text-3)] hover:text-[var(--gm-text-2)]" onClick={() => imageInputRef.current?.click()}>
                                            <Upload className="size-8" />
                                            <span className="text-sm">点击上传图片，或拖拽到此处</span>
                                        </button>
                                    )}
                                </div>
                            </Form.Item>
                        ) : (
                            <Form.Item label={`${formKind === "video" ? "视频" : "音频"}内容`} required>
                                <div
                                    className={cn("rounded-lg border border-dashed border-[var(--gm-border-strong)] p-4 transition", isImageDragActive && "border-[var(--gm-accent)] bg-[var(--gm-accent-soft)] ring-1 ring-[var(--gm-accent-ring)]")}
                                    onDragEnter={handleImageDragOver}
                                    onDragOver={handleImageDragOver}
                                    onDragLeave={handleImageDragLeave}
                                    onDrop={handleImageDrop}
                                >
                                    <Button icon={<Upload className="size-4" />} onClick={() => imageInputRef.current?.click()}>
                                        选择{formKind === "video" ? "视频" : "音频"}文件
                                    </Button>
                                    {mediaDraft ? (
                                        <Typography.Text type="secondary" className="ml-3 text-xs">
                                            {"width" in mediaDraft ? `${mediaDraft.width}x${mediaDraft.height} · ` : ""}
                                            {formatBytes(mediaDraft.bytes)}
                                        </Typography.Text>
                                    ) : (
                                        <Typography.Text type="secondary" className="ml-3 text-xs">
                                            未选择文件
                                        </Typography.Text>
                                    )}
                                </div>
                            </Form.Item>
                        )}
                    </Form>
                    <div className="rounded-xl border border-[var(--gm-border)] bg-[var(--gm-wash)] p-4">
                        <Typography.Text strong>预览</Typography.Text>
                        <div className="mt-3 overflow-hidden rounded-lg border border-[var(--gm-border)] bg-[var(--gm-bg)]">
                            {coverUrl || (mediaDraft && "dataUrl" in mediaDraft ? mediaDraft.dataUrl : "") ? (
                                <img src={imagePreviewUrl(coverUrl || (mediaDraft && "dataUrl" in mediaDraft ? mediaDraft.dataUrl : ""), 960)} alt="" className="aspect-[4/3] w-full object-cover" />
                            ) : formKind === "video" && mediaDraft && "url" in mediaDraft ? (
                                // 跳过：视频占位模拟播放器黑底，深浅主题都应为深色，gm 无对应常量 token
                                <div className="flex aspect-[4/3] items-center justify-center bg-stone-900 text-white">
                                    <Film className="size-10" />
                                </div>
                            ) : formKind === "audio" && mediaDraft && "url" in mediaDraft ? (
                                <div className="flex aspect-[4/3] items-center justify-center bg-[var(--gm-wash-strong)] text-[var(--gm-text-2)]">
                                    <FileAudio className="size-10" />
                                </div>
                            ) : (
                                <div className="flex aspect-[4/3] items-center justify-center bg-[var(--gm-wash-strong)] p-5 text-center text-sm text-[var(--gm-text-2)]">{content || "暂无封面"}</div>
                            )}
                            <div className="p-4">
                                <Typography.Text strong ellipsis className="block">
                                    {title || "未命名素材"}
                                </Typography.Text>
                                <div className="mt-2 flex flex-wrap gap-1.5">
                                    {tags.length ? (
                                        tags.map((tag) => (
                                            <Tag key={tag} className="m-0">
                                                {tag}
                                            </Tag>
                                        ))
                                    ) : (
                                        <Tag className="m-0">未打标签</Tag>
                                    )}
                                </div>
                            </div>
                        </div>
                    </div>
                </div>
                <input
                    ref={coverInputRef}
                    type="file"
                    accept="image/*"
                    className="hidden"
                    onChange={(event) => {
                        void readCoverFile(event.target.files?.[0]);
                        event.target.value = "";
                    }}
                />
                <input
                    ref={imageInputRef}
                    type="file"
                    accept={formKind === "image" ? "image/*" : formKind === "video" ? "video/*" : "audio/*"}
                    className="hidden"
                    onChange={(event) => {
                        void readMediaFile(event.target.files?.[0]);
                        event.target.value = "";
                    }}
                />
            </Modal>

            <AssetPreviewModal asset={previewAsset} onClose={() => setPreviewAsset(null)} onCopy={copyAssetText} onDownload={downloadImage} />

            <input ref={assetInputRef} type="file" accept="application/zip,.zip" className="hidden" onChange={(event) => void importAssetZip(event.target.files?.[0])} />

            <Modal title="删除素材" open={Boolean(deletingAsset)} onCancel={() => setDeletingAsset(null)} onOk={() => void confirmDelete()} confirmLoading={deleting} okText="删除" okButtonProps={{ danger: true }} cancelText="取消">
                确定删除「{deletingAsset?.title}」吗？删除后会从我的素材中移除。
            </Modal>
        </div>
    );
}
