import {
  normalizeMentions,
  withMentions,
  type MentionDraftEntry,
} from "~/features/posts/model/mentions";
import type {
  GroupCategory,
  CommentImageInput,
  CreatedPostComment,
  PostAttachment,
  PostComment,
  PostFormValues,
  PostIdentity,
  PostFileUploadState,
  PostReaction,
  PostSaveProgress,
  PreparedCommentImage,
  PreparedPostFile,
  ProfilePostFormValues,
  ReactionSummary,
  AnonymousActivitySourceKind,
} from "~/features/posts/model/types";
import { invalidatePostPreview } from "~/features/posts/data/cache";
import { uploadPostAttachment } from "~/features/posts/data/files";
import { hydratePostComments } from "~/features/posts/data/queries";
import { getSupabase } from "~/shared/supabase/client";
import { isAlreadyUploaded } from "~/shared/supabase/upload";

export async function createGroupCategory(
  groupId: string,
  name: string,
  position?: number,
): Promise<GroupCategory> {
  const { data, error } = await getSupabase().rpc("create_group_category", {
    p_group_id: groupId,
    p_name: name,
    p_position: position,
  });
  if (error) throw error;
  return data;
}

export async function updateGroupCategory(
  categoryId: string,
  name: string,
  position: number,
): Promise<GroupCategory> {
  const { data, error } = await getSupabase().rpc("update_group_category", {
    p_category_id: categoryId,
    p_name: name,
    p_position: position,
  });
  if (error) throw error;
  return data;
}

export async function moveGroupCategory(
  categoryId: string,
  direction: -1 | 1,
): Promise<GroupCategory[]> {
  const { data, error } = await getSupabase().rpc("move_group_category", {
    p_category_id: categoryId,
    p_direction: direction,
  });
  if (error) throw error;
  return data;
}

export async function deleteGroupCategory(categoryId: string): Promise<void> {
  const { error } = await getSupabase().rpc("delete_group_category", {
    p_category_id: categoryId,
  });
  if (error) throw error;
}

export async function restrictGroupAnonymousActivity(
  sourceKind: AnonymousActivitySourceKind,
  sourceId: string,
  reason: string,
  durationDays: number,
) {
  const { data, error } = await getSupabase().rpc(
    "restrict_group_anonymous_activity",
    {
      p_source_kind: sourceKind,
      p_source_id: sourceId,
      p_reason: reason,
      p_duration_days: durationDays,
    },
  );
  if (error) throw error;
  const restriction = data?.[0];
  if (!restriction) throw new Error("익명 활동을 차단하지 못했습니다.");
  return restriction;
}

export async function cancelGroupAnonymousActivityRestriction(
  sourceKind: AnonymousActivitySourceKind,
  sourceId: string,
): Promise<void> {
  const { error } = await getSupabase().rpc(
    "cancel_group_anonymous_activity_restriction",
    { p_source_kind: sourceKind, p_source_id: sourceId },
  );
  if (error) throw error;
}

async function createGroupPost(
  groupId: string,
  values: PostFormValues,
  publish = true,
): Promise<string> {
  const mentions = normalizeMentions(values.body, values.mentions);
  const { data, error } = await getSupabase().rpc("create_group_post", {
    p_group_id: groupId,
    p_title: values.title,
    p_body: mentions.body,
    p_category_id: values.categoryId || undefined,
    p_author_identity: values.authorIdentity,
    p_publish: publish,
    p_mention_pub_ids: mentions.pubIds,
  });
  if (error) throw error;
  return data;
}

type PreparedAttachmentRow = Awaited<ReturnType<typeof preparePostAttachment>>;

interface PostUploadFileState extends PostFileUploadState {
  attachment?: PreparedAttachmentRow;
  uploaded: boolean;
  finalized: boolean;
  /**
   * 원본과 보관 GIF를 따로 기록한다. 업로드는 덮어쓰지 않아, 올라간 원본을 다시 올리면 거절된다.
   * `attempted`는 응답을 잃은 앞선 시도가 있었는지를 남겨, 다시 올릴 때의 "이미 있음"을 성공으로 본다.
   */
  objectUploaded?: boolean;
  objectAttempted?: boolean;
  gifUploaded?: boolean;
  gifAttempted?: boolean;
  promise?: Promise<string>;
  removed?: boolean;
}

