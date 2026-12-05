"use client";

import { ArrowDownToLine, ArrowUpToLine, Eye, Pencil, Trash2 } from "lucide-react";
import { Button } from "@/components/gamma-ui/gamma-ant";
import { Popconfirm } from "@/components/gamma-ui/gamma-ant-overlay";
import type { Prompt } from "@/services/api/prompts";

export function PromptRowActions({
    prompt,
    deleting,
    onView,
    onEdit,
    onPublication,
    onDelete,
}: {
    prompt: Prompt;
    deleting: boolean;
    onView: (prompt: Prompt) => void;
    onEdit: (prompt: Prompt) => void;
    onPublication: (prompt: Prompt, published: boolean) => Promise<void>;
    onDelete: (id: string) => Promise<void>;
}) {
    const unpublished = prompt.published === false;
    const action = unpublished ? "上架" : "下架";
    return (
        <div className="flex flex-wrap items-center gap-1.5">
            <Button size="small" icon={<Eye className="size-3.5" />} aria-label={`详情 ${prompt.title}`} onClick={() => onView(prompt)}>
                详情
            </Button>
            <Button size="small" disabled={deleting} icon={<Pencil className="size-3.5" />} aria-label={`编辑提示词 ${prompt.title}`} onClick={() => onEdit(prompt)}>
                编辑
            </Button>
            <Popconfirm
                title={`${action}公共提示词？`}
                description={unpublished ? "上架后将重新显示在用户端提示词库。" : "下架后将从用户端提示词库隐藏，后台仍可编辑或重新上架。"}
                okText={action}
                cancelText="取消"
                onConfirm={() => onPublication(prompt, unpublished)}
            >
                <Button size="small" disabled={deleting} icon={unpublished ? <ArrowUpToLine className="size-3.5" /> : <ArrowDownToLine className="size-3.5" />} aria-label={`${action}提示词 ${prompt.title}`}>
                    {action}
                </Button>
            </Popconfirm>
            <Popconfirm title="删除公共提示词？" okText="删除" cancelText="取消" onConfirm={() => onDelete(prompt.id)}>
                <Button size="small" danger loading={deleting} icon={<Trash2 className="size-3.5" />} aria-label={`删除提示词 ${prompt.title}`}>
                    删除
                </Button>
            </Popconfirm>
        </div>
    );
}
