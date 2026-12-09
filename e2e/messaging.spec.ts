import { expect, mockedApi, test, type Locator, type Page } from "./fixtures";

test.use(mockedApi);

// seed 대화(supabase/seed.sql): 홍길동과 김민준의 1:1 대화, 홍길동이 만든 그룹 대화.
const DIRECT = "c0000000-0000-0000-0000-000000000001";
const GROUP = "c0000000-0000-0000-0000-000000000002";

async function loginAsAcceptedStudent(page: Page) {
  await page.goto("/login");
  await page.getByLabel("이메일").fill("student@kmla.hs.kr");
  await page.getByLabel("비밀번호", { exact: true }).fill("password123");
  await page.getByRole("button", { name: "로그인" }).click();
  await expect(page).toHaveURL(/\/$/);
}

test("좁은 화면에서 연 상세 패널은 화면을 넓히면 대화 옆에 배치된다", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1024, height: 900 });
  await loginAsAcceptedStudent(page);
  await page.goto(`/messenger/${DIRECT}`);

  await page.getByRole("button", { name: "채팅 정보 열기" }).click();
  const conversation = page.getByRole("region", { name: "김민준 채팅" });
  const details = page.getByRole("complementary", { name: "채팅 상세" });
  await expect(details).toBeVisible();

  await page.setViewportSize({ width: 1280, height: 900 });
  await expect(conversation).toBeVisible();
  await expect(details).toBeVisible();

  const conversationBox = await conversation.boundingBox();
  const detailsBox = await details.boundingBox();
  expect(conversationBox).not.toBeNull();
  expect(detailsBox).not.toBeNull();
  expect(conversationBox!.x + conversationBox!.width).toBeLessThanOrEqual(
    detailsBox!.x + 1,
  );
});

test("접은 대화 상세 패널은 다른 대화로 이동해도 닫힌 상태를 유지한다", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await loginAsAcceptedStudent(page);
  await page.goto(`/messenger/${DIRECT}`);

  await page.getByRole("button", { name: "채팅 정보 닫기" }).click();
  await expect(
    page.getByRole("button", { name: "채팅 정보 열기" }),
  ).toBeVisible();

  await page.getByRole("link", { name: /학생회 기획부/ }).click();
  await expect(page).toHaveURL(new RegExp(`/messenger/${GROUP}$`));
  await expect(
    page.getByRole("button", { name: "채팅 정보 열기" }),
  ).toBeVisible();
  await expect(
    page.getByRole("complementary", { name: "채팅 상세" }),
  ).toBeHidden();
});

test("채팅 목록 옆 좁은 대화 영역에서도 답장 인용은 버블 안에 들어간다", async ({
  page,
}) => {
  // 목록이 접히기 직전 폭이라 마우스 환경에서 메시지 버블이 가장 좁다.
  await page.setViewportSize({ width: 768, height: 900 });
  await loginAsAcceptedStudent(page);
  await page.goto(`/messenger/${DIRECT}`);

  const quotes = page.getByRole("button", { name: /원문 메시지 보기$/ });
  await expect(quotes.first()).toBeVisible();

  for (const quote of await quotes.all()) {
    const overflow = await quote.evaluate((element) => {
      const bubble = element.parentElement!.getBoundingClientRect();
      const box = element.getBoundingClientRect();
      return {
        left: bubble.left - box.left,
        right: box.right - bubble.right,
      };
    });
    expect(overflow.left).toBeLessThanOrEqual(0.5);
    expect(overflow.right).toBeLessThanOrEqual(0.5);
  }
});

/**
 * 메시지가 `count`개인 대화를 흉내 낸다. 실제 첫 응답의 행을 본떠 만들고 커서에 따라 앞선 페이지를
 * 돌려준다. 가장 최근 메시지는 `target`번 메시지에 단 답장이고, 고정 메시지도 `target`번이다.
 */
