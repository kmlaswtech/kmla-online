import { fireEvent, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { prepareCommentImage, releasePostFile } = vi.hoisted(() => ({
  prepareCommentImage: vi.fn(),
  releasePostFile: vi.fn(),
}));
const { mentionState, mentionCandidates } = vi.hoisted(() => ({
  /** 한 번 누를 때 함께 고르는 사람 수. */
  mentionState: { index: 0, batch: 1 },
  mentionCandidates: [
    {
      pub_id: "member-1",
      name: "첫 멤버",
      cohort: 30,
      is_returning_student: false,
      profile_type: "student" as const,
      avatar_path: null,
    },
    {
      pub_id: "member-2",
      name: "둘째 멤버",
      cohort: 31,
      is_returning_student: false,
      profile_type: "student" as const,
      avatar_path: null,
    },
    // 동명이인. 화면에 보이는 이름이 첫 멤버와 같다.
    {
      pub_id: "member-3",
      name: "첫 멤버",
      cohort: 29,
      is_returning_student: false,
      profile_type: "student" as const,
      avatar_path: null,
    },
  ],
}));

/** 주 입력이 터치인 폰·태블릿인가. jsdom에는 포인터가 없어 기본은 마우스가 주 입력인 컴퓨터로 둔다. */
const handheld = vi.hoisted(() => ({ value: false }));
vi.mock("~/shared/lib/desktop-pointer", () => ({
  hasDesktopPointer: () => !handheld.value,
}));

vi.mock(
  "~/features/posts/model/attachment-preparation",
  async (importActual) => ({
    ...(await importActual()),
    prepareCommentImage,
    releasePostFile,
  }),
);

vi.mock("~/features/posts/components/mention-button", () => ({
  MentionButton: ({
    onSelect,
  }: {
    onSelect: (candidates: (typeof mentionCandidates)[number][]) => void;
  }) => (
    <button
      type="button"
      onClick={() =>
        onSelect(
          Array.from(
            { length: mentionState.batch },
            () =>
              mentionCandidates[
                Math.min(mentionState.index++, mentionCandidates.length - 1)
              ],
          ),
        )
      }
    >
      멘션 추가
    </button>
  ),
}));

import { CommentComposer } from "~/features/posts/components/comment/comment-composer";
import { COMMENT_MAX_LENGTH } from "~/features/posts/model/comment-text";
import { mentionDisplayText } from "~/features/posts/model/mentions";
import type { PostIdentity } from "~/features/posts/model/types";
import { renderRoute } from "../../../../router";

type ComposerProps = Parameters<typeof CommentComposer>[0];

function renderComposer(overrides: Partial<ComposerProps> = {}) {
  const onSubmit = vi.fn();
  const onIdentityChange = vi.fn();
  const identities: PostIdentity[] = ["identified", "anonymous"];
  const props: ComposerProps = {
    viewer: { name: "홍길동", avatarUrl: null },
    identities,
    identity: "identified",
    onIdentityChange,
    onSubmit,
    ...overrides,
  };
  const view = renderRoute(() => <CommentComposer {...props} />);
  return {
    ...view,
    onSubmit,
    onIdentityChange,
    input: screen.getByRole("textbox", { name: "댓글 입력" }),
  };
}

describe("CommentComposer", () => {
  const preparedImage = {
    key: "image-key",
    file: new File(["webp"], "photo.webp", { type: "image/webp" }),
    kind: "image" as const,
    width: 100,
    height: 80,
    previewUrl: "blob:comment-image",
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mentionState.index = 0;
    mentionState.batch = 1;
  });

  it("submits on Enter and inserts a newline on Shift+Enter", async () => {
    const { user, onSubmit, input } = renderComposer();

    await user.type(input, "첫 줄{Shift>}{Enter}{/Shift}둘째 줄");
    expect(onSubmit).not.toHaveBeenCalled();

    await user.type(input, "{Enter}");
    expect(onSubmit).toHaveBeenCalledWith("첫 줄\n둘째 줄", undefined, []);
  });

  describe("Enter to send", () => {
    afterEach(() => {
      handheld.value = false;
      window.localStorage.removeItem("kmla-online:enter-to-send:v1");
    });

    it("leaves Enter from a phone's on-screen keyboard to insert a newline", async () => {
      handheld.value = true;
      const { user, onSubmit, input } = renderComposer();

      await user.type(input, "첫 줄");
      // iOS 화면 키보드의 Return은 `code: "Enter"`, Android는 빈 문자열이다. 기본 동작(줄바꿈)을 막지 않아야 한다.
      expect(fireEvent.keyDown(input, { key: "Enter", code: "Enter" })).toBe(
        true,
      );
      expect(fireEvent.keyDown(input, { key: "Enter", code: "" })).toBe(true);
      expect(onSubmit).not.toHaveBeenCalled();
    });

    it("still submits on desktop Enter where the removed setting was turned off", async () => {
      window.localStorage.setItem("kmla-online:enter-to-send:v1", "off");
      const { user, onSubmit, input } = renderComposer();

      await user.type(input, "첫 줄{Enter}");
      expect(onSubmit).toHaveBeenCalledWith("첫 줄", undefined, []);
    });
  });

  it("ignores the Safari Enter that follows compositionend with keyCode 229", async () => {
    const { user, onSubmit, input } = renderComposer();

    await user.type(input, "안녕");
    fireEvent.keyDown(input, { key: "Enter", code: "Enter", keyCode: 229 });
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("ignores Enter while an IME composition is still open", async () => {
    const { user, onSubmit, input } = renderComposer();

    await user.type(input, "안녕하세");

    // 조합 중의 `Enter`는 글자를 확정하는 키다. 이걸 등록으로 처리하면 "안녕하세"까지만 쓴
    // 댓글이 올라간다.
    fireEvent.compositionStart(input);
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onSubmit).not.toHaveBeenCalled();

    fireEvent.compositionEnd(input);
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onSubmit).toHaveBeenCalledWith("안녕하세", undefined, []);
  });

  it("keeps the send button unavailable while the draft is blank", async () => {
    const { user, onSubmit, input } = renderComposer();

    expect(screen.getByRole("button", { name: "댓글 게시" })).toBeDisabled();

    await user.type(input, "   {Enter}");
    expect(onSubmit).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "댓글 내용을 입력해 주세요.",
    );
  });

  it("blocks submission once the body passes the length limit", async () => {
    const { onSubmit, input } = renderComposer();

    // 5,000자를 한 글자씩 입력하면 느리므로 값만 직접 넣는다.
    const typist = userEvent.setup({ delay: null });
    await typist.click(input);
    await typist.paste("가".repeat(COMMENT_MAX_LENGTH + 1));

    expect(screen.getByRole("button", { name: "댓글 게시" })).toBeDisabled();
    expect(screen.getByText("5,001 / 5,000")).toBeInTheDocument();
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("confirms before switching the writing identity", async () => {
    const { user, onIdentityChange } = renderComposer();

    await user.click(screen.getByRole("button", { name: /실명으로 작성 중/ }));
    expect(onIdentityChange).not.toHaveBeenCalled();
    expect(await screen.findByText("익명으로 작성할까요?")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "바꾸기" }));
    expect(onIdentityChange).toHaveBeenCalledWith("anonymous");
  });

  it("keeps the identity unchanged when the confirmation is dismissed", async () => {
    const { user, onIdentityChange } = renderComposer();

    await user.click(screen.getByRole("button", { name: /실명으로 작성 중/ }));
    await user.click(await screen.findByRole("button", { name: "취소" }));

    expect(onIdentityChange).not.toHaveBeenCalled();
  });

  it("blocks switching to anonymous while an active mention remains", async () => {
    const { user, onIdentityChange } = renderComposer({
      mentionGroupId: "group-id",
    });

    await user.click(screen.getByRole("button", { name: "멘션 추가" }));
    await user.click(screen.getByRole("button", { name: /실명으로 작성 중/ }));

    expect(onIdentityChange).not.toHaveBeenCalled();
    expect(screen.queryByText("익명으로 작성할까요?")).not.toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "멘션을 모두 지운 뒤 익명으로 전환할 수 있습니다.",
    );
  });

  it("opens an explicit picker when the staff byline is available", async () => {
    const { user, onIdentityChange } = renderComposer({
      identities: ["identified", "anonymous", "staff"],
      identity: "anonymous",
    });

    await user.click(screen.getByRole("button", { name: /익명으로 작성 중/ }));

    // 선택지를 돌려 가며 확인시키지 않는다. 셋 다 한 화면에 놓고 고르게 한다.
    const options = await screen.findAllByRole("radio");
    expect(options.map((option) => (option as HTMLInputElement).value)).toEqual(
      ["identified", "anonymous", "staff"],
    );
    expect(screen.getByRole("radio", { name: /익명/ })).toBeChecked();

    await user.click(screen.getByRole("radio", { name: /운영진/ }));
    // 고르기만 해서는 바뀌지 않는다. `바꾸기`를 눌러야 한다.
    expect(onIdentityChange).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "바꾸기" }));
    expect(onIdentityChange).toHaveBeenCalledWith("staff");
  });

  it("uses the picker for a two-way choice that includes the staff byline", async () => {
    const { user, onIdentityChange } = renderComposer({
      identities: ["identified", "staff"],
      identity: "identified",
    });

    await user.click(screen.getByRole("button", { name: /실명으로 작성 중/ }));

    expect(await screen.findAllByRole("radio")).toHaveLength(2);
    await user.click(screen.getByRole("radio", { name: /운영진/ }));
    await user.click(screen.getByRole("button", { name: "바꾸기" }));
    expect(onIdentityChange).toHaveBeenCalledWith("staff");
  });

  it("keeps the identity and the draft when the picker is dismissed", async () => {
    const { user, onIdentityChange, input } = renderComposer({
      identities: ["identified", "anonymous", "staff"],
      identity: "identified",
    });

    await user.type(input, "쓰던 댓글");
    await user.click(screen.getByRole("button", { name: /실명으로 작성 중/ }));
    await user.click(screen.getByRole("radio", { name: /운영진/ }));
    await user.click(await screen.findByRole("button", { name: "취소" }));

    expect(onIdentityChange).not.toHaveBeenCalled();
    // 신원만 고르는 창이다. 쓰던 본문을 날리면 고를 이유가 없어진다.
    expect(input).toHaveValue("쓰던 댓글");
  });

  it("disables the anonymous option in the picker while an active mention remains", async () => {
    const { user, onIdentityChange } = renderComposer({
      identities: ["identified", "anonymous", "staff"],
      identity: "identified",
      mentionGroupId: "group-id",
    });

    await user.click(screen.getByRole("button", { name: "멘션 추가" }));
    await user.click(screen.getByRole("button", { name: /실명으로 작성 중/ }));

    const anonymous = await screen.findByRole("radio", { name: /익명/ });
    expect(anonymous).toBeDisabled();
    expect(anonymous).toHaveAccessibleName(
      /멘션을 모두 지운 뒤 익명으로 전환할 수 있습니다\./,
    );

    await user.click(screen.getByRole("button", { name: "바꾸기" }));
    expect(onIdentityChange).not.toHaveBeenCalled();
  });

  it("hides the identity toggle when only one identity is allowed", () => {
    renderComposer({ identities: ["anonymous"], identity: "anonymous" });

    expect(
      screen.queryByRole("button", { name: /작성 중/ }),
    ).not.toBeInTheDocument();
  });

  it("puts the caret at the end when it opens with an existing body", () => {
    // 수정은 이어 쓰는 일이다. 커서가 맨 앞에 서면 이어 쓰려는 사람이 매번 끝으로 옮겨야 한다.
    const { input } = renderComposer({
      focusOnMount: true,
      initialValue: "고치던 본문",
    });

    expect(input).toHaveFocus();
    expect((input as HTMLTextAreaElement).selectionStart).toBe(6);
  });

  it("restores the draft when the submit fails", async () => {
    // 실패는 오류 문구로만 알린다. 입력값까지 버리면 긴 댓글을 처음부터 다시 써야 한다.
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    const { user, input } = renderComposer({ onSubmit });

    await user.type(input, "지워지면 안 되는 댓글{Enter}");

    expect(onSubmit).toHaveBeenCalledWith(
      "지워지면 안 되는 댓글",
      undefined,
      [],
    );
    await screen.findByDisplayValue("지워지면 안 되는 댓글");
  });

  it("keeps the input clear when the submit succeeds", async () => {
    const onSubmit = vi.fn().mockResolvedValue({ comment_id: "c1" });
    const { user, input } = renderComposer({ onSubmit });

    await user.type(input, "올라간 댓글{Enter}");

    expect(onSubmit).toHaveBeenCalledWith("올라간 댓글", undefined, []);
    await vi.waitFor(() => expect(input).toHaveValue(""));
  });

  it("shows a picked mention as a name and submits it as a token", async () => {
    const onSubmit = vi.fn().mockResolvedValue({ comment_id: "c1" });
    const { user, input } = renderComposer({ onSubmit, mentionGroupId: "g" });

    await user.click(screen.getByRole("button", { name: "멘션 추가" }));

    // 입력창은 `textarea`라 토큰을 링크로 그릴 수 없다. 원문 대신 표시형을 담는다.
    expect(input).toHaveValue(`${mentionDisplayText("첫 멤버", 1)} `);

    await user.type(input, "확인 부탁");
    await user.click(screen.getByRole("button", { name: "댓글 게시" }));

    expect(onSubmit).toHaveBeenCalledWith(
      "[@첫 멤버](m:1) 확인 부탁",
      undefined,
      [{ ordinal: 1, pubId: "member-1", name: "첫 멤버" }],
    );
  });

  it("inserts several members picked together at the caret in the order picked", async () => {
    const onSubmit = vi.fn().mockResolvedValue({ comment_id: "c1" });
    const { user, input } = renderComposer({ onSubmit, mentionGroupId: "g" });
    mentionState.batch = 2;

    await user.click(screen.getByRole("button", { name: "멘션 추가" }));
    expect(input).toHaveValue(
      `${mentionDisplayText("첫 멤버", 1)} ${mentionDisplayText("둘째 멤버", 2)} `,
    );

    await user.type(input, "확인 부탁");
    await user.click(screen.getByRole("button", { name: "댓글 게시" }));

    expect(onSubmit).toHaveBeenCalledWith(
      "[@첫 멤버](m:1) [@둘째 멤버](m:2) 확인 부탁",
      undefined,
      [
        { ordinal: 1, pubId: "member-1", name: "첫 멤버" },
        { ordinal: 2, pubId: "member-2", name: "둘째 멤버" },
      ],
    );
  });

  it("does not restore a stale caret after replacing selected text unchanged", async () => {
    const { user, input } = renderComposer({ mentionGroupId: "g" });
    const field = input as HTMLTextAreaElement;

    await user.click(screen.getByRole("button", { name: "멘션 추가" }));
    mentionState.index = 0;
    field.setSelectionRange(0, field.value.length);
    await user.click(screen.getByRole("button", { name: "멘션 추가" }));

    field.setSelectionRange(field.value.length, field.value.length);
    await user.type(field, "확인 부탁");

    expect(field).toHaveValue(`${mentionDisplayText("첫 멤버", 1)} 확인 부탁`);
  });

  it("opens an edited comment with its mentions already unwrapped", () => {
    const { input } = renderComposer({
      mentionGroupId: "g",
      initialValue: "[@옛 이름](m:1) 확인 부탁",
      initialMentions: [
        {
          ordinal: 1,
          pub_id: "member-1",
          // 토큰의 라벨은 장식이라 개명 전 이름일 수 있다. 화면에는 지금 이름을 보여준다.
          name: "첫 멤버",
          avatar_path: null,
        },
      ],
    });

    expect(input).toHaveValue(`${mentionDisplayText("첫 멤버", 1)} 확인 부탁`);
  });

  it("does not mention a picked member again from hand-typed text", async () => {
    const onSubmit = vi.fn().mockResolvedValue({ comment_id: "c1" });
    const { user, input } = renderComposer({ onSubmit, mentionGroupId: "g" });

    await user.click(screen.getByRole("button", { name: "멘션 추가" }));
    await user.clear(input);
    await user.type(input, "@첫 멤버 선배가 그러던데{Enter}");

    // 골랐다가 지운 사람은 초안에 남지만, 손으로 친 이름까지 다시 부르면 부른 적 없는
    // 사람에게 알림이 간다.
    expect(onSubmit).toHaveBeenCalledWith(
      "@첫 멤버 선배가 그러던데",
      undefined,
      [{ ordinal: 1, pubId: "member-1", name: "첫 멤버" }],
    );
  });

  it("deletes a mention as one piece and does not bring it back", async () => {
    const onSubmit = vi.fn().mockResolvedValue({ comment_id: "c1" });
    const { user, input } = renderComposer({ onSubmit, mentionGroupId: "g" });
    const field = input as HTMLTextAreaElement;

    await user.click(screen.getByRole("button", { name: "멘션 추가" }));
    expect(field).toHaveValue(`${mentionDisplayText("첫 멤버", 1)} `);

    // 이름 가운데(`첫` 뒤)에 캐럿을 두고 한 글자만 지운다. 반쪽이 남으면 화면에는 멀쩡한
    // 글자처럼 보이는데 멘션은 아닌 상태가 된다.
    field.setSelectionRange(3, 3);
    // 모바일 키보드는 Backspace를 keyCode 229로 보내 keydown으로는 못 잡는다. beforeinput을 본다.
    const deletion = new InputEvent("beforeinput", {
      inputType: "deleteContentBackward",
      bubbles: true,
      cancelable: true,
    });
    fireEvent(field, deletion);
    expect(deletion.defaultPrevented).toBe(true);
    await vi.waitFor(() => expect(field).toHaveValue(" "));

    // 지운 이름을 그대로 다시 쳐도 멘션이 아니다. 보이지 않는 표시까지 함께 지워졌다.
    await user.type(field, "@첫 멤버 확인{Enter}");
    expect(onSubmit).toHaveBeenCalledWith("@첫 멤버 확인", undefined, [
      { ordinal: 1, pubId: "member-1", name: "첫 멤버" },
    ]);
  });

  it("widens a word deletion that reaches into a mention", async () => {
    const onSubmit = vi.fn().mockResolvedValue({ comment_id: "c1" });
    const { user, input } = renderComposer({
      onSubmit,
      mentionGroupId: "g",
      initialValue: "앞 [@첫 멤버](m:1)",
      initialMentions: [
        { ordinal: 1, pub_id: "member-1", name: "첫 멤버", avatar_path: null },
      ],
    });
    const field = input as HTMLTextAreaElement;

    // Ctrl+Delete는 공백을 건너 다음 단어까지 지운다. `textarea`는 그 범위를 미리 알려 주지
    // 않으므로 캐럿 옆 한 글자(공백)만 보면 멘션에 닿지 않는다.
    field.setSelectionRange(1, 1);
    const deletion = new InputEvent("beforeinput", {
      inputType: "deleteWordForward",
      bubbles: true,
      cancelable: true,
    });
    fireEvent(field, deletion);
    expect(deletion.defaultPrevented).toBe(false);

    // 브라우저가 ` @첫`까지 지운 결과. 반쪽 `멤버`가 남으면 안 된다.
    // React가 바뀐 값을 알아채도록 prototype의 setter로 넣는다. 캐럿은 그 뒤에 옮긴다.
    Reflect.set(HTMLTextAreaElement.prototype, "value", "앞 멤버", field);
    field.setSelectionRange(1, 1);
    fireEvent.input(field);
    await vi.waitFor(() => expect(field).toHaveValue("앞"));

    await user.click(screen.getByRole("button", { name: "댓글 게시" }));
    // 본문에 토큰이 없으니 아무도 부르지 않는다.
    expect(onSubmit).toHaveBeenCalledWith("앞", undefined, expect.any(Array));
  });

  it("drops the hidden mark when the name is edited in place", async () => {
    const onSubmit = vi.fn().mockResolvedValue({ comment_id: "c1" });
    const { user, input } = renderComposer({ onSubmit, mentionGroupId: "g" });
    const field = input as HTMLTextAreaElement;

    await user.click(screen.getByRole("button", { name: "멘션 추가" }));

    // 이름 가운데에 글자가 끼어 멘션이 깨진 상태. 보이지 않는 표시만 남으면 `째`를 도로
    // 지웠을 때 멘션이 조용히 되살아난다.
    fireEvent.change(field, {
      target: { value: `${mentionDisplayText("첫째 멤버", 1)} ` },
    });
    await vi.waitFor(() => expect(field).toHaveValue("@첫째 멤버 "));

    fireEvent.change(field, { target: { value: "@첫 멤버 " } });
    await user.click(screen.getByRole("button", { name: "댓글 게시" }));

    expect(onSubmit).toHaveBeenCalledWith("@첫 멤버", undefined, [
      { ordinal: 1, pubId: "member-1", name: "첫 멤버" },
    ]);
  });

  it("waits for the IME composition to end before repairing a mention", async () => {
    const { user, input } = renderComposer({ mentionGroupId: "g" });
    const field = input as HTMLTextAreaElement;
    const broken = `${mentionDisplayText("첫째 멤버", 1)} `;

    await user.click(screen.getByRole("button", { name: "멘션 추가" }));

    fireEvent.compositionStart(field);
    fireEvent.change(field, { target: { value: broken } });

    // 조합 중에 값과 캐럿을 건드리면 쓰던 글자가 끊긴다. 표시는 조합이 끝난 뒤에 걷는다.
    expect(field.value).toBe(broken);

    fireEvent.compositionEnd(field);
    await vi.waitFor(() => expect(field).toHaveValue("@첫째 멤버 "));
  });

  it("calls both members when two of them share a name", async () => {
    const onSubmit = vi.fn().mockResolvedValue({ comment_id: "c1" });
    const { user, input } = renderComposer({ onSubmit, mentionGroupId: "g" });

    const add = screen.getByRole("button", { name: "멘션 추가" });
    await user.click(add);
    await user.click(add);
    await user.click(add);

    // 둘은 화면에 똑같이 `@첫 멤버`로 보이지만 서로 다른 사람을 부른다.
    expect(input).toHaveValue(
      `${mentionDisplayText("첫 멤버", 1)} ${mentionDisplayText("둘째 멤버", 2)} ${mentionDisplayText("첫 멤버", 3)} `,
    );
    expect(
      (input as HTMLTextAreaElement).value.replaceAll(/\p{Cf}/gu, ""),
    ).toBe("@첫 멤버 @둘째 멤버 @첫 멤버 ");

    await user.click(screen.getByRole("button", { name: "댓글 게시" }));

    expect(onSubmit).toHaveBeenCalledWith(
      "[@첫 멤버](m:1) [@둘째 멤버](m:2) [@첫 멤버](m:3)",
      undefined,
      [
        { ordinal: 1, pubId: "member-1", name: "첫 멤버" },
        { ordinal: 2, pubId: "member-2", name: "둘째 멤버" },
        { ordinal: 3, pubId: "member-3", name: "첫 멤버" },
      ],
    );
  });

  it("resets the mention draft only after a successful submit", async () => {
    const onSubmit = vi
      .fn()
      .mockResolvedValueOnce({ comment_id: "c1" })
      .mockResolvedValueOnce({ comment_id: "c2" });
    const { user } = renderComposer({ onSubmit, mentionGroupId: "group-id" });

    await user.click(screen.getByRole("button", { name: "멘션 추가" }));
    await user.click(screen.getByRole("button", { name: "댓글 게시" }));
    await vi.waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    await user.click(screen.getByRole("button", { name: "멘션 추가" }));
    await user.click(screen.getByRole("button", { name: "댓글 게시" }));

    expect(onSubmit).toHaveBeenLastCalledWith("[@둘째 멤버](m:1)", undefined, [
      { ordinal: 1, pubId: "member-2", name: "둘째 멤버" },
    ]);
  });

  it("preserves the mention draft when submission fails", async () => {
    const onSubmit = vi
      .fn()
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce({ comment_id: "c2" });
    const { user, input } = renderComposer({
      onSubmit,
      mentionGroupId: "group-id",
    });

    await user.click(screen.getByRole("button", { name: "멘션 추가" }));
    await user.click(screen.getByRole("button", { name: "댓글 게시" }));
    await vi.waitFor(() =>
      expect(input).toHaveValue(`${mentionDisplayText("첫 멤버", 1)} `),
    );
    await user.click(screen.getByRole("button", { name: "멘션 추가" }));
    await user.click(screen.getByRole("button", { name: "댓글 게시" }));

    expect(onSubmit).toHaveBeenLastCalledWith(
      "[@첫 멤버](m:1) [@둘째 멤버](m:2)",
      undefined,
      [
        { ordinal: 1, pubId: "member-1", name: "첫 멤버" },
        { ordinal: 2, pubId: "member-2", name: "둘째 멤버" },
      ],
    );
    expect(input).toHaveValue("");
  });

  it("does not overwrite a newly typed draft when the submit fails", async () => {
    let settle: (value: unknown) => void = vi.fn();
    const onSubmit = vi.fn(
      () =>
        new Promise((resolve) => {
          settle = resolve;
        }),
    );
    const { user, input } = renderComposer({ onSubmit });

    await user.type(input, "첫 시도{Enter}");
    await user.type(input, "다시 쓰는 중");
    settle(undefined);

    // 되돌리기는 그 사이 아무것도 쓰지 않았을 때만이다.
    await vi.waitFor(() => expect(input).toHaveValue("다시 쓰는 중"));
  });

  it("shows and cancels the reply target above the shared composer", async () => {
    const onCancelReply = vi.fn();
    const { user } = renderComposer({
      replyTarget: "익명2",
      onCancelReply,
    });

    expect(screen.getByText("익명2")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "답글 대상 취소" }));
    expect(onCancelReply).toHaveBeenCalled();
  });

  it("allows an image-only comment and passes the prepared image", async () => {
    prepareCommentImage.mockResolvedValue(preparedImage);
    const onSubmit = vi.fn().mockResolvedValue({ comment_id: "c1" });
    const { user } = renderComposer({ onSubmit });
    const source = new File(["png"], "source.png", { type: "image/png" });

    await user.upload(screen.getByLabelText("댓글 이미지 선택"), source);
    expect(
      await screen.findByRole("img", { name: "댓글 이미지 미리보기" }),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "댓글 게시" }));

    expect(onSubmit).toHaveBeenCalledWith("", preparedImage, []);
  });

  it("keeps the image draft when submission fails", async () => {
    prepareCommentImage.mockResolvedValue(preparedImage);
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    const { user } = renderComposer({ onSubmit });

    await user.upload(
      screen.getByLabelText("댓글 이미지 선택"),
      new File(["png"], "source.png", { type: "image/png" }),
    );
    await user.click(screen.getByRole("button", { name: "댓글 게시" }));

    expect(
      await screen.findByRole("img", { name: "댓글 이미지 미리보기" }),
    ).toBeInTheDocument();
    expect(releasePostFile).not.toHaveBeenCalled();
  });
});
