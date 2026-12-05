import { useEffect, useEffectEvent } from "react";

/**
 * 포커스가 `body`에 있을 때의 붙여넣기를 받는다. 첨부 목록이나 여백처럼 포커스를 받지 않는 곳을 누르면
 * 포커스가 `body`로 가서 붙여넣기가 입력칸에 닿지 않는다. 다른 입력칸(헤더 검색 등)의 붙여넣기는
 * 건드리지 않는다.
 */
export function useBodyPaste(onPaste: (event: ClipboardEvent) => void) {
  const onDocumentPaste = useEffectEvent((event: ClipboardEvent) => {
    if (event.target === document.body) onPaste(event);
  });
  useEffect(() => {
    document.addEventListener("paste", onDocumentPaste);
    return () => document.removeEventListener("paste", onDocumentPaste);
  }, []);
}
