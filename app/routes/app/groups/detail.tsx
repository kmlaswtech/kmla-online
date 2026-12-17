import {
  data,
  Outlet,
  redirect,
  type ShouldRevalidateFunction,
} from "react-router";

import { defineAppChrome, useAppShell } from "~/features/app-shell";
import {
  cancelGroupJoinRequest,
  approveGroupJoinRequest,
  deleteGroup,
  getGroupErrorMessage,
  getGroupInvite,
  groupKeys,
  GROUP_STALE_TIME,
  GroupDetailMobileHeader,
  GroupDetailScreen,
  type GroupHomeItem,
  type GroupInviteProfileType,
  issueGroupInvite,
  isGroupAccessQuery,
  joinGroup,
  leaveGroup,
  listGroupJoinRequests,
  listGroupMembers,
  loadGroupDetail,
  markGroupPostsSeen,
  refreshStaleGroupPosts,
  requestGroupJoin,
  rejectGroupJoinRequest,
  revokeGroupInvite,
  setGroupPinned,
  setGroupMemberRole,
  transferGroupOwnership,
  readGroupSettingsForm,
  readOfficialEligibilityForm,
  readUnofficialAccessForm,
  convertGroupToOfficial,
  convertGroupToUnofficial,
  updateGroupSettings,
  updateOfficialGroupEligibility,
} from "~/features/groups";
import {
  dismissGroupPostReports,
  listGroupPostReportSummaries,
} from "~/features/posts/data/group-reports";
import {
  anonymousActivityRestrictionQuery,
  createGroupCategory,
  createPostListRevalidation,
  deleteGroupCategory,
  deleteGroupPost,
  fetchGroupPosts,
  getPostErrorMessage,
  invalidatePostPreviews,
  groupPinnedPostsQuery,
  moveGroupCategory,
  setGroupPostPinned,
  updateGroupCategory,
} from "~/features/posts";
import { useQuery } from "@tanstack/react-query";
import { readPostViewMode } from "~/features/posts/model/view-preference";
import type { Route } from "./+types/detail";
import { feedKeys, resetFeed } from "~/features/feed";
import { getQueryClient } from "~/shared/lib/query-client";
import {
  groupCategoriesQuery,
  invalidateDeletedGroupPost,
  invalidatePinnedGroupPost,
} from "~/routes/app/groups/post-cache";

export const handle = defineAppChrome({
  header: "sticky",
  bottomNav: "none",
  contentWidth: "5xl",
  pullToRefresh: true,
});

/** 게시물 검색 오버레이의 URL 상태. loader가 읽지 않으므로 이것만 바뀌면 다시 읽을 것이 없다. */
const postListRevalidation = createPostListRevalidation(["search", "q"], {
  detailParent: /^\/groups\/[^/]+/,
});

/**
 * 게시물 고정·삭제는 action이 목록 캐시를 고치고 고정 섹션은 쿼리가 스스로 다시 읽는다. 다시 돌면 2분이
 * 지난 목록을 첫 페이지부터 다시 받아, 고정·삭제 한 번에 더 불러온 글이 사라진다. 그룹 고정(`pin`)은
 * 그룹 자체의 상태라 다시 읽는다 — 게시물 상세(`posts/:postId`)로 보낸 `pin`·`delete`만 게시물 일이다.
 * 신고 탭의 삭제는 loader가 준 신고 목록을 그리므로 다시 읽는다.
 */
export const shouldRevalidate: ShouldRevalidateFunction = (args) => {
  const intent = args.formData?.get("intent");
  const fromPost = args.formAction?.includes("/posts/") ?? false;
  const reportsTab = args.currentUrl.searchParams.get("tab") === "reports";
  if (
    !reportsTab &&
    (intent === "pin-post" ||
      intent === "delete-post" ||
      (fromPost && (intent === "pin" || intent === "delete")))
  )
    return false;
  return postListRevalidation(args);
};

