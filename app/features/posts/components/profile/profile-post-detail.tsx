import { useFetcher } from "react-router";

import type { CommentViewer } from "~/features/posts/components/comment/comment-composer";
import {
  PostFileList,
  PostImageGrid,
} from "~/features/posts/components/post-attachments";
import { splitPostAttachments } from "~/features/posts/model/attachments";
import { PostDetailDialog } from "~/features/posts/components/post-detail-dialog";
import { PostMarkdown } from "~/features/posts/components/post-markdown";
import { PostMenu } from "~/features/posts/components/post-menu";
import { ProfileMediaActivity } from "~/features/posts/components/profile/profile-media-activity";
import { ProfilePostHeader } from "~/features/posts/components/profile/profile-post-header";
import {
  profilePostAuthorName,
  profilePostPath,
} from "~/features/posts/model/profile-post";
import { feedDeleteFields, FROM_FEED } from "~/features/posts/model/navigation";
import type {
  PostCommentPage,
  ProfilePost,
} from "~/features/posts/model/types";
import { useModalClose } from "~/shared/hooks/use-modal-close";

/** 개인 게시물 상세. 그룹 상세와 같은 껍데기에 본문 영역만 갈아 끼운다. 댓글 신원이 실명 하나뿐이라 전환 버튼이 없다(기능 명세 §9.1). */
export function ProfilePostDetail({
  post,
  viewer,
  comments,
  onClose,
  action,
  fromFeed = false,
}: {
  post: ProfilePost;
  viewer: CommentViewer;
  /** null이면 댓글을 불러오는 중이다. */
  comments: PostCommentPage | null;
  onClose?: () => void;
  action?: string;
  /** 홈 피드 오버레이로 열었는가. 수정·삭제 뒤 타임라인이 아니라 피드로 돌아간다. */
  fromFeed?: boolean;
}) {
  const fetcher = useFetcher<{ error?: string }>();
  const defaultClose = useModalClose(`/profile/${post.timeline_pub_id}`);
  const close = onClose ?? defaultClose;

  const { images, files } = splitPostAttachments(post.attachments);
  const authorName = profilePostAuthorName(post);
  const postPath = profilePostPath(post);

  return (
    <PostDetailDialog
      title={`${authorName}님의 게시물`}
      postId={post.post_id}
      comments={comments}
      viewer={viewer}
      identities={["identified"]}
      postAuthorPubId={post.author_pub_id}
      error={fetcher.data?.error}
      onClose={close}
      actionBar={{
        reaction: {
          reaction_count: post.reaction_count,
          top_reactions: post.top_reactions,
          my_reaction: post.my_reaction,
        },
        sharePath: postPath,
        shareTitle: `${authorName}님의 게시물`,
        commentCount: post.comment_count,
      }}
    >
      <div className="flex flex-col gap-3 p-4">
        <ProfilePostHeader
          post={post}
          align="center"
          menu={
            <PostMenu
              postId={post.post_id}
              editTo={`${postPath}/edit`}
              editState={fromFeed ? FROM_FEED : undefined}
              canEdit={post.can_edit}
              canDelete={post.can_delete}
              onDelete={() =>
                void fetcher.submit(
                  {
                    intent: "delete",
                    ...feedDeleteFields(fromFeed ? "overlay" : null),
                  },
                  { method: "post", action },
                )
              }
            />
          }
        />

        {post.activity_kind ? (
          <ProfileMediaActivity post={post} className="rounded-lg" />
        ) : (
          <>
            <PostMarkdown>{post.body}</PostMarkdown>

            <PostImageGrid
              images={images}
              className="overflow-hidden rounded-lg"
              allowOriginalTile
            />
            <PostFileList files={files} />
          </>
        )}
      </div>
    </PostDetailDialog>
  );
}
