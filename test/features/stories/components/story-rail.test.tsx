import { afterEach, describe, expect, it, vi } from "vitest";
import { useLocation, useNavigate } from "react-router";

import { StoryRail } from "~/features/stories/components/story-rail";
import type { StoryItem } from "~/features/stories/data/queries";
import { act, fireEvent, renderRoute, screen, waitFor } from "../../../router";

const mutations = vi.hoisted(() => ({
  createTextStory: vi.fn(),
  deleteMyStory: vi.fn(),
  markStoryViewed: vi.fn(() => Promise.resolve()),
  sendStoryReaction: vi.fn(() => Promise.resolve()),
  isStoryLimitError: () => false,
}));
vi.mock("~/features/stories/data/mutations", () => mutations);
vi.mock("~/features/stories/data/queries", () => ({
  listActiveStories: vi.fn(() => Promise.resolve([])),
  listStoryViewers: vi.fn(() => Promise.resolve([])),
}));
const toast = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
}));
vi.mock("~/shared/lib/toast", () => ({ toast }));
vi.mock("~/features/stories/data/files", () => ({
  createImageStory: vi.fn(),
  isStoryPublishUnconfirmed: () => false,
  createStoryMediaUrls: vi.fn(() => Promise.resolve(new Map())),
}));

function LocationProbe() {
  const location = useLocation();
  const navigate = useNavigate();

  return (
    <>
      <output data-testid="location">{location.search}</output>
      <button type="button" onClick={() => void navigate(-1)}>
        브라우저 뒤로
      </button>
    </>
  );
}

function deferUpload() {
  let resolve: () => void = () => undefined;
  let reject: (cause: Error) => void = () => undefined;
  mutations.createTextStory.mockReturnValueOnce(
    new Promise<void>((onResolve, onReject) => {
      resolve = onResolve;
      reject = onReject;
    }),
  );
  return {
    resolve: () => resolve(),
    reject: () => reject(new Error("offline")),
  };
}

async function typeTextStory(user: ReturnType<typeof renderComposer>["user"]) {
  await user.click(screen.getByRole("radio", { name: "글" }));
  await user.type(screen.getByRole("textbox", { name: "글" }), "오늘의 이야기");
}

function renderComposer(
  initialEntries: NonNullable<
    Parameters<typeof renderRoute>[1]
  >["initialEntries"] = ["/?story=new"],
) {
  return renderRoute(
    () => (
      <>
        <StoryRail
          initialItems={[]}
          viewer={{ pubId: "me", name: "나", avatarUrl: null }}
          canWrite
        />
        <LocationProbe />
      </>
    ),
    { initialEntries },
  );
}

describe("StoryRail composer", () => {
  afterEach(() => {
    toast.success.mockClear();
    toast.error.mockClear();
  });

  it("closes the composer at once and shows the upload on the rail until it lands", async () => {
    const upload = deferUpload();
    const { user } = renderComposer();
    await typeTextStory(user);
    await user.click(screen.getByRole("button", { name: "공유" }));

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.getByTestId("location")).toHaveTextContent(/^$/);
    expect(screen.getByText("업로드 중")).toBeVisible();

    upload.resolve();

    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith("스토리를 올렸습니다."),
    );
    expect(screen.queryByText("업로드 중")).not.toBeInTheDocument();
  });

  it("keeps a failed upload on the rail so it can be retried", async () => {
    const upload = deferUpload();
    const { user } = renderComposer();
    await typeTextStory(user);
    await user.click(screen.getByRole("button", { name: "공유" }));
    upload.reject();

    expect(await screen.findByText("업로드 실패")).toBeVisible();
    expect(toast.error).toHaveBeenCalled();

    mutations.createTextStory.mockResolvedValueOnce(undefined);
    await user.click(screen.getByRole("button", { name: "다시 시도" }));

    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith("스토리를 올렸습니다."),
    );
    expect(mutations.createTextStory).toHaveBeenLastCalledWith(
      expect.objectContaining({ content: "오늘의 이야기" }),
    );
    expect(screen.queryByText("업로드 중")).not.toBeInTheDocument();
  });

  it("asks before closing a composer that has a draft", async () => {
    const { user } = renderComposer();
    await typeTextStory(user);
    await user.click(screen.getByRole("button", { name: "닫기" }));

    expect(
      screen.getByRole("dialog", { name: "작성 중인 스토리" }),
    ).toBeVisible();
    expect(screen.getByTestId("location")).toHaveTextContent("?story=new");

    await user.click(screen.getByRole("button", { name: "나가기" }));

    expect(screen.getByTestId("location")).toHaveTextContent(/^$/);
  });
});

function textStory(id: number, pubId: string): StoryItem {
  return {
    id,
    pubId,
    name: `작성자 ${pubId}`,
    avatarUrl: null,
    content: `스토리 ${id}`,
    background: "blue",
    imagePath: null,
    thumbnailUrl: null,
    linkUrl: null,
    layout: null,
    audience: "everyone",
    publishedAt: "2026-10-17T00:00:00Z",
  };
}

function renderRail() {
  return renderRoute(() => (
    <>
      <StoryRail
        initialItems={[textStory(1, "a"), textStory(2, "a"), textStory(3, "b")]}
        viewer={{ pubId: "me", name: "나", avatarUrl: null }}
        canWrite={false}
      />
      <LocationProbe />
    </>
  ));
}

describe("StoryRail cards", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("cycles an author's card every five seconds and opens the story it shows", () => {
    vi.useFakeTimers();
    renderRail();
    const card = screen.getByRole("button", { name: /작성자 a 스토리 2개/ });

    expect(card).toHaveTextContent("스토리 1");

    act(() => {
      vi.advanceTimersByTime(5_000);
    });
    expect(card).toHaveTextContent("스토리 2");

    fireEvent.click(card);
    expect(screen.getByTestId("location")).toHaveTextContent("?story=2");
  });

  it("holds the card still while the pointer rests on it", () => {
    vi.useFakeTimers();
    renderRail();
    const card = screen.getByRole("button", { name: /작성자 a 스토리 2개/ });

    fireEvent.pointerEnter(card, { pointerType: "mouse" });
    act(() => {
      vi.advanceTimersByTime(5_000);
    });
    expect(card).toHaveTextContent("스토리 1");

    fireEvent.pointerLeave(card, { pointerType: "mouse" });
    act(() => {
      vi.advanceTimersByTime(5_000);
    });
    expect(card).toHaveTextContent("스토리 2");
  });
});
