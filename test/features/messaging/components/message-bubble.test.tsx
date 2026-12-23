import { useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { listPostPreviews, listActiveStories } = vi.hoisted(() => ({
  listPostPreviews: vi.fn(),
  listActiveStories: vi.fn(),
}));

vi.mock("~/features/posts/data/queries", () => ({ listPostPreviews }));
vi.mock("~/features/stories/data/queries", () => ({ listActiveStories }));

import { MessageBubble } from "~/features/messaging/components/message-bubble";
import { formatMessageTime } from "~/features/messaging/model/message-time";
import type { ConversationMessage } from "~/features/messaging/model/types";
import { storyKeys } from "~/features/stories/data/cache";
import type { StoryItem } from "~/features/stories/data/queries";
import { act, renderRoute, screen, waitFor } from "../../../router";

const POST_ID = "6f1c2a4e-8b3d-4c5e-9a7f-0123456789ab";
const PATH = `/groups/band/posts/${POST_ID}`;

function photoStory(): StoryItem {
  return {
    id: 123,
    pubId: "story-author",
    name: "작성자",
    avatarUrl: null,
    content: "오늘의 풍경",
    background: null,
    imagePath: "story.jpg",
    thumbnailUrl: "https://signed.example/story-thumb.jpg",
    linkUrl: null,
    layout: null,
    audience: "everyone",
    publishedAt: new Date().toISOString(),
  };
}

function sharedMessage(
  overrides: Partial<ConversationMessage> = {},
): ConversationMessage {
  return {
    id: "m1",
    senderId: "me",
    body: `${window.location.origin}${PATH}`,
    sentAt: "2026-10-15T06:00:00.000Z",
    unreadMemberCount: 0,
    ...overrides,
  };
}

beforeEach(() => {
  listActiveStories.mockReset().mockResolvedValue([]);
  listPostPreviews.mockReset().mockResolvedValue(
    new Map([
      [
        POST_ID,
        {
          postId: POST_ID,
          kind: "group",
          groupName: "밴드부",
          title: "공연 안내",
          body: "토요일",
          authorLabel: "이한별",
          authorAvatarUrl: null,
          imageUrl: null,
        },
      ],
    ]),
  );
});

describe("MessageBubble links", () => {
  it("draws the story preview separately above the reply bubble", async () => {
    listActiveStories.mockResolvedValue([photoStory()]);
    renderRoute(() => (
      <MessageBubble
        message={sharedMessage({
          body: `좋은 사진!\n\n${window.location.origin}/?story=123`,
        })}
        isOwn={false}
      />
    ));

    const preview = await screen.findByRole("link", { name: "스토리 보기" });
    expect(preview).toHaveAttribute("href", "/?story=123");
    await waitFor(() =>
      expect(
        preview.querySelector(
          'img[src="https://signed.example/story-thumb.jpg"]',
        ),
      ).toBeInTheDocument(),
    );
    const reply = screen
      .getByText("좋은 사진!")
      .closest('[data-slot="message-bubble-text"]');
    expect(reply).not.toContainElement(preview);
    expect(reply).not.toHaveTextContent("스토리 보기");
    expect(screen.getByText("스토리 답장")).toBeInTheDocument();
  });

  it("refreshes a previously cached list that does not contain a new story reply", async () => {
    let finishRefresh!: (stories: StoryItem[]) => void;
    listActiveStories.mockImplementationOnce(
      () =>
        new Promise<StoryItem[]>((resolve) => {
          finishRefresh = resolve;
        }),
    );
    const { queryClient, user } = renderRoute(() => {
      const [visible, setVisible] = useState(false);
      return visible ? (
        <MessageBubble
          message={sharedMessage({
            body: `좋은 사진!\n\n${window.location.origin}/?story=123`,
          })}
          isOwn
        />
      ) : (
        <button onClick={() => setVisible(true)}>답장 보기</button>
      );
    });
    queryClient.setQueryData(storyKeys.active(), []);
    await user.click(screen.getByRole("button", { name: "답장 보기" }));

    await waitFor(() => expect(listActiveStories).toHaveBeenCalledOnce());
    const checking = await screen.findByText("스토리 확인 중");
    expect(checking.closest("a")).toHaveClass("w-fit");
    expect(screen.queryByText("볼 수 없는 스토리")).not.toBeInTheDocument();
    await act(async () => {
      finishRefresh([photoStory()]);
      await Promise.resolve();
    });
    await waitFor(() =>
      expect(
        screen.getByRole("link", { name: "스토리 보기" }).querySelector("img"),
      ).toBeInTheDocument(),
    );
    expect(screen.queryByText("볼 수 없는 스토리")).not.toBeInTheDocument();
  });

  it("keeps the reply readable when the story has expired", async () => {
    renderRoute(() => (
      <MessageBubble
        message={sharedMessage({
          body: `이거 웃기다\n\n${window.location.origin}/?story=456`,
        })}
        isOwn
      />
    ));
    expect(await screen.findByText("볼 수 없는 스토리")).toBeInTheDocument();
    expect(screen.getByText("이거 웃기다")).toBeInTheDocument();
  });

  it("keeps an already unavailable story compact during a shared background refresh", async () => {
    const { queryClient } = renderRoute(() => (
      <MessageBubble
        message={sharedMessage({
          body: `늦게 봤다\n\n${window.location.origin}/?story=456`,
        })}
        isOwn
      />
    ));
    const unavailable = await screen.findByText("볼 수 없는 스토리");
    const card = unavailable.closest("a");
    expect(card).toHaveClass("w-fit");

    let finishRefresh!: (stories: StoryItem[]) => void;
    listActiveStories.mockImplementationOnce(
      () =>
        new Promise<StoryItem[]>((resolve) => {
          finishRefresh = resolve;
        }),
    );
    act(() => {
      void queryClient.invalidateQueries({ queryKey: storyKeys.active() });
    });
    await waitFor(() => expect(listActiveStories).toHaveBeenCalledTimes(2));
    expect(screen.getByText("볼 수 없는 스토리")).toBeInTheDocument();
    expect(card).toHaveClass("w-fit");
    await act(async () => {
      finishRefresh([]);
      await Promise.resolve();
    });
  });

  it("keeps a link to the app in the same tab and opens others in a new tab", () => {
    renderRoute(() => (
      <MessageBubble
        message={sharedMessage({
          body: `여기 ${window.location.origin}/noti 저기 https://example.com`,
        })}
        isOwn={false}
      />
    ));

    const inApp = screen.getByRole("link", {
      name: `${window.location.origin}/noti`,
    });
    expect(inApp).toHaveAttribute("href", "/noti");
    expect(inApp).not.toHaveAttribute("target");
    expect(
      screen.getByRole("link", { name: "https://example.com" }),
    ).toHaveAttribute("target", "_blank");
  });
});

describe("MessageBubble shared post", () => {
  it("keeps the edited marker on a link-only message drawn as a card", async () => {
    renderRoute(() => (
      <MessageBubble
        message={sharedMessage({ editedAt: "2026-10-15T06:01:00.000Z" })}
        isOwn
      />
    ));

    expect(
      await screen.findByRole("link", { name: /공연 안내/ }),
    ).toHaveAttribute("href", PATH);
    expect(screen.getByText("수정됨")).toBeInTheDocument();
  });

  it("draws a link-only reply as a card under its quote", async () => {
    const onViewReply = vi.fn();
    const { user } = renderRoute(() => (
      <MessageBubble
        message={sharedMessage()}
        isOwn={false}
        replyTarget={{ id: "m0", senderId: "you", body: "뭐 볼까" }}
        replyTargetAuthor="박새벽"
        onViewReply={onViewReply}
      />
    ));

    expect(
      await screen.findByRole("link", { name: /공연 안내/ }),
    ).toBeInTheDocument();
    await user.click(
      screen.getByRole("button", { name: "박새벽의 원문 메시지 보기" }),
    );
    expect(onViewReply).toHaveBeenCalled();
  });

  it("drops the quote from a deleted reply", () => {
    renderRoute(() => (
      <MessageBubble
        message={sharedMessage({ deleted: true })}
        isOwn={false}
        replyTarget={{ id: "m0", senderId: "you", body: "뭐 볼까" }}
        replyTargetAuthor="박새벽"
        onViewReply={vi.fn()}
      />
    ));

    expect(screen.getByText("삭제된 메시지입니다")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "박새벽의 원문 메시지 보기" }),
    ).not.toBeInTheDocument();
  });

  it("keeps a file captioned with a post link as a plain link", () => {
    renderRoute(() => (
      <MessageBubble
        message={sharedMessage({
          attachments: [
            {
              id: "a1",
              kind: "file",
              mimeType: "application/pdf",
              sizeBytes: 10,
              width: null,
              height: null,
              fileName: "notes.pdf",
              objectPath: "c/a1",
              thumbnailPath: null,
            },
          ],
        })}
        isOwn
      />
    ));

    expect(
      screen.getByRole("link", { name: `${window.location.origin}${PATH}` }),
    ).toBeInTheDocument();
    expect(listPostPreviews).not.toHaveBeenCalled();
  });
});

