import { ChevronRightIcon, CirclePlusIcon, SearchIcon } from "lucide-react";
import { useMemo } from "react";
import { Link } from "react-router";

import { GroupSummaryRow } from "~/features/groups/components/group-summary-row";
import { sortGroupHomeItems } from "~/features/groups/model/home";
import type {
  GroupHomeItem,
  GroupNewPostCounts,
} from "~/features/groups/model/types";
import { Button } from "~/shared/ui/button";

/**
 * 가입한 공식·비공식 그룹을 탭 구분 없이 한 목록으로 보여 준다(§7.2). 공식 그룹은 배지로 구분한다.
 * 교사도 같은 목록과 그룹 찾기를 쓴다.
 */
export function GroupHomeScreen({
  groups,
  newPostCounts,
  isTeacher,
  profileId,
}: {
  groups: GroupHomeItem[];
  newPostCounts: GroupNewPostCounts;
  isTeacher: boolean;
  profileId: number;
}) {
  const sortedGroups = useMemo(() => sortGroupHomeItems(groups), [groups]);

  return (
    <div className="mx-auto flex w-full flex-col gap-5 px-1 pb-5 md:px-0 md:py-0">
      <header className="hidden items-center justify-between gap-3 md:flex">
        <h1 className="text-2xl font-semibold">그룹</h1>
        <Button
          size="sm"
          nativeButton={false}
          render={<Link to="/groups/create" />}
        >
          <CirclePlusIcon data-icon="inline-start" aria-hidden />
          {isTeacher ? "비공식 그룹 만들기" : "그룹 만들기"}
        </Button>
      </header>

      <section className="flex flex-col gap-3" aria-label="내 그룹">
        <h2 className="pl-2 text-sm font-semibold md:pl-0">
          내 그룹{" "}
          <span className="font-normal text-muted-foreground">
            {sortedGroups.length}
          </span>
        </h2>
        {sortedGroups.length > 0 ? (
          <div className="grid gap-1.5 md:grid-cols-2 md:gap-2">
            {sortedGroups.map((group) => (
              <GroupSummaryRow
                key={group.group_id}
                group={group}
                newPostCount={newPostCounts[group.group_id] ?? 0}
                profileId={profileId}
              />
            ))}
          </div>
        ) : (
          <p className="rounded-xl bg-card px-4 py-6 text-center text-sm text-muted-foreground">
            아직 가입한 그룹이 없습니다.
          </p>
        )}
      </section>

      <DiscoverEntry />
    </div>
  );
}

function DiscoverEntry() {
  return (
    <Link
      to="/groups/discover"
      className="mt-6 flex items-center gap-3 rounded-xl border border-dashed px-3 py-2.5 transition-colors hover:bg-muted/40"
    >
      <span className="flex size-11 shrink-0 items-center justify-center rounded-full text-muted-foreground">
        <SearchIcon aria-hidden className="size-5" />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-semibold">그룹 찾아보기</span>
      </span>
      <ChevronRightIcon
        aria-hidden
        className="size-4 shrink-0 text-muted-foreground"
      />
    </Link>
  );
}
