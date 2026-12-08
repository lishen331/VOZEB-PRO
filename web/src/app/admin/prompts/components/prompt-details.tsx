"use client";

import { X } from "lucide-react";
import { Dialog } from "radix-ui";
import { useState } from "react";

import { Tag } from "@/components/gamma-ui/gamma-ant";
import { Modal } from "@/components/gamma-ui/gamma-ant-modal";
import { imagePreviewUrl, originalImageSourceUrl } from "@/lib/media-image-url";
import { formatPromptDate, type Prompt } from "@/services/api/prompts";

export function PromptDetails({ prompt, onClose }: { prompt: Prompt; onClose: () => void }) {
    const [previewOpen, setPreviewOpen] = useState(false);
    const published = prompt.published !== false;
    const originalCoverUrl = getOriginalCoverUrl(prompt.coverUrl);
    return (
        <Modal open title="提示词详情" footer={null} width="min(760px, calc(100vw - 24px))" onCancel={onClose}>
            <div className="min-w-0 space-y-4 [overflow-wrap:anywhere]">
                <div className="grid items-start gap-4 sm:grid-cols-[200px_minmax(0,1fr)]" style={originalCoverUrl ? undefined : { gridTemplateColumns: "minmax(0,1fr)" }}>
                    {originalCoverUrl ? (
                        <Dialog.Root open={previewOpen} onOpenChange={setPreviewOpen}>
                            <Dialog.Trigger aria-label="查看原图" title="查看原图" className="block w-full cursor-zoom-in rounded-lg">
                                <img src={imagePreviewUrl(prompt.coverUrl, 480)} alt={`${prompt.title} 封面`} className="h-auto max-h-56 w-full rounded-lg border border-[var(--gm-border)] object-contain" referrerPolicy="no-referrer" />
                            </Dialog.Trigger>
                            <Dialog.Portal>
                                <Dialog.Overlay className="gm-popup-layer fixed inset-0 z-[1100] bg-black/85" />
                                <Dialog.Content
                                    aria-describedby={undefined}
                                    className="gm-popup-layer fixed inset-0 z-[1100] grid place-items-center outline-none"
                                    onClick={(event) => {
                                        if (event.target === event.currentTarget) setPreviewOpen(false);
                                    }}
                                >
                                    <Dialog.Title className="sr-only">原图预览</Dialog.Title>
                                    <img src={originalCoverUrl} alt={`${prompt.title} 原图`} className="max-h-[calc(100dvh-24px)] max-w-[calc(100vw-24px)] object-contain" referrerPolicy="no-referrer" />
                                    <Dialog.Close aria-label="关闭预览" className="absolute top-4 right-4 grid size-9 place-items-center rounded-full bg-black/55 text-white hover:bg-black/75">
                                        <X className="size-4" aria-hidden />
                                    </Dialog.Close>
                                </Dialog.Content>
                            </Dialog.Portal>
                        </Dialog.Root>
                    ) : null}
                    <div className="min-w-0 space-y-2">
                        <h3 className="text-base font-semibold text-[var(--gm-text)]">{prompt.title}</h3>
                        <Tag color={published ? "green" : "default"}>{published ? "已上架" : "已下架"}</Tag>
                        <dl className="grid grid-cols-[auto_minmax(0,1fr)] items-start gap-x-3 gap-y-2 text-sm">
                            <dt className="text-[var(--gm-text-3)]">分类</dt>
                            <dd>{prompt.category || "未填写"}</dd>
                            <dt className="text-[var(--gm-text-3)]">标签</dt>
                            <dd className="flex min-w-0 flex-wrap gap-1">
                                {prompt.tags.length
                                    ? prompt.tags.map((tag) => (
                                          <Tag key={tag} className="m-0 max-w-full !whitespace-normal">
                                              {tag}
                                          </Tag>
                                      ))
                                    : "未填写"}
                            </dd>
                            <dt className="text-[var(--gm-text-3)]">更新时间</dt>
                            <dd>{formatPromptDate(prompt.updatedAt)}</dd>
                        </dl>
                    </div>
                </div>
                <section className="space-y-2 border-t border-[var(--gm-border)] pt-3">
                    <h4 className="text-sm font-semibold">提示词正文</h4>
                    <p className="select-text whitespace-pre-wrap rounded-lg bg-[var(--gm-wash)] p-3 text-sm leading-relaxed">{prompt.prompt || "未填写提示词"}</p>
                </section>
                <section className="space-y-2">
                    <h4 className="text-sm font-semibold">备注 / 预览说明</h4>
                    <p className="select-text whitespace-pre-wrap text-sm text-[var(--gm-text-2)]">{prompt.preview || "未填写备注"}</p>
                </section>
            </div>
        </Modal>
    );
}

function getOriginalCoverUrl(value: string) {
    const source = value.trim();
    if (!source) return null;
    const base = "https://vozeb.local";
    const url = URL.parse(source, base);
    if (!url || !["http:", "https:"].includes(url.protocol)) return null;
    if (url.origin !== base || !source.startsWith("/") || source.startsWith("//")) return source;
    if (url.pathname !== "/api/public/prompt-images") return originalImageSourceUrl(source);
    url.searchParams.delete("width");
    url.searchParams.delete("download");
    url.searchParams.set("format", "original");
    return `${url.pathname}${url.search}`;
}
