import { startTransition, useEffect, useState } from "react";

/** 앱을 켠 뒤 한 번이라도 다 그린 목록. */
const paintedLists = new Set<string>();

/**
 * 긴 카드 목록을 전부 그려도 되는가. 한 페이지를 한꺼번에 그리면 느린 기기에서 첫 화면이 1초 넘게 막힌다.
 * 처음에는 `false`를 돌려줘 화면을 채울 만큼만 그리게 하고, 나머지는 바로 이어 그리게 한다.
 *
 * 돌아온 화면은 스크롤 위치를 복원해야 하므로 처음부터 `true`다. `false`인 동안에는 목록 끝이 화면에
 * 들어와 있으므로 무한 스크롤도 꺼 둔다.
 *
 * @param listKey 목록마다 다른 이름.
 * @param partial `false`면 나눠 그리지 않는다. 행이 낮아 몇 개로는 화면이 차지 않는 목록 보기에 쓴다.
 */
export function useFirstPaint(listKey: string, partial: boolean): boolean {
  const [showAll, setShowAll] = useState(
    () => !partial || paintedLists.has(listKey),
  );
  useEffect(() => {
    paintedLists.add(listKey);
    startTransition(() => setShowAll(true));
  }, [listKey]);
  return showAll;
}
