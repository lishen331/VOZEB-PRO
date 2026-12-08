"use client";

import { useEffect, useState } from "react";

import { Button, Pagination, Tag } from "@/components/gamma-ui/gamma-ant";
import { Input, InputNumber } from "@/components/gamma-ui/gamma-ant-input";
import { Modal } from "@/components/gamma-ui/gamma-ant-modal";
import { Select } from "@/components/gamma-ui/gamma-ant-select";
import type { PageResult, SchoolSummary } from "@/lib/school-domain";
import { SCHOOL_POINTS_BATCH_SCOPES, type SchoolPointsBatchItem, type SchoolPointsBatchOperation, type SchoolPointsBatchScope, type SchoolPointsBatchSummary } from "@/lib/school-points-batch";
import { adminEducationApi } from "@/services/api/admin-education";

const scopeOptions = (Object.entries(SCHOOL_POINTS_BATCH_SCOPES) as [SchoolPointsBatchScope, string][]).map(([value, label]) => ({ value, label }));

type Detail = { batch: SchoolPointsBatchSummary; items: PageResult<SchoolPointsBatchItem> };

export function AdminSchoolPointsBatch({ school, selectedIds, mode, onClose }: { school: SchoolSummary; selectedIds: string[]; mode: "form" | "history"; onClose: () => void }) {
    const [scope, setScope] = useState<SchoolPointsBatchScope | undefined>(selectedIds.length ? "selected" : undefined);
    const [operation, setOperation] = useState<SchoolPointsBatchOperation>("credit");
    const [amount, setAmount] = useState<number | null>(null);
    const [reason, setReason] = useState("");
    const [current, setCurrent] = useState<SchoolPointsBatchSummary>();
    const [detail, setDetail] = useState<Detail>();
    const [history, setHistory] = useState<PageResult<SchoolPointsBatchSummary>>();
    const [detailPage, setDetailPage] = useState(1);
    const [historyPage, setHistoryPage] = useState(1);
    const [onlyIssues, setOnlyIssues] = useState(false);
    const [batchId, setBatchId] = useState("");
    const [fromDate, setFromDate] = useState("");
    const [toDate, setToDate] = useState("");
    const [search, setSearch] = useState<{ batchId?: string; from?: string; to?: string }>({});
    const [revision, setRevision] = useState(0);
    const [busy, setBusy] = useState(false);
    const [loading, setLoading] = useState(false);
    const [attempted, setAttempted] = useState(false);
    const [error, setError] = useState("");
    const [loadError, setLoadError] = useState("");
    const activeId = current?.id;
    const waiting = current?.status === "running";
    const preview = current?.status === "preview" || (waiting && mode === "form");
    const visibleDetail = detail?.batch.status === (preview ? "preview" : "completed") ? detail : undefined;

    useEffect(() => {
        if (!waiting || !activeId) return;
        const events = adminEducationApi.watchSchoolPointsBatch(school.id, activeId);
        events.onmessage = (event) => {
            const { data: batch } = JSON.parse(event.data) as { data: SchoolPointsBatchSummary };
            if (batch.id !== activeId || batch.status !== "completed") return;
            events.close();
            setLoadError("");
            setOnlyIssues(false);
            setDetailPage(1);
            setCurrent(batch);
        };
        events.onerror = () => {
            if (events.readyState === EventSource.CLOSED) setLoadError("暂时无法读取批次结果，请重新连接。");
        };
        return () => events.close();
    }, [activeId, revision, school.id, waiting]);

    useEffect(() => {
        if (waiting || (!activeId && mode !== "history")) return;
        let cancelled = false;
        setLoading(true);
        setLoadError("");
        const action = activeId
            ? adminEducationApi.getSchoolPointsBatch(school.id, activeId, { page: detailPage, filter: onlyIssues ? (preview ? "issues" : "failed") : undefined }).then((result) => {
                  if (cancelled) return;
                  setDetail(result);
                  if (current?.status === "preview" && result.batch.status !== "preview") {
                      setError("");
                      setCurrent(result.batch);
                      setOnlyIssues(false);
                      setDetailPage(1);
                  }
              })
            : adminEducationApi.listSchoolPointsBatches(school.id, { page: historyPage, ...search }).then((result) => {
                  if (!cancelled) setHistory(result);
              });
        void action
            .catch((reason: unknown) => {
                if (!cancelled) setLoadError(errorMessage(reason));
            })
            .finally(() => {
                if (!cancelled) setLoading(false);
            });
        return () => {
            cancelled = true;
        };
    }, [activeId, current?.status, detailPage, historyPage, mode, onlyIssues, preview, revision, school.id, search, waiting]);

    const canPreview = Boolean(scope && (operation === "reset" || amount) && reason.trim() && (scope !== "selected" || selectedIds.length));

    const start = async () => {
        if (!scope || busy || (operation !== "reset" && !amount)) return;
        const adjustment = operation === "reset" ? { operation } : { operation, amount: Number(amount) };
        setBusy(true);
        setError("");
        try {
            setCurrent(await adminEducationApi.previewSchoolPointsBatch(school.id, { scope, ...adjustment, reason, ...(scope === "selected" ? { membershipIds: selectedIds } : {}) }));
            setDetailPage(1);
            setOnlyIssues(false);
            setAttempted(false);
            setDetail(undefined);
        } catch (failure) {
            setError(errorMessage(failure));
        } finally {
            setBusy(false);
        }
    };

    const confirm = async () => {
        if (!current || busy || waiting) return;
        setBusy(true);
        setAttempted(true);
        setError("");
        try {
            setCurrent(await adminEducationApi.confirmSchoolPointsBatch(school.id, current.id));
            setOnlyIssues(false);
            setDetailPage(1);
        } catch (failure) {
            setError(`${errorMessage(failure)}。请在此批次重试或刷新核对结果。`);
        } finally {
            setBusy(false);
        }
    };

    const batch = current;
    const inHistory = !current && mode === "history";
    const title = preview ? "预览积分调整" : batch ? (waiting ? "积分批次明细" : "积分批次结果") : inHistory ? "积分批次记录" : "批量调整个人永久积分";
    const resetDetail = () => {
        setCurrent(undefined);
        setDetail(undefined);
        setOnlyIssues(false);
        setDetailPage(1);
        setError("");
        setLoadError("");
    };

    return (
        <Modal
            open
            title={title}
            width="min(760px, calc(100vw - 24px))"
            maskClosable={false}
            onCancel={() => {
                if (!busy) onClose();
            }}
            footer={
                <div className="flex flex-wrap justify-end gap-2">
                    <Button disabled={busy} onClick={onClose}>
                        关闭
                    </Button>
                    {preview && !attempted ? (
                        <Button disabled={busy} onClick={resetDetail}>
                            返回修改
                        </Button>
                    ) : null}
                    {preview ? (
                        <Button type="primary" loading={busy || waiting} onClick={() => void confirm()}>
                            {attempted && !busy && !waiting ? "重试确认" : batch?.operation === "reset" ? "确认清零" : "确认执行"}
                        </Button>
                    ) : null}
                    {!batch && !inHistory ? (
                        <Button type="primary" loading={busy} disabled={!canPreview} onClick={() => void start()}>
                            预览调整
                        </Button>
                    ) : null}
                    {waiting && loadError ? (
                        <Button
                            onClick={() => {
                                setLoadError("");
                                setRevision((value) => value + 1);
                            }}
                        >
                            重新连接
                        </Button>
                    ) : null}
                    {batch && !preview && mode === "history" ? <Button onClick={resetDetail}>返回批次列表</Button> : null}
                </div>
            }
        >
            <div className="min-w-0 space-y-3">
                <p className="break-words text-sm font-semibold">学校 {batch?.schoolName ?? school.name}</p>
                {error || loadError ? (
                    <p role="alert" className="text-sm text-[var(--gm-danger)]">
                        {error || loadError}
                    </p>
                ) : null}
                {!batch && !inHistory ? (
                    <div className="grid min-w-0 gap-3 sm:grid-cols-2">
                        <div>
                            <span className="text-sm">账号范围</span>
                            <Select
                                aria-label="账号范围"
                                className="w-full"
                                disabled={busy}
                                placeholder="选择账号范围"
                                value={scope}
                                onChange={setScope}
                                options={scopeOptions.map((option) => ({ ...option, disabled: option.value === "selected" && !selectedIds.length }))}
                            />
                        </div>
                        <div>
                            <span className="text-sm">调整方向</span>
                            <Select
                                aria-label="调整方向"
                                className="w-full"
                                disabled={busy}
                                value={operation}
                                onChange={setOperation}
                                options={[
                                    { value: "credit", label: "增加" },
                                    { value: "debit", label: "扣减" },
                                    { value: "reset", label: "清零" },
                                ]}
                            />
                        </div>
                        {operation === "reset" ? (
                            <p className="self-center text-sm">将所选账号的个人永久积分余额扣到 0。</p>
                        ) : (
                            <label className="text-sm">
                                每人调整积分
                                <InputNumber className="w-full" disabled={busy} value={amount} min={0.01} precision={2} onChange={(value) => setAmount(value === null ? null : Number(value))} />
                            </label>
                        )}
                        <p className="self-center text-xs text-[var(--gm-text-3)]">{scope === "selected" ? `已勾选 ${selectedIds.length} 人` : "覆盖该范围的所有分页"}。仅纳入有效成员与有效平台账号。</p>
                        <label className="text-sm sm:col-span-2">
                            调整原因
                            <Input.TextArea disabled={busy} value={reason} rows={3} maxLength={500} onChange={(event) => setReason(event.target.value)} />
                        </label>
                    </div>
                ) : null}
                {inHistory ? (
                    <>
                        <form
                            className="flex flex-wrap items-end gap-2"
                            onSubmit={(event) => {
                                event.preventDefault();
                                const until = toDate ? new Date(`${toDate}T00:00:00`) : undefined;
                                if (until) until.setDate(until.getDate() + 1);
                                setSearch({ batchId: batchId.trim() || undefined, from: fromDate ? new Date(`${fromDate}T00:00:00`).toISOString() : undefined, to: until?.toISOString() });
                                setHistoryPage(1);
                            }}
                        >
                            <label className="min-w-0 flex-1 text-xs">
                                批次号
                                <Input value={batchId} onChange={(event) => setBatchId(event.target.value)} />
                            </label>
                            <label className="text-xs">
                                开始日期
                                <Input type="date" value={fromDate} onChange={(event) => setFromDate(event.target.value)} />
                            </label>
                            <label className="text-xs">
                                结束日期
                                <Input type="date" value={toDate} onChange={(event) => setToDate(event.target.value)} />
                            </label>
                            <Button htmlType="submit" loading={loading}>
                                查询
                            </Button>
                        </form>
                        {history?.items.length ? (
                            history.items.map((item) => (
                                <div key={item.id} className="space-y-1 rounded-lg border border-[var(--gm-border)] p-3 text-sm">
                                    <BatchSummary batch={item} />
                                    <Button
                                        size="small"
                                        onClick={() => {
                                            setDetail(undefined);
                                            setCurrent(item);
                                        }}
                                    >
                                        查看明细
                                    </Button>
                                </div>
                            ))
                        ) : (
                            <p className="text-sm">{loading ? "正在读取批次" : "暂无匹配的积分批次"}</p>
                        )}
                        {history && history.total > history.pageSize ? <Pagination current={historyPage} pageSize={history.pageSize} total={history.total} onChange={setHistoryPage} /> : null}
                    </>
                ) : null}
                {batch ? (
                    <>
                        <div className="rounded-lg border border-[var(--gm-border)] p-3 text-sm">
                            <BatchSummary batch={batch} preview={preview} />
                        </div>
                        <div className="flex flex-wrap items-center justify-between gap-2">
                            <label className="flex items-center gap-2 text-sm">
                                <input
                                    type="checkbox"
                                    className="gm-checkbox"
                                    checked={onlyIssues}
                                    disabled={busy || waiting}
                                    onChange={(event) => {
                                        setOnlyIssues(event.target.checked);
                                        setDetailPage(1);
                                    }}
                                />
                                {preview ? "仅看预估异常" : "仅看失败账号"}
                            </label>
                            {!waiting ? (
                                <Button loading={loading} disabled={busy} onClick={() => setRevision((value) => value + 1)}>
                                    刷新批次
                                </Button>
                            ) : null}
                        </div>
                        {visibleDetail?.items.items.map((item) => (
                            <article key={item.userId} className="space-y-1 break-words rounded-lg border border-[var(--gm-border)] p-3 text-sm">
                                <p>
                                    {item.displayName || item.username} · @{item.username} · 账号 ID {item.accountId}
                                </p>
                                {preview ? (
                                    <p>
                                        预览余额 {item.previewBalance}{" "}
                                        {item.previewIssue
                                            ? `· ${item.previewIssue}`
                                            : batch.operation === "reset"
                                              ? item.previewBalance === 0
                                                  ? "· 已为零"
                                                  : "· 预计清零"
                                              : batch.amount !== null && batch.amount < 0 && item.previewBalance < -batch.amount
                                                ? "· 预计扣至 0"
                                                : ""}
                                    </p>
                                ) : (
                                    <>
                                        <Tag>{item.status === "success" ? (batch.operation === "reset" && item.beforeBalance === 0 ? "无需变更" : "成功") : "失败"}</Tag>
                                        {item.failure ? <p>{item.failure}</p> : null}
                                        {item.beforeBalance !== null ? (
                                            <p>
                                                变更前 {item.beforeBalance} · 变更后 {item.afterBalance}
                                            </p>
                                        ) : null}
                                        {item.executedAt ? <p>处理时间 {formatTime(item.executedAt)}</p> : null}
                                        {item.recordId ? <p className="break-all text-xs">流水号 {item.recordId}</p> : null}
                                    </>
                                )}
                            </article>
                        ))}
                        {visibleDetail && !visibleDetail.items.total ? <p className="text-sm">暂无匹配明细</p> : null}
                        {visibleDetail && visibleDetail.items.total > visibleDetail.items.pageSize ? (
                            <Pagination disabled={busy || waiting} current={detailPage} pageSize={visibleDetail.items.pageSize} total={visibleDetail.items.total} onChange={setDetailPage} />
                        ) : null}
                    </>
                ) : null}
            </div>
        </Modal>
    );
}