async function mockLongConversation(page: Page, count: number, target: number) {
  const id = (n: number) =>
    `e0000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
  const sentAt = (n: number) =>
    new Date(Date.UTC(2026, 8, 1) + n * 600_000).toISOString();
  let template: Record<string, unknown> | undefined;

  // 대화방은 메시지와 고정 메시지를 함께 요청하므로, 본뜰 행은 여기서 따로 받지 않고 기다린다.
  await page.route("**/rest/v1/rpc/list_pinned_messages", async (route) => {
    await expect.poll(() => template).toBeDefined();
    await route.fulfill({
      json: [
        {
          ...template,
          id: id(target),
          body: `고정한 메시지 ${target}`,
          sent_at: sentAt(target),
          changed_at: sentAt(target),
          pinned: true,
        },
      ],
    });
  });
  await page.route("**/rest/v1/rpc/list_messages", async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    const body = route.request().postDataJSON() as {
      p_before_id?: string;
      p_limit: number;
    };
    if (!template) {
      const response = await route.fetch();
      template = ((await response.json()) as Record<string, unknown>[])[0]!;
    }
    const end = body.p_before_id
      ? Number(body.p_before_id.slice(-12)) - 1
      : count;
    const start = Math.max(1, end - body.p_limit + 1);
    const rows = Array.from({ length: end - start + 1 }, (_, index) => {
      const n = start + index;
      const reply = n === count;
      return {
        ...template,
        id: id(n),
        body: `메시지 ${n} ${"긴 내용입니다 ".repeat((n % 7) * 3)}`,
        sent_at: sentAt(n),
        changed_at: sentAt(n),
        reply_to_id: reply ? id(target) : null,
        reply_sender_id: reply ? template!.sender_id : null,
        reply_body: reply ? `메시지 ${target}` : null,
        reply_deleted: false,
      };
    });
    await route.fulfill({ json: rows });
  });
  return { message: (n: number) => page.locator(`[id="message-${id(n)}"]`) };
}

/** 대화 영역의 스크롤이 0.5초 동안 멈춰 있을 때까지 기다린다. */
async function waitForScrollToSettle(message: Locator) {
  await message.evaluate(
    (element) =>
      new Promise<void>((resolve) => {
        const thread = element.closest(".overflow-y-auto")!;
        let timer = setTimeout(resolve, 500);
        thread.addEventListener("scroll", () => {
          clearTimeout(timer);
          timer = setTimeout(resolve, 500);
        });
      }),
  );
}

/** 긴 대화를 열고 아직 불러오지 않은 `target`번 원문의 인용을 누른다. */
async function jumpToUnloadedMessage(page: Page, target: number) {
  await loginAsAcceptedStudent(page);
  const { message } = await mockLongConversation(page, 300, target);
  await page.goto(`/messenger/${GROUP}`);

  const quote = page.getByRole("button", { name: /원문 메시지 보기$/ });
  await expect(quote).toBeInViewport();
  const original = message(target);
  await expect(original).toHaveCount(0);
  await quote.click();

  await expect(original).toBeInViewport();
  // 지나가는 중이거나 나중에 다시 끌려 내려가는 경우를 거른다.
  await waitForScrollToSettle(original);
  return { message, original, quote };
}

for (const { name, target } of [
  { name: "한 페이지", target: 220 },
  { name: "여러 페이지", target: 30 },
]) {
  test(`아직 불러오지 않은 원문을 누르면 그 메시지로 이동해 머문다 (${name})`, async ({
    page,
  }) => {
    const { original, quote } = await jumpToUnloadedMessage(page, target);

    await expect(original).toBeInViewport();
    await expect(quote).not.toBeInViewport();
  });
}

test("불러온 구간의 맨 위로 이동하면 도착한 뒤 앞선 페이지를 이어 읽고 그 자리에 머문다", async ({
  page,
}) => {
  const { message, original, quote } = await jumpToUnloadedMessage(page, 152);

  await expect(message(101)).toBeAttached();
  await waitForScrollToSettle(original);
  await expect(original).toBeInViewport();
  await expect(quote).not.toBeInViewport();
});

test("이미 불러온 구간의 맨 위로 이동하는 동안 앞선 페이지가 붙어도 그 메시지에 머문다", async ({
  page,
}) => {
  await loginAsAcceptedStudent(page);
  const { message } = await mockLongConversation(page, 300, 252);
  await page.goto(`/messenger/${GROUP}`);

  const quote = page.getByRole("button", { name: /원문 메시지 보기$/ });
  await expect(quote).toBeInViewport();
  const original = message(252);
  await expect(original).toBeAttached();
  await quote.click();

  await expect(message(201)).toBeAttached();
  await waitForScrollToSettle(original);
  await expect(original).toBeInViewport();
});

for (const width of [390, 1000]) {
  test(`채팅 정보에서 연 고정 메시지를 누르면 채팅으로 돌아와 그 메시지로 이동한다 (${width}px)`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 800 });
    await loginAsAcceptedStudent(page);
    const { message } = await mockLongConversation(page, 300, 265);
    await page.goto(`/messenger/${GROUP}`);
    const original = message(265);
    await expect(original).toBeAttached();
    await expect(original).not.toBeInViewport();

    await page.getByRole("button", { name: "채팅 정보 열기" }).click();
    await page
      .getByRole("complementary", { name: "채팅 상세" })
      .getByRole("button", { name: /고정된 메시지/ })
      .click();
    await page.getByRole("dialog").getByText("고정한 메시지 265").click();

    await expect(page.getByRole("dialog")).toBeHidden();
    await expect(original).toBeInViewport();
    await waitForScrollToSettle(original);
    await expect(original).toBeInViewport();
  });
}