/**
 * `groups/:slug`. 게시물 상세(`posts/:postId`)를 자식으로 가지므로 `<Outlet />`을 그린다 —
 * 게시물을 열어도 그룹 페이지가 언마운트되지 않아 스크롤 위치와 로더 데이터가 유지된다.
 */
export async function clientLoader({
  params,
  request,
}: Route.ClientLoaderArgs) {
  const queryClient = getQueryClient();
  const url = new URL(request.url);
  const searchParams = url.searchParams;
  const memberTab = searchParams.get("tab") === "members";
  const settingsTab = searchParams.get("tab") === "settings";
  const reportsTab = searchParams.get("tab") === "reports";
  const postsTab = !memberTab && !settingsTab && !reportsTab;
  const categoriesQuery = groupCategoriesQuery;
  const fetchPosts = (groupId: string) =>
    fetchGroupPosts(queryClient, groupId, null, readPostViewMode() === "card");
  // 미리 받기와 아래 `fetchQuery` 중 먼저 오는 쪽에서 한 번만 확인한다.
  let checkedPosts = false;
  const refreshPostsOnce = (groupId: string) => {
    if (checkedPosts) return;
    checkedPosts = true;
    refreshStaleGroupPosts(queryClient, groupId);
  };
  // 목록과 카테고리는 그룹 ID만 있으면 된다. 그룹 홈에서 들어오면 ID를 이미 알므로 그룹 정보를 기다리지
  // 않고 함께 띄운다. 아래의 `fetchQuery`가 같은 키로 진행 중인 요청을 이어받고 실패도 그쪽에서 드러난다.
  // 그사이 그룹에서 빠졌으면 RPC가 거절한다.
  const knownGroupId = queryClient
    .getQueryData<GroupHomeItem[]>(groupKeys.home())
    ?.find((item) => item.slug === params.slug)?.group_id;
  if (knownGroupId) {
    if (postsTab) {
      refreshPostsOnce(knownGroupId);
      void fetchPosts(knownGroupId).catch(() => undefined);
      void queryClient.prefetchQuery(groupPinnedPostsQuery(knownGroupId));
    }
    if (postsTab || settingsTab)
      void queryClient.prefetchQuery(categoriesQuery(knownGroupId));
  }
  const group = await queryClient.fetchQuery({
    queryKey: groupKeys.detail(params.slug),
    queryFn: () => loadGroupDetail(params.slug),
    staleTime: GROUP_STALE_TIME,
  });
  if (!group) throw new Response("그룹을 찾을 수 없습니다.", { status: 404 });
  if (group.membership_state !== "member") {
    return {
      group,
      categories: [],
      posts: { posts: [], nextCursor: null },
    };
  }
  const canModerate =
    group.member_role === "owner" || group.member_role === "admin";
  const canCurate = canModerate || group.member_role === "manager";
  const reportSort =
    searchParams.get("reportSort") === "recent" ? "recent" : "count";
  const isGroupPage = url.pathname === `/groups/${group.slug}`;
  // 글쓰기·수정 화면은 부모의 카테고리를 쓴다. 게시물 상세는 쓰지 않아 기다리지 않는다. 상세를 닫고
  // 글쓰기를 열면 부모가 다시 돌지 않으므로, 편집기는 `useGroupEditorCategories`로 캐시를 함께 본다.
  const isEditorRoute = /\/posts\/(?:new|[^/]+\/edit)$/.test(url.pathname);
  const categoriesRequest =
    postsTab || settingsTab
      ? queryClient.fetchQuery(categoriesQuery(group.group_id))
      : Promise.resolve([]);
  if (postsTab) refreshPostsOnce(group.group_id);
  // 패널은 캐시의 무한 목록을 그린다. 화면에는 캐시가 비었을 때의 첫 페이지만 넘긴다.
  const postsRequest = postsTab
    ? fetchPosts(group.group_id)
    : Promise.resolve(undefined);
  // 고정 섹션은 펼친 채 목록 위에 서므로 목록과 함께 기다린다. 늦게 뜨면 읽던 목록이 아래로 밀린다.
  // 패널이 같은 쿼리를 구독해 실패를 섹션 자리에서 다시 시도로 알리므로 여기서는 삼킨다.
  const pinnedRequest = postsTab
    ? queryClient
        .fetchQuery(groupPinnedPostsQuery(group.group_id))
        .catch(() => undefined)
    : undefined;
  const listRequest = Promise.all([postsRequest, pinnedRequest]).then(
    ([list]) => list?.pages[0] ?? { posts: [], nextCursor: null },
  );
  // 게시물 상세처럼 자식 route로 바로 들어오면 목록은 그 뒤에 깔릴 뿐이다. 기다리면 상세가
  // 목록 RPC와 20건 서명 왕복에 묶이므로 목록 칸이 쓰는 카테고리와 함께 promise째 넘긴다.
  // 실패해도 상세까지 에러 화면으로 덮지 않도록 null로 받아 목록 자리에만 알린다. catch는 아래
  // await보다 먼저 붙여야 그사이 거절이 처리되지 않은 rejection으로 새지 않는다.
  // 글쓰기·수정 화면으로 바로 들어와도 목록을 받는다. 편집기는 목록 위에 뜨고, 취소로 닫을 때는
  // `shouldRevalidate`가 부모를 다시 읽지 않으므로 여기서 받아 두지 않으면 닫은 뒤 목록이 비어 있다.
  const deferredPosts = Promise.all([listRequest, categoriesRequest])
    .then(([page, categories]) => ({ page, categories }))
    .catch(() => null);
  const [
    categories,
    loadedPosts,
    memberPage,
    joinRequests,
    invite,
    reportPage,
  ] = await Promise.all([
    isGroupPage || isEditorRoute || settingsTab ? categoriesRequest : [],
    isGroupPage ? listRequest : null,
    memberTab
      ? queryClient.fetchQuery({
          queryKey: groupKeys.members(
            group.group_id,
            searchParams.get("memberQuery") ?? "",
          ),
          queryFn: () =>
            listGroupMembers(
              group.group_id,
              searchParams.get("memberQuery") ?? "",
            ),
        })
      : Promise.resolve(undefined),
    memberTab && canModerate
      ? queryClient.fetchQuery({
          queryKey: groupKeys.joinRequests(group.group_id),
          queryFn: () => listGroupJoinRequests(group.group_id),
        })
      : Promise.resolve([]),
    // 초대 링크는 설정 탭의 운영진에게만 보이고, 다른 사람이 부르면 서버가 42501로 막는다.
    settingsTab && canModerate && group.kind !== "official"
      ? queryClient.fetchQuery({
          queryKey: groupKeys.invite(group.group_id),
          queryFn: () => getGroupInvite(group.group_id),
        })
      : Promise.resolve(null),
    reportsTab && canCurate
      ? queryClient.fetchQuery({
          queryKey: groupKeys.reports(group.group_id, reportSort),
          queryFn: () =>
            listGroupPostReportSummaries(group.group_id, reportSort),
        })
      : Promise.resolve(undefined),
  ]);
  const posts = loadedPosts ?? deferredPosts;

  // A post detail is a child route, so only the group's exact posts tab advances §7.19.
  if (postsTab && isGroupPage && loadedPosts) {
    // 이어 받은 페이지는 첫 페이지보다 오래된 글이라 기준을 바꾸지 않는다.
    markGroupPostsSeen(queryClient, group.group_id, loadedPosts.posts);
  }
  return {
    group,
    categories,
    posts,
    memberPage,
    joinRequests,
    invite,
    reportPage,
  };
}

