import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { createRef } from "react";
import { describe, expect, it, vi } from "vitest";

import DesktopMarkdownEditor from "~/features/posts/components/editor/desktop-markdown-editor";
import type { PostBodyInputHandle } from "~/features/posts/components/editor/post-body-input";

describe("DesktopMarkdownEditor", () => {
  it("loads stored underline as an underline mark and keeps lookalike text", async () => {
    render(<DesktopMarkdownEditor initialValue={":u[밑줄] 시간 10:30am"} />);

    expect(await screen.findByText("밑줄", { selector: "u" })).toBeVisible();
    expect(screen.getByLabelText("본문")).toHaveTextContent(
      "밑줄 시간 10:30am",
    );
    expect(screen.getByRole("button", { name: "밑줄" })).toHaveAttribute(
      "aria-keyshortcuts",
      "Control+U Meta+U",
    );
  });

  it("serializes underline back to its stored syntax without escaping mentions", async () => {
    const handle = createRef<PostBodyInputHandle>();
    const onValueChange = vi.fn();
    render(
      <DesktopMarkdownEditor
        initialValue={":u[밑줄] 끝"}
        handleRef={handle}
        onValueChange={onValueChange}
      />,
    );
    await screen.findByText("밑줄", { selector: "u" });

    act(() => handle.current?.insertMentions([{ label: "한별", ordinal: 1 }]));

    await waitFor(() =>
      expect(onValueChange).toHaveBeenLastCalledWith(
        expect.stringMatching(/^\[@한별\]\(m:1\) :u\[밑줄\] 끝$/),
      ),
    );
  });

  it.each([
    // 문단 머리 `- ` 뒤에 서식이 오면 Milkdown 기본 처리기가 escape하지 않아 정화가 목록으로 읽고 `-`를 지웠다.
    ["<p>- <strong>굵게</strong></p>", "\\- **굵게**"],
    // 다른 글에서 온 멘션은 이 글의 번호표와 무관하므로 평문으로 붙는다.
    ['<p>- <a href="m:1">@한별</a></p>', "\\- @한별"],
    // 문장부호로 끝나는 굵게 뒤에 한글이 붙으면 CommonMark에서는 `**`가 닫히지 않아 글자로 남았다.
    ["<p><strong>끝.</strong>다음</p>", "**끝.**다음"],
    ["<p>가<em>(나)</em>다</p>", "가*(나)*다"],
    ["<p>가<del>(나)</del>다</p>", "가~~(나)~~다"],
  ])("serializes %s so it reads back the same", async (html, markdown) => {
    const onValueChange = vi.fn();
    render(
      <DesktopMarkdownEditor initialValue="" onValueChange={onValueChange} />,
    );
    const editor = await screen.findByLabelText("본문");

    fireEvent.paste(editor, {
      clipboardData: {
        types: ["text/html"],
        getData: (type: string) => (type === "text/html" ? html : ""),
      },
    });

    await waitFor(() =>
      expect(onValueChange).toHaveBeenLastCalledWith(markdown),
    );
  });

  it.each([
    ["hello \nnext", "hello\nnext"],
    [" lead", "lead"],
    ["   ", ""],
  ])(
    "drops edge spaces of %j instead of saving character references",
    async (text, markdown) => {
      const onValueChange = vi.fn();
      render(
        <DesktopMarkdownEditor initialValue="" onValueChange={onValueChange} />,
      );
      const editor = await screen.findByLabelText("본문");

      fireEvent.paste(editor, {
        clipboardData: {
          types: ["text/plain"],
          getData: (type: string) => (type === "text/plain" ? text : ""),
        },
      });

      await waitFor(() =>
        expect(onValueChange).toHaveBeenLastCalledWith(markdown),
      );
    },
  );

  function pasteData(editor: HTMLElement, type: string, data: string) {
    fireEvent.paste(editor, {
      clipboardData: {
        types: [type],
        getData: (asked: string) => (asked === type ? data : ""),
      },
    });
  }

  it("reads the pasted body right away, before the delayed change notice", async () => {
    const handle = createRef<PostBodyInputHandle>();
    const onValueChange = vi.fn();
    render(
      <DesktopMarkdownEditor
        initialValue="original"
        handleRef={handle}
        onValueChange={onValueChange}
      />,
    );
    const editor = await screen.findByLabelText("본문");
    await waitFor(() => expect(editor).toHaveTextContent("original"));

    pasteData(editor, "text/plain", "added");

    expect(onValueChange).not.toHaveBeenCalled();
    expect(handle.current?.getValue()).toMatch(
      /^(addedoriginal|originaladded)$/,
    );
  });

  it.each([
    // hard break를 남기면 `\`+줄바꿈으로 저장되어 다시 열 때 역슬래시가 글자로 보였다.
    ["text/html", "first<br>second", "first\nsecond"],
    ["text/html", "<p><b>굵게<br>둘째</b></p>", "**굵게**\n**둘째**"],
    // 표의 칸이 한 줄로 붙었다. 평문으로 붙인 표처럼 행은 줄, 칸은 탭으로 남긴다.
    [
      "text/html",
      "<table><tr><td>A</td><td>B</td></tr><tr><td>C</td><td>D</td></tr></table>",
      "A\tB\nC\tD",
    ],
    // 줄 사이의 빈 줄이 사라졌다.
    ["text/plain", "first\n\nsecond", "first\n\nsecond"],
    ["text/plain", "first\r\nsecond\n", "first\nsecond"],
  ])("keeps the lines of pasted %s %j", async (type, data, markdown) => {
    const handle = createRef<PostBodyInputHandle>();
    render(<DesktopMarkdownEditor initialValue="" handleRef={handle} />);
    const editor = await screen.findByLabelText("본문");

    pasteData(editor, type, data);

    expect(handle.current?.getValue()).toBe(markdown);
  });

  it("loads a mention as one uneditable piece and saves it back as a token", async () => {
    const handle = createRef<PostBodyInputHandle>();
    render(
      <DesktopMarkdownEditor
        initialValue="앞 **[@한별](m:2)** [별](m:1) 끝"
        handleRef={handle}
      />,
    );

    const mention = await screen.findByText("@한별");
    expect(mention).toHaveAttribute("contenteditable", "false");
    expect(mention).toHaveAttribute("data-mention", "2");
    // `[@`로 시작하지 않는 `m:` 링크는 서버가 멘션으로 세지 않는다. 글자로 푼다.
    expect(handle.current?.getValue()).toBe("앞 **[@한별](m:2)** 별 끝");
  });

  /* eslint-disable testing-library/no-node-access --
     캐럿은 글자 노드 안에 놓아야 한다. Testing Library에는 글자 노드를 찾는 방법이 없다. */
  describe("deleting a mention", () => {
    /** 캐럿을 글자 노드의 한 자리에 두고 ProseMirror가 읽게 한다. */
    async function placeCaret(node: Node, offset: number) {
      document.getSelection()?.collapse(node, offset);
      await act(async () => {
        document.dispatchEvent(new Event("selectionchange"));
        await new Promise((resolve) => setTimeout(resolve, 50));
      });
    }

    async function renderEditor(initialValue: string) {
      const onValueChange = vi.fn();
      render(
        <DesktopMarkdownEditor
          initialValue={initialValue}
          onValueChange={onValueChange}
        />,
      );
      const editor = await screen.findByLabelText("본문");
      await waitFor(() => expect(editor).toHaveTextContent("끝"));
      editor.focus();
      return { editor, onValueChange };
    }

    function deleteInput(editor: HTMLElement, inputType: string) {
      const event = new InputEvent("beforeinput", {
        inputType,
        bubbles: true,
        cancelable: true,
      });
      fireEvent(editor, event);
      return event;
    }

    it.each([
      // 멘션 바로 뒤에서 Backspace, 바로 앞에서 Delete. 지우는 일을 브라우저에 맡기지 않는다.
      ["deleteContentBackward", "next"],
      ["deleteContentForward", "previous"],
    ] as const)(
      "removes the whole mention on %s from the %s text",
      async (type, side) => {
        const { editor, onValueChange } =
          await renderEditor("앞 [@한별](m:1) 끝");
        const mention = screen.getByText("@한별");
        if (side === "next") await placeCaret(mention.nextSibling!, 0);
        else await placeCaret(mention.previousSibling!, 2);

        const event = deleteInput(editor, type);

        expect(event.defaultPrevented).toBe(true);
        await waitFor(() =>
          expect(onValueChange).toHaveBeenLastCalledWith("앞  끝"),
        );
        expect(screen.queryByText("@한별")).not.toBeInTheDocument();
      },
    );

    it("leaves plain text and ordinary links to the browser", async () => {
      const { editor } = await renderEditor(
        "[링크](https://example.com) [@한별](m:1) 끝",
      );
      await placeCaret(editor.querySelector("a")!.firstChild!, 1);

      expect(
        deleteInput(editor, "deleteContentBackward").defaultPrevented,
      ).toBe(false);
    });
  });
  /* eslint-enable testing-library/no-node-access */

  it("keeps a mention copied from this editor and unwraps one from elsewhere", async () => {
    const handle = createRef<PostBodyInputHandle>();
    render(
      <DesktopMarkdownEditor
        initialValue="[@한별](m:1) 끝"
        handleRef={handle}
      />,
    );
    const editor = await screen.findByLabelText("본문");
    await waitFor(() => expect(editor).toHaveTextContent("끝"));
    editor.focus();
    document.getSelection()?.selectAllChildren(editor);
    await act(async () => {
      document.dispatchEvent(new Event("selectionchange"));
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    const setData = vi.fn();
    fireEvent.copy(editor, { clipboardData: { clearData: vi.fn(), setData } });
    const html = setData.mock.calls.find(([type]) => type === "text/html")?.[1];

    // DOM 선택이 편집기 안에 있으면 붙여넣은 자리로 스크롤하는데, jsdom에는 그 좌표 API가 없다.
    editor.blur();
    document.getSelection()?.removeAllRanges();

    // 다른 글의 편집기에서 온 1번은 이 글의 1번과 다른 사람일 수 있다.
    pasteData(
      editor,
      "text/html",
      '<span data-mention="1" data-mention-source="other">@다른</span>',
    );
    expect(handle.current?.getValue()).toBe("@다른");

    pasteData(editor, "text/html", html as string);
    expect(handle.current?.getValue()).toBe("@다른[@한별](m:1) 끝");
  });

  it("copies one stored line per line instead of a blank line between each", async () => {
    render(
      <DesktopMarkdownEditor initialValue={"첫 줄\n둘째 줄\n\n넷째 줄"} />,
    );
    const editor = await screen.findByLabelText("본문");
    await waitFor(() => expect(editor).toHaveTextContent("넷째 줄"));
    editor.focus();
    document.getSelection()?.selectAllChildren(editor);
    // ProseMirror는 selectionchange를 다음 작업에서 읽는다.
    await act(async () => {
      document.dispatchEvent(new Event("selectionchange"));
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    const setData = vi.fn();

    fireEvent.copy(editor, { clipboardData: { clearData: vi.fn(), setData } });

    expect(setData).toHaveBeenCalledWith(
      "text/plain",
      "첫 줄\n둘째 줄\n\n넷째 줄",
    );
  });
});
