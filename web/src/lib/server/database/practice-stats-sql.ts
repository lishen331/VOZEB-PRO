// Existing image tasks may predate the practiceImageTool marker.
export const practiceImageToolSql = `CASE
    WHEN task.payload->>'practiceImageTool' IN ('local-edit', 'expression-reference', 'ai-outpainting', 'image-lighting') THEN task.payload->>'practiceImageTool'
    WHEN task.payload->>'source' = 'practice' AND task.payload->>'kind' = 'edit' THEN CASE
        WHEN jsonb_typeof(task.payload->'practiceOutpainting') = 'object' THEN 'ai-outpainting'
        WHEN task.payload->>'title' = '表情参考' AND jsonb_typeof(task.payload->'practiceExpression') = 'object' THEN 'expression-reference'
        WHEN task.payload->>'title' = '局部编辑' AND jsonb_typeof(task.payload->'mask') = 'object' THEN 'local-edit'
    END
END`;
