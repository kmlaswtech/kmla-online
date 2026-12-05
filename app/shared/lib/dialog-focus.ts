/**
 * Dialog `finalFocus`: 키보드로 닫았을 때만 연 버튼으로 포커스를 돌려준다. 터치·마우스로 닫은 뒤 돌려주면
 * 브라우저가 그 버튼에 누른 적 없는 포커스 링을 그린다.
 *
 * 창 안의 닫기·보내기 버튼이나 끌어 닫기처럼 Base UI를 거치지 않고 닫으면 `closeType`이 빈 문자열이다.
 * 그때는 창 안의 포커스가 키보드 포커스(`:focus-visible`)인지로 가른다.
 *
 * 게시물 하단 버튼이 여는 창에만 건다. 다른 창에도 같은 링이 보이면 `DialogContent`의 기본값으로 올린다.
 */
export function returnFocusOnKeyboardClose(closeType: string): boolean {
  if (closeType === "keyboard") return true;
  if (closeType !== "") return false;
  return document.activeElement?.matches(":focus-visible") ?? false;
}
