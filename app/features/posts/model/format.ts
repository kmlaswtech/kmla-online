export function getPostErrorMessage(error: unknown): string {
  if (!error || typeof error !== "object")
    return "요청을 처리하지 못했습니다. 잠시 후 다시 시도해 주세요.";

  const candidate = error as { code?: string; message?: string };
  const message = candidate.message ?? "";

  if (message.includes("timeline owner does not accept posts"))
    return "이 사용자는 타임라인에 다른 사람의 글을 받지 않습니다.";
  if (message.includes("only the author can commit"))
    return "이 게시물을 수정할 권한이 없습니다.";
  if (message.includes("post deletion is not allowed"))
    return "이 게시물을 삭제할 권한이 없습니다.";
  if (message.includes("requires a body or ready attachment"))
    return "본문 또는 첨부 파일을 추가해 주세요.";
  if (message.includes("anonymous activity is restricted"))
    return "이 그룹에서는 현재 익명 활동이 제한되어 있습니다.";

  if (candidate.code === "42501") return "이 작업을 수행할 권한이 없습니다.";
  if (candidate.code === "23505")
    return "같은 이름의 카테고리가 이미 있습니다.";
  if (candidate.code === "23503")
    return "선택한 그룹 또는 카테고리를 찾을 수 없습니다.";
  if (candidate.code === "23514" || candidate.code === "22023")
    return "입력 내용을 다시 확인해 주세요.";
  if (candidate.code === "P0002") return "게시물을 찾을 수 없습니다.";
  if (message.includes("category"))
    return "카테고리 정보를 다시 확인해 주세요.";
  return "요청을 처리하지 못했습니다. 잠시 후 다시 시도해 주세요.";
}

/** 서버가 묶는 1인당 스크랩 수(`private.prepare_post_scrap`)와 같은 값이다. */
const SCRAP_LIMIT = 500;

export function getScrapErrorMessage(error: unknown): string {
  if ((error as { code?: string } | null)?.code === "54000")
    return `스크랩은 ${SCRAP_LIMIT}개까지 담을 수 있습니다. 스크랩 목록을 정리한 뒤 다시 시도해 주세요.`;
  return getPostErrorMessage(error);
}

const KIB = 1024;
const MIB = KIB * KIB;

/** 첨부 행에 붙는 크기 표기. 1KiB 미만은 정수 바이트, 1MiB 미만은 정수 KB, 그 위는 소수 첫째 자리. */
export function formatFileSize(bytes: number): string {
  if (bytes < KIB) return `${bytes}B`;
  if (bytes < MIB) return `${Math.round(bytes / KIB)} KB`;
  return `${(bytes / MIB).toFixed(1)} MB`;
}

/** 댓글 전용 오류 문구. 댓글 RPC는 깊이·신원처럼 게시물에 없는 이유로도 거절해 함수를 나눈다. */
export function getCommentErrorMessage(error: unknown): string {
  if (!error || typeof error !== "object")
    return "댓글을 처리하지 못했습니다. 잠시 후 다시 시도해 주세요.";

  const candidate = error as { code?: string; message?: string };
  const message = candidate.message ?? "";

  if (message.includes("nest deeper"))
    return "답글은 10단계까지만 달 수 있습니다.";
  if (message.includes("1 and 5000 characters"))
    return "댓글은 1자 이상 5,000자 이하로 입력해 주세요.";
  if (message.includes("staff identity"))
    return "운영진 명의는 그룹 운영진만 사용할 수 있습니다.";
  if (message.includes("post author cannot comment anonymously"))
    return "내가 쓴 게시물에는 익명으로 댓글을 남길 수 없습니다.";
  if (message.includes("anonymous commenting"))
    return "이 그룹에서는 익명으로 댓글을 쓸 수 없습니다.";
  if (message.includes("identified commenting"))
    return "이 그룹에서는 실명으로 댓글을 쓸 수 없습니다.";
  if (message.includes("profile post comments must be identified"))
    return "개인 게시물의 댓글은 실명으로만 쓸 수 있습니다.";
  if (message.includes("post is not accessible"))
    return "이 게시물에 댓글을 남길 권한이 없습니다.";
  if (message.includes("only the author"))
    return "이 댓글을 수정하거나 삭제할 권한이 없습니다.";
  if (message.includes("parent comment"))
    return "답글을 달 댓글을 찾을 수 없습니다.";
  if (message.includes("anonymous activity is restricted"))
    return "이 그룹에서는 현재 익명 활동이 제한되어 있습니다.";

  if (candidate.code === "42501") return "이 작업을 수행할 권한이 없습니다.";
  if (candidate.code === "P0002") return "댓글을 찾을 수 없습니다.";
  if (candidate.code === "23514" || candidate.code === "22023")
    return "댓글 내용을 다시 확인해 주세요.";
  return "댓글을 처리하지 못했습니다. 잠시 후 다시 시도해 주세요.";
}

export function getAnonymousActivityRestrictionErrorMessage(
  error: unknown,
): string {
  const message =
    error && typeof error === "object" && "message" in error
      ? String(error.message)
      : "";
  if (message.includes("restriction already active"))
    return "이미 익명 활동이 차단된 사용자입니다.";
  if (
    message.includes("restriction already cancelled") ||
    message.includes("restriction is expired") ||
    message.includes("restriction not found")
  )
    return "이미 해제되었거나 만료된 익명 활동 차단입니다.";
  if (message.includes("cannot moderate own"))
    return "본인의 익명 활동은 차단할 수 없습니다.";
  return getPostErrorMessage(error);
}
