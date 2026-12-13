import {
  defaultValueCtx,
  Editor as MilkdownEditor,
  editorViewCtx,
  remarkStringifyOptionsCtx,
  rootCtx,
  serializerCtx,
} from "@milkdown/core";
import { history, redoCommand, undoCommand } from "@milkdown/plugin-history";
import { listener, listenerCtx } from "@milkdown/plugin-listener";
import {
  docSchema,
  emphasisAttr,
  emphasisSchema,
  hardbreakAttr,
  hardbreakSchema,
  headingAttr,
  headingIdGenerator,
  headingSchema,
  htmlAttr,
  htmlSchema,
  linkAttr,
  linkSchema,
  paragraphAttr,
  paragraphSchema,
  remarkHtmlTransformer,
  remarkLineBreak,
  remarkPreserveEmptyLinePlugin,
  strongAttr,
  strongSchema,
  textSchema,
  toggleEmphasisCommand,
  toggleStrongCommand,
  wrapInHeadingCommand,
} from "@milkdown/preset-commonmark";
import {
  remarkGFMPlugin,
  strikethroughAttr,
  strikethroughSchema,
  toggleStrikethroughCommand,
} from "@milkdown/preset-gfm";
import { Milkdown, MilkdownProvider, useEditor } from "@milkdown/react";
import { splitBlock, toggleMark } from "@milkdown/prose/commands";
import { redo, undo } from "@milkdown/prose/history";
import {
  Fragment,
  Slice,
  type Node as ProseNode,
  type Schema,
} from "@milkdown/prose/model";
import { Plugin, Selection } from "@milkdown/prose/state";
import type { EditorView } from "@milkdown/prose/view";
import {
  $command,
  $markSchema,
  $nodeSchema,
  $prose,
  $remark,
  callCommand,
} from "@milkdown/utils";
import {
  BoldIcon,
  Heading2Icon,
  Heading3Icon,
  ItalicIcon,
  LinkIcon,
  Redo2Icon,
  StrikethroughIcon,
  UnderlineIcon,
  Undo2Icon,
} from "lucide-react";
import {
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type RefObject,
} from "react";

import {
  fromPostEditorMarkdown,
  isSafePostLink,
  sanitizePostMarkdown,
  toMilkdownMarkdown,
} from "~/features/posts/model/markdown";
import type { PostBodyInputHandle } from "~/features/posts/components/editor/post-body-input";
import {
  LinkDialog,
  type LinkDraft,
} from "~/features/posts/components/editor/link-dialog";
import {
  caretDeletionRange,
  expandDeletionOverMentions,
  isMentionDeleteInput,
  isMentionHref,
  mentionOrdinalFromHref,
  sanitizeMentionLabel,
  type DeletionRange,
} from "~/features/posts/model/mentions";
import {
  remarkPostUnderline,
  UNDERLINE_DIRECTIVE,
} from "~/features/posts/model/underline";
import remarkCjkFriendly from "remark-cjk-friendly/bidi";
import remarkCjkFriendlyStrikethrough from "remark-cjk-friendly-gfm-strikethrough/bidi";

import { randomUUID } from "~/shared/lib/random-uuid";
import { cn } from "~/shared/lib/utils";
import { Button } from "~/shared/ui/button";

// 밑줄은 preset에 없다. 저장 문법 `:u[…]`는 `model/underline.ts`의 remark 플러그인이 읽고 쓴다.
const underlineRemark = $remark(
  "remarkPostUnderline",
  () => remarkPostUnderline,
);

// 정화·읽기 화면과 같은 CJK 강조 규칙(`postMarkdownPlugins`). 빠지면 `**끝.**다음`을 편집기만 글자로 읽는다.
const cjkFriendlyRemark = [
  $remark("remarkCjkFriendly", () => remarkCjkFriendly),
  $remark(
    "remarkCjkFriendlyStrikethrough",
    () => remarkCjkFriendlyStrikethrough,
  ),
];

const underlineSchema = $markSchema("underline", () => ({
  parseDOM: [{ tag: "u" }],
  toDOM: () => ["u", 0],
  parseMarkdown: {
    match: (node) =>
      node.type === "textDirective" && node.name === UNDERLINE_DIRECTIVE,
    runner: (state, node, markType) => {
      state.openMark(markType);
      state.next(node.children);
      state.closeMark(markType);
    },
  },
  toMarkdown: {
    match: (mark) => mark.type.name === "underline",
    runner: (state, mark) => {
      state.withMark(mark, "textDirective", undefined, {
        name: UNDERLINE_DIRECTIVE,
      });
    },
  },
}));

