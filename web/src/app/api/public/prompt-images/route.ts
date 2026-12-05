import { createPublicPromptImage, createUnavailablePublicPromptImage, readOriginalPublicPromptImage } from "@/lib/server/public-prompt-image";

export const runtime = "nodejs";

const imageHeaders = {
    "Cross-Origin-Resource-Policy": "same-origin",
    "X-Content-Type-Options": "nosniff",
    "X-Robots-Tag": "noindex, nofollow, noarchive",
};

export async function GET(request: Request) {
    const params = new URL(request.url).searchParams;
    const path = params.get("path");
    const original = params.get("format") === "original";
    if (!path) return Response.json({ code: 400, data: null, msg: "缺少图片路径" }, { status: 400 });
    try {
        const image = original ? await readOriginalPublicPromptImage(path) : await createPublicPromptImage(path, params.get("width"));
        if (!image) return Response.json({ code: 400, data: null, msg: "图片路径无效" }, { status: 400 });
        const { bytes, contentType } = Buffer.isBuffer(image) ? { bytes: image, contentType: "image/webp" } : image;
        return new Response(new Uint8Array(bytes), {
            headers: { ...imageHeaders, "Cache-Control": "public, max-age=31536000, immutable", "Content-Type": contentType },
        });
    } catch (error) {
        console.warn("Public prompt image unavailable", error instanceof Error ? error.message : error);
        if (original) return Response.json({ code: 502, data: null, msg: "提示词原图暂时不可用" }, { status: 502, headers: { "Cache-Control": "no-store" } });
        const image = await createUnavailablePublicPromptImage(params.get("width"));
        return new Response(new Uint8Array(image), {
            headers: { ...imageHeaders, "Cache-Control": "no-store", "Content-Type": "image/webp" },
        });
    }
}
