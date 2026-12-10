"use client";

import { FolderPlus, RotateCcw, Search } from "lucide-react";
import { useDeferredValue, useEffect, useRef, useState } from "react";
import { App } from "@/components/gamma-ui/gamma-ant-app";
import { Select } from "@/components/gamma-ui/gamma-ant-select";
import { Input } from "@/components/gamma-ui/gamma-ant-input";
import { Button, Pagination } from "@/components/gamma-ui/gamma-ant";
import { GammaCardGridSkeleton } from "@/components/gamma-ui/gamma-data";
import { GammaReveal, useFirstEntry } from "@/components/gamma-ui/gamma-motion";

import { PromptCard } from "@/components/prompts/prompt-card";
import { CompactEmptyState } from "@/components/compact-empty-state";
import { PromptDetailDialog } from "@/components/prompts/prompt-detail-dialog";
import { usePromptPage } from "@/components/prompts/use-prompt-list";
import { useCopyText } from "@/hooks/use-copy-text";
import { createMyPrompt } from "@/services/api/my-prompts";
import { ALL_PROMPTS_OPTION, type Prompt } from "@/services/api/prompts";

const PAGE_SIZE = 24;

export default function PromptsPage({ canSavePrompt }: { canSavePrompt: boolean }) {
    const { message } = App.useApp();
    const [titleKeyword, setTitleKeyword] = useState("");
    const [selectedTag, setSelectedTag] = useState(ALL_PROMPTS_OPTION);
    const [selectedCategory, setSelectedCategory] = useState(ALL_PROMPTS_OPTION);
    const [page, setPage] = useState(1);
    const [selectedPrompt, setSelectedPrompt] = useState<Prompt | null>(null);
    const [selectedPromptPreviewUrl, setSelectedPromptPreviewUrl] = useState("");
    const scrollContainerRef = useRef<HTMLElement | null>(null);
    const listStartRef = useRef<HTMLDivElement | null>(null);
    const saving = useRef(new Set<string>());
    const [savedIds, setSavedIds] = useState<string[]>([]);
    const copyText = useCopyText();
    const deferredKeyword = useDeferredValue(titleKeyword.trim());
    const {
        query,
        items: promptItems,
        tags: promptTags,
        categories: promptCategoryOptions,
        total: totalPrompts,
    } = usePromptPage({
        keyword: deferredKeyword,
        tag: selectedTag,
        category: selectedCategory,
        page,
        pageSize: PAGE_SIZE,
    });
    const firstEntry = useFirstEntry(!query.isLoading);
    const hasFilters = Boolean(titleKeyword.trim()) || selectedTag !== ALL_PROMPTS_OPTION || selectedCategory !== ALL_PROMPTS_OPTION;

    useEffect(() => {
        if (query.isError) {
            message.error(query.error instanceof Error ? query.error.message : "获取提示词失败");
        }
    }, [message, query.error, query.isError]);

    const updateCategory = (value: string) => {
        setSelectedCategory(value);
        setPage(1);
    };

    const updateTag = (value: string) => {
        setSelectedTag(value);
        setPage(1);
    };

    const clearFilters = () => {
        setTitleKeyword("");
        setSelectedCategory(ALL_PROMPTS_OPTION);
        setSelectedTag(ALL_PROMPTS_OPTION);
        setPage(1);
    };

    const changePage = (value: number) => {
        setPage(value);
        requestAnimationFrame(() => listStartRef.current?.scrollIntoView({ block: "start", behavior: "smooth" }));
    };

    const savePrompt = async (item: Prompt) => {
        if (saving.current.has(item.id) || savedIds.includes(item.id)) return;
        saving.current.add(item.id);
        try {
            const { title, prompt, category, tags, coverUrl, preview } = item;
            await createMyPrompt({ title, prompt, category, tags, coverUrl, preview });
            setSavedIds((current) => [...current, item.id]);
            message.success("已加入我的提示词");
        } catch (error) {
            message.error(error instanceof Error ? error.message : "提示词保存失败");
        } finally {
            saving.current.delete(item.id);
        }
    };

    return (
        <div className="flex h-full flex-col overflow-hidden bg-[var(--gm-bg)] text-[var(--gm-text)]">
            <main ref={scrollContainerRef} className="min-h-0 flex-1 overflow-y-auto bg-[var(--gm-bg)] px-3 py-3 sm:px-6 sm:py-8">
                <div className="mx-auto w-full max-w-[1760px]">
                    <div>
                        <h1 className="text-xl font-semibold text-[var(--gm-text)] sm:text-2xl">提示词库</h1>
                        <p className="mt-1.5 text-xs leading-5 text-[var(--gm-text-2)] sm:mt-2 sm:text-sm">浏览公共提示词，复制使用或保存到我的提示词。</p>
                    </div>

                    <section className="mt-2.5 rounded-xl border border-[var(--gm-border)] bg-[var(--gm-surface)] p-2 sm:mt-6 sm:p-3.5">
                        <div className="grid min-w-0 grid-cols-2 gap-1.5 sm:grid-cols-[minmax(240px,1fr)_160px_180px_auto] sm:items-center sm:gap-2">
                            <div className="col-span-2 min-w-0 sm:col-span-1">
                                <Input
                                    allowClear
                                    className="w-full"
                                    prefix={<Search className="size-4 text-[var(--gm-text-3)]" />}
                                    value={titleKeyword}
                                    placeholder="搜索标题或提示词"
                                    onChange={(event) => {
                                        setTitleKeyword(event.target.value);
                                        setPage(1);
                                    }}
                                />
                            </div>
                            <div className="min-w-0">
                                <Select aria-label="提示词分类" className="w-full" value={selectedCategory} options={promptCategoryOptions.map((category) => ({ label: category, value: category }))} onChange={updateCategory} />
                            </div>
                            <div className="min-w-0">
                                <Select showSearch aria-label="提示词标签" className="w-full" optionFilterProp="label" value={selectedTag} options={promptTags.map((tag) => ({ label: tag, value: tag }))} onChange={updateTag} />
                            </div>
                            <div className="col-span-2 flex min-h-8 items-center justify-between gap-2 sm:col-span-1 sm:justify-end">
                                <span className="shrink-0 text-xs tabular-nums text-[var(--gm-text-3)]">共 {totalPrompts} 条</span>
                                <Button aria-label="清除提示词筛选" icon={<RotateCcw className="size-3.5" />} disabled={!hasFilters} onClick={clearFilters}>
                                    清除
                                </Button>
                            </div>
                        </div>
                    </section>

                    <div ref={listStartRef} className="scroll-mt-4 pt-3 sm:pt-5">
                        {query.isLoading ? <GammaCardGridSkeleton count={8} media="aspect-[16/10]" className="grid grid-cols-2 gap-3 sm:grid-cols-3 sm:gap-4 lg:grid-cols-4 xl:grid-cols-5 2xl:grid-cols-6" label="正在加载提示词" /> : null}
                        {!query.isLoading ? (
                            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 sm:gap-4 lg:grid-cols-4 xl:grid-cols-5 2xl:grid-cols-6">
                                {promptItems.map((item, index) => (
                                    <GammaReveal key={item.id} index={index} animate={firstEntry}>
                                        <PromptCard
                                            item={item}
                                            onOpen={(previewUrl) => {
                                                setSelectedPrompt(item);
                                                setSelectedPromptPreviewUrl(previewUrl || "");
                                            }}
                                            onCopy={() => copyText(item.prompt, "提示词已复制")}
                                            extraAction={
                                                canSavePrompt ? (
                                                    <Button size="small" icon={<FolderPlus className="size-3.5" />} disabled={savedIds.includes(item.id)} onClick={() => void savePrompt(item)}>
                                                        {savedIds.includes(item.id) ? "已加入我的提示词" : "加入我的提示词"}
                                                    </Button>
                                                ) : undefined
                                            }
                                        />
                                    </GammaReveal>
                                ))}
                            </div>
                        ) : null}
                        {!query.isLoading && promptItems.length === 0 ? <CompactEmptyState title="没有找到匹配的提示词" description="尝试清除搜索词，或切换分类和标签。" /> : null}
                        {totalPrompts > PAGE_SIZE ? (
                            <div className="flex justify-center py-5 sm:py-8">
                                <Pagination current={page} pageSize={PAGE_SIZE} total={totalPrompts} showSizeChanger={false} showLessItems responsive onChange={changePage} />
                            </div>
                        ) : null}
                    </div>
                </div>
            </main>

            <PromptDetailDialog
                prompt={selectedPrompt}
                previewUrl={selectedPromptPreviewUrl}
                onClose={() => {
                    setSelectedPrompt(null);
                    setSelectedPromptPreviewUrl("");
                }}
                onCopy={(prompt) => copyText(prompt, "提示词已复制")}
                onSavePrompt={canSavePrompt ? savePrompt : undefined}
                saved={Boolean(selectedPrompt && savedIds.includes(selectedPrompt.id))}
            />
        </div>
    );
}