/** mdast 노드 안의 글자만 잇는다. */
function mdastText(node: { value?: unknown; children?: unknown }): string {
  if (typeof node.value === "string") return node.value;
  return Array.isArray(node.children)
    ? node.children
        .map((child) => mdastText(child as Parameters<typeof mdastText>[0]))
        .join("")
    : "";
}

const MENTION_NODE = "mention";

/**
 * 멘션은 저장할 때만 CommonMark 링크(`[@이름](m:<ordinal>)`)이고 편집기 안에서는 쪼갤 수 없는 노드다.
 * link mark로 두면 이름 가운데에 글자를 넣거나 반쪽만 남길 수 있고, 그 조각도 주소가 `m:`이라
 * 저장 때 `normalizeMentions()`가 이름을 되살려 고쳐 쓴 줄 아는 사람을 부른다.
 * `source`는 복사한 편집기의 표식이다(`pastedMentions`). 저장 문법에는 나가지 않는다.
 */
const mentionSchema = $nodeSchema(MENTION_NODE, () => ({
  group: "inline",
  inline: true,
  atom: true,
  selectable: false,
  attrs: {
    ordinal: { default: 0 },
    label: { default: "" },
    source: { default: null },
  },
  leafText: (node) => `@${node.attrs.label as string}`,
  parseDOM: [
    {
      tag: "span[data-mention]",
      getAttrs: (dom) => {
        const ordinal = mentionOrdinalFromHref(
          `m:${dom.getAttribute("data-mention") ?? ""}`,
        );
        if (ordinal === null) return false;
        return {
          ordinal,
          label: (dom.textContent ?? "").replace(/^@/, ""),
          source: dom.getAttribute("data-mention-source"),
        };
      },
    },
  ],
  toDOM: (node) => [
    "span",
    {
      "data-mention": String(node.attrs.ordinal),
      "data-mention-source": node.attrs.source as string | null,
      contenteditable: "false",
      // 읽기 화면의 멘션 칩(`MentionChip`)과 같은 모양. 칩은 링크라 본문 링크의 밑줄이 함께 붙는다.
      class: "rounded-sm font-medium text-primary underline underline-offset-2",
    },
    `@${node.attrs.label as string}`,
  ],
  parseMarkdown: {
    match: (node) =>
      node.type === "link" &&
      typeof node.url === "string" &&
      isMentionHref(node.url),
    runner: (state, node, type) => {
      const label = mdastText(node);
      // 서버는 `[@`로 시작하는 토큰만 멘션으로 센다. 옛 편집기가 남긴 반쪽(`[별](m:1)`)은 글자로 푼다.
      if (!label.startsWith("@")) {
        state.next(node.children);
        return;
      }
      state.addNode(type, {
        ordinal: mentionOrdinalFromHref(node.url as string),
        label: label.slice(1),
      });
    },
  },
  toMarkdown: {
    match: (node) => node.type.name === MENTION_NODE,
    runner: (state, node) => {
      state
        .openNode("link", undefined, {
          url: `m:${node.attrs.ordinal as number}`,
        })
        .addNode("text", undefined, `@${node.attrs.label as string}`)
        .closeNode();
    },
  },
}));

// ProseMirror mark는 기본이 inclusive라 링크 끝에 이어 쓴 글자까지 링크가 된다. 링크는 대화창으로만
// 걸므로 끝에서 자라지 않게 한다.
const postLinkSchema = linkSchema.extendSchema((prev) => (ctx) => ({
  ...prev(ctx),
  inclusive: false,
}));

const toggleUnderlineCommand = $command(
  "ToggleUnderline",
  (ctx) => () => toggleMark(underlineSchema.type(ctx)),
);