/** 다시 올릴 때 Storage가 "이미 있음"으로 거절하면 앞선 시도가 저장을 마친 것이라 올라간 것으로 본다. */
async function uploadUnlessStored(
  retried: boolean,
  upload: () => Promise<void>,
): Promise<void> {
  try {
    await upload();
  } catch (error) {
    if (retried && isAlreadyUploaded(error)) return;
    throw error;
  }
}

type PostUploadListener = (
  key: string,
  state: PostFileUploadState | undefined,
) => void;

interface QueuedUpload {
  key: string;
  run: () => Promise<string>;
  resolve: (id: string) => void;
  reject: (error: unknown) => void;
}

export interface PostUploadSession {
  postId?: string;
  postPromise?: Promise<string>;
  authorIdentity?: PostFormValues["authorIdentity"];
  files: Map<string, PostUploadFileState>;
  listeners: Set<PostUploadListener>;
  queue: QueuedUpload[];
  activeUploads: number;
  cancelled: boolean;
  controllers: Map<string, AbortController>;
}

export function createPostUploadSession(): PostUploadSession {
  return {
    files: new Map(),
    listeners: new Set(),
    queue: [],
    activeUploads: 0,
    cancelled: false,
    controllers: new Map(),
  };
}

export function subscribePostUploadSession(
  session: PostUploadSession,
  listener: PostUploadListener,
): () => void {
  session.listeners.add(listener);
  session.files.forEach((state, key) => listener(key, state));
  return () => session.listeners.delete(listener);
}

function notifyPostUpload(
  session: PostUploadSession,
  key: string,
  state: PostUploadFileState | undefined,
) {
  session.listeners.forEach((listener) => listener(key, state));
}

function updatePostUpload(
  session: PostUploadSession,
  key: string,
  patch: Partial<PostUploadFileState>,
) {
  const state = session.files.get(key);
  if (!state) return;
  Object.assign(state, patch);
  notifyPostUpload(session, key, { ...state });
}

function registerPostFiles(
  files: PreparedPostFile[],
  session: PostUploadSession,
) {
  files.forEach((item) => {
    if (session.files.has(item.key)) return;
    const state: PostUploadFileState = {
      status: "queued",
      progress: 0,
      uploaded: false,
      finalized: false,
    };
    session.files.set(item.key, state);
    notifyPostUpload(session, item.key, { ...state });
  });
}

function drainPostUploadQueue(session: PostUploadSession) {
  if (session.cancelled) {
    const error = new DOMException("Upload aborted", "AbortError");
    session.queue.splice(0).forEach((task) => task.reject(error));
    return;
  }
  while (session.activeUploads < 3 && session.queue.length > 0) {
    const task = session.queue.shift()!;
    session.activeUploads += 1;
    void task
      .run()
      .then(task.resolve, task.reject)
      .finally(() => {
        session.activeUploads -= 1;
        drainPostUploadQueue(session);
      });
  }
}

function enqueuePostUpload(
  key: string,
  session: PostUploadSession,
  run: () => Promise<string>,
): Promise<string> {
  const promise = new Promise<string>((resolve, reject) => {
    session.queue.push({ key, run, resolve, reject });
  });
  drainPostUploadQueue(session);
  return promise;
}

type PreparedCommentImageRow = Awaited<
  ReturnType<typeof prepareCommentImageUpload>
>;

export interface CommentImageUploadSession {
  files: Map<
    string,
    {
      image: PreparedCommentImageRow;
      uploaded: boolean;
      finalized: boolean;
    }
  >;
}

export function createCommentImageUploadSession(): CommentImageUploadSession {
  return { files: new Map() };
}

async function prepareCommentImageUpload(
  postId: string,
  item: PreparedCommentImage,
) {
  const { data, error } = await getSupabase().rpc("prepare_comment_image", {
    p_post_id: postId,
    p_mime_type: item.file.type,
    p_size_bytes: item.file.size,
    p_width: item.width,
    p_height: item.height,
  });
  if (error) throw error;
  return data;
}

