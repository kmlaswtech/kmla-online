import { beforeEach, describe, expect, it, vi } from "vitest";
import { type createRoutesStub, data } from "react-router";

const previewEligibility = vi.hoisted(() => vi.fn());
vi.mock("~/features/groups/data/queries", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  previewOfficialGroupEligibility: previewEligibility,
}));

import { GroupSettings } from "~/features/groups/components/group-settings";
import type { GroupDetail } from "~/features/groups/model/types";
import { renderRoute, screen, userEvent, within } from "../../../router";

const group: GroupDetail = {
  id: "group-1",
  group_id: "group-1",
  slug: "group",
  name: "테스트 그룹",
  description: "설명",
  kind: "unofficial",
  access: "full",
  visibility: "private",
  join_method: "approval",
  audience_profile_types: null,
  eligibility: null,
  eligible_profile_types: null,
  eligible_cohorts: null,
  default_notification_level: "all",
  identity_policy: "identified",
  posting_policy: "members",
  hide_staff_roles: false,
  icon_path: null,
  cover_path: null,
  member_count: 1,
  membership_state: "member",
  member_role: "owner",
  requested_at: null,
  pinned_at: null,
};

const officialGroup: Partial<GroupDetail> = {
  kind: "official",
  visibility: null,
  join_method: null,
  audience_profile_types: null,
  eligibility: "profile_types",
  eligible_profile_types: ["student"],
  eligible_cohorts: null,
};

const DELETION_PHRASE = `group/${group.name}`;

type StubAction = Parameters<typeof createRoutesStub>[0][number]["action"];
type User = ReturnType<typeof userEvent.setup>;

/**
 * 이 화면은 카드가 여섯 개라 한 번 그리는 것부터 비싸다. 그래서 렌더는 시나리오당 하나로 두고,
 * 같은 렌더 안에서 끝까지 확인한다.
 *
 * `delay: null`은 키 입력 사이의 타이머를 없앤다. 확인 문구를 한 글자씩 치는 동안 도는 리렌더가
 * 이 파일에서 가장 비쌌고, 문구 입력은 `paste`로 한 번에 넣는다.
 */
function renderSettings(
  overrides: Partial<GroupDetail> = {},
  {
    canDeleteOfficial = false,
    action,
  }: { canDeleteOfficial?: boolean; action?: StubAction } = {},
) {
  const view = renderRoute(
    () => (
      <GroupSettings
        group={{ ...group, ...overrides }}
        categories={[]}
        canDeleteOfficial={canDeleteOfficial}
      />
    ),
    { action },
  );

  return { ...view, user: userEvent.setup({ delay: null }) };
}

/** 편집 폼의 저장 → 확인 대화상자의 저장. 카드마다 같은 두 단계를 거친다. */
async function save(user: User) {
  await user.click(screen.getByRole("button", { name: "저장" }));
  await user.click(
    within(screen.getByRole("dialog")).getByRole("button", { name: "저장" }),
  );
}

async function fillPhrase(user: User, phrase: string) {
  const input = within(screen.getByRole("dialog")).getByLabelText(
    /group\/테스트 그룹/,
  );

  await user.click(input);
  await user.paste(phrase);

  return input;
}

