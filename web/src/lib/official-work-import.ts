import Papa from "papaparse";

import { CSV_ENCODING_ERROR, decodeCsvBytes } from "@/lib/csv-encoding";
import { WORK_CATEGORIES, type WorkCategory } from "@/lib/work-publication-options";

import { WORK_PRESENTATION_LABELS, type WorkPresentationIdentity } from "@/lib/work-presentation-identity";

const COLUMNS = ["title", "description", "publicPrompt", "category", "tags", "presentationIdentity", "authorName", "authorDisplay", "coverFile", "mediaFiles"] as const;
const TEMPLATE_NOTE = "字段说明";
const TEMPLATE_HINT = "填写提示";
export type OfficialWorkImportRow = {
    row: number;
    title: string;
    description: string;
    publicPrompt: string;
    category: WorkCategory;
    tags: string[];
    authorName: string;
    authorDisplay: "custom" | "hidden";
    presentationIdentity: WorkPresentationIdentity | null;
    coverFile: string;
    mediaFiles: string[];
};
export type OfficialWorkImportResult = { ok: true; rows: OfficialWorkImportRow[] } | { ok: false; row?: number; message: string };
type NamedMedia = { name: string; type: string };
export type OfficialWorkMatchedRow<T> = OfficialWorkImportRow & { coverFileObject: T; mediaFileObjects: T[] };

export function parseOfficialWorkImportCsv(source: string): OfficialWorkImportResult {
    const parsed = Papa.parse<Record<(typeof COLUMNS)[number], string> & { __parsed_extra?: string[] }>(source, { header: true, skipEmptyLines: true });
    const fields = parsed.meta.fields || [];
    if (fields.length !== COLUMNS.length || COLUMNS.some((column, index) => fields[index] !== column)) return { ok: false, row: 1, message: "CSV 表头不匹配，请下载新版 CSV 模板" };
    if (parsed.errors.length || parsed.data.some((item) => item.__parsed_extra?.length)) return { ok: false, message: "CSV 存在格式错误或额外列" };
    const seen = new Set<string>();
    const rows: OfficialWorkImportRow[] = [];
    for (const [index, item] of parsed.data.entries()) {
        const title = item.title.trim();
        if (title === TEMPLATE_NOTE && (item.description === TEMPLATE_HINT || COLUMNS.some((column) => column === item.description)) && item.publicPrompt.trim() && COLUMNS.slice(3).every((column) => !item[column].trim())) continue;
        const coverFile = item.coverFile.trim();
        const mediaFiles = [
            ...new Set(
                item.mediaFiles
                    .split("|")
                    .map((file) => file.trim())
                    .filter(Boolean),
            ),
        ];
        if (!title || !coverFile || !mediaFiles.length) return { ok: false, row: index + 2, message: "作品标题、封面文件和媒体文件必填" };
        const category = item.category.trim() || "其他";
        const identity = item.presentationIdentity?.trim();
        const presentationIdentity = !identity || identity === WORK_PRESENTATION_LABELS.official ? "official" : identity === WORK_PRESENTATION_LABELS.example ? "example" : null;
        const authorDisplay = item.authorDisplay.trim() || "custom";
        if (!WORK_CATEGORIES.some((value) => value === category)) return { ok: false, row: index + 2, message: "作品分类无效" };
        if (authorDisplay !== "custom" && authorDisplay !== "hidden") return { ok: false, row: index + 2, message: "作者展示方式应填写 custom 或 hidden" };
        const signature = JSON.stringify([title, category, coverFile, mediaFiles.slice().sort()]);
        if (seen.has(signature)) return { ok: false, row: index + 2, message: "导入清单中存在重复作品" };
        seen.add(signature);
        rows.push({
            row: index + 2,
            title,
            description: item.description.trim(),
            publicPrompt: item.publicPrompt.trim(),
            category: category as WorkCategory,
            tags: item.tags
                .split(/[|;；]/)
                .map((tag) => tag.trim())
                .filter(Boolean),
            authorName: item.authorName.trim(),
            authorDisplay,
            presentationIdentity,
            coverFile,
            mediaFiles,
        });
    }
    return rows.length ? { ok: true, rows } : { ok: false, message: "CSV 中没有待导入作品" };
}