async function uploadCommentImage(
  postId: string,
  item: PreparedCommentImage,
  session: CommentImageUploadSession,
): Promise<string> {
  let state = session.files.get(item.key);
  if (!state) {
    state = {
      image: await prepareCommentImageUpload(postId, item),
      uploaded: false,
      finalized: false,
    };
    session.files.set(item.key, state);
  }
  if (!state.uploaded) {
    try {
      await uploadPostAttachment(state.image.object_path, item.file);
      state.uploaded = true;
    } catch (uploadError) {
      // 첨부와 같은 이유로 finalize를 한 번 더 믿는다 — `finalize_comment_image`도
      // storage.objects를 대조하므로, 통과했다면 응답만 잃었던 것이다.
      try {
        const { error } = await getSupabase().rpc("finalize_comment_image", {
          p_image_id: state.image.id,
        });
        if (error) throw error;
        state.uploaded = true;
        state.finalized = true;
      } catch {
        throw uploadError;
      }
    }
  }
  if (!state.finalized) {
    const { error } = await getSupabase().rpc("finalize_comment_image", {
      p_image_id: state.image.id,
    });
    if (error) throw error;
    state.finalized = true;
  }
  return state.image.id;
}

async function hydrateCommittedComment(
  comment: Omit<PostComment, "images" | "author_avatar_url">,
): Promise<PostComment> {
  try {
    return (await hydratePostComments([comment]))[0];
  } catch {
    // The database commit already succeeded. Treat a follow-up metadata/signing
    // failure as a temporary missing preview rather than inviting a duplicate retry.
    return { ...comment, author_avatar_url: null, images: [] };
  }
}

async function commitGroupPost(
  postId: string,
  values: PostFormValues,
  attachmentIds: string[],
  publish: boolean,
): Promise<void> {
  // 편집기가 매긴 번호를 본문에 남은 토큰 기준으로 다시 매긴다. 서버는 ordinal 을 배열 첨자로
  // 쓰고 1~50 만 받으므로, 넣었다 지우기를 반복한 본문을 그대로 보내면 상한에 걸린다.
  const mentions = normalizeMentions(values.body, values.mentions);
  const { error } = await getSupabase().rpc("commit_group_post", {
    p_post_id: postId,
    p_title: values.title,
    p_body: mentions.body,
    p_category_id: values.categoryId || undefined,
    p_attachment_ids: attachmentIds,
    p_publish: publish,
    p_mention_pub_ids: mentions.pubIds,
  });
  if (error) throw error;
  invalidatePostPreview(postId);
}

async function preparePostAttachment(postId: string, item: PreparedPostFile) {
  const { data, error } = await getSupabase().rpc("prepare_post_attachment", {
    p_post_id: postId,
    p_original_filename: item.file.name,
    p_mime_type: item.file.type || "application/octet-stream",
    p_size_bytes: item.file.size,
    p_width: item.width ?? undefined,
    p_height: item.height ?? undefined,
    p_media_kind: item.motionKind,
    p_keep_gif: item.motionKind === "gif" && item.gif ? true : undefined,
  });
  if (error) throw error;
  return data;
}

async function finalizePostAttachment(attachmentId: string): Promise<void> {
  const { error } = await getSupabase().rpc("finalize_post_attachment", {
    p_attachment_id: attachmentId,
  });
  if (error) throw error;
}

async function deletePreparedPostAttachment(
  attachmentId: string,
): Promise<void> {
  const { error } = await getSupabase().rpc("delete_post_attachment", {
    p_attachment_id: attachmentId,
  });
  if (error) throw error;
}

