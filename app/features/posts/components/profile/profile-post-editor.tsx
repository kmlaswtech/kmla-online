import { useRef, useState, type FormEvent } from "react";
import { useLocation, useNavigate, useRevalidator } from "react-router";

import { PostLeaveGuard } from "~/features/posts/components/editor/post-leave-guard";
import { PostAttachmentEditor } from "~/features/posts/components/editor/post-attachment-editor";
import {
  PostBodyInput,
  type PostBodyInputHandle,
} from "~/features/posts/components/editor/post-body-input";
import {
  PostEditorLayout,
  PostFormField,
} from "~/features/posts/components/editor/post-editor-layout";
import {
  createProfilePostWithAttachments,
  discardPostUploadDraft,
  discardPostUploads,
  preuploadPostFiles,
  preuploadProfilePostFiles,
  updateProfilePostWithAttachments,
} from "~/features/posts/data/mutations";
import { usePostAttachmentDraft } from "~/features/posts/hooks/use-post-attachment-draft";
import { releasePostFile } from "~/features/posts/model/attachment-preparation";
import { normalizePostMarkdownSource } from "~/features/posts/model/markdown";
import { isFromFeed } from "~/features/posts/model/navigation";
import type {
  PostSaveProgress,
  PostVisibility,
  ProfilePost,
  ProfilePostFormErrors,
  ProfilePostFormValues,
} from "~/features/posts/model/types";
import {
  hasProfilePostFormErrors,
  isProfilePostDraftDirty,
  readProfilePostForm,
  validateProfilePostForm,
} from "~/features/posts/model/validation";
import { useModalClose } from "~/shared/hooks/use-modal-close";
import { NativeSelect, NativeSelectOption } from "~/shared/ui/native-select";

