import { storyKeys } from "~/features/stories/data/cache";
import {
  createImageStory,
  isStoryPublishUnconfirmed,
} from "~/features/stories/data/files";
import {
  createTextStory,
  isStoryLimitError,
} from "~/features/stories/data/mutations";
import type {
  StoryAudience,
  StoryBackground,
  StoryLayout,
} from "~/features/stories/model/story";
import { getQueryClient } from "~/shared/lib/query-client";
import { setUnsavedWork } from "~/shared/lib/unsaved-work";

interface StoryDraftBase {
  content: string;
  linkUrl: string | null;
  layout: StoryLayout | null;
  audience: StoryAudience;
}

/** 작성 창이 공유를 누를 때 넘기는, 올릴 준비가 끝난 스토리. */
export type StoryDraft =
  | (StoryDraftBase & {
      kind: "photo";
      /** `compressImage(…, "screen")`을 거친 원본. */
      file: File;
      /** `compressImage(…, "card")`를 거친 레일 축소본. */
      thumbnail: File;
      width: number;
      height: number;
    })
  | (StoryDraftBase & { kind: "text"; background: StoryBackground });

/**
 * 올리기가 어떻게 끝났는지. `unconfirmed`는 게시 요청의 응답만 끊겨 올라갔는지 모르는 경우다.
 * 다시 시도하게 두면 같은 스토리가 두 번 올라갈 수 있어 목록에서 걷는다.
 */
export type StoryUploadOutcome =
  "published" | "failed" | "limit-reached" | "unconfirmed";

/**
 * 끝났을 때 사용자에게 알리는 일은 부른 쪽 몫이다. 레일을 떠난 뒤에 끝날 수도 있으므로 컴포넌트
 * state에 기대지 않는 함수를 넘긴다.
 */
type StoryUploadListener = (outcome: StoryUploadOutcome) => void;

export interface StoryUpload {
  id: number;
  /** 올린 사람. 계정을 바꾼 뒤 남의 올리기가 레일에 보이지 않게 가른다. */
  ownerPubId: string;
  draft: StoryDraft;
  /** 사진 스토리의 레일 카드 미리보기. 올리기가 목록에서 빠질 때 해제한다. */
  previewUrl: string | null;
  status: "uploading" | "failed";
  onSettled: StoryUploadListener;
}

/*
 * 올리는 중이거나 실패한 스토리. 공유를 누르면 작성 창은 바로 닫히고 올리기는 여기서 이어진다.
 * 레일을 떠나도(다른 화면으로 가도) 계속되어야 하므로 컴포넌트 state가 아니라 모듈에 둔다.
 * 새로고침하면 사라진다. 그래서 올리는 동안 창을 닫으려 하면 브라우저가 한 번 묻게 하고, 필수
 * 업데이트 창도 미룰 수 있게 저장하지 않은 작업으로 알린다(`setUnsavedWork`).
 */
let uploads: readonly StoryUpload[] = [];
let nextId = 1;
const listeners = new Set<() => void>();

function set(next: readonly StoryUpload[]) {
  uploads = next;
  syncUnloadGuard();
  setUnsavedWork("story-upload", uploads.length > 0);
  for (const listener of listeners) listener();
}

function warnBeforeUnload(event: BeforeUnloadEvent) {
  event.preventDefault();
}

function syncUnloadGuard() {
  if (uploads.some((upload) => upload.status === "uploading")) {
    window.addEventListener("beforeunload", warnBeforeUnload);
  } else {
    window.removeEventListener("beforeunload", warnBeforeUnload);
  }
}

function setStatus(id: number, status: StoryUpload["status"]) {
  set(
    uploads.map((upload) =>
      upload.id === id ? { ...upload, status } : upload,
    ),
  );
}

function remove(id: number) {
  const upload = uploads.find((item) => item.id === id);

  if (!upload) return;
  if (upload.previewUrl) URL.revokeObjectURL(upload.previewUrl);
  set(uploads.filter((item) => item.id !== id));
}

/** 레일이 새 목록을 받은 뒤에 올리기 카드를 걷어야 카드가 빈 채로 깜박이지 않는다. */
async function refreshStories() {
  await getQueryClient()
    .invalidateQueries({ queryKey: storyKeys.all })
    .catch(() => undefined);
}

async function run({ id, draft, onSettled }: StoryUpload) {
  try {
    if (draft.kind === "photo") await createImageStory(draft);
    else await createTextStory(draft);
  } catch (cause) {
    // 이미 올라갔을 수 있다. 목록을 다시 받아 사용자가 직접 확인하게 한다.
    if (isStoryPublishUnconfirmed(cause)) {
      await refreshStories();
      remove(id);
      onSettled("unconfirmed");
      return;
    }

    setStatus(id, "failed");
    onSettled(isStoryLimitError(cause) ? "limit-reached" : "failed");
    return;
  }

  // 여기부터는 이미 올라간 뒤다. 목록 갱신이 실패해도 실패로 알리지 않는다.
  await refreshStories();
  remove(id);
  onSettled("published");
}

export function startStoryUpload(
  ownerPubId: string,
  draft: StoryDraft,
  onSettled: StoryUploadListener,
) {
  const upload: StoryUpload = {
    id: nextId,
    ownerPubId,
    draft,
    previewUrl:
      draft.kind === "photo" ? URL.createObjectURL(draft.thumbnail) : null,
    status: "uploading",
    onSettled,
  };

  nextId += 1;
  set([...uploads, upload]);
  void run(upload);
}

export function retryStoryUpload(id: number) {
  const upload = uploads.find((item) => item.id === id);

  if (upload?.status !== "failed") return;

  setStatus(id, "uploading");
  void run(upload);
}

/** 실패한 올리기를 버린다. 올리는 중인 것은 버릴 수 없다. 요청이 이미 나갔다. */
export function discardStoryUpload(id: number) {
  if (uploads.find((item) => item.id === id)?.status === "failed") remove(id);
}

export function subscribeStoryUploads(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getStoryUploads(): readonly StoryUpload[] {
  return uploads;
}