async function runPostFileUpload(
  postId: string,
  item: PreparedPostFile,
  session: PostUploadSession,
): Promise<string> {
  const state = session.files.get(item.key)!;
  const controller = new AbortController();
  session.controllers.set(item.key, controller);
  try {
    if (session.cancelled || state.removed)
      throw new DOMException("Upload aborted", "AbortError");
    if (!state.attachment) {
      updatePostUpload(session, item.key, {
        status: "uploading",
        progress: 0,
        error: undefined,
      });
      state.attachment = await preparePostAttachment(postId, item);
    }
    if (!state.uploaded) {
      try {
        const gifPath = state.attachment.gif_path;
        const gif = gifPath ? item.gif : null;
        // 보관 GIF가 원본보다 클 수 있어 진행률은 두 파일을 합친 바이트로 보인다.
        const totalBytes = item.file.size + (gif?.size ?? 0);
        const reportBytes = (bytes: number) =>
          updatePostUpload(session, item.key, {
            status: "uploading",
            progress: totalBytes > 0 ? bytes / totalBytes : 1,
          });
        if (!state.objectUploaded) {
          const retried = state.objectAttempted === true;
          state.objectAttempted = true;
          await uploadUnlessStored(retried, () =>
            uploadPostAttachment(
              state.attachment!.object_path,
              item.file,
              (progress) => reportBytes(progress * item.file.size),
              controller.signal,
            ),
          );
          state.objectUploaded = true;
        }
        // 보관 GIF는 첨부의 일부라 실패하면 첨부 전체가 실패한다. finalize가 없으면 거절한다.
        if (gifPath && gif && !state.gifUploaded) {
          const retried = state.gifAttempted === true;
          state.gifAttempted = true;
          await uploadUnlessStored(retried, () =>
            uploadPostAttachment(
              gifPath,
              gif,
              (progress) => reportBytes(item.file.size + progress * gif.size),
              controller.signal,
            ),
          );
          state.gifUploaded = true;
        }
        // 축소본 생성은 원본 업로드와 겹친다. finalize 전에만 준비되면 되므로, 여기서 결과를
        // 기다려 올린다. 실패해도 원본 첨부는 그대로 확정한다.
        const thumbnail = item.thumbnailPromise
          ? await item.thumbnailPromise
          : item.thumbnail;
        if (state.attachment.thumbnail_path && thumbnail) {
          await uploadPostAttachment(
            state.attachment.thumbnail_path,
            thumbnail,
            undefined,
            controller.signal,
          ).catch(() => undefined);
        }
        state.uploaded = true;
      } catch (uploadError) {
        // 업로드가 실패로 보여도 finalize가 통과하면 object는 올라간 것이다(소유자·크기·MIME을 storage.objects와 대조한다). 응답만 잃은 경우를 건진다.
        // object가 없으면 finalize가 P0002로 던지므로 원래 업로드 오류를 올린다.
        try {
          await finalizePostAttachment(state.attachment.id);
          state.uploaded = true;
          state.finalized = true;
        } catch {
          throw uploadError;
        }
      }
    }
    if (!state.finalized) {
      await finalizePostAttachment(state.attachment.id);
      state.finalized = true;
    }
    if (state.removed) {
      await deletePreparedPostAttachment(state.attachment.id);
      state.attachment = undefined;
      throw new Error("removed");
    }
    updatePostUpload(session, item.key, { status: "ready", progress: 1 });
    return state.attachment.id;
  } catch (error) {
    if (!state.removed) {
      updatePostUpload(session, item.key, {
        status: "error",
        error:
          error instanceof Error
            ? error.message
            : "파일을 업로드하지 못했습니다.",
      });
    }
    throw error;
  } finally {
    session.controllers.delete(item.key);
  }
}

function ensurePostFileUpload(
  postId: string,
  item: PreparedPostFile,
  session: PostUploadSession,
): Promise<string> {
  if (session.cancelled)
    return Promise.reject(new DOMException("Upload aborted", "AbortError"));
  let state = session.files.get(item.key);
  if (!state) {
    state = {
      status: "queued",
      progress: 0,
      uploaded: false,
      finalized: false,
    };
    session.files.set(item.key, state);
    notifyPostUpload(session, item.key, { ...state });
  }
  if (state.status === "ready" && state.attachment) {
    return Promise.resolve(state.attachment.id);
  }
  if (state.promise) return state.promise;
  state.removed = false;
  state.error = undefined;
  state.promise = enqueuePostUpload(item.key, session, () =>
    runPostFileUpload(postId, item, session),
  ).finally(() => {
    const current = session.files.get(item.key);
    if (current) current.promise = undefined;
  });
  return state.promise;
}

