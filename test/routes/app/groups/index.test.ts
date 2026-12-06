import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  loadGroupHome: vi.fn(),
  loadGroupNewPostCounts: vi.fn(),
}));

vi.mock("~/features/groups/data/queries", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  loadGroupHome: mocks.loadGroupHome,
  loadGroupNewPostCounts: mocks.loadGroupNewPostCounts,
}));

import { groupKeys } from "~/features/groups";
import { clientLoader } from "~/routes/app/groups/index";
import {
  getQueryClient,
  resetQueryClientForTests,
} from "~/shared/lib/query-client";

describe("group home loader", () => {
  const fresh = [{ group_id: "fresh" }];

  beforeEach(() => {
    vi.clearAllMocks();
    resetQueryClientForTests();
    mocks.loadGroupHome.mockResolvedValue(fresh);
    mocks.loadGroupNewPostCounts.mockResolvedValue({ fresh: 2 });
  });

  it("loads the list when there is no cache", async () => {
    await expect(clientLoader()).resolves.toEqual({
      groups: fresh,
      newPostCounts: { fresh: 2 },
    });
  });

  // 오래된 캐시는 먼저 그리고, 다시 읽기는 화면의 observer가 맡는다.
  it("renders a stale cache without waiting for a refetch", async () => {
    const cached = [{ group_id: "cached" }];
    getQueryClient().setQueryData(groupKeys.home(), cached, { updatedAt: 0 });

    getQueryClient().setQueryData(
      groupKeys.newPostCounts(),
      { cached: 1 },
      { updatedAt: 0 },
    );

    await expect(clientLoader()).resolves.toEqual({
      groups: cached,
      newPostCounts: { cached: 1 },
    });
    expect(mocks.loadGroupHome).not.toHaveBeenCalled();
    expect(mocks.loadGroupNewPostCounts).not.toHaveBeenCalled();
  });

  // 숫자 없이 그리면 행마다 뒤늦게 붙는다. 목록은 캐시로 그리되 새 게시물 수 RPC 하나만 기다린다.
  it("waits only for missing counts beside a cached list", async () => {
    const cached = [{ group_id: "cached" }];
    getQueryClient().setQueryData(groupKeys.home(), cached, { updatedAt: 0 });

    await expect(clientLoader()).resolves.toEqual({
      groups: cached,
      newPostCounts: { fresh: 2 },
    });
    expect(mocks.loadGroupHome).not.toHaveBeenCalled();
  });

  // 무효화는 방금 내가 바꾼 것이 있다는 뜻이다. 옛 목록을 먼저 그리지 않는다.
  it("waits for fresh data after an invalidation", async () => {
    const queryClient = getQueryClient();
    queryClient.setQueryData(groupKeys.home(), [{ group_id: "cached" }]);
    await queryClient.invalidateQueries({
      queryKey: groupKeys.home(),
      refetchType: "none",
    });

    await expect(clientLoader()).resolves.toEqual({
      groups: fresh,
      newPostCounts: { fresh: 2 },
    });
  });
});
