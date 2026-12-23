import { StaffMark } from "~/features/posts/components/staff-mark";
import type { MentionDraftEntry } from "~/features/posts/model/mentions";
import { MoreHorizontalIcon } from "lucide-react";
import { useEffect, useEffectEvent, useState } from "react";
import { Link } from "react-router";

import {
  CommentComposer,
  type CommentViewer,
} from "~/features/posts/components/comment/comment-composer";
import {
  CommentReactionButton,
  CommentReactionSummary,
} from "~/features/posts/components/comment/comment-reaction-button";
import { ReactionListDialog } from "~/features/posts/components/reaction/reaction-list-dialog";
import { AnonymousActivityRestrictionDialog } from "~/features/posts/components/group/anonymous-activity-restriction-dialog";
import { CommentText } from "~/features/posts/components/comment/comment-text";
import { CommentImage } from "~/features/posts/components/comment/comment-image";
import { PostAuthorAvatar } from "~/features/posts/components/post-author-avatar";
import { useCommentReactors } from "~/features/posts/hooks/use-comment-reactors";
import { useReactionListParam } from "~/features/posts/hooks/use-reaction-list-param";
import type {
  CommentImageInput,
  PostComment,
  PostReaction,
} from "~/features/posts/model/types";
import { ConfirmDialog } from "~/shared/components/confirm-dialog";
import { RelativeTime } from "~/shared/components/relative-time";
import { formatAbsoluteTime, formatTimestamp } from "~/shared/lib/time";
import { cn } from "~/shared/lib/utils";
import { Badge } from "~/shared/ui/badge";
import { Button } from "~/shared/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "~/shared/ui/dropdown-menu";

export function commentDomId(commentId: string): string {
  return `comment-${commentId}`;
}