export async function clientAction({
  params,
  request,
}: Route.ClientActionArgs) {
  const formData = await request.formData();
  const intent = formData.get("intent");
  const groupId = formData.get("groupId");
  const profileId = Number(formData.get("profileId"));
  const postIntent =
    intent === "pin-post" ||
    intent === "delete-post" ||
    intent === "dismiss-report" ||
    intent === "create-category" ||
    intent === "rename-category" ||
    intent === "move-category-up" ||
    intent === "move-category-down" ||
    intent === "delete-category";
  const profileIntent =
    intent === "pin" ||
    intent === "join" ||
    intent === "request" ||
    intent === "cancel-request" ||
    intent === "leave";
  if (
    typeof groupId !== "string" ||
    (profileIntent && !Number.isSafeInteger(profileId))
  ) {
    return data({ error: "그룹을 찾을 수 없습니다." }, { status: 400 });
  }

  try {
    if (intent === "pin-post") {
      const postId = formData.get("postId");
      if (typeof postId !== "string")
        return data({ error: "게시물을 찾을 수 없습니다." }, { status: 400 });
      await setGroupPostPinned(postId, formData.get("pinned") === "true");
    } else if (intent === "delete-post") {
      // 카드의 ⋯ 메뉴에서 지우는 경로. 게시물 상세 route에도 같은 삭제가 있지만 그쪽은
      // 지운 뒤 그룹으로 redirect한다 — 여기서는 이미 그룹에 있으므로 revalidate로 충분하다.
      const postId = formData.get("postId");
      if (typeof postId !== "string")
        return data({ error: "게시물을 찾을 수 없습니다." }, { status: 400 });
      await deleteGroupPost(postId);
    } else if (intent === "dismiss-report") {
      // 신고 무시는 신고 기록을 지우지 않는다. 무시 시점까지의 신고만 처리 완료로 표시하므로
      // 이후 새 신고가 들어오면 목록에 다시 올라온다(기능 명세 §8.15).
      const postId = formData.get("postId");
      if (typeof postId !== "string")
        return data({ error: "게시물을 찾을 수 없습니다." }, { status: 400 });
      await dismissGroupPostReports(postId);
    } else if (intent === "create-category") {
      const rawName = formData.get("name");
      const name = typeof rawName === "string" ? rawName.trim() : "";
      if (!name || Array.from(name).length > 30 || typeof groupId !== "string")
        return data(
          { error: "카테고리 이름은 1자 이상 30자 이하로 입력해 주세요." },
          { status: 400 },
        );
      await createGroupCategory(groupId, name);
    } else if (intent === "rename-category") {
      const categoryId = formData.get("categoryId");
      const rawName = formData.get("name");
      const name = typeof rawName === "string" ? rawName.trim() : "";
      const position = Number(formData.get("position"));
      if (
        typeof categoryId !== "string" ||
        !name ||
        Array.from(name).length > 30 ||
        !Number.isFinite(position)
      )
        return data(
          { error: "카테고리 정보를 다시 확인해 주세요." },
          { status: 400 },
        );
      await updateGroupCategory(categoryId, name, position);
    } else if (
      intent === "move-category-up" ||
      intent === "move-category-down"
    ) {
      const categoryId = formData.get("categoryId");
      if (typeof categoryId !== "string")
        return data(
          { error: "카테고리 순서를 다시 확인해 주세요." },
          { status: 400 },
        );
      await moveGroupCategory(
        categoryId,
        intent === "move-category-up" ? -1 : 1,
      );
    } else if (intent === "delete-category") {
      const categoryId = formData.get("categoryId");
      if (typeof categoryId !== "string")
        return data({ error: "카테고리를 찾을 수 없습니다." }, { status: 400 });
      await deleteGroupCategory(categoryId);
    } else if (
      intent === "approve-join-request" ||
      intent === "reject-join-request"
    ) {
      const requestId = formData.get("requestId");
      if (typeof groupId !== "string" || typeof requestId !== "string")
        return data(
          { error: "가입 요청을 찾을 수 없습니다." },
          { status: 400 },
        );
      if (intent === "approve-join-request")
        await approveGroupJoinRequest(groupId, requestId);
      else await rejectGroupJoinRequest(groupId, requestId);
    } else if (intent === "set-member-role") {
      const memberId = formData.get("memberId");
      const role = formData.get("role");
      if (
        typeof groupId !== "string" ||
        typeof memberId !== "string" ||
        (role !== "admin" && role !== "manager" && role !== "member")
      )
        return data(
          { error: "멤버 역할을 다시 확인해 주세요." },
          { status: 400 },
        );
      await setGroupMemberRole(groupId, memberId, role);
    } else if (intent === "transfer-ownership") {
      const memberId = formData.get("memberId");
      if (typeof groupId !== "string" || typeof memberId !== "string")
        return data({ error: "멤버를 찾을 수 없습니다." }, { status: 400 });
      await transferGroupOwnership(groupId, memberId);
    } else if (intent === "update-settings") {
      if (typeof groupId !== "string")
        return data({ error: "그룹을 찾을 수 없습니다." }, { status: 400 });
      const settings = readGroupSettingsForm(formData);
      if ("error" in settings)
        return data({ error: settings.error }, { status: 400 });
      await updateGroupSettings(groupId, settings.values);
    } else if (intent === "update-eligibility") {
      if (typeof groupId !== "string")
        return data({ error: "그룹을 찾을 수 없습니다." }, { status: 400 });
      const target = readOfficialEligibilityForm(formData);
      if ("error" in target)
        return data({ error: target.error }, { status: 400 });
      await updateOfficialGroupEligibility(groupId, target.values);
    } else if (intent === "convert-to-official") {
      if (typeof groupId !== "string")
        return data({ error: "그룹을 찾을 수 없습니다." }, { status: 400 });
      const target = readOfficialEligibilityForm(formData);
      if ("error" in target)
        return data({ error: target.error }, { status: 400 });
      await convertGroupToOfficial(groupId, target.values);
    } else if (intent === "convert-to-unofficial") {
      if (typeof groupId !== "string")
        return data({ error: "그룹을 찾을 수 없습니다." }, { status: 400 });
      const access = readUnofficialAccessForm(formData);
      if ("error" in access)
        return data({ error: access.error }, { status: 400 });
      await convertGroupToUnofficial(groupId, access.values);
    } else if (intent === "pin") {
      if (typeof groupId !== "string")
        return data({ error: "그룹을 찾을 수 없습니다." }, { status: 400 });
      await setGroupPinned(
        groupId,
        profileId,
        formData.get("pinned") === "true",
      );
    } else if (intent === "join") {
      if (typeof groupId !== "string")
        return data({ error: "그룹을 찾을 수 없습니다." }, { status: 400 });
      await joinGroup(groupId, profileId);
    } else if (intent === "request") {
      if (typeof groupId !== "string")
        return data({ error: "그룹을 찾을 수 없습니다." }, { status: 400 });
      await requestGroupJoin(groupId, profileId);
    } else if (intent === "cancel-request") {
      if (typeof groupId !== "string")
        return data({ error: "그룹을 찾을 수 없습니다." }, { status: 400 });
      await cancelGroupJoinRequest(groupId, profileId);
    } else if (intent === "leave") {
      if (typeof groupId !== "string")
        return data({ error: "그룹을 찾을 수 없습니다." }, { status: 400 });
      // 비공개 그룹은 나가는 즉시 상세를 읽을 권한이 사라진다. 이 화면에 머무르면
      // 재검증이 404로 떨어지므로 그룹 목록으로 보낸다.
      if (!(await leaveGroup(groupId, profileId))) {
        return data({ error: "이 그룹은 나갈 수 없습니다." }, { status: 400 });
      }
      removeGroupAccessCache(groupId, params.slug);
      invalidatePostPreviews();
      await getQueryClient().invalidateQueries({ queryKey: groupKeys.all });
      return redirect("/groups");
    } else if (intent === "issue-invite") {
      const hours = Number(formData.get("hours"));
      const allowedProfileTypesValue = formData.get("allowedProfileTypes");
      const allowedProfileTypes =
        typeof allowedProfileTypesValue === "string"
          ? allowedProfileTypesValue.split(",")
          : [];
      if (
        typeof groupId !== "string" ||
        !Number.isSafeInteger(hours) ||
        hours < 1 ||
        hours > 336 ||
        allowedProfileTypes.length === 0 ||
        new Set(allowedProfileTypes).size !== allowedProfileTypes.length ||
        !allowedProfileTypes.every(
          (type): type is GroupInviteProfileType =>
            type === "student" || type === "alumni" || type === "teacher",
        )
      )
        return data(
          { error: "유효 기간과 가입 가능 대상을 다시 확인해 주세요." },
          { status: 400 },
        );
      await issueGroupInvite(groupId, hours, allowedProfileTypes);
    } else if (intent === "revoke-invite") {
      if (typeof groupId !== "string")
        return data({ error: "그룹을 찾을 수 없습니다." }, { status: 400 });
      await revokeGroupInvite(groupId);
    } else if (intent === "delete-group") {
      if (typeof groupId !== "string")
        return data({ error: "그룹을 찾을 수 없습니다." }, { status: 400 });
      // 삭제하는 순간 호출자도 멤버가 아니게 되므로 이 화면에 남아 있으면 재검증이 404가 된다.
      await deleteGroup(groupId);
      removeGroupAccessCache(groupId, params.slug);
      invalidatePostPreviews();
      await getQueryClient().invalidateQueries({ queryKey: groupKeys.all });
      return redirect("/groups");
    } else {
      return data({ error: "지원하지 않는 요청입니다." }, { status: 400 });
    }
    await invalidateGroupMutation(intent, groupId, params.slug, formData);
    return data({ ok: true });
  } catch (error) {
    return data(
      {
        error: postIntent
          ? getPostErrorMessage(error)
          : getGroupErrorMessage(error),
      },
      { status: 400 },
    );
  }
}

