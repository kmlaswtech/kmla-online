import type { GroupHomeItem } from "~/features/groups/model/types";

function byRecentFirst(left: string | null, right: string | null): number {
  if (left === right) return 0;
  if (left === null) return 1;
  if (right === null) return -1;
  return left < right ? 1 : -1;
}

/**
 * 그룹 목록 정렬(§7.3). 고정한 그룹은 종류와 관계없이 최근 고정한 순서로 맨 위에 두고, 그 아래에
 * 공식 그룹과 비공식 그룹을 각각 최근 게시물 활동 순서로 놓는다. 같으면 이름순이다.
 */
export function sortGroupHomeItems(
  groups: readonly GroupHomeItem[],
): GroupHomeItem[] {
  const rank = (group: GroupHomeItem) =>
    group.pinned_at ? 0 : group.kind === "official" ? 1 : 2;

  return [...groups].sort(
    (left, right) =>
      rank(left) - rank(right) ||
      byRecentFirst(left.pinned_at, right.pinned_at) ||
      byRecentFirst(left.last_posted_at, right.last_posted_at) ||
      left.name.localeCompare(right.name, "ko"),
  );
}