async function ensureGroupUploadDraft(
  groupId: string,
  identity: PostIdentity,
  session: PostUploadSession,
): Promise<string> {
  if (session.postId) return session.postId;
  session.postPromise ??= (async () => {
    const { data, error } = await getSupabase().rpc(
      "create_group_post_upload_draft",
      { p_group_id: groupId, p_author_identity: identity },
    );
    if (error) throw error;
    session.postId = data;
    session.authorIdentity = identity;
    return data;
  })().finally(() => {
    session.postPromise = undefined;
  });
  return session.postPromise;
}

async function ensureProfileUploadDraft(
  timelinePubId: string,
  visibility: ProfilePostFormValues["visibility"],
  session: PostUploadSession,
): Promise<string> {
  if (session.postId) return session.postId;
  session.postPromise ??= createProfilePost(timelinePubId, visibility)
    .then((postId) => {
      session.postId = postId;
      return postId;
    })
    .finally(() => {
      session.postPromise = undefined;
    });
  return session.postPromise;
}

export async function preuploadGroupPostFiles(
  groupId: string,
  identity: PostIdentity,
  files: PreparedPostFile[],
  session: PostUploadSession,
): Promise<void> {
  registerPostFiles(files, session);
  try {
    const postId = await ensureGroupUploadDraft(groupId, identity, session);
    await Promise.all(
      files.map((item) => ensurePostFileUpload(postId, item, session)),
    );
  } catch (error) {
    files.forEach((item) => {
      const state = session.files.get(item.key);
      if (state?.status === "queued")
        updatePostUpload(session, item.key, {
          status: "error",
          error:
            error instanceof Error
              ? error.message
              : "업로드를 시작하지 못했습니다.",
        });
    });
    throw error;
  }
}

export async function preuploadProfilePostFiles(
  timelinePubId: string,
  visibility: ProfilePostFormValues["visibility"],
  files: PreparedPostFile[],
  session: PostUploadSession,
): Promise<void> {
  registerPostFiles(files, session);
  try {
    const postId = await ensureProfileUploadDraft(
      timelinePubId,
      visibility,
      session,
    );
    await Promise.all(
      files.map((item) => ensurePostFileUpload(postId, item, session)),
    );
  } catch (error) {
    files.forEach((item) => {
      const state = session.files.get(item.key);
      if (state?.status === "queued")
        updatePostUpload(session, item.key, {
          status: "error",
          error:
            error instanceof Error
              ? error.message
              : "업로드를 시작하지 못했습니다.",
        });
    });
    throw error;
  }
}

export async function preuploadPostFiles(
  postId: string,
  files: PreparedPostFile[],
  session: PostUploadSession,
): Promise<void> {
  session.postId = postId;
  registerPostFiles(files, session);
  await Promise.all(
    files.map((item) => ensurePostFileUpload(postId, item, session)),
  );
}

export async function discardPostFileUpload(
  key: string,
  session: PostUploadSession,
): Promise<void> {
  const state = session.files.get(key);
  if (!state) return;
  state.removed = true;
  session.controllers.get(key)?.abort();
  const queuedIndex = session.queue.findIndex((task) => task.key === key);
  if (queuedIndex >= 0) {
    const [task] = session.queue.splice(queuedIndex, 1);
    task.reject(new DOMException("Upload aborted", "AbortError"));
  }
  if (state.promise) {
    try {
      await state.promise;
    } catch {
      // Failed and removed uploads have no live attachment to keep in the editor.
    }
  }
  if (state.attachment) {
    await deletePreparedPostAttachment(state.attachment.id);
  }
  session.files.delete(key);
  notifyPostUpload(session, key, undefined);
}

export async function discardPostUploadDraft(
  kind: "group" | "profile",
  session: PostUploadSession,
): Promise<void> {
  cancelPostUploads(session);
  if (session.postPromise) {
    try {
      await session.postPromise;
    } catch {
      return;
    }
  }
  if (!session.postId) return;
  if (kind === "group") await deleteGroupPost(session.postId);
  else await deleteProfilePost(session.postId);
  session.postId = undefined;
  session.files.clear();
}

