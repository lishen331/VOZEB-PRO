import type { PublishedGalleryItemRecord } from "@/lib/server/database";
import { userAvatarUrl } from "@/lib/user-avatar";
import { cleanOfficialWorkTitle, normalizeOfficialCategory } from "@/lib/work-publication-import";

import { displayWorkCount } from "@/lib/work-display-count";

export function publicGalleryItem(item: PublishedGalleryItemRecord) {
    const profileAuthor = item.publicationOrigin !== "official" && item.authorDisplay === "profile";
    const title = item.publicationOrigin === "official" ? cleanOfficialWorkTitle(item.title) : item.title;
    const category = item.publicationOrigin === "official" ? normalizeOfficialCategory(item.category) : item.category;
    return {
        slug: item.slug,
        sourceType: item.sourceType,
        publicationOrigin: item.publicationOrigin,
        presentationIdentity: item.publicationOrigin === "official" ? (item.presentationIdentity ?? "official") : undefined,
        viewCount: displayWorkCount(item.viewCount, item.displayViewOffset),
        likeCount: displayWorkCount(item.likeCount, item.displayLikeOffset),
        isFeatured: item.isFeatured,
        hasProcess: item.hasProcess,
        processVersionId: item.processVersionId,
        publishedAt: item.publishedAt,
        title,
        description: item.description,
        publicPrompt: item.publicPrompt,
        category,
        tags: item.tags,
        authorName: item.authorDisplay === "hidden" ? undefined : item.authorName,
        authorUsername: profileAuthor ? item.authorUsername : undefined,
        authorAvatarUrl: profileAuthor && item.authorUsername && item.authorAvatarStorageKey ? userAvatarUrl(item.authorUsername, item.authorAvatarUpdatedAt) : undefined,
        preview:
            item.assetId && item.assetMediaType
                ? {
                      id: item.assetId,
                      mediaType: item.assetMediaType,
                      mimeType: item.assetMimeType || "",
                      url: `/api/public/works/${encodeURIComponent(item.slug)}/media/${encodeURIComponent(item.assetId)}`,
                  }
                : undefined,
    };
}