describe("GroupSettings", () => {
  beforeEach(() => previewEligibility.mockReset());

  it.each([
    ["그룹 아이콘", "현재 그룹 아이콘을 삭제할까요?"],
    ["커버 이미지", "현재 커버 이미지를 삭제할까요?"],
  ])(
    "confirms removal of %s with the correct particle",
    async (label, message) => {
      const { user } = renderSettings({
        icon_path: "/icon.png",
        cover_path: "/cover.png",
      });

      await user.click(screen.getByRole("button", { name: `${label} 제거` }));

      expect(screen.getByRole("dialog")).toHaveTextContent(message);
    },
  );

  it("allows owners to edit basic information and policies", async () => {
    const { user } = renderSettings();

    await user.click(screen.getByRole("button", { name: "기본 정보 편집" }));
    expect(screen.getByLabelText("그룹 이름")).toHaveValue("테스트 그룹");

    await user.click(
      screen.getByRole("button", { name: "공개 범위와 가입 방식 변경" }),
    );
    expect(screen.getByRole("combobox", { name: "공개 여부" })).toHaveValue(
      "private",
    );
    // 비공개 그룹에는 자유 가입이 없다(§7.5).
    const joinMethod = screen.getByRole("combobox", { name: "가입 방식" });
    expect(joinMethod).toHaveValue("approval");
    expect(
      within(joinMethod).queryByRole("option", { name: "자유 가입" }),
    ).not.toBeInTheDocument();

    expect(screen.getAllByRole("button", { name: "저장" })).toHaveLength(2);
    expect(screen.getByText("그룹 프로필")).toBeVisible();
    expect(screen.getByText("게시물 카테고리")).toBeVisible();
  });

  it("opens policy editing without a confirmation dialog", async () => {
    const { user } = renderSettings();

    expect(
      screen.getByText("모든 멤버가 게시물을 작성할 수 있습니다."),
    ).toBeVisible();
    expect(
      screen.getByText("게시물과 댓글에 프로필 이름을 표시합니다."),
    ).toBeVisible();
    await user.click(screen.getByRole("button", { name: "게시물 작성 변경" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(
      screen.getByRole("checkbox", { name: "운영진만 게시 가능" }),
    ).toBeVisible();
    expect(
      screen.getByText("소유자·관리자·매니저만 게시물을 작성할 수 있습니다."),
    ).toBeVisible();

    await user.click(screen.getByRole("button", { name: "저장" }));
    expect(screen.getByRole("dialog")).toHaveTextContent("게시물 작성 저장");
  });

  it("offers both supported identity policies", async () => {
    const { user } = renderSettings();

    await user.click(screen.getByRole("button", { name: "활동 신원 변경" }));
    const select = screen.getByRole("combobox", { name: "활동 신원" });

    expect(
      within(select).getByRole("option", { name: "실명만" }),
    ).toBeVisible();
    expect(
      within(select).getByRole("option", { name: "작성할 때 선택" }),
    ).toBeVisible();
  });

  it("lets administrators hide staff roles from the roster with a dropdown", async () => {
    const { user } = renderSettings();

    await user.click(screen.getByRole("button", { name: "운영진 역할 변경" }));
    const select = screen.getByRole("combobox", { name: "운영진 역할" });

    expect(
      screen.getByText(
        "멤버 목록에서 운영진의 역할을 숨깁니다. 소유자와 관리자는 모든 역할을 볼 수 있습니다. 게시물의 운영진 표시는 유지됩니다.",
      ),
    ).toBeVisible();
    expect(select).toHaveValue("false");
    expect(
      within(select).getByRole("option", { name: "모두에게 표시" }),
    ).toBeVisible();
    await user.selectOptions(select, "true");
    expect(select).toHaveValue("true");
  });

  it("asks for an audience and warns when making a private group public", async () => {
    const { user } = renderSettings();

    await user.click(
      screen.getByRole("button", { name: "공개 범위와 가입 방식 변경" }),
    );
    expect(
      screen.queryByRole("group", { name: "공개 대상" }),
    ).not.toBeInTheDocument();
    await user.selectOptions(
      screen.getByRole("combobox", { name: "공개 여부" }),
      "public",
    );

    const audience = screen.getByRole("group", { name: "공개 대상" });
    expect(
      within(audience).getByRole("checkbox", { name: "재학생" }),
    ).toBeChecked();
    expect(
      within(audience).getByRole("checkbox", { name: "졸업생" }),
    ).toBeChecked();
    expect(
      within(audience).getByRole("checkbox", { name: "교사" }),
    ).not.toBeChecked();
    expect(
      within(screen.getByRole("combobox", { name: "가입 방식" })).getByRole(
        "option",
        { name: "자유 가입" },
      ),
    ).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "저장" }));
    expect(screen.getByRole("dialog")).toHaveTextContent(
      "다시 비공개로 변경할 수 없습니다",
    );
  });

  it("keeps a public group public", async () => {
    const { user } = renderSettings({
      visibility: "public",
      join_method: "open",
      audience_profile_types: ["student", "teacher"],
    });

    expect(screen.getByText("공개 대상: 재학생·교사")).toBeVisible();
    await user.click(
      screen.getByRole("button", { name: "공개 범위와 가입 방식 변경" }),
    );
    expect(
      within(screen.getByRole("combobox", { name: "공개 여부" })).queryByRole(
        "option",
        { name: "비공개" },
      ),
    ).not.toBeInTheDocument();
  });

  it("applies the notification default to members who follow it", async () => {
    const { user } = renderSettings();

    await user.click(screen.getByRole("button", { name: "알림 기본값 변경" }));
    const select = screen.getByRole("combobox", { name: "알림 기본값" });

    expect(select).toHaveValue("all");
    expect(
      within(select).getByRole("option", { name: "직접 관련" }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        "알림 수준을 직접 고르지 않은 멤버에게 바로 적용됩니다. 직접 고른 멤버는 바뀌지 않습니다.",
      ),
    ).toBeVisible();
  });

  it("gives official groups no access row and hides deletion from their owner", () => {
    // 공식 그룹은 자동 가입이라 공개 여부·가입 방식이 없다(§7.1). 삭제는 앱 관리자만 한다.
    renderSettings(officialGroup);

    expect(
      screen.queryByRole("button", { name: "공개 범위와 가입 방식 변경" }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "활동 신원 변경" }),
    ).toBeVisible();
    expect(screen.getByText("가입 대상: 재학생")).toBeVisible();
    // 가입 대상은 앱 관리자만 바꾼다(§7.14).
    expect(
      screen.queryByRole("button", { name: "가입 대상 변경" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "그룹 삭제" }),
    ).not.toBeInTheDocument();
  });

  it("shows an app admin how many members a new target adds and removes", async () => {
    previewEligibility.mockResolvedValue({ addedCount: 3, removedCount: 2 });
    const { user } = renderSettings(
      { ...officialGroup, member_role: "member" },
      { canDeleteOfficial: true },
    );

    await user.click(screen.getByRole("button", { name: "가입 대상 변경" }));
    await user.selectOptions(
      screen.getByRole("combobox", { name: "가입 대상" }),
      "cohorts",
    );
    await user.type(screen.getByRole("textbox", { name: "기수" }), "29, 30");
    await user.click(screen.getByRole("button", { name: "저장" }));

    expect(previewEligibility).toHaveBeenCalledWith("group-1", {
      eligibility: "cohorts",
      profileTypes: [],
      cohorts: [29, 30],
    });
    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent(
      "3명이 새로 가입하고 2명이 그룹에서 빠집니다.",
    );
  });

  it("checks cohort input before asking for counts", async () => {
    const { user } = renderSettings(
      { ...officialGroup, member_role: "member" },
      { canDeleteOfficial: true },
    );

    await user.click(screen.getByRole("button", { name: "가입 대상 변경" }));
    await user.selectOptions(
      screen.getByRole("combobox", { name: "가입 대상" }),
      "cohorts",
    );
    await user.type(screen.getByRole("textbox", { name: "기수" }), "29기");
    await user.click(screen.getByRole("button", { name: "저장" }));

    expect(previewEligibility).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "기수는 1부터 100 사이의 숫자로 입력해 주세요.",
    );
  });

  it("keeps group deletion out of reach for everyone but the owner", () => {
    // 관리자에게도 열어 주면 소유자가 모르는 사이에 그룹이 사라진다. 소유자에게 보인다는 것은
    // 아래 삭제 확인 테스트가 실제로 눌러 보며 함께 확인한다.
    renderSettings({ member_role: "admin" });

    expect(
      screen.queryByRole("button", { name: "그룹 삭제" }),
    ).not.toBeInTheDocument();
  });

  it("requires a second confirmation before deleting an official group", async () => {
    const { user } = renderSettings(
      { ...officialGroup, member_role: "member" },
      { canDeleteOfficial: true },
    );

    await user.click(screen.getByRole("button", { name: "그룹 삭제" }));
    await fillPhrase(user, DELETION_PHRASE);
    await user.click(
      within(screen.getByRole("dialog")).getByRole("button", {
        name: "영구 삭제",
      }),
    );

    const officialConfirmation = screen.getByRole("dialog");
    expect(
      within(officialConfirmation).getByRole("heading", {
        name: "‘테스트 그룹’ 공식 그룹을 삭제할까요?",
      }),
    ).toBeVisible();
    expect(officialConfirmation).toHaveTextContent(
      "이 작업은 되돌릴 수 없습니다.",
    );
    expect(
      within(officialConfirmation).getByRole("button", {
        name: "공식 그룹 삭제",
      }),
    ).toBeVisible();
  });

  it("holds the deletion until the group name is written back, and forgets it on dismissal", async () => {
    // 버튼을 한 번 더 누르는 확인은 습관이 되지만, 옮겨 적는 동안에는 어느 그룹을 지우는지
    // 눈으로 확인할 수밖에 없다.
    const { user } = renderSettings();

    await user.click(screen.getByRole("button", { name: "그룹 삭제" }));
    const confirm = within(screen.getByRole("dialog")).getByRole("button", {
      name: "영구 삭제",
    });
    expect(confirm).toBeDisabled();

    const input = await fillPhrase(user, "group/다른 그룹");
    expect(confirm).toBeDisabled();

    await user.clear(input);
    await user.paste(DELETION_PHRASE);
    expect(confirm).toBeEnabled();

    // 닫으면 입력한 문구도 함께 사라진다. 남아 있으면 다시 열었을 때 확인이 무의미해진다.
    await user.click(screen.getByRole("button", { name: "취소" }));
    await user.click(screen.getByRole("button", { name: "그룹 삭제" }));

    expect(
      within(screen.getByRole("dialog")).getByRole("button", {
        name: "영구 삭제",
      }),
    ).toBeDisabled();
  });

  it("shows managers only category management", () => {
    renderSettings({ member_role: "manager" });

    expect(screen.queryByLabelText("그룹 이름")).not.toBeInTheDocument();
    expect(screen.getByText("게시물 카테고리")).toBeVisible();
  });

  it("keeps basic edits and values open when saving fails", async () => {
    const { user } = renderSettings(
      {},
      {
        action: () => data({ error: "저장하지 못했습니다." }, { status: 400 }),
      },
    );

    await user.click(screen.getByRole("button", { name: "기본 정보 편집" }));
    await user.clear(screen.getByLabelText("그룹 이름"));
    await user.paste("변경한 이름");
    await save(user);

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "저장하지 못했습니다.",
    );
    expect(screen.getByLabelText("그룹 이름")).toHaveValue("변경한 이름");
  });

  it("keeps policy edits open when saving fails", async () => {
    const { user } = renderSettings(
      {},
      {
        action: () =>
          data({ error: "정책을 저장하지 못했습니다." }, { status: 400 }),
      },
    );

    await user.click(screen.getByRole("button", { name: "게시물 작성 변경" }));
    const staffOnly = screen.getByRole("checkbox", {
      name: "운영진만 게시 가능",
    });
    await user.click(staffOnly);
    await save(user);

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "정책을 저장하지 못했습니다.",
    );
    expect(staffOnly).toBeChecked();
  });

  it("closes policy edits once saving succeeds", async () => {
    const { user } = renderSettings({}, { action: () => data({ ok: true }) });

    await user.click(screen.getByRole("button", { name: "게시물 작성 변경" }));
    await user.click(
      screen.getByRole("checkbox", { name: "운영진만 게시 가능" }),
    );
    await save(user);

    // 저장에 성공하면 편집 폼이 닫히고 '변경' 버튼이 돌아온다.
    expect(
      await screen.findByRole("button", { name: "게시물 작성 변경" }),
    ).toBeVisible();
  });
});
