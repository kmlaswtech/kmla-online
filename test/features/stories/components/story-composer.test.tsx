import { describe, expect, it, vi } from "vitest";

import { StoryComposer } from "~/features/stories/components/story-composer";
import { fireEvent, renderRoute, screen } from "../../../router";

// jsdom은 이미지를 디코딩하지 못한다. 압축은 받은 파일을 그대로 돌려주고, 자르기 창은 받은 사진
// 주소를 그리고 적용하면 자른 결과를 넘기는 것으로 대신한다.
vi.mock("~/shared/lib/image/compress", () => ({
  IMAGE_INPUT_ACCEPT: "image/*",
  compressImage: (file: File) => Promise.resolve(file),
  getImageDimensions: () => Promise.resolve([1080, 1920]),
}));
vi.mock("~/shared/components/image-cropper", () => ({
  ImageCropper: ({
    previewUrl,
    onComplete,
  }: {
    previewUrl: string;
    onComplete: (file: File) => void;
  }) => (
    <div role="dialog" aria-label="사진 맞추기">
      <img src={previewUrl} alt="자를 사진" />
      <button
        type="button"
        onClick={() => onComplete(new File(["cropped"], "cropped.png"))}
      >
        적용
      </button>
    </div>
  ),
}));

describe("StoryComposer", () => {
  it("hands the finished story to the parent instead of uploading it itself", async () => {
    const onSubmit = vi.fn();
    const { user } = renderRoute(() => <StoryComposer onSubmit={onSubmit} />);
    // 글 스토리로 바꾸면 캔버스 위 입력 칸이 바로 열린다.
    await user.click(screen.getByRole("radio", { name: "글" }));
    await user.type(
      screen.getByRole("textbox", { name: "글" }),
      "오늘의 이야기",
    );
    await user.click(screen.getByRole("button", { name: "공유" }));

    expect(onSubmit).toHaveBeenCalledWith({
      kind: "text",
      background: "blue",
      content: "오늘의 이야기",
      linkUrl: null,
      layout: { text: { x: 0.5, y: 0.5, scale: 1 } },
      audience: "everyone",
    });
  });

  it("saves where the text was moved and how large it was made", async () => {
    const onSubmit = vi.fn();
    const { user } = renderRoute(() => <StoryComposer onSubmit={onSubmit} />);
    await user.click(screen.getByRole("radio", { name: "글" }));
    await user.type(
      screen.getByRole("textbox", { name: "글" }),
      "오늘의 이야기",
    );
    // 입력 칸을 닫아야 쓴 글이 놓인 자리에 손잡이로 보인다.
    await user.click(screen.getByRole("button", { name: "완료" }));

    // 방향키 한 번이 캔버스의 2%를 옮긴다. 포인터 없이도 자리를 고를 수 있어야 한다.
    // 손잡이의 이름은 글 그 자체다. 화면 낭독기가 어떤 글을 옮기는지 읽을 수 있어야 한다.
    await user.click(screen.getByRole("button", { name: "오늘의 이야기" }));
    await user.keyboard("{ArrowUp}{ArrowUp}{ArrowLeft}");
    fireEvent.change(screen.getByRole("slider", { name: "글 크기" }), {
      target: { value: "1.5" },
    });
    await user.click(screen.getByRole("button", { name: "공유" }));

    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({
        layout: { text: { x: 0.48, y: 0.46, scale: 1.5 } },
      }),
    );
  });

  it("moves the link by dragging it and resizes it with two fingers", async () => {
    const onSubmit = vi.fn();
    // jsdom은 레이아웃이 없어 캔버스 크기를 정해 준다. 폭 300px이면 30px이 캔버스의 10%다.
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue(
      DOMRect.fromRect({ x: 0, y: 0, width: 300, height: 500 }),
    );
    const { user } = renderRoute(() => <StoryComposer onSubmit={onSubmit} />);
    await user.click(screen.getByRole("radio", { name: "글" }));
    await user.type(screen.getByRole("textbox", { name: "글" }), "공지");
    await user.type(screen.getByRole("textbox", { name: /링크/ }), "kmla.kr");
    const pill = screen.getByRole("button", { name: "kmla.kr" });
    const touch = (pointerId: number, clientX: number, clientY: number) => ({
      pointerId,
      pointerType: "touch",
      clientX,
      clientY,
    });

    fireEvent.pointerDown(pill, touch(1, 150, 440));
    fireEvent.pointerMove(pill, touch(1, 120, 390));
    // 두 번째 손가락이 들어오면 끌기를 멈추고, 손가락 사이가 두 배로 벌어지면 두 배가 된다.
    fireEvent.pointerDown(pill, touch(2, 170, 390));
    fireEvent.pointerMove(pill, touch(2, 220, 390));
    fireEvent.pointerUp(pill, touch(2, 220, 390));
    fireEvent.pointerUp(pill, touch(1, 120, 390));
    await user.click(screen.getByRole("button", { name: "공유" }));

    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({
        layout: {
          text: { x: 0.5, y: 0.5, scale: 1 },
          link: { x: 0.4, y: 0.78, scale: 2 },
        },
      }),
    );
  });

  it("crops again from the original photo after a first crop", async () => {
    let created = 0;
    const revoked = new Set<string>();
    vi.spyOn(URL, "createObjectURL").mockImplementation(
      () => `blob:photo-${(created += 1)}`,
    );
    vi.spyOn(URL, "revokeObjectURL").mockImplementation((url) => {
      revoked.add(url);
    });
    const { user } = renderRoute(() => <StoryComposer onSubmit={vi.fn()} />);
    // 사진 입력은 숨겨 두고 "사진 선택" 버튼이 대신 연다. 파일을 넣을 다른 길이 없다.
    const input =
      document.querySelector<HTMLInputElement>('input[type="file"]');
    await user.upload(
      input!,
      new File(["photo"], "photo.jpg", { type: "image/jpeg" }),
    );

    await user.click(
      await screen.findByRole("button", { name: /사진 맞추기/ }),
    );
    const original = screen
      .getByRole("img", { name: "자를 사진" })
      .getAttribute("src");
    await user.click(screen.getByRole("button", { name: "적용" }));

    await user.click(
      await screen.findByRole("button", { name: /사진 맞추기/ }),
    );

    const reopened = screen
      .getByRole("img", { name: "자를 사진" })
      .getAttribute("src");
    expect(reopened).toBe(original);
    expect(revoked).not.toContain(reopened);
  });

  it("keeps a moved caption when switching between photo and text", async () => {
    const onSubmit = vi.fn();
    const { user } = renderRoute(() => <StoryComposer onSubmit={onSubmit} />);
    await user.click(screen.getByRole("radio", { name: "글" }));
    await user.type(screen.getByRole("textbox", { name: "글" }), "공지");
    await user.click(screen.getByRole("button", { name: "완료" }));
    await user.click(screen.getByRole("button", { name: "공지" }));
    await user.keyboard("{ArrowUp}");

    await user.click(screen.getByRole("radio", { name: "사진" }));
    await user.click(screen.getByRole("radio", { name: "글" }));
    await user.click(screen.getByRole("button", { name: "공유" }));

    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({
        layout: { text: { x: 0.5, y: 0.48, scale: 1 } },
      }),
    );
  });
});
