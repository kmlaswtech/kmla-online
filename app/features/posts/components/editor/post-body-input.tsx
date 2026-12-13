import { lazy, Suspense, type RefObject } from "react";

const DesktopMarkdownEditor = lazy(
  () => import("~/features/posts/components/editor/desktop-markdown-editor"),
);

/** 바깥에서 편집기의 지금 본문을 읽고(제출) 커서 자리에 멘션을 넣기 위한 손잡이. */
export interface PostBodyInputHandle {
  /**
   * 편집기 문서를 지금 직렬화한 저장용 본문. `onValueChange`는 입력 뒤 200ms 늦게 오므로
   * 제출처럼 마지막 입력까지 필요한 곳은 이것을 읽는다.
   */
  getValue(): string;
  /** 여러 멘션을 공백으로 이어 한 번에 넣는다. 실행 취소 한 번에 함께 사라진다. */
  insertMentions(mentions: { label: string; ordinal: number }[]): void;
}

export function PostBodyInput({
  value,
  onValueChange,
  className,
  handleRef,
}: {
  value: string;
  onValueChange?: (value: string) => void;
  className?: string;
  handleRef?: RefObject<PostBodyInputHandle | null>;
}) {
  return (
    <Suspense
      fallback={
        <div
          className="h-[clamp(18rem,50dvh,32rem)] rounded-md border md:h-80"
          aria-busy="true"
        />
      }
    >
      <DesktopMarkdownEditor
        initialValue={value}
        onValueChange={onValueChange}
        handleRef={handleRef}
        className={className}
      />
    </Suspense>
  );
}