describe("MessageBubble group corners", () => {
  const photo = {
    id: "p1",
    kind: "image" as const,
    mimeType: "image/webp",
    sizeBytes: 10,
    width: 10,
    height: 10,
    fileName: "p1.webp",
    objectPath: "c/p1",
    thumbnailPath: null,
  };
  const file = {
    id: "f1",
    kind: "file" as const,
    mimeType: "application/pdf",
    sizeBytes: 10,
    width: null,
    height: null,
    fileName: "notes.pdf",
    objectPath: "c/f1",
    thumbnailPath: null,
  };
  const photoGrid = () =>
    screen.getByRole("button", { name: "사진 크게 보기: p1.webp" })
      .parentElement;
  const fileCard = () =>
    screen.getByText("notes.pdf").closest("div.rounded-2xl, a.rounded-2xl");

  it("joins photos and files to the messages around them in a group", () => {
    renderRoute(() => (
      <MessageBubble
        message={sharedMessage({ body: "", attachments: [photo, file] })}
        isOwn
        startsGroup={false}
        endsGroup={false}
      />
    ));

    expect(photoGrid()).toHaveClass("rounded-tr-md", "rounded-br-md");
    expect(fileCard()).toHaveClass("rounded-tr-md", "rounded-br-md");
  });

  it("joins a photo to its caption inside one message", () => {
    renderRoute(() => (
      <MessageBubble
        message={sharedMessage({ body: "사진 설명", attachments: [photo] })}
        isOwn
      />
    ));

    expect(photoGrid()).toHaveClass("rounded-br-md");
    expect(photoGrid()).not.toHaveClass("rounded-tr-md");
    const caption = screen.getByText("사진 설명").closest("div");
    expect(caption).toHaveClass("rounded-tr-md");
    expect(caption).not.toHaveClass("rounded-br-md");
  });

  it("joins a shared post card on the sender side", async () => {
    renderRoute(() => (
      <MessageBubble
        message={sharedMessage({ senderId: "you" })}
        isOwn={false}
        startsGroup={false}
      />
    ));

    const card = await screen.findByRole("link", { name: /공연 안내/ });
    expect(card).toHaveClass("rounded-tl-md");
    expect(card).not.toHaveClass("rounded-bl-md");
  });
});

