export function completedPracticeImageTool(payload: Record<string, unknown>) {
    const tool = payload.practiceImageTool;
    if (tool === "local-edit" || tool === "expression-reference" || tool === "ai-outpainting" || tool === "image-lighting") return tool;
    if (payload.source !== "practice" || payload.kind !== "edit") return undefined;
    if (isObject(payload.practiceOutpainting)) return "ai-outpainting";
    if (payload.title === "表情参考" && isObject(payload.practiceExpression)) return "expression-reference";
    if (payload.title === "局部编辑" && isObject(payload.mask)) return "local-edit";
}

function isObject(value: unknown) {
    return value !== null && typeof value === "object" && !Array.isArray(value);
}