async function invalidateGroupMutation(
  intent: FormDataEntryValue | null,
  groupId: string,
  slug: string,
  formData: FormData,
) {
  const queryClient = getQueryClient();
  const invalidate = (queryKey: readonly unknown[]) =>
    queryClient.invalidateQueries({ queryKey, refetchType: "none" });
  const tasks: Promise<void>[] = [];

  const postId = formData.get("postId");
  if (intent === "pin-post") {
    if (typeof postId === "string")
      tasks.push(
        invalidatePinnedGroupPost(
          groupId,
          postId,
          formData.get("pinned") === "true",
        ),
      );
  } else if (intent === "delete-post" || intent === "dismiss-report") {
    // 삭제는 목록을 다시 받지 않고 그 글만 덜어낸다. 다시 받으면 더 불러온 글과 고른 카테고리가 사라진다.
    // 신고 처리는 그룹 안의 신고 상태만 바꾼다. 게시물 목록에는 신고가 실리지 않는다.
    if (intent === "delete-post" && typeof postId === "string")
      tasks.push(invalidateDeletedGroupPost(groupId, postId));
    tasks.push(
      invalidate(groupKeys.detail(slug)),
      invalidate([...groupKeys.all, "reports", groupId]),
    );
  } else if (
    intent === "create-category" ||
    intent === "rename-category" ||
    intent === "move-category-up" ||
    intent === "move-category-down" ||
    intent === "delete-category"
  ) {
    tasks.push(
      // 카테고리는 그룹 안의 분류일 뿐이라 전역 피드 랭킹과 무관하다.
      invalidate(groupKeys.categories(groupId)),
      invalidate(groupKeys.postPages(groupId)),
      invalidate(groupKeys.detail(slug)),
    );
  } else if (intent === "pin") {
    tasks.push(
      invalidate(groupKeys.home()),
      invalidate(groupKeys.detail(slug)),
    );
  } else if (
    intent === "join" ||
    intent === "request" ||
    intent === "cancel-request"
  ) {
    tasks.push(
      invalidate(groupKeys.home()),
      invalidate(groupKeys.discoveries()),
      invalidate(groupKeys.detail(slug)),
      invalidate(groupKeys.memberLists(groupId)),
    );
    if (intent === "join") tasks.push(resetFeed(queryClient));
  } else if (
    intent === "approve-join-request" ||
    intent === "reject-join-request" ||
    intent === "set-member-role" ||
    intent === "transfer-ownership"
  ) {
    tasks.push(
      invalidate(groupKeys.detail(slug)),
      invalidate(groupKeys.memberLists(groupId)),
      invalidate(groupKeys.joinRequests(groupId)),
      invalidate(groupKeys.home()),
    );
  } else if (intent === "update-eligibility") {
    // 가입 대상이 바뀌면 멤버가 늘거나 준다. 빠진 사람의 목록·피드는 다음 접근 확인이 정리한다.
    tasks.push(
      invalidate(groupKeys.detail(slug)),
      invalidate(groupKeys.memberLists(groupId)),
      invalidate(groupKeys.home()),
    );
  } else if (
    intent === "convert-to-official" ||
    intent === "convert-to-unofficial"
  ) {
    // 종류가 바뀌면 찾기 노출, 목록 배지, 멤버, 가입 요청과 초대 링크가 함께 바뀐다(§7.21).
    tasks.push(
      invalidate(groupKeys.detail(slug)),
      invalidate(groupKeys.memberLists(groupId)),
      invalidate(groupKeys.joinRequests(groupId)),
      invalidate(groupKeys.invite(groupId)),
      invalidate(groupKeys.home()),
      invalidate(groupKeys.discoveries()),
    );
  } else if (intent === "update-settings") {
    tasks.push(
      invalidate(groupKeys.detail(slug)),
      invalidate(groupKeys.home()),
      invalidate(groupKeys.discoveries()),
      invalidate(groupKeys.memberLists(groupId)),
    );
  } else if (intent === "issue-invite" || intent === "revoke-invite") {
    tasks.push(
      invalidate(groupKeys.invite(groupId)),
      invalidate(groupKeys.detail(slug)),
    );
  }

  await Promise.all(tasks);
}

