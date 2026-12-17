import type {
  CommentImage,
  PostAttachment,
} from "~/features/posts/model/types";
import type { Json } from "~/shared/supabase/database.types";

/**
 * 목록 RPC가 `jsonb`로 함께 내려주는 첨부 배열을 읽는다. 서명 URL은 비워 두고 호출부가 채운다.
 * 모양이 어긋난 항목은 버린다 — 첨부 하나 때문에 목록 전체가 실패하지 않게. 대신 경고를 남긴다.
 * 이 모양은 `private.post_attachments_json()`이 정하므로, 경고가 보이면 둘이 어긋난 것이다.
 */
export function readAttachmentsJson(
  value: Json | undefined,
  postId: string,
): PostAttachment[] {
  if (!Array.isArray(value)) {
    console.warn("Post attachments are not an array", { postId, value });
    return [];
  }

  return value.flatMap((item) => {
    if (
      !item ||
      Array.isArray(item) ||
      typeof item !== "object" ||
      typeof item.attachment_id !== "string" ||
      typeof item.object_path !== "string" ||
      typeof item.original_filename !== "string" ||
      typeof item.storage_bucket !== "string" ||
      typeof item.mime_type !== "string" ||
      typeof item.position !== "number" ||
      typeof item.size_bytes !== "number"
    ) {
      console.warn("Dropped a malformed post attachment", { postId, item });
      return [];
    }

    return [
      {
        attachment_id: item.attachment_id,
        post_id: postId,
        storage_bucket: item.storage_bucket,
        object_path: item.object_path,
        original_filename: item.original_filename,
        position: item.position,
        mime_type: item.mime_type,
        size_bytes: item.size_bytes,
        width: typeof item.width === "number" ? item.width : null,
        height: typeof item.height === "number" ? item.height : null,
        media_kind:
          typeof item.media_kind === "string" ? item.media_kind : null,
        signedUrl: null,
        thumbnail_path:
          typeof item.thumbnail_path === "string" ? item.thumbnail_path : null,
        thumbnailUrl: null,
        gif_path: typeof item.gif_path === "string" ? item.gif_path : null,
        gifUrl: null,
        ...(item.expired === true ? { expired: true } : {}),
      },
    ];
  });
}

/** 서명할 원본 경로. 보존 기간이 지난 첨부는 파일이 지워져 없다. */
export function signableObjectPath(
  attachment: Pick<PostAttachment, "object_path" | "expired">,
): string | null {
  return attachment.expired ? null : attachment.object_path;
}

/** 서명할 보관 GIF 경로. 보관 GIF는 MP4와 함께 만료된다. */
export function signableGifPath(
  attachment: Pick<PostAttachment, "gif_path" | "expired">,
): string | null {
  return attachment.expired ? null : (attachment.gif_path ?? null);
}

/** 아직 원본 URL을 받지 못했다. 파일이 지워진 첨부는 기다릴 URL이 없다. */
export function isMissingFileUrl(attachment: PostAttachment): boolean {
  return !attachment.expired && !attachment.signedUrl;
}

/** 경로는 있는데 아직 URL이 없는 사진·파일·아바타가 있는지. */
export function hasUnsignedMedia(post: {
  author_avatar_path: string | null;
  author_avatar_url: string | null;
  attachments: readonly PostAttachment[];
}): boolean {
  return (
    Boolean(post.author_avatar_path && !post.author_avatar_url) ||
    post.attachments.some(
      (attachment) =>
        isMissingFileUrl(attachment) ||
        Boolean(attachment.thumbnail_path && !attachment.thumbnailUrl),
    )
  );
}

/**
 * 첨부 묶음의 원본, 축소본과 보관 GIF 경로. 한 번의 `createPostAttachmentUrls()`로 넘긴다 — 경로를
 * 나눠 두 번 부르면 서명 배치가 갈라져 왕복이 는다.
 */
export function attachmentPaths(
  attachments: readonly Pick<
    PostAttachment,
    "object_path" | "thumbnail_path" | "gif_path" | "expired"
  >[],
): (string | null)[] {
  return attachments.flatMap((attachment) => {
    const paths = [signableObjectPath(attachment), attachment.thumbnail_path];
    return attachment.gif_path
      ? [...paths, signableGifPath(attachment)]
      : paths;
  });
}

/** 서명에 실패한 경로는 null로 둔다. 원시 경로를 남기면 `<img src>`가 상대 경로로 나가 깨진다. */
export function applyAttachmentUrls(
  attachments: readonly PostAttachment[],
  urls: Map<string, string>,
): PostAttachment[] {
  const urlFor = (path: string | null) =>
    path ? (urls.get(path) ?? null) : null;
  return attachments.map((attachment) => ({
    ...attachment,
    signedUrl: urlFor(signableObjectPath(attachment)),
    thumbnailUrl: urlFor(attachment.thumbnail_path),
    gifUrl: urlFor(signableGifPath(attachment)),
  }));
}

/**
 * 댓글 목록 RPC가 함께 내려주는 이미지 배열을 읽는다. 모양은 `private.comment_images_json()`이
 * 정한다. 첨부와 같은 이유로 어긋난 항목만 버리고 경고를 남긴다.
 */
export function readCommentImagesJson(
  value: Json | undefined,
  comment: { comment_id: string; post_id: string },
): CommentImage[] {
  if (!Array.isArray(value)) {
    console.warn("Comment images are not an array", { comment, value });
    return [];
  }

  return value.flatMap((item) => {
    if (
      !item ||
      Array.isArray(item) ||
      typeof item !== "object" ||
      typeof item.image_id !== "string" ||
      typeof item.storage_bucket !== "string" ||
      typeof item.object_path !== "string" ||
      typeof item.mime_type !== "string" ||
      typeof item.size_bytes !== "number" ||
      typeof item.width !== "number" ||
      typeof item.height !== "number" ||
      typeof item.ready_at !== "string"
    ) {
      console.warn("Dropped a malformed comment image", { comment, item });
      return [];
    }

    return [
      {
        image_id: item.image_id,
        comment_id: comment.comment_id,
        post_id: comment.post_id,
        storage_bucket: item.storage_bucket,
        object_path: item.object_path,
        mime_type: item.mime_type,
        size_bytes: item.size_bytes,
        width: item.width,
        height: item.height,
        ready_at: item.ready_at,
        signedUrl: null,
      },
    ];
  });
}