const markdownSchema = [
  docSchema,
  paragraphAttr,
  paragraphSchema,
  headingIdGenerator,
  headingAttr,
  headingSchema,
  hardbreakAttr,
  hardbreakSchema,
  htmlAttr,
  htmlSchema,
  emphasisAttr,
  emphasisSchema,
  strongAttr,
  strongSchema,
  linkAttr,
  postLinkSchema,
  mentionSchema,
  toggleEmphasisCommand,
  toggleStrongCommand,
  wrapInHeadingCommand,
  strikethroughAttr,
  strikethroughSchema,
  toggleStrikethroughCommand,
  underlineRemark,
  underlineSchema,
  toggleUnderlineCommand,
  textSchema,
  remarkGFMPlugin,
  ...cjkFriendlyRemark,
  remarkLineBreak,
  remarkHtmlTransformer,
  remarkPreserveEmptyLinePlugin,
].flat();

const imeSafeShortcuts = $prose(
  (ctx) =>
    new Plugin({
      props: {
        attributes: {
          "aria-label": "본문",
          "data-placeholder": "본문을 입력하세요",
        },
        handleKeyDown(view, event) {
          if (event.isComposing || view.composing || event.keyCode === 229)
            return false;
          const mod = event.ctrlKey || event.metaKey;
          // 편집기는 줄 하나를 문단 하나로 든다. Shift+Enter를 브라우저에 맡기면 hard break가 들어가
          // `\`+줄바꿈으로 저장되고, 다시 열 때 그 역슬래시가 글자로 보인다.
          if (event.key === "Enter" && event.shiftKey && !mod && !event.altKey)
            return splitBlock(view.state, view.dispatch);
          if (!mod || event.altKey) return false;
          const key = event.key.toLowerCase();

          if (key === "b" && !event.shiftKey)
            return toggleMark(strongSchema.type(ctx))(
              view.state,
              view.dispatch,
              view,
            );
          if (key === "i" && !event.shiftKey)
            return toggleMark(emphasisSchema.type(ctx))(
              view.state,
              view.dispatch,
              view,
            );
          if (key === "u" && !event.shiftKey)
            return toggleMark(underlineSchema.type(ctx))(
              view.state,
              view.dispatch,
              view,
            );
          if (key === "x" && event.shiftKey)
            return toggleMark(strikethroughSchema.type(ctx))(
              view.state,
              view.dispatch,
              view,
            );
          if (key === "z" && !event.shiftKey)
            return undo(view.state, view.dispatch, view);
          if (key === "y" || (key === "z" && event.shiftKey))
            return redo(view.state, view.dispatch, view);
          return false;
        },
        // 편집기는 원문의 줄 하나를 문단 하나로 든다(`toMilkdownMarkdown()`). 기본 복사는 문단
        // 사이를 빈 줄로 이어서 다른 곳에 붙이면 줄마다 엔터가 두 번 들어간다. 빈 줄은 빈 문단이라
        // 줄바꿈 하나로 이어도 그대로 남는다.
        clipboardTextSerializer: (slice) =>
          slice.content.textBetween(0, slice.content.size, "\n", (leaf) =>
            leaf.type.name === "hardbreak"
              ? "\n"
              : leaf.type.name === MENTION_NODE
                ? `@${leaf.attrs.label as string}`
                : "",
          ),
      },
    }),
);

/** 본문의 멘션 노드 자리. */
function mentionRanges(doc: ProseNode): { start: number; end: number }[] {
  const ranges: { start: number; end: number }[] = [];
  doc.descendants((node, pos) => {
    if (node.type.name === MENTION_NODE)
      ranges.push({ start: pos, end: pos + node.nodeSize });
  });
  return ranges;
}

/** 브라우저가 지우려는 범위. 단어·줄 단위 삭제는 `getTargetRanges()`가 알려 준다. */
function deletionRange(view: EditorView, event: InputEvent): DeletionRange {
  try {
    const [target] = event.getTargetRanges?.() ?? [];
    if (target) {
      const from = view.posAtDOM(target.startContainer, target.startOffset);
      const to = view.posAtDOM(target.endContainer, target.endOffset);
      if (from < to) return { from, to };
    }
  } catch {
    // DOM 위치를 문서 위치로 못 옮기면 선택 영역으로 판단한다.
  }
  return caretDeletionRange(view.state.selection, event.inputType);
}

