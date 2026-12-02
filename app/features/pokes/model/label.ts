/** 찌르기 버튼 글자. 보내기 전에는 되돌릴 수 있고, 보낸 뒤에는 상대의 되찌르기를 기다린다. */
export function pokeButtonLabel({
  pending,
  waiting,
  strong,
}: {
  pending: boolean;
  waiting: boolean;
  strong: boolean;
}): string {
  if (pending) return "되돌리기";
  if (!waiting) return "콕 찌르기";
  return strong ? "푹 찔렀어요" : "콕 찔렀어요";
}
