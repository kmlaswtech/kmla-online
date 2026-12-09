import { describe, expect, it, vi } from "vitest";

const viewer = vi.hoisted(() => ({ type: "teacher" }));

vi.mock("~/features/app-shell", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  PageHeader: ({ title }: { title: string }) => <h1>{title}</h1>,
  useAppShell: () => ({ profile: { id: 1, type: viewer.type } }),
}));
vi.mock("~/features/groups", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  GroupDiscoverScreen: () => <p>그룹 목록</p>,
}));

const { default: GroupDiscoverPage } =
  await import("~/routes/app/groups/discover");
const { renderRoute, screen } = await import("../../../router");

describe("group discovery page", () => {
  // 교사도 공개 대상에 든 그룹을 찾아 가입한다(§7.4). 화면이 교사를 막으면 그룹 홈의 찾기 링크가
  // 빈 화면으로 이어진다.
  it("shows discovery to teachers", () => {
    renderRoute(() => (
      <GroupDiscoverPage
        {...({
          loaderData: {
            page: { groups: [], nextCursor: null },
            query: "",
            includeJoined: false,
          },
        } as unknown as Parameters<typeof GroupDiscoverPage>[0])}
      />
    ));

    expect(
      screen.getByRole("heading", { name: "그룹 찾기" }),
    ).toBeInTheDocument();
    expect(screen.getByText("그룹 목록")).toBeInTheDocument();
  });
});
