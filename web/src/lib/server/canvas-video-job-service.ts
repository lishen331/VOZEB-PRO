import { createHash } from "node:crypto";
import { Readable } from "node:stream";
import { AbortMultipartUploadCommand, CompleteMultipartUploadCommand, CreateMultipartUploadCommand, GetObjectCommand, HeadObjectCommand, ListPartsCommand, UploadPartCommand, type Part } from "@aws-sdk/client-s3";

import { CANVAS_VIDEO_PART_BYTES, parseCanvasVideoJob, type CanvasVideoOutput } from "@/lib/canvas-video-processing";
import { creativeUploadMaxBytes } from "@/lib/creative-upload";
import { getCanvasProjectForUser } from "./canvas-project-service";
import { getLocalMediaRegistration, registerLocalMediaAsset } from "./local-media-registry";
import { acquireMediaConcurrency, withMediaConcurrency } from "./media-concurrency";
import { createObjectStorageClient } from "./object-storage-client";
import { getObjectStorageRuntimeConfig } from "./object-storage-config";
import { readRequestBodyBytes, RequestBodyTooLargeError } from "./request-body-limit";
import { validateUploadBytes } from "./upload-media-validation";

export class CanvasVideoJobError extends Error {
    constructor(
        readonly status: number,
        message: string,
    ) {
        super(message);
    }
}

