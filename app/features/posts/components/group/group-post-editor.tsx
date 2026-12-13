import { useRef, useState, type FormEvent } from "react";
import { useLocation, useNavigate, useRevalidator } from "react-router";

import {
  createGroupPostWithAttachments,
  discardPostUploadDraft,
  discardPostUploads,
  preuploadGroupPostFiles,
  preuploadPostFiles,
  updateGroupPostWithAttachments,
} from "~/features/posts/data/mutations";
import { releasePostFile } from "~/features/posts/model/attachment-preparation";
import {
  FROM_GROUP,
  groupPostPath,
  isFromFeed,
} from "~/features/posts/model/navigation";
import { usePostAttachmentDraft } from "~/features/posts/hooks/use-post-attachment-draft";
import { normalizePostMarkdownSource } from "~/features/posts/model/markdown";
import { getPostErrorMessage } from "~/features/posts/model/format";
import { AnonymousActivityRestrictionNotice } from "~/features/posts/components/anonymous-activity-restriction-notice";
import { PostLeaveGuard } from "~/features/posts/components/editor/post-leave-guard";
import { PostAttachmentEditor } from "~/features/posts/components/editor/post-attachment-editor";
import {
  PostBodyInput,
  type PostBodyInputHandle,
} from "~/features/posts/components/editor/post-body-input";
import { MentionButton } from "~/features/posts/components/mention-button";
import {
  activeMentionPubIds,
  remainingMentions,
  useMentionDraft,
} from "~/features/posts/hooks/use-mention-draft";
import { countMentionTargets } from "~/features/posts/model/mentions";
import {
  PostEditorLayout,
  PostFormField,
} from "~/features/posts/components/editor/post-editor-layout";
import type {
  GroupCategory,
  GroupPostDetail,
  PostFormErrors,
  PostFormValues,
  PostIdentity,
  PostSaveProgress,
  AnonymousActivityRestriction,
} from "~/features/posts/model/types";
import {
  hasPostFormErrors,
  isPostDraftDirty,
  needsPostIdentityConfirmation,
  readPostForm,
  validatePostForm,
} from "~/features/posts/model/validation";
import { useModalClose } from "~/shared/hooks/use-modal-close";
import { cn } from "~/shared/lib/utils";
import { ConfirmDialog } from "~/shared/components/confirm-dialog";
import { NativeSelect, NativeSelectOption } from "~/shared/ui/native-select";
import { TextField } from "~/shared/ui/text-field";