/** 댓글 한 줄. 들여쓰기는 최상위 묶음 단위로 한 번만 주고(기능 명세 §9.2), 깊은 답글의 부모는 `@작성자` 칩으로 밝힌다. */
export function CommentItem({
  comment,
  viewer,
  canReply,
  isPostAuthor = false,
  replying = false,
  highlighted = false,
  pending = false,
  onReply,
  onReact,
  onJumpToParent,
  onEdit,
  mentionGroupId,
  onDelete,
}: {
  comment: PostComment;
  viewer: CommentViewer;
  canReply: boolean;
  /** 게시물을 쓴 사람이 단 댓글이다. 판정은 목록이 한다 — 여기서는 배지만 붙인다. */
  isPostAuthor?: boolean;
  /** 이 댓글이 지금 입력창의 답글 대상이다. 답글 모드가 끝날 때까지 계속 표시된다. */
  replying?: boolean;
  /** `@작성자` 칩으로 옮겨 온 직후의 일시적 표시. 잠시 뒤 스스로 꺼진다. */
  highlighted?: boolean;
  pending?: boolean;
  onReply: () => void;
  onReact: (next: PostReaction | null) => void;
  onJumpToParent?: () => void;
  /** 성공하면 정본 행을 돌려준다. falsy면 수정 입력창을 열어 둔다. */
  onEdit: (
    body: string,
    image?: CommentImageInput,
    mentions?: MentionDraftEntry[],
  ) => void | Promise<unknown>;
  /** 멘션할 수 있는 그룹. 개인 게시물의 댓글에는 넘기지 않는다(기능 명세 §8.14). */
  mentionGroupId?: string | null;
  onDelete: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [restrictionOpen, setRestrictionOpen] = useState(false);
  const [restricted, setRestricted] = useState(
    comment.anonymous_author_restricted,
  );
  const [restrictionExpiresAt, setRestrictionExpiresAt] = useState(
    comment.anonymous_author_restriction_expires_at,
  );
  const reactors = useCommentReactors(comment.comment_id);
  const reactorList = useReactionListParam(`comment:${comment.comment_id}`);
  const loadReactors = useEffectEvent(reactors.load);
  // 뒤로 갔다가 앞으로 와서 다시 열려도 목록이 비지 않게, 누를 때가 아니라 열릴 때 받는다.
  useEffect(() => {
    if (reactorList.open) loadReactors();
  }, [reactorList.open]);

  // 삭제된 댓글은 답글이 살아 있는 동안만 자리를 지킨다(없애면 답글 사슬이 끊긴다). 본문과
  // 작성자, 반응과 메뉴는 전부 사라지고 자국만 남는다.
  if (comment.is_deleted) {
    return (
      <div
        id={commentDomId(comment.comment_id)}
        className={cn(
          "-mx-2 flex gap-2 rounded-xl px-2 py-1 transition-colors",
          (highlighted || replying) && "bg-primary/5",
        )}
      >
        <div className="size-8 shrink-0 rounded-full bg-muted/60" aria-hidden />
        <p className="w-fit rounded-2xl bg-muted/60 px-3 py-2 text-base leading-6 text-muted-foreground italic">
          삭제된 댓글입니다
        </p>
      </div>
    );
  }

  const authorName = comment.author_name || comment.author_label || "익명";
  const linksToProfile =
    comment.author_identity !== "anonymous" && Boolean(comment.author_pub_id);
  const parentLabel = comment.parent_comment_id
    ? comment.parent_author_label
    : null;
  const isEffectiveFeedBump = comment.is_effective_feed_bump;

  // 수정도 답글 입력창을 쓴다(입력기가 둘이면 한쪽만 고쳐진다). 신원은 작성 뒤 못 바꾸므로 원래 신원 하나로 고정해 토글을 감춘다.
  if (editing) {
    return (
      <CommentComposer
        focusOnMount
        className=""
        viewer={viewer}
        identities={[comment.author_identity]}
        identity={comment.author_identity}
        initialValue={comment.body}
        initialImage={comment.images[0]}
        initialMentions={comment.mentions}
        mentionGroupId={mentionGroupId}
        submitLabel="댓글 수정"
        pending={pending}
        onCancel={() => setEditing(false)}
        onSubmit={async (body, image, mentions) => {
          // 저장에 성공했을 때만 닫는다. 먼저 닫으면 실패한 수정본이 입력창과 함께 사라진다.
          const updated = await (image === undefined
            ? onEdit(body, undefined, mentions)
            : onEdit(body, image, mentions));
          if (updated) setEditing(false);
          return updated;
        }}
      />
    );
  }

  return (
    <div
      id={commentDomId(comment.comment_id)}
      className={cn(
        "-mx-2 flex gap-2 rounded-xl px-2 py-1 transition-colors",
        (highlighted || replying) && "bg-primary/5",
      )}
    >
      {linksToProfile ? (
        <Link
          to={`/profile/${comment.author_pub_id}`}
          aria-label={`${authorName} 프로필`}
          className="shrink-0"
        >
          <PostAuthorAvatar
            identity={comment.author_identity}
            name={comment.author_name}
            avatarUrl={comment.author_avatar_url}
          />
        </Link>
      ) : (
        <PostAuthorAvatar
          identity={comment.author_identity}
          name={comment.author_name}
          avatarUrl={comment.author_avatar_url}
          className="shrink-0"
        />
      )}

      <div className="flex min-w-0 flex-1 items-start gap-1">
        <div className="min-w-0 flex-1">
          {/* `wrap-break-word`는 min-content에 반영되지 않아, 상한이 없으면 공백 없는 긴 낱말만큼 `w-fit`이 넓어진다. */}
          <div className="w-fit max-w-full">
            <div className="flex items-center gap-1.5">
              {linksToProfile ? (
                <Link
                  to={`/profile/${comment.author_pub_id}`}
                  className="truncate text-xs font-semibold hover:underline"
                >
                  {authorName}
                </Link>
              ) : (
                <p className="truncate text-xs font-semibold">{authorName}</p>
              )}
              {comment.author_identity === "staff" ? <StaffMark /> : null}
              {/* 배지는 hover 배경이 깔려 눌리는 것처럼 보이므로 글자로 둔다. */}
              {isPostAuthor ? (
                <span className="shrink-0 text-xs font-medium text-primary">
                  작성자
                </span>
              ) : null}
              {comment.is_author && comment.author_identity === "anonymous" ? (
                <Badge variant="secondary" className="shrink-0">
                  나
                </Badge>
              ) : null}
              <span
                aria-hidden="true"
                className="shrink-0 text-xs text-muted-foreground"
              >
                ·
              </span>
              <span className="flex shrink-0 items-center gap-1 text-xs font-normal text-muted-foreground">
                <CommentTime at={comment.created_at} />
                <CommentEditedMark at={comment.edited_at} />
              </span>
            </div>

            {comment.body || parentLabel ? (
              <p className="text-base leading-6 wrap-break-word break-keep whitespace-pre-wrap">
                {parentLabel ? (
                  <button
                    type="button"
                    className="mr-1 font-medium text-primary hover:underline"
                    onClick={onJumpToParent}
                  >
                    @{parentLabel}
                  </button>
                ) : null}
                <span className={cn(isEffectiveFeedBump && "text-primary")}>
                  <CommentText mentions={comment.mentions}>
                    {comment.body}
                  </CommentText>
                </span>
              </p>
            ) : null}
            {comment.images[0] ? (
              <CommentImage image={comment.images[0]} />
            ) : null}
          </div>

          <div className="my-1 flex items-center gap-3 text-xs text-muted-foreground">
            <CommentReactionButton
              summary={comment}
              onSelect={(reaction) => {
                reactors.invalidate();
                onReact(reaction);
              }}
              onClear={() => {
                reactors.invalidate();
                onReact(null);
              }}
            />
            {canReply ? (
              <button
                type="button"
                aria-expanded={replying}
                className="font-medium hover:underline"
                onClick={onReply}
              >
                답글
              </button>
            ) : null}
            <CommentReactionSummary
              summary={comment}
              onOpen={reactorList.show}
            />
          </div>

          <ReactionListDialog
            open={reactorList.open}
            onOpenChange={(open) => {
              if (!open) reactorList.close();
            }}
            reactors={reactors.reactors}
            loading={reactors.loading}
            title="댓글 반응"
          />
        </div>

        {comment.can_edit ||
        comment.can_delete ||
        (comment.author_identity === "anonymous" &&
          comment.can_moderate_anonymous) ? (
          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <Button
                  size="icon-sm"
                  variant="ghost"
                  className="ml-auto shrink-0 text-muted-foreground"
                  aria-label="댓글 옵션"
                />
              }
            >
              <MoreHorizontalIcon className="size-4" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {comment.can_edit ? (
                <DropdownMenuItem onClick={() => setEditing(true)}>
                  수정
                </DropdownMenuItem>
              ) : null}
              {comment.author_identity === "anonymous" &&
              comment.can_moderate_anonymous ? (
                <DropdownMenuItem onClick={() => setRestrictionOpen(true)}>
                  {restricted ? "익명 차단 해제" : "익명 활동 차단"}
                </DropdownMenuItem>
              ) : null}
              {comment.can_delete ? (
                <DropdownMenuItem
                  variant="destructive"
                  onClick={() => setConfirmingDelete(true)}
                >
                  삭제
                </DropdownMenuItem>
              ) : null}
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null}
      </div>

      {confirmingDelete ? (
        <ConfirmDialog
          title="댓글을 삭제할까요?"
          description={
            comment.depth === 0 && comment.reply_count > 0
              ? "이 댓글에 달린 답글도 함께 사라집니다."
              : "삭제한 댓글은 되돌릴 수 없습니다."
          }
          confirmLabel="삭제"
          destructive
          onCancel={() => setConfirmingDelete(false)}
          onConfirm={() => {
            setConfirmingDelete(false);
            onDelete();
          }}
        />
      ) : null}
      {comment.author_identity === "anonymous" ? (
        <AnonymousActivityRestrictionDialog
          open={restrictionOpen}
          sourceKind="comment"
          sourceId={comment.comment_id}
          restricted={restricted}
          restrictionExpiresAt={restrictionExpiresAt}
          onOpenChange={setRestrictionOpen}
          onRestrictedChange={(nextRestricted, expiresAt) => {
            setRestricted(nextRestricted);
            setRestrictionExpiresAt(expiresAt);
          }}
        />
      ) : null}
    </div>
  );
}

/**
 * 댓글을 쓴 시각. 마감 시각까지 댓글을 달아야 하는 글이 있어 몇 분 늦었는지 가릴 수 있어야 한다.
 *
 * 컴퓨터에서는 초까지 그대로 적는다. 터치 기기는 줄이 좁아 "3시간전"으로 두고, 누르면 초 단위 시각으로
 * 바꿔 보인다 — 툴팁은 마우스로 머물 때만 뜨므로 손가락으로는 볼 길이 없다.
 */
function CommentTime({ at }: { at: string }) {
  const [exact, setExact] = useState(false);
  const timestamp = formatTimestamp(at);
  if (timestamp === null) return null;

  return (
    <>
      <time dateTime={at} className="hidden desktop-pointer:inline">
        {timestamp}
      </time>
      <button
        type="button"
        className="desktop-pointer:hidden"
        onClick={() => setExact((shown) => !shown)}
      >
        {exact ? (
          <time dateTime={at}>{timestamp}</time>
        ) : (
          <RelativeTime value={at} />
        )}
      </button>
    </>
  );
}

/** "· 수정됨". 구분자까지 여기서 가져 호출부가 `edited_at` 조건을 두 번 쓰지 않게 한다. */
function CommentEditedMark({ at }: { at: string | null }) {
  if (!at) return null;
  const absolute = formatAbsoluteTime(at);

  return (
    <>
      <span aria-hidden="true">·</span>
      <span title={absolute ? `${absolute}에 수정됨` : undefined}>수정됨</span>
    </>
  );
}