export async function discardPostUploads(
  session: PostUploadSession,
): Promise<void> {
  cancelPostUploads(session);
  await Promise.allSettled(
    [...session.files.values()].flatMap((state) =>
      state.promise ? [state.promise] : [],
    ),
  );
  await Promise.allSettled(
    [...session.files.values()].flatMap((state) =>
      state.attachment
        ? [deletePreparedPostAttachment(state.attachment.id)]
        : [],
    ),
  );
}

function cancelPostUploads(session: PostUploadSession) {
  session.cancelled = true;
  session.files.forEach((state) => {
    state.removed = true;
  });
  session.controllers.forEach((controller) => controller.abort());
  drainPostUploadQueue(session);
}

async function uploadPreparedFiles(
  postId: string,
  files: PreparedPostFile[],
  session: PostUploadSession,
  onProgress?: (
    progress: PostSaveProgress,
    completed: number,
    total: number,
  ) => void,
): Promise<string[]> {
  onProgress?.("uploading", 0, files.length);
  const ids = await Promise.all(
    files.map((item) => ensurePostFileUpload(postId, item, session)),
  );
  onProgress?.("uploading", files.length, files.length);
  return ids;
}

/** 화면의 표시 순서(기존 ID + 새 파일 local key)를 커밋용 첨부 ID 배열로 옮긴다. 업로드 뒤에만 새 파일 ID가 정해진다. */
function resolveAttachmentOrder(
  order: string[],
  existing: PostAttachment[],
  removedIds: Set<string>,
  additions: PreparedPostFile[],
  addedIds: string[],
): string[] {
  const addedByKey = new Map(
    additions.map((item, index) => [item.key, addedIds[index]]),
  );
  const existingIds = new Set(existing.map((item) => item.attachment_id));
  return order.flatMap((key) => {
    if (existingIds.has(key) && !removedIds.has(key)) return [key];
    const addedId = addedByKey.get(key);
    return addedId ? [addedId] : [];
  });
}

export async function createGroupPostWithAttachments(
  groupId: string,
  values: PostFormValues,
  files: PreparedPostFile[],
  session: PostUploadSession,
  onProgress?: (
    progress: PostSaveProgress,
    completed: number,
    total: number,
  ) => void,
): Promise<string> {
  onProgress?.("creating", 0, files.length);
  if (session.postPromise) await session.postPromise;
  if (session.postId && session.authorIdentity !== values.authorIdentity) {
    const { error } = await getSupabase().rpc(
      "update_group_post_draft_identity",
      {
        p_post_id: session.postId,
        p_author_identity: values.authorIdentity,
      },
    );
    if (error) throw error;
    session.authorIdentity = values.authorIdentity;
  }
  const postId =
    session.postId ?? (await createGroupPost(groupId, values, false));
  session.postId = postId;
  session.authorIdentity = values.authorIdentity;
  const ids = await uploadPreparedFiles(postId, files, session, onProgress);
  onProgress?.("publishing", files.length, files.length);
  await commitGroupPost(postId, values, ids, true);
  return postId;
}

export async function updateGroupPostWithAttachments(
  postId: string,
  values: PostFormValues,
  existing: PostAttachment[],
  removedIds: Set<string>,
  additions: PreparedPostFile[],
  order: string[],
  session: PostUploadSession,
  onProgress?: (
    progress: PostSaveProgress,
    completed: number,
    total: number,
  ) => void,
): Promise<string> {
  session.postId = postId;
  const addedIds = await uploadPreparedFiles(
    postId,
    additions,
    session,
    onProgress,
  );
  const orderedIds = resolveAttachmentOrder(
    order,
    existing,
    removedIds,
    additions,
    addedIds,
  );
  onProgress?.("updating", 0, additions.length);
  await commitGroupPost(postId, values, orderedIds, false);
  return postId;
}

/** 개인 게시물 작성. 그룹과 같은 초안→업로드→커밋 흐름이며 커밋에 공개 범위가 들어갈 뿐이라 `uploadPreparedFiles()`를 공유한다. */
async function createProfilePost(
  timelinePubId: string,
  visibility: ProfilePostFormValues["visibility"],
): Promise<string> {
  const { data, error } = await getSupabase().rpc("create_profile_post", {
    p_timeline_pub_id: timelinePubId,
    p_visibility: visibility,
  });
  if (error) throw error;
  return data;
}