export function GroupPostEditor({
  mode,
  slug,
  groupName,
  groupId,
  categories,
  post,
  identities = ["identified"],
  onSaved,
  anonymousActivityRestriction,
}: {
  mode: "create" | "edit";
  slug: string;
  groupName: string;
  groupId: string;
  categories: GroupCategory[];
  post?: GroupPostDetail | null;
  identities?: PostIdentity[];
  onSaved?: () => Promise<void>;
  anonymousActivityRestriction?: AnonymousActivityRestriction | null;
}) {
  const navigate = useNavigate();
  const fromFeed = isFromFeed(useLocation().state);
  const revalidator = useRevalidator();
  // 그룹으로 `navigate`하면 히스토리에 작성 화면이 남아서, 뒤로 가기를 누른 사용자가 방금
  // 버린 초안을 다시 마주하게 된다. 들어온 경로를 되감는 게 맞다.
  const close = useModalClose(`/groups/${slug}`);
  // 저장은 RPC를 직접 돌린다(`AGENTS.md`). route action을 거치지 않으므로 게시물 자체가 언제나 초기값이다.
  const initial: PostFormValues = {
    title: post?.title ?? "",
    body: post?.body ?? "",
    categoryId: post?.category_id ?? "",
    authorIdentity: post?.author_identity ?? identities[0],
    mentions: [],
  };
  const [formErrors, setFormErrors] = useState<PostFormErrors>({});
  // 수정 화면은 상세 RPC 가 돌려준 `mentions`가 곧 본문 토큰의 번호표다. 새 글은 빈 표에서
  // 시작한다.
  const mentionDraft = useMentionDraft(post?.mentions ?? []);
  const bodyHandle = useRef<PostBodyInputHandle>(null);
  const bodyRef = useRef(initial.body);
  const [draftTitle, setDraftTitle] = useState(initial.title);
  const [draftBody, setDraftBody] = useState(initial.body);
  const [draftCategoryId, setDraftCategoryId] = useState(initial.categoryId);
  const [draftIdentity, setDraftIdentity] = useState(initial.authorIdentity);
  const [saving, setSaving] = useState(false);
  const [pendingIdentity, setPendingIdentity] = useState<PostFormValues | null>(
    null,
  );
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
        ? preuploadGroupPostFiles(groupId, draftIdentity, files, uploadSession)
        : preuploadPostFiles(post!.post_id, files, uploadSession),
    onFilesAdded: () =>
      setFormErrors((current) => ({
        ...current,
        form: undefined,
        body: undefined,
      })),
  });
  const dirty = isPostDraftDirty({
    mode,
    initial,
    title: draftTitle,
    body: draftBody,
    categoryId: draftCategoryId,
    authorIdentity: draftIdentity,
    attachmentsChanged: attachmentsChanged || preparingCount > 0,
  });
  const save = async (nextValues: PostFormValues) => {
    clearPreparationError();
    setSaving(true);
    setFormErrors({});
    try {
      const onProgress = (state: PostSaveProgress) => setProgress(state);
      const postId =
        mode === "create"
          ? await createGroupPostWithAttachments(
              groupId,
              nextValues,
              orderedAdditions,
              session.current,
              onProgress,
            )
          : await updateGroupPostWithAttachments(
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
      // 피드 오버레이에서 고쳤으면 그 오버레이로 되감는다. 피드는 `onSaved`가 새 세션으로 연다.
      if (fromFeed) {
        void navigate(-1);
        return;
      }
      // 새 글은 그룹 → 작성 화면 → 상세라 방금 갈아치운 entry 밑이 그룹이다. 수정은 밑이
      // 이전 상세 entry여서 뒤로가기가 한 번에 그룹에 닿지 않으므로 표식을 심지 않는다.
      void navigate(groupPostPath(slug, postId), {
        replace: true,
        state: mode === "create" ? FROM_GROUP : undefined,
      });
    } catch (error) {
      setFormErrors({
        form: getPostErrorMessage(error),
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
    const nextValues: PostFormValues = {
      ...readPostForm(new FormData(event.currentTarget)),
      // `bodyRef`는 편집기가 늦게 알려 준 값이라 붙여넣은 직후에는 그 내용이 빠져 있다.
      body: normalizePostMarkdownSource(
        bodyHandle.current?.getValue() ?? bodyRef.current,
      ),
      mentions: mentionDraft.entries,
    };
    const nextErrors = validatePostForm(
      nextValues,
      totalCount,
      mode === "create" ? identities : undefined,
      categories.map((category) => category.id),
    );
    if (hasPostFormErrors(nextErrors)) return setFormErrors(nextErrors);
    if (
      mode === "create" &&
      needsPostIdentityConfirmation(nextValues.authorIdentity)
    ) {
      setPendingIdentity(nextValues);
      return;
    }
    void save(nextValues);
  };

  return (
    <>
      <PostEditorLayout
        mode={mode}
        subtitle={groupName}
        saving={saving}
        preparingCount={preparingCount}
        progress={progress}
        onClose={close}
        formProps={{
          onSubmit: (event) => void submit(event),
          onChange: (event) => {
            const target = event.target;
            if (!(
              target instanceof HTMLInputElement ||
              target instanceof HTMLSelectElement
            )) {
              return;
            }
            if (target.name === "title") setDraftTitle(target.value);
            if (target.name === "categoryId") setDraftCategoryId(target.value);
            if (target.name === "authorIdentity") {
              const nextIdentity = target.value as PostIdentity;
              if (
                nextIdentity === "anonymous" &&
                countMentionTargets(draftBody, mentionDraft.entries) > 0
              ) {
                setFormErrors((current) => ({
                  ...current,
                  authorIdentity:
                    "멘션을 모두 지운 뒤 익명으로 전환할 수 있습니다.",
                }));
                return;
              }
              setDraftIdentity(nextIdentity);
              setFormErrors((current) => ({
                ...current,
                authorIdentity: undefined,
              }));
            }
          },
          ...dropHandlers,
          ...pasteHandlers,
        }}
      >
        {mode === "create" && anonymousActivityRestriction ? (
          <AnonymousActivityRestrictionNotice
            restriction={anonymousActivityRestriction}
            className="mb-4 rounded-md bg-muted px-3 py-2 text-sm text-muted-foreground"
          />
        ) : null}
        <div className="grid gap-2">
          <div
            className={cn(
              "grid gap-2",
              mode === "create" && identities.length > 1 && "grid-cols-2",
            )}
          >
            <PostFormField error={formErrors?.categoryId}>
              <NativeSelect
                name="categoryId"
                defaultValue={initial.categoryId}
                aria-label="카테고리"
                className="w-full"
              >
                <NativeSelectOption value="">미분류</NativeSelectOption>
                {categories.map((category) => (
                  <NativeSelectOption key={category.id} value={category.id}>
                    {category.name}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            </PostFormField>
            {mode === "create" && identities.length > 1 ? (
              <PostFormField error={formErrors?.authorIdentity}>
                <NativeSelect
                  name="authorIdentity"
                  value={draftIdentity}
                  aria-label="작성 신원"
                  className="w-full"
                >
                  {identities.map((identity) => (
                    <NativeSelectOption key={identity} value={identity}>
                      {identity === "identified"
                        ? "실명"
                        : identity === "anonymous"
                          ? "익명"
                          : "운영진"}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
              </PostFormField>
            ) : (
              <input
                type="hidden"
                name="authorIdentity"
                value={initial.authorIdentity}
              />
            )}
          </div>

          <PostFormField error={formErrors?.title}>
            <TextField
              name="title"
              defaultValue={initial.title}
              maxLength={100}
              required
              aria-label="제목"
              placeholder="제목"
              className="h-9 rounded-md text-base font-medium"
            />
          </PostFormField>
        </div>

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
            {/* 익명 글은 멘션 불가(기능 명세 §8.14). 운영진 명의는 익명이 아니다(§8.6). */}
            {draftIdentity === "anonymous" ? null : (
              <div className="flex items-center gap-1">
                <MentionButton
                  groupId={groupId}
                  disabled={saving}
                  remaining={remainingMentions(draftBody, mentionDraft.entries)}
                  activeTargetPubIds={activeMentionPubIds(
                    draftBody,
                    mentionDraft.entries,
                  )}
                  onSelect={(candidates) => {
                    // 번호는 본문에 남은 토큰을 보고 고른다. 늦게 온 `draftBody`로 고르면 방금
                    // 붙여넣은 멘션의 번호를 다시 쓴다.
                    const assigned = mentionDraft.register(
                      candidates,
                      bodyHandle.current?.getValue() ?? draftBody,
                    );
                    bodyHandle.current?.insertMentions(
                      assigned.map(({ name, ordinal }) => ({
                        label: name,
                        ordinal,
                      })),
                    );
                  }}
                />
                <span className="text-xs text-muted-foreground">멘션</span>
              </div>
            )}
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
      {pendingIdentity ? (
        <ConfirmDialog
          title={
            pendingIdentity.authorIdentity === "staff"
              ? "운영진 명의로 작성"
              : "익명으로 작성"
          }
          description={
            pendingIdentity.authorIdentity === "staff"
              ? "이 게시물은 그룹 운영진 명의로 표시됩니다. 게시할까요?"
              : "이 게시물은 작성자의 이름을 표시하지 않습니다. 익명으로 게시할까요?"
          }
          confirmLabel="게시"
          pending={saving}
          onCancel={() => setPendingIdentity(null)}
          onConfirm={() => {
            const values = pendingIdentity;
            setPendingIdentity(null);
            void save(values);
          }}
        />
      ) : null}
      <PostLeaveGuard
        dirty={dirty}
        saving={saving}
        mode={mode}
        disposedRef={disposedRef}
        discard={() =>
          mode === "create"
            ? discardPostUploadDraft("group", session.current)
            : discardPostUploads(session.current)
        }
      />
    </>
  );
}