export function parseOfficialWorkImportCsvBytes(buffer: ArrayBuffer): OfficialWorkImportResult {
    const text = decodeCsvBytes(buffer);
    return text === null ? { ok: false, message: CSV_ENCODING_ERROR } : parseOfficialWorkImportCsv(text);
}

export function matchOfficialWorkImportFiles<T extends NamedMedia>(rows: readonly OfficialWorkImportRow[], files: readonly T[]): { ok: true; rows: OfficialWorkMatchedRow<T>[] } | { ok: false; row?: number; message: string } {
    const byName = new Map<string, T>();
    for (const file of files) {
        const name = file.name.split(/[\\/]/).pop() || file.name;
        if (byName.has(name)) return { ok: false, message: `媒体文件名“${name}”重名，无法唯一匹配` };
        byName.set(name, file);
    }
    const matched: OfficialWorkMatchedRow<T>[] = [];
    for (const row of rows) {
        const names = new Set([row.coverFile, ...row.mediaFiles]);
        for (const name of names) {
            if (!byName.has(name)) return { ok: false, row: row.row, message: `第 ${row.row} 行找不到媒体文件“${name}”` };
        }
        const mediaFileObjects = row.mediaFiles.map((name) => byName.get(name)!);
        if (mediaFileObjects.some((file) => !((file.type.startsWith("image/") && file.type !== "image/svg+xml") || file.type.startsWith("video/")))) return { ok: false, row: row.row, message: "作品广场仅支持图片或视频文件，不支持音频" };
        const coverFileObject = byName.get(row.coverFile)!;
        if (!coverFileObject.type.startsWith("image/") || coverFileObject.type === "image/svg+xml") return { ok: false, row: row.row, message: `第 ${row.row} 行的封面“${row.coverFile}”必须是图片` };
        matched.push({ ...row, coverFileObject, mediaFileObjects });
    }
    return { ok: true, rows: matched };
}

const TEMPLATE_NOTES = {
    title: "作品标题，必填，最多 100 字符。",
    description: "作品说明，选填，最多 2,000 字符。",
    publicPrompt: "公开提示词，选填，最多 8,000 字符。",
    category: `可填写 ${WORK_CATEGORIES.join("、")}，留空按其他。`,
    tags: "作品标签，选填，多个标签用 | 分隔。",
    authorName: "官方发布填写官方署名，留空显示平台官方。模拟用户填写昵称，必填，最多 80 字符。",
    authorDisplay: "留空按 custom 显示署名。仅官方发布可填写 hidden 隐藏署名。",
    coverFile: "封面图片文件名，必填，与所选媒体的文件名一致。",
    mediaFiles: "作品媒体文件名，必填。多个图片或视频用 | 分隔，同一行作为一个作品。",
    presentationIdentity: "填写官方发布或模拟用户，留空按官方发布。",
} satisfies Record<(typeof COLUMNS)[number], string>;

export const OFFICIAL_WORK_IMPORT_CSV_TEMPLATE = `\uFEFF${Papa.unparse([
    [...COLUMNS],
    ["春日海报", "春日主题视觉作品", "", "插画", "国风|海报", WORK_PRESENTATION_LABELS.official, "平台官方", "custom", "春日封面.png", "春日封面.png|春日细节.png"],
    ["校园短片", "校园生活短片", "", "视频", "校园|短片", WORK_PRESENTATION_LABELS.official, "", "hidden", "校园封面.png", "校园封面.png|校园短片.mp4"],
    ["山间日记", "同组插画", "", "插画", "风景|插画", WORK_PRESENTATION_LABELS.example, "山海造物", "", "山间封面.png", "山间封面.png|山间细节.png"],
    [TEMPLATE_NOTE, TEMPLATE_HINT, "请替换上方示例，每行填写一个作品。下方说明可保留，导入时会自动跳过。", "", "", "", "", "", "", ""],
    ...COLUMNS.map((column) => [TEMPLATE_NOTE, column, TEMPLATE_NOTES[column], "", "", "", "", "", "", ""]),
])}`;
