export type SchoolPointsBatchScope = "all" | "teacher" | "student" | "selected";

export type SchoolPointsBatchOperation = "credit" | "debit" | "reset";

export type SchoolPointsBatchInput = {
    scope: SchoolPointsBatchScope;
    membershipIds?: string[];
    reason: string;
} & ({ operation: "credit" | "debit"; amount: number } | { operation: "reset" });

export type SchoolPointsBatchSummary = {
    id: string;
    schoolId: string;
    schoolName: string;
    actorId: string;
    actorName: string;
    scope: SchoolPointsBatchScope;
    operation: SchoolPointsBatchOperation;
    amount: number | null;
    reason: string;
    createdAt: string;
    confirmedAt: string | null;
    status: "preview" | "running" | "completed";
    total: number;
    excluded: number;
    plannedDelta: number;
    estimatedCount: number;
    alreadyZeroCount: number;
    estimatedDelta: number;
    pending: number;
    successful: number;
    failed: number;
    actualDelta: number;
};

export type SchoolPointsBatchItem = {
    userId: string;
    accountId: string;
    username: string;
    displayName: string;
    previewBalance: number;
    previewIssue: string | null;
    status: "pending" | "success" | "failed";
    beforeBalance: number | null;
    afterBalance: number | null;
    failure: string | null;
    recordId: string | null;
    executedAt: string | null;
};

export const SCHOOL_POINTS_BATCH_SCOPES = {
    all: "全校有效成员",
    teacher: "仅教师",
    student: "仅学生",
    selected: "已勾选成员",
} satisfies Record<SchoolPointsBatchScope, string>;