function removeGroupAccessCache(groupId: string, slug: string) {
  const queryClient = getQueryClient();
  queryClient.removeQueries({
    predicate: (query) => isGroupAccessQuery(query.queryKey, groupId, slug),
  });
  queryClient.removeQueries({ queryKey: feedKeys.all });
}

export default function GroupPage({ loaderData }: Route.ComponentProps) {
  const { profile } = useAppShell();
  const restrictionQuery = useQuery({
    ...anonymousActivityRestrictionQuery(loaderData.group.group_id),
    enabled:
      loaderData.group.membership_state === "member" &&
      loaderData.group.identity_policy === "optional_anonymous",
  });

  return (
    <>
      <GroupDetailMobileHeader
        name={loaderData.group.name || "그룹"}
        iconPath={loaderData.group.icon_path}
        canSearch={loaderData.group.membership_state === "member"}
      />
      <GroupDetailScreen
        group={loaderData.group}
        profileId={profile.id}
        viewerName={profile.name}
        viewerAvatarUrl={profile.avatar_url}
        canDeleteOfficial={profile.role === "admin"}
        canCreateOfficial={
          profile.role === "admin" && profile.type !== "teacher"
        }
        categories={loaderData.categories}
        posts={loaderData.posts}
        memberPage={loaderData.memberPage}
        joinRequests={loaderData.joinRequests}
        invite={loaderData.invite}
        reportPage={loaderData.reportPage}
        anonymousActivityRestriction={restrictionQuery.data}
      />
      <Outlet />
    </>
  );
}