/** 멘션은 한 덩어리로 지운다(`expandDeletionOverMentions()`). 편집할 수 없는 노드를 지우는 일을 브라우저에 맡기면 모바일 키보드마다 결과가 달라 여기서 직접 지운다. */
const atomicMentions = $prose(
  () =>
    new Plugin({
      props: {
        handleDOMEvents: {
          beforeinput(view, event) {
            if (!isMentionDeleteInput(event.inputType)) return false;
            if (event.isComposing || view.composing) return false;

            const range = expandDeletionOverMentions(
              deletionRange(view, event),
              mentionRanges(view.state.doc),
            );
            if (!range) return false;
            event.preventDefault();
            view.dispatch(view.state.tr.delete(range.from, range.to));
            return true;
          },
        },
      },
    }),
);

/** 조각 안의 글자·잎 노드를 바꾼다. */
function mapLeaves(
  fragment: Fragment,
  map: (node: ProseNode) => ProseNode,
): Fragment {
  const children: ProseNode[] = [];
  fragment.forEach((node) => {
    children.push(
      node.isLeaf ? map(node) : node.copy(mapLeaves(node.content, map)),
    );
  });
  return Fragment.fromArray(children);
}

/**
 * 멘션의 ordinal은 그 글의 멘션 표 안에서만 뜻이 있다. 다른 글에서 복사한 1번을 그대로
 * 받으면 이 글의 1번 대상, 곧 엉뚱한 사람을 부르거나 저장 때 조용히 평문이 된다. 복사할 때 편집기
 * 표식을 `source`에 실어 두고, 같은 편집기에서 온 멘션만 남기고 나머지는 평문 `@이름`으로 푼다.
 * 바깥 HTML의 `m:` 링크도 같은 이유로 링크를 걷는다.
 */
const pastedMentions = $prose(() => {
  const source = `kmla-editor:${randomUUID()}`;
  return new Plugin({
    props: {
      transformCopied: (slice) =>
        new Slice(
          mapLeaves(slice.content, (node) =>
            node.type.name === MENTION_NODE
              ? node.type.create({ ...node.attrs, source }, null, node.marks)
              : node,
          ),
          slice.openStart,
          slice.openEnd,
        ),
      transformPasted: (slice) =>
        new Slice(
          mapLeaves(slice.content, (node) => {
            if (node.type.name === MENTION_NODE)
              return node.attrs.source === source
                ? node.type.create(
                    { ...node.attrs, source: null },
                    null,
                    node.marks,
                  )
                : node.type.schema.text(
                    `@${node.attrs.label as string}`,
                    node.marks,
                  );
            if (!node.isText) return node;
            return node.mark(
              node.marks.filter((mark) => {
                const href: unknown = mark.attrs.href;
                return !(
                  mark.type.name === "link" &&
                  typeof href === "string" &&
                  isMentionHref(href)
                );
              }),
            );
          }),
          slice.openStart,
          slice.openEnd,
        ),
    },
  });
});

/** 표를 행마다 한 줄, 칸 사이는 탭으로 바꾼다. 평문으로 붙인 표와 같은 모양이다. */
function flattenPastedTables(html: string): string {
  if (!/<table[\s>]/i.test(html)) return html;
  const doc = new DOMParser().parseFromString(html, "text/html");
  // 안쪽 표부터 푼다. 바깥 표를 먼저 풀면 안쪽 표가 문서에서 떨어져 나간다.
  for (const table of Array.from(doc.querySelectorAll("table")).reverse()) {
    const lines = doc.createDocumentFragment();
    for (const row of Array.from(table.rows)) {
      const line = doc.createElement("p");
      Array.from(row.cells).forEach((cell, index) => {
        if (index > 0) {
          // 붙여넣기 파서는 공백을 하나로 접는다. 탭이 남도록 접지 않는 자리에 싣는다.
          const tab = doc.createElement("span");
          tab.style.whiteSpace = "pre";
          tab.textContent = "\t";
          line.append(tab);
        }
        line.append(...Array.from(cell.childNodes));
      });
      lines.append(line);
    }
    table.replaceWith(lines);
  }
  return doc.body.innerHTML;
}