/** 개인 게시물 작성·수정 화면. 공개 범위는 자기 타임라인에서만 고른다 — 남의 타임라인 글은 언제나 전체 공개다. */
export function ProfilePostEditor({
  mode,
  timelinePubId,
  timelineName,
  canChooseVisibility,
  post,
  onSaved,
}: {
  mode: "create" | "edit";
  timelinePubId: string;
  timelineName: string;
  canChooseVisibility: boolean;
  post?: ProfilePost | null;
  onSaved?: () => Promise<void>;
}) {
  const navigate = useNavigate();
  const location = useLocation();
  const revalidator = useRevalidator();
  // 프로필로 `navigate`하면 히스토리에 작성 화면이 남아서, 뒤로 가기를 누른 사용자가 방금
  // 버린 초안을 다시 마주하게 된다. 들어온 경로를 되감는 게 맞다.
  const close = useModalClose(`/profile/${timelinePubId}`);

  const initial: ProfilePostFormValues = {
    body: post?.body ?? "",
    visibility: post?.visibility ?? "public",
  };
  const [formErrors, setFormErrors] = useState<ProfilePostFormErrors>({});
  const bodyHandle = useRef<PostBodyInputHandle>(null);
  const bodyRef = useRef(initial.body);
  const [draftBody, setDraftBody] = useState(initial.body);
  const [draftVisibility, setDraftVisibility] = useState(initial.visibility);
  const [saving, setSaving] = useState(false);
  const [progress, setProgress] = useState<PostSaveProgress | null>(null);
  const {
    existing,
    removedIds,
    additions,
    orderedAdditions,
    attachmentOrder,
    uploadStates,
    preparingCount,
    preparationError,
    clearPreparationError,
    totalCount,
    attachmentsChanged,
    session,
    disposedRef,
    isDragging,
    dropHandlers,
    pasteHandlers,
    addFiles,
    removeExisting,
    removeAddition,
    move,
    retry,
  } = usePostAttachmentDraft({
    initialAttachments: post?.attachments ?? [],
    disabled: saving,
    preupload: (files, uploadSession) =>
      mode === "create"
        ? preuploadProfilePostFiles(
            timelinePubId,
            draftVisibility,
            files,
            uploadSession,
          )
        : preuploadPostFiles(post!.post_id, files, uploadSession),
    onFilesAdded: () =>
      setFormErrors((current) => ({
        ...current,
        form: undefined,
        body: undefined,
      })),
  });
  const dirty = isProfilePostDraftDirty({
    initial,
    body: draftBody,
    visibility: draftVisibility,
    attachmentsChanged: attachmentsChanged || preparingCount > 0,
  });
  const save = async (nextValues: ProfilePostFormValues) => {
    clearPreparationError();
    setSaving(true);
    setFormErrors({});
    try {
      const onProgress = (state: PostSaveProgress) => setProgress(state);
      const postId =
        mode === "create"
          ? await createProfilePostWithAttachments(
              timelinePubId,
              nextValues,
              orderedAdditions,
              session.current,
              onProgress,
            )
          : await updateProfilePostWithAttachments(
              post!.post_id,
              nextValues,
              existing,
              removedIds,
              additions,
              attachmentOrder,
              session.current,
              onProgress,
            );
      additions.forEach(releasePostFile);
      await onSaved?.();
      await revalidator.revalidate();
      // 피드 오버레이에서 고쳤으면 그 오버레이로 되감는다.
      if (isFromFeed(location.state)) {
        void navigate(-1);
        return;
      }
      void navigate(`/profile/${timelinePubId}/posts/${postId}`, {
        replace: true,
      });
    } catch (error) {
      setFormErrors({
        form:
          error instanceof Error
            ? error.message
            : "게시물을 저장하지 못했습니다. 다시 시도해 주세요.",
      });
      setSaving(false);
      setProgress(null);
    }
  };

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (saving) return;
    if (preparingCount > 0) {
      setFormErrors((current) => ({
        ...current,
        form: "첨부 파일을 준비 중입니다.",
      }));
      return;
    }
    // 본문만 폼 밖에서 온다 — Markdown 편집기는 네이티브 폼 필드가 아니라 ref에 싣는다.
    const nextValues: ProfilePostFormValues = {
      ...readProfilePostForm(new FormData(event.currentTarget)),
      // `bodyRef`는 편집기가 늦게 알려 준 값이라 붙여넣은 직후에는 그 내용이 빠져 있다.
      body: normalizePostMarkdownSource(
        bodyHandle.current?.getValue() ?? bodyRef.current,
      ),
    };
    const nextErrors = validateProfilePostForm(
      nextValues,
      totalCount,
      canChooseVisibility,
    );
    if (hasProfilePostFormErrors(nextErrors)) return setFormErrors(nextErrors);
    void save(nextValues);
  };

  return (
    <>
      <PostEditorLayout
        mode={mode}
        subtitle={`${timelineName}님의 타임라인`}
        saving={saving}
        preparingCount={preparingCount}
        progress={progress}
        onClose={close}
        formProps={{
          onSubmit: (event) => void submit(event),
          onChange: (event) => {
            const target = event.target;
            if (
              target instanceof HTMLSelectElement &&
              target.name === "visibility"
            ) {
              setDraftVisibility(target.value as PostVisibility);
            }
          },
          ...dropHandlers,
          ...pasteHandlers,
        }}
      >
        {canChooseVisibility ? (
          <PostFormField error={formErrors?.visibility}>
            <NativeSelect
              name="visibility"
              defaultValue={initial.visibility}
              aria-label="공개 범위"
              className="w-full sm:w-56"
            >
              <NativeSelectOption value="public">전체 공개</NativeSelectOption>
              <NativeSelectOption value="private">비공개</NativeSelectOption>
            </NativeSelect>
          </PostFormField>
        ) : (
          <p className="text-sm text-muted-foreground">
            다른 사용자의 타임라인에 남기는 게시물은 전체 공개됩니다.
          </p>
        )}

        <div className="pt-5">
          <PostFormField error={formErrors?.body}>
            <PostBodyInput
              value={draftBody}
              handleRef={bodyHandle}
              onValueChange={(value) => {
                bodyRef.current = value;
                setDraftBody(value);
              }}
            />
          </PostFormField>
        </div>

        <PostAttachmentEditor
          existing={existing}
          additions={additions}
          order={attachmentOrder}
          disabled={saving}
          isDragging={isDragging}
          preparingCount={preparingCount}
          preparationError={preparationError}
          uploadStates={uploadStates}
          onSelect={addFiles}
          onRemoveExisting={removeExisting}
          onRemoveAddition={removeAddition}
          onMove={move}
          onRetry={retry}
        />
        {formErrors?.form ? (
          <p role="alert" className="mt-4 text-sm text-destructive">
            {formErrors.form}
          </p>
        ) : null}
      </PostEditorLayout>

      <PostLeaveGuard
        dirty={dirty}
        saving={saving}
        mode={mode}
        disposedRef={disposedRef}
        discard={() =>
          mode === "create"
            ? discardPostUploadDraft("profile", session.current)
            : discardPostUploads(session.current)
        }
      />
    </>
  );
}