export async function canvasVideoJobRequest(request: Request, userId: string, projectId: string, jobId: string) {
    const query = new URL(request.url).searchParams;
    const uploadId = query.get("uploadId") || "";
    const cancelling = request.method === "DELETE" && uploadId;
    const project = cancelling ? null : await getCanvasProjectForUser(userId, projectId);
    const node = project?.nodes.find((item) => item.id === jobId && item.type === "video");
    const job = parseCanvasVideoJob(node?.metadata?.videoProcessing);
    if (!cancelling && job?.id !== jobId) throw new CanvasVideoJobError(404, "未找到画布视频任务");

    const digest = createHash("sha256")
        .update(JSON.stringify([userId, projectId, jobId]))
        .digest("hex");
    const storageKey = `permanent/videos/canvas-${digest}.mp4`;
    const url = `/api/generation-log-assets/${storageKey}`;
    const config = await getObjectStorageRuntimeConfig();
    if (!config.enabled) throw new CanvasVideoJobError(409, "请先在后台启用 OSS 对象存储");

    const object = { Bucket: config.bucket, Key: [config.prefix, "media", "generation", storageKey].filter(Boolean).join("/") };
    const client = createObjectStorageClient(config);
    let streaming = false;
    try {
        if (request.method === "GET" && (query.has("source") || !uploadId)) {
            if (!query.has("source")) {
                const saved = await getLocalMediaRegistration(storageKey);
                if (saved?.ownerUserId === userId) return { output: { ...(await headResult()), storageKey, url, bytes: saved.bytes } };
            }
            const source = project?.nodes.find((item) => item.id === job?.sourceNodeId && item.type === "video");
            const key = source?.metadata?.storageKey || (source?.metadata?.serverUrl || source?.metadata?.content || "").match(/^\/api\/(?:generation-log-assets|reference-assets)\/([^?]+)/)?.[1];
            const registration = key ? await getLocalMediaRegistration(key) : null;
            if (!registration || registration.ownerUserId !== userId || registration.type !== "video") throw new CanvasVideoJobError(404, "找不到已保存的源视频");
            if (!query.has("source")) return { output: null };
            if (registration.storageProvider !== "object") {
                const path = registration.scope === "generation" ? "generation-log-assets" : "reference-assets";
                return Response.redirect(new URL(`/api/${path}/${registration.storageKey.split("/").map(encodeURIComponent).join("/")}`, request.url), 307);
            }
            if (!registration.externalObjectKey || registration.externalStorageId !== config.id) throw new CanvasVideoJobError(409, "源视频所属的对象存储不可用");
            const range = request.headers.get("range");
            if (range && !/^bytes=\d+-\d*$/.test(range)) throw new CanvasVideoJobError(416, "不支持该视频读取范围");
            const permit = acquireMediaConcurrency("local", `user:${userId}`);
            if (!permit) throw new CanvasVideoJobError(429, "视频访问并发过多，请稍后重试");
            try {
                const upstream = await client.send(new GetObjectCommand({ Bucket: config.bucket, Key: registration.externalObjectKey, Range: range || undefined }), { abortSignal: request.signal });
                if (!(upstream.Body instanceof Readable)) throw new CanvasVideoJobError(502, "源视频读取失败");
                const stream = upstream.Body;
                stream.once("close", () => client.destroy());
                streaming = true;
                const headers = new Headers({ "Content-Type": registration.mimeType, "Accept-Ranges": "bytes", "Cache-Control": "private, no-store" });
                if (upstream.ContentLength !== undefined) headers.set("Content-Length", String(upstream.ContentLength));
                if (upstream.ContentRange) headers.set("Content-Range", upstream.ContentRange);
                return withMediaConcurrency(new Response(Readable.toWeb(stream) as ReadableStream<Uint8Array>, { status: upstream.ContentRange ? 206 : 200, headers }), permit, request.signal);
            } catch (error) {
                permit.release();
                throw error;
            }
        }

        if (request.method === "POST" && !uploadId) {
            const existing = await headResult();
            if (existing) return { output: await register(existing) };
            const { width, height, durationMs } = parseOutput(await request.json().catch(() => null));
            const started = await client.send(
                new CreateMultipartUploadCommand({ ...object, ContentType: "video/mp4", Metadata: { "storage-key": storageKey, scope: "generation", width: String(width), height: String(height), "duration-ms": String(durationMs) } }),
            );
            if (!started.UploadId) throw new CanvasVideoJobError(502, "OSS 未返回分片会话");
            return { uploadId: started.UploadId };
        }
        if (!uploadId) throw new CanvasVideoJobError(400, "缺少分片会话");
        const upload = { ...object, UploadId: uploadId };
        if (request.method === "DELETE") {
            await client.send(new AbortMultipartUploadCommand(upload)).catch((error: unknown) => {
                if (!(error instanceof Error && error.name === "NoSuchUpload")) throw error;
            });
            return { cancelled: true };
        }
        if (request.method === "PUT") {
            const part = Number(query.get("part"));
            if (!Number.isSafeInteger(part) || part < 1 || part > Math.ceil(creativeUploadMaxBytes("video") / CANVAS_VIDEO_PART_BYTES)) throw new CanvasVideoJobError(400, "无效分片序号");
            const bytes = await readRequestBodyBytes(request, CANVAS_VIDEO_PART_BYTES).catch((error: unknown) => {
                if (error instanceof RequestBodyTooLargeError) throw new CanvasVideoJobError(413, "视频分片过大");
                throw error;
            });
            if (!bytes.length) throw new CanvasVideoJobError(400, "视频分片为空");
            if (
                part === 1 &&
                (await validateUploadBytes(Buffer.from(bytes.subarray(0, 4100)), "video").then(
                    (value) => value.mimeType !== "video/mp4",
                    () => true,
                ))
            )
                throw new CanvasVideoJobError(400, "结果必须是有效的 MP4 视频");
            await client.send(new UploadPartCommand({ ...upload, PartNumber: part, Body: bytes, ContentLength: bytes.length }), { abortSignal: request.signal });
            return { part };
        }

        const existing = await headResult();
        if (existing) return { output: await register(existing) };
        const parts: Part[] = [];
        let marker: string | undefined;
        do {
            const listed = await client.send(new ListPartsCommand({ ...upload, PartNumberMarker: marker })).catch((error: unknown) => {
                if (error instanceof Error && error.name === "NoSuchUpload") return null;
                throw error;
            });
            if (!listed) return request.method === "GET" ? { expired: true } : Promise.reject(new CanvasVideoJobError(409, "上传会话已过期，请重试"));
            parts.push(...(listed.Parts || []));
            marker = listed.IsTruncated ? listed.NextPartNumberMarker : undefined;
        } while (marker);
        if (request.method === "GET") return { parts: parts.map(({ PartNumber, Size }) => ({ part: PartNumber, bytes: Size })) };

        const result = parseOutput(await request.json().catch(() => null));
        const expectedCount = Math.ceil(result.bytes / CANVAS_VIDEO_PART_BYTES);
        if (parts.length !== expectedCount || parts.some(({ PartNumber, ETag, Size }, index) => PartNumber !== index + 1 || !ETag || Size !== Math.min(CANVAS_VIDEO_PART_BYTES, result.bytes - index * CANVAS_VIDEO_PART_BYTES))) {
            throw new CanvasVideoJobError(409, "视频分片尚未上传完整");
        }
        await client.send(new CompleteMultipartUploadCommand({ ...upload, MultipartUpload: { Parts: parts.map(({ ETag, PartNumber }) => ({ ETag, PartNumber })) } })).catch(async (error: unknown) => {
            if ((await headResult())?.bytes !== result.bytes) throw error;
        });
        return { output: await register((await headResult()) || result) };
    } finally {
        if (!streaming) client.destroy();
    }

    async function headResult() {
        try {
            const result = await client.send(new HeadObjectCommand(object));
            if (!result.ContentLength) return null;
            const width = Number(result.Metadata?.width);
            const height = Number(result.Metadata?.height);
            const durationMs = Number(result.Metadata?.["duration-ms"]);
            const dimensions = [width, height, durationMs].every((n) => Number.isSafeInteger(n) && n > 0) ? { width, height, durationMs } : undefined;
            return { ...dimensions, bytes: result.ContentLength };
        } catch (error) {
            if (error instanceof Error && ["NotFound", "NoSuchKey", "404"].includes(error.name)) return null;
            throw error;
        }
    }

    async function register(output: Pick<CanvasVideoOutput, "bytes"> & Partial<CanvasVideoOutput>) {
        await registerLocalMediaAsset({
            storageKey,
            scope: "generation",
            storageClass: "permanent",
            type: "video",
            ownerUserId: userId,
            source: "canvas",
            originalName: job?.operation === "interpolate" ? "视频补帧-60fps.mp4" : `视频超分-${job?.preset.toUpperCase()}.mp4`,
            taskId: jobId,
            projectId,
            mimeType: "video/mp4",
            bytes: output.bytes,
            storageProvider: "object",
            externalStorageId: config.id,
            externalObjectKey: object.Key,
            externalSyncedAt: new Date().toISOString(),
        });
        return { ...output, storageKey, url };
    }
}

function parseOutput(value: unknown): CanvasVideoOutput {
    if (!value || typeof value !== "object") throw new CanvasVideoJobError(400, "缺少结果信息");
    const { width, height, durationMs, bytes } = value as CanvasVideoOutput;
    if (![width, height, durationMs, bytes].every((n) => Number.isSafeInteger(n) && n > 0) || bytes > creativeUploadMaxBytes("video")) throw new CanvasVideoJobError(400, "无效的视频结果信息");
    return { width, height, durationMs, bytes };
}
