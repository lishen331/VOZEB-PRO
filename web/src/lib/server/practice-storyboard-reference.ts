import { GenerationSubmissionSafeFailure } from "@/lib/server/generation-submission-error";
import { getLocalMediaRegistration, isLocalMediaRegistrationExpired } from "@/lib/server/local-media-registry";
import { localMediaStorageKeyFromValue } from "@/lib/server/local-media-references";
import { createExternalMediaReadUrl } from "@/lib/server/object-storage-service";
import { createSignedReferenceAssetUrl } from "@/lib/server/reference-asset-access";

export async function resolveStoryboardReferenceUrl(value: string, ownerUserId: string, textPublicOrigin?: string) {
    const key = localMediaStorageKeyFromValue(value);
    const media = key ? await getLocalMediaRegistration(key) : null;
    if (!media || media.ownerUserId !== ownerUserId || media.scope !== "reference" || media.type !== "image" || isLocalMediaRegistrationExpired(media)) {
        throw new GenerationSubmissionSafeFailure("参考图已失效，请重新上传");
    }
    if (media.storageProvider === "object") {
        const url = await createExternalMediaReadUrl(null, media).catch(() => null);
        if (!url) throw new GenerationSubmissionSafeFailure("无法为 OSS 参考图创建读取链接");
        return url;
    }
    if (textPublicOrigin === undefined) return value;
    const url = createSignedReferenceAssetUrl(key, textPublicOrigin, ownerUserId);
    if (!url) throw new GenerationSubmissionSafeFailure("当前环境无法签发素材读取凭证");
    return url;
}