async function commitProfilePost(
  postId: string,
  values: ProfilePostFormValues,
  attachmentIds: string[],
  publish: boolean,
): Promise<void> {
  const { error } = await getSupabase().rpc("commit_profile_post", {
    p_post_id: postId,
    p_body: values.body,
    p_attachment_ids: attachmentIds,
    p_publish: publish,
    p_visibility: values.visibility,
  });
  if (error) throw error;
  // 고친 제목·본문·사진과 바뀐 공개 범위가 메시지 안 카드에 바로 반영되게 한다.
  invalidatePostPreview(postId);
}

export async function createProfilePostWithAttachments(
  timelinePubId: string,
  values: ProfilePostFormValues,
  files: PreparedPostFile[],
  session: PostUploadSession,
  onProgress?: (
    progress: PostSaveProgress,
    completed: number,
    total: number,
  ) => void,
): Promise<string> {
  onProgress?.("creating", 0, files.length);
  if (session.postPromise) await session.postPromise;
  const postId =
    session.postId ??
    (await createProfilePost(timelinePubId, values.visibility));
  session.postId = postId;
  const ids = await uploadPreparedFiles(postId, files, session, onProgress);
  onProgress?.("publishing", files.length, files.length);
  await commitProfilePost(postId, values, ids, true);
  return postId;
}

export async function updateProfilePostWithAttachments(
  postId: string,
  values: ProfilePostFormValues,
  existing: PostAttachment[],
  removedIds: Set<string>,
  additions: PreparedPostFile[],
  order: string[],
  session: PostUploadSession,
  onProgress?: (
    progress: PostSaveProgress,
    completed: number,
    total: number,
  ) => void,
): Promise<string> {
  session.postId = postId;
  const addedIds = await uploadPreparedFiles(
    postId,
    additions,
    session,
    onProgress,
  );
  const orderedIds = resolveAttachmentOrder(
    order,
    existing,
    removedIds,
    additions,
    addedIds,
  );
  onProgress?.("updating", 0, additions.length);
  await commitProfilePost(postId, values, orderedIds, false);
  return postId;
}

export async function deleteProfilePost(postId: string): Promise<void> {
  const { error } = await getSupabase().rpc("delete_profile_post", {
    p_post_id: postId,
  });
  if (error) throw error;
  invalidatePostPreview(postId);
}

export async function deleteGroupPost(postId: string): Promise<void> {
  const { error } = await getSupabase().rpc("delete_group_post", {
    p_post_id: postId,
  });
  if (error) throw error;
  invalidatePostPreview(postId);
}

export async function setGroupPostPinned(
  postId: string,
  pinned: boolean,
): Promise<string> {
  const { data, error } = await getSupabase().rpc("set_group_post_pinned", {
    p_post_id: postId,
    p_pinned: pinned,
  });
  if (error) throw error;
  return data;
}

/** 댓글 작성. RPC가 정본 행을 돌려주므로 재검증 대신 병합한다 — 재검증은 펼친 답글 묶음과 이전 페이지까지 되돌린다. */
export async function createPostComment(
  postId: string,
  body: string,
  authorIdentity: PostIdentity,
  parentCommentId?: string | null,
  image?: CommentImageInput,
  mentionEntries: MentionDraftEntry[] = [],
  session = createCommentImageUploadSession(),
): Promise<CreatedPostComment> {
  const imageId =
    image && "file" in image
      ? await uploadCommentImage(postId, image, session)
      : undefined;
  const mentions = normalizeMentions(body, mentionEntries);
  const { data, error } = await getSupabase().rpc("create_post_comment", {
    p_post_id: postId,
    p_body: mentions.body,
    p_author_identity: authorIdentity,
    p_parent_comment_id: parentCommentId ?? undefined,
    p_image_id: imageId,
    p_mention_pub_ids: mentions.pubIds,
  });
  if (error) throw error;
  const row = data?.[0];
  if (!row) throw new Error("댓글을 저장하지 못했습니다.");
  // 정본 count는 댓글 행이 아니라 게시물의 것이다. 행에 섞인 채로 두면 목록 캐시가
  // 댓글 필드로 오해한다. 여기서 떼어 내고 나머지만 댓글로 수화한다.
  const { post_comment_count: commentCount, ...comment } = row;
  return {
    comment: await hydrateCommittedComment(withMentions(comment)),
    commentCount,
  };
}