/** 편집기는 줄 하나를 문단 하나로 든다. 붙여 넣은 hard break(`<br>`)도 문단으로 가른다 — 남겨 두면 `\`+줄바꿈으로 저장되어 다시 열 때 역슬래시가 글자로 보인다. */
function splitAtHardBreaks(slice: Slice, schema: Schema): Slice {
  let found = false;
  slice.content.descendants((node) => {
    if (node.type.name === "hardbreak") found = true;
    return !found;
  });
  if (!found) return slice;

  const split = (
    content: Fragment,
    make: (content: Fragment) => ProseNode,
  ): ProseNode[] => {
    const lines: ProseNode[][] = [[]];
    content.forEach((child) => {
      if (child.type.name === "hardbreak") lines.push([]);
      else lines.at(-1)!.push(child);
    });
    // 줄 끝의 `<br>`은 새 줄이 아니라 그 줄의 끝이다.
    if (lines.length > 1 && lines.at(-1)!.length === 0) lines.pop();
    return lines.map((line) => make(Fragment.fromArray(line)));
  };

  const children: ProseNode[] = [];
  slice.content.forEach((node) => children.push(node));
  if (children.every((node) => node.isInline)) {
    const paragraph = schema.nodes.paragraph;
    return new Slice(
      Fragment.fromArray(
        split(slice.content, (content) => paragraph.create(null, content)),
      ),
      1,
      1,
    );
  }
  return new Slice(
    Fragment.fromArray(
      children.flatMap((node) =>
        node.isTextblock
          ? split(node.content, (content) => node.copy(content))
          : [node],
      ),
    ),
    slice.openStart,
    slice.openEnd,
  );
}

/** 붙여넣기에서 편집기가 못 담는 구조(표, 빈 줄, hard break)를 줄 단위로 남긴다. */
const pastedLines = $prose(
  () =>
    new Plugin({
      props: {
        transformPastedHTML: flattenPastedTables,
        transformPasted: (slice, view) =>
          splitAtHardBreaks(slice, view.state.schema),
        // 기본 처리는 연속한 줄바꿈을 하나로 봐 빈 줄을 버린다. 줄마다 문단을 만들어 빈 줄을 빈 문단으로 남긴다.
        clipboardTextParser(text, $context, _plain, view) {
          const { schema } = view.state;
          const marks = $context.marks();
          const lines = text
            .replace(/\r\n?/g, "\n")
            .replace(/^\n+|\n+$/g, "")
            .split("\n");
          return new Slice(
            Fragment.fromArray(
              lines.map((line) =>
                schema.nodes.paragraph.create(
                  null,
                  line ? schema.text(line, marks) : null,
                ),
              ),
            ),
            1,
            1,
          );
        },
      },
    }),
);

export default function DesktopMarkdownEditor({
  initialValue,
  onValueChange,
  handleRef,
  className,
}: {
  initialValue: string;
  onValueChange?: (value: string) => void;
  handleRef?: RefObject<PostBodyInputHandle | null>;
  className?: string;
}) {
  return (
    <MilkdownProvider>
      <EditorSurface
        initialValue={initialValue}
        onValueChange={onValueChange}
        handleRef={handleRef}
        className={className}
      />
    </MilkdownProvider>
  );
}