function BatchSummary({ batch, preview = false }: { batch: SchoolPointsBatchSummary; preview?: boolean }) {
    return (
        <div className="space-y-1" aria-label="批次汇总" role="group">
            <p className="break-all">批次号 {batch.id}</p>
            <p className="break-words">
                {SCHOOL_POINTS_BATCH_SCOPES[batch.scope]} · {batch.amount === null ? "清零个人永久积分" : `每人 ${delta(batch.amount)} 积分`} · 操作人 {batch.actorName}
            </p>
            <p className="break-words">原因 {batch.reason}</p>
            {batch.confirmedAt ? <p>确认时间 {formatTime(batch.confirmedAt)}</p> : null}
            <p>
                确认名单 {batch.total} 人 · 排除 {batch.excluded} 人{batch.operation !== "reset" ? ` · 计划变更 ${delta(batch.plannedDelta)} 积分` : ""}
            </p>
            {preview ? (
                batch.operation === "reset" ? (
                    <>
                        <p>
                            预计清零 {batch.estimatedCount} 人 · 已为零 {batch.alreadyZeroCount} 人 · 预计扣减 {Math.abs(batch.estimatedDelta)} 积分
                            {batch.total > batch.estimatedCount + batch.alreadyZeroCount ? ` · 预计失败 ${batch.total - batch.estimatedCount - batch.alreadyZeroCount} 人` : ""}
                        </p>
                        <p>个人永久积分归账号所有。跨校成员使用同一份余额。以执行时的余额为准，实际扣减量可能与预览不同。</p>
                    </>
                ) : (
                    <p>
                        预计可调整 {batch.estimatedCount} 人 · 预计失败 {batch.total - batch.estimatedCount} 人 · 预计变更 {delta(batch.estimatedDelta)} 积分
                    </p>
                )
            ) : batch.status === "completed" ? (
                <p role="status">
                    已完成 · 成功 {batch.successful} · 失败 {batch.failed} · 实际变更 {delta(batch.actualDelta)} 积分
                </p>
            ) : null}
        </div>
    );
}

function delta(value: number) {
    return `${value > 0 ? "+" : ""}${value}`;
}

function formatTime(value: string) {
    return new Date(value).toLocaleString();
}

function errorMessage(error: unknown) {
    return error instanceof Error ? error.message : "操作失败";
}