export async function updatePostComment(
  commentId: string,
  body: string,
  postId: string,
  image: CommentImageInput | undefined,
  mentionEntries: MentionDraftEntry[] = [],
  session = createCommentImageUploadSession(),
): Promise<PostComment> {
  const imageId =
    image && "file" in image
      ? await uploadCommentImage(postId, image, session)
      : image && "image_id" in image
        ? image.image_id
        : undefined;
  const mentions = normalizeMentions(body, mentionEntries);
  const { data, error } = await getSupabase().rpc("update_post_comment", {
    p_comment_id: commentId,
    p_body: mentions.body,
    p_image_id: imageId,
    p_remove_image: image === null,
    p_mention_pub_ids: mentions.pubIds,
  });
  if (error) throw error;
  const comment = data?.[0];
  if (!comment) throw new Error("댓글을 수정하지 못했습니다.");
  return hydrateCommittedComment(withMentions(comment));
}

/** 댓글 삭제. 삭제 트리거가 센 게시물 정본 댓글 수를 돌려준다 — 연쇄 삭제 규칙(기능 명세 §9.4)을 클라이언트가 옮겨 적지 않는다. */
export async function deletePostComment(commentId: string): Promise<number> {
  const { data, error } = await getSupabase().rpc("delete_post_comment", {
    p_comment_id: commentId,
  });
  if (error) throw error;
  if (typeof data !== "number") {
    throw new Error("댓글을 삭제하지 못했습니다.");
  }
  return data;
}

/** 반응 쓰기. 넷 다 갱신된 요약을 돌려주고 화면은 이 정본으로 덮는다(상위 반응 순위는 클라이언트가 못 맞힌다). 실명/익명은 그룹 정책이 정한다. */
export async function setPostReaction(
  postId: string,
  reaction: PostReaction,
): Promise<ReactionSummary> {
  const { data, error } = await getSupabase().rpc("set_post_reaction", {
    p_post_id: postId,
    p_reaction: reaction,
  });
  if (error) throw error;
  return readSummary(data);
}

export async function clearPostReaction(
  postId: string,
): Promise<ReactionSummary> {
  const { data, error } = await getSupabase().rpc("clear_post_reaction", {
    p_post_id: postId,
  });
  if (error) throw error;
  return readSummary(data);
}

export async function setCommentReaction(
  commentId: string,
  reaction: PostReaction,
): Promise<ReactionSummary> {
  const { data, error } = await getSupabase().rpc("set_comment_reaction", {
    p_comment_id: commentId,
    p_reaction: reaction,
  });
  if (error) throw error;
  return readSummary(data);
}

export async function clearCommentReaction(
  commentId: string,
): Promise<ReactionSummary> {
  const { data, error } = await getSupabase().rpc("clear_comment_reaction", {
    p_comment_id: commentId,
  });
  if (error) throw error;
  return readSummary(data);
}

function readSummary(rows: ReactionSummary[] | null): ReactionSummary {
  const summary = rows?.[0];
  if (!summary) throw new Error("반응을 저장하지 못했습니다.");
  return summary;
}

/** 이미 담은 글이면 아무 일도 하지 않는다. 담은 사람과 시각은 서버가 정한다. */
export async function addPostScrap(postId: string): Promise<void> {
  const { error } = await getSupabase()
    .from("post_scraps")
    .upsert(
      { post_id: postId },
      { onConflict: "profile_id,post_id", ignoreDuplicates: true },
    );
  if (error) throw error;
}

/** RLS가 내 행만 지우게 하므로 게시물만 가리킨다. */
export async function removePostScrap(postId: string): Promise<void> {
  const { error } = await getSupabase()
    .from("post_scraps")
    .delete()
    .eq("post_id", postId);
  if (error) throw error;
}