function EditorSurface({
  initialValue,
  onValueChange,
  handleRef,
  className,
}: {
  initialValue: string;
  onValueChange?: (value: string) => void;
  handleRef?: RefObject<PostBodyInputHandle | null>;
  className?: string;
}) {
  const input = useRef<HTMLInputElement>(null);
  // 편집기가 뜨기 전에 값을 물으면 돌려줄, 마지막으로 알린 본문.
  const notified = useRef<string | null>(null);
  const lastValue = useRef(
    toMilkdownMarkdown(sanitizePostMarkdown(initialValue)),
  );
  const onValueChangeRef = useRef(onValueChange);
  useEffect(() => {
    onValueChangeRef.current = onValueChange;
  }, [onValueChange]);
  const { get } = useEditor(
    (root) =>
      MilkdownEditor.make()
        .config((ctx) => {
          ctx.set(rootCtx, root);
          ctx.set(defaultValueCtx, lastValue.current);
          // Milkdown 기본 처리기는 `text`·`strong`·`emphasis`를 덮어써서 문단 머리 `- `를 escape하지
          // 않고(정화가 목록으로 읽어 `-`를 지운다) 강조 표식 경계도 맞추지 않는다. 덮어쓴 것을 걷어
          // 표준 처리기와 CJK 플러그인의 직렬화 규칙을 쓴다.
          ctx.update(remarkStringifyOptionsCtx, (options) => ({
            ...options,
            handlers: {},
          }));
          ctx.get(listenerCtx).markdownUpdated((_ctx, markdown) => {
            const safe = sanitizePostMarkdown(fromPostEditorMarkdown(markdown));
            notified.current = safe;
            if (input.current) input.current.value = safe;
            onValueChangeRef.current?.(safe);
          });
        })
        .use(markdownSchema)
        .use(history)
        .use(imeSafeShortcuts)
        .use(atomicMentions)
        .use(pastedMentions)
        .use(pastedLines)
        .use(listener),
    [],
  );

  const run = (
    command: Parameters<NonNullable<ReturnType<typeof get>>["action"]>[0],
  ) => {
    get()?.action(command);
  };

  useImperativeHandle(
    handleRef,
    () => ({
      getValue() {
        try {
          const markdown = get()?.action((ctx) =>
            ctx.get(serializerCtx)(ctx.get(editorViewCtx).state.doc),
          );
          if (markdown !== undefined)
            return sanitizePostMarkdown(fromPostEditorMarkdown(markdown));
        } catch {
          // 편집기가 아직 뜨지 않았다. 마지막으로 알린 값을 돌려준다.
        }
        return notified.current ?? sanitizePostMarkdown(initialValue);
      },
      insertMentions(mentions: { label: string; ordinal: number }[]) {
        if (mentions.length === 0) return;
        get()?.action((ctx) => {
          const view = ctx.get(editorViewCtx);
          const { state, dispatch } = view;
          // 편집할 수 없는 노드 바로 뒤는 캐럿이 잡히지 않는 브라우저가 있어 멘션마다 공백을 함께 넣는다.
          const nodes = mentions.flatMap(({ label, ordinal }) => [
            mentionSchema
              .type(ctx)
              .create({ ordinal, label: sanitizeMentionLabel(label) }),
            state.schema.text(" "),
          ]);
          const { from, to } = state.selection;
          dispatch(state.tr.replaceWith(from, to, nodes));
          view.focus();
        });
      },
    }),
    [get, initialValue],
  );
  // 창이 뜨면 편집기 포커스가 빠지므로 열 때의 선택 범위를 들고 있다가 그 자리에 넣는다.
  const [linkDraft, setLinkDraft] = useState<
    (LinkDraft & { from: number; to: number }) | null
  >(null);

  const openLink = () => {
    get()?.action((ctx) => {
      const { state } = ctx.get(editorViewCtx);
      const { from, to, $from } = state.selection;
      const current: unknown = postLinkSchema.type(ctx).isInSet($from.marks())
        ?.attrs.href;
      setLinkDraft({
        from,
        to,
        text: state.doc.textBetween(from, to, " "),
        href: typeof current === "string" ? current : "",
      });
    });
  };

  const insertLink = ({ text, href }: { text: string; href: string }) => {
    const draft = linkDraft;
    setLinkDraft(null);
    if (!draft) return;
    get()?.action((ctx) => {
      const view = ctx.get(editorViewCtx);
      const { state } = view;
      const linkType = postLinkSchema.type(ctx);
      const mark = linkType.create({ href });
      const max = state.doc.content.size;
      const from = Math.min(draft.from, max);
      const to = Math.min(draft.to, max);
      const tr = state.tr;
      let end: number;
      if (from < to && text === draft.text) {
        // 고른 글자에는 mark만 더해 굵게·기울임 같은 서식을 지킨다. 멘션 노드에는 걸지 않는다 —
        // 링크 안의 멘션은 저장 문법으로 쓸 수 없다.
        state.doc.nodesBetween(from, to, (node, pos) => {
          if (!node.isText) return;
          const start = Math.max(from, pos);
          const stop = Math.min(to, pos + node.nodeSize);
          tr.removeMark(start, stop, linkType).addMark(start, stop, mark);
        });
        end = to;
      } else {
        const marks = state.doc
          .resolve(from)
          .marks()
          .filter((existing) => existing.type !== linkType);
        tr.replaceWith(from, to, state.schema.text(text, [...marks, mark]));
        end = from + text.length;
      }
      // 이어 쓰는 글자가 링크에 빨려 들어가지 않게 한다.
      // 전체 선택이면 `end`가 블록 사이라 글자 자리로 당겨 놓는다.
      tr.setSelection(Selection.near(tr.doc.resolve(end), -1)).removeStoredMark(
        linkType,
      );
      view.dispatch(tr);
      view.focus();
    });
  };

  const tools: {
    label: string;
    keys?: string;
    icon: React.ReactNode;
    run: () => void;
  }[] = [
    {
      label: "굵게",
      keys: "Control+B Meta+B",
      icon: <BoldIcon />,
      run: () => run(callCommand(toggleStrongCommand.key)),
    },
    {
      label: "기울임",
      keys: "Control+I Meta+I",
      icon: <ItalicIcon />,
      run: () => run(callCommand(toggleEmphasisCommand.key)),
    },
    {
      label: "밑줄",
      keys: "Control+U Meta+U",
      icon: <UnderlineIcon />,
      run: () => run(callCommand(toggleUnderlineCommand.key)),
    },
    {
      label: "취소선",
      keys: "Control+Shift+X Meta+Shift+X",
      icon: <StrikethroughIcon />,
      run: () => run(callCommand(toggleStrikethroughCommand.key)),
    },
    {
      label: "큰 제목",
      icon: <Heading2Icon />,
      run: () => run(callCommand(wrapInHeadingCommand.key, 2)),
    },
    {
      label: "작은 제목",
      icon: <Heading3Icon />,
      run: () => run(callCommand(wrapInHeadingCommand.key, 3)),
    },
    { label: "링크", icon: <LinkIcon />, run: openLink },
    {
      label: "실행 취소",
      keys: "Control+Z Meta+Z",
      icon: <Undo2Icon />,
      run: () => run(callCommand(undoCommand.key)),
    },
    {
      label: "다시 실행",
      keys: "Control+Shift+Z Meta+Shift+Z",
      icon: <Redo2Icon />,
      run: () => run(callCommand(redoCommand.key)),
    },
  ];

  return (
    <div
      className={cn(
        "flex h-[clamp(18rem,50dvh,32rem)] flex-none flex-col overflow-hidden rounded-md border bg-background md:h-auto",
        className,
      )}
    >
      <input
        ref={input}
        type="hidden"
        name="body"
        defaultValue={sanitizePostMarkdown(initialValue)}
      />
      {/* 툴바는 Tab 순서에서 뺀다. 제목에서 Tab은 본문으로 바로 가야 하고, 서식은 포인터나 `aria-keyshortcuts` 단축키로 쓴다. */}
      <div
        className="flex shrink-0 flex-nowrap gap-1 overflow-x-auto border-b bg-muted/50 p-1"
        role="toolbar"
        aria-label="본문 서식"
      >
        {tools.map((tool) => (
          <Tool
            key={tool.label}
            label={tool.label}
            keys={tool.keys}
            onClick={tool.run}
          >
            {tool.icon}
          </Tool>
        ))}
      </div>
      {/* 높이는 편집기가 정한다. 모바일은 바깥 `clamp` 높이를 flex로 나누고, 데스크톱은 내용을 따라 자라다 상한에서 멈춘다(고정이면 중첩 스크롤, 상한이 없으면 첨부가 밀린다). */}
      <div
        className="post-typography flex min-h-0 flex-1 flex-col overflow-y-auto md:h-auto md:max-h-[min(60dvh,40rem)] md:min-h-72 md:flex-none"
        role="presentation"
        onClick={(event) => {
          if (!(event.ctrlKey || event.metaKey)) return;
          const anchor = (event.target as HTMLElement).closest("a");
          if (
            anchor instanceof HTMLAnchorElement &&
            isSafePostLink(anchor.href)
          ) {
            event.preventDefault();
            window.open(anchor.href, "_blank", "noopener,noreferrer");
          }
        }}
      >
        <Milkdown />
      </div>
      <LinkDialog
        draft={linkDraft}
        onOpenChange={(open) => {
          if (!open) setLinkDraft(null);
        }}
        onSubmit={insertLink}
      />
    </div>
  );
}

function Tool({
  label,
  keys,
  onClick,
  children,
}: {
  label: string;
  keys?: string;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <Button
      type="button"
      size="icon-sm"
      variant="ghost"
      aria-label={label}
      aria-keyshortcuts={keys}
      tabIndex={-1}
      onClick={onClick}
    >
      {children}
    </Button>
  );
}
