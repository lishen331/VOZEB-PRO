import { describe, expect, it } from "vitest";

import { matchOfficialWorkImportFiles, OFFICIAL_WORK_IMPORT_CSV_TEMPLATE, parseOfficialWorkImportCsv, parseOfficialWorkImportCsvBytes } from "./official-work-import";

describe("official work bulk import manifest", () => {
    const oldHeader = "title,description,publicPrompt,category,tags,authorName,authorDisplay,coverFile,mediaFiles";
    const header = oldHeader.replace(",authorName,", ",presentationIdentity,authorName,");
    const chineseRow = "山海新作,,,插画,,,,custom,封面.png,封面.png|片段.mp4";

    it("validates the new header and uses the same author name column for both identities", () => {
        const simulated = "山间日记,,,插画,,模拟用户, 山海造物 ,custom,山间.png,山间.png|细节.png";
        expect(parseOfficialWorkImportCsv(`${header}\n${chineseRow}\n${simulated}`)).toMatchObject({
            ok: true,
            rows: [{ presentationIdentity: "official" }, { presentationIdentity: "example", authorName: "山海造物", mediaFiles: ["山间.png", "细节.png"] }],
        });
        for (const old of [oldHeader, `${oldHeader},presentationIdentity`, `${oldHeader},presentationIdentity,simulatedNickname`]) {
            expect(parseOfficialWorkImportCsv(`${old}\n${chineseRow}`)).toMatchObject({ ok: false, row: 1, message: expect.stringContaining("请下载新版 CSV 模板") });
        }
    });

    it("skips field instructions from the downloaded template without skipping a work with the same title", () => {
        expect(OFFICIAL_WORK_IMPORT_CSV_TEMPLATE.trimStart().split(/\r?\n/)[0]).toBe(header);
        expect(OFFICIAL_WORK_IMPORT_CSV_TEMPLATE).toContain("字段说明,authorName,");
        const source = `${OFFICIAL_WORK_IMPORT_CSV_TEMPLATE}\r\n字段说明,,,插画,,模拟用户,真实昵称,custom,新封面.png,新封面.png`;
        expect(parseOfficialWorkImportCsvBytes(new TextEncoder().encode(source).buffer)).toMatchObject({
            ok: true,
            rows: [{ presentationIdentity: "official" }, { presentationIdentity: "official", authorDisplay: "hidden" }, { presentationIdentity: "example", authorName: "山海造物" }, { title: "字段说明", authorName: "真实昵称" }],
        });
    });

    it("preserves invalid identity and nickname values for row repair", () => {
        expect(parseOfficialWorkImportCsv(`${header}\n作品,,,,,模拟用户, ,hidden,封面.png,封面.png`)).toMatchObject({
            ok: true,
            rows: [{ row: 2, presentationIdentity: "example", authorName: "", authorDisplay: "hidden" }],
        });
        expect(parseOfficialWorkImportCsv(`${header}\n${chineseRow.replace("插画,,,,", "插画,,未知身份,,")}`)).toMatchObject({ ok: true, rows: [{ row: 2, presentationIdentity: null }] });
    });

    it("decodes simulated users and Chinese nicknames from a GBK spreadsheet", () => {
        const bytes = Buffer.concat([Buffer.from(`${header}\nWork,,,,,`), Buffer.from("c4a3c4e2d3c3bba72cc9bdbaa3", "hex"), Buffer.from(",,cover.png,cover.png")]);
        expect(parseOfficialWorkImportCsvBytes(Uint8Array.from(bytes).buffer)).toMatchObject({ ok: true, rows: [{ presentationIdentity: "example", authorName: "山海" }] });
    });

    it("preserves GBK titles and matches media by the original Chinese filenames", () => {
        const gbkRow = Buffer.from("c9bdbaa3d0c2d7f72c2c2cb2e5bbad2c2c2c2c637573746f6d2cb7e2c3e62e706e672cb7e2c3e62e706e677cc6acb6ce2e6d7034", "hex");
        const manifest = Uint8Array.from(Buffer.concat([Buffer.from(`${header}\r\n`), gbkRow]));
        const parsed = parseOfficialWorkImportCsvBytes(manifest.buffer);
        expect(parsed).toEqual(parseOfficialWorkImportCsv(`${header}\r\n${chineseRow}`));
        if (!parsed.ok) throw new Error(parsed.message);
        const files = [new File(["i"], "封面.png", { type: "image/png" }), new File(["v"], "片段.mp4", { type: "video/mp4" })];
        expect(matchOfficialWorkImportFiles(parsed.rows, files)).toMatchObject({ ok: true, rows: [{ coverFileObject: files[0], mediaFileObjects: files }] });
    });

    it.each(["", "\uFEFF"])("preserves UTF-8 text with or without a BOM (%j)", (bom) => {
        const source = `${header}\r\n${chineseRow}`;
        expect(parseOfficialWorkImportCsvBytes(new TextEncoder().encode(bom + source).buffer)).toEqual(parseOfficialWorkImportCsv(source));
    });

    it("distinguishes invalid encoding from invalid headers and extra columns", () => {
        const encode = (source: string) => new TextEncoder().encode(source);
        for (const bytes of [Uint8Array.of(0xff), Uint8Array.of(0xef, 0xbb, 0xbf, 0xb7, 0xe2), encode(`${header}\n${chineseRow}\0`), encode(`${header}\n${chineseRow}\uFFFD`)]) {
            expect(parseOfficialWorkImportCsvBytes(bytes.buffer)).toMatchObject({ ok: false, message: expect.stringContaining("编码有误") });
        }
        expect(parseOfficialWorkImportCsvBytes(encode(`wrong,${header}\n${chineseRow}`).buffer)).toMatchObject({ ok: false, row: 1, message: expect.stringContaining("请下载新版 CSV 模板") });
        expect(parseOfficialWorkImportCsvBytes(encode(`${header}\n${chineseRow},多余`).buffer)).toMatchObject({ ok: false, message: expect.stringContaining("额外列") });
    });

    it("parses quoted Chinese metadata and maps media by exact filename", () => {
        const parsed = parseOfficialWorkImportCsv(`${header}\r\n"山海新作","作品, 简介","公开提示词","插画","国风|海报",,"项目组","custom","封面.png","封面.png|过程.mp4"`);
        expect(parsed).toMatchObject({ ok: true, rows: [{ title: "山海新作", description: "作品, 简介", tags: ["国风", "海报"] }] });
        if (!parsed.ok) throw new Error(parsed.message);
        const files = [new File(["i"], "封面.png", { type: "image/png" }), new File(["v"], "过程.mp4", { type: "video/mp4" })];
        expect(matchOfficialWorkImportFiles(parsed.rows, files)).toMatchObject({ ok: true, rows: [{ coverFileObject: files[0], mediaFileObjects: files }] });
    });
    it("rejects missing titles, wrong columns, duplicate rows, missing files and ambiguous filenames", () => {
        expect(parseOfficialWorkImportCsv(`${header},extra\n作品,简介,,插画,,,官方,custom,封面.png,封面.png,多余`)).toMatchObject({ ok: false, row: 1 });
        expect(parseOfficialWorkImportCsv(`${header}\n,简介,,插画,,,官方,custom,封面.png,封面.png`)).toMatchObject({ ok: false, row: 2 });
        expect(parseOfficialWorkImportCsv(`${header}\n作品,简介,,插画,,,官方,custom,封面.png,封面.png\n作品,简介,,插画,,,官方,custom,封面.png,封面.png`)).toMatchObject({ ok: false, row: 3, message: expect.stringContaining("重复") });
        const parsed = parseOfficialWorkImportCsv(`${header}\n作品,简介,,视频,,,官方,custom,封面.png,封面.png|片段.mp4`);
        if (!parsed.ok) throw new Error(parsed.message);
        expect(matchOfficialWorkImportFiles(parsed.rows, [new File(["i"], "封面.png", { type: "image/png" })])).toMatchObject({ ok: false, row: 2, message: expect.stringContaining("片段.mp4") });
        expect(matchOfficialWorkImportFiles(parsed.rows, [new File(["i"], "封面.png", { type: "image/png" }), new File(["i"], "封面.png", { type: "image/png" }), new File(["v"], "片段.mp4", { type: "video/mp4" })])).toMatchObject({
            ok: false,
            message: expect.stringContaining("重名"),
        });
    });
    it("requires an image cover and rejects audio", () => {
        const parsed = parseOfficialWorkImportCsv(`${header}\n作品,简介,,视频,,,官方,custom,封面.png,封面.png|片段.mp4`);
        if (!parsed.ok) throw new Error(parsed.message);
        const cover = new File(["i"], "封面.png", { type: "image/png" });
        const video = new File(["v"], "片段.mp4", { type: "video/mp4" });
        expect(matchOfficialWorkImportFiles([{ ...parsed.rows[0], coverFile: "片段.mp4" }], [cover, video])).toMatchObject({ ok: false, message: expect.stringContaining("必须是图片") });
        expect(matchOfficialWorkImportFiles([{ ...parsed.rows[0], mediaFiles: [...parsed.rows[0].mediaFiles, "旁白.wav"] }], [cover, video, new File(["a"], "旁白.wav", { type: "audio/wav" })])).toMatchObject({
            ok: false,
            message: expect.stringContaining("音频"),
        });
    });
});