describe("MessageBubble timestamp", () => {
  const photo = {
    id: "p1",
    kind: "image" as const,
    mimeType: "image/webp",
    sizeBytes: 10,
    width: 10,
    height: 10,
    fileName: "p1.webp",
    objectPath: "c/p1",
    thumbnailPath: null,
  };
  const file = {
    id: "f1",
    kind: "file" as const,
    mimeType: "application/pdf",
    sizeBytes: 10,
    width: null,
    height: null,
    fileName: "notes.pdf",
    objectPath: "c/f1",
    thumbnailPath: null,
  };

  it.each([
    ["photo", photo],
    ["file", file],
  ])("shows the sent time under an attachment-only %s", (_, attachment) => {
    const sentAt = "2026-10-15T06:00:00.000Z";
    renderRoute(() => (
      <MessageBubble
        message={sharedMessage({ body: "", sentAt, attachments: [attachment] })}
        isOwn
        showTimestamp
      />
    ));

    expect(
      screen.getByText(formatMessageTime(sentAt), { selector: "time" }),
    ).toHaveAttribute("dateTime", sentAt);
    // 버블 없이 대화 배경 위에 놓이므로 primary 버블용 밝은 글자색을 쓰지 않는다.
    expect(
      screen.getByText(formatMessageTime(sentAt), { selector: "time" }),
    ).toHaveClass("text-muted-foreground");
  });
});
