/**
 * 이 빌드의 호환 번호(기능 명세 §3.7). 이미 쓰이는 앱과 호환이 깨지는 서버 변경은 이 값과
 * `public.get_min_client_version()`(`supabase/schemas/01-foundation.sql`)을 같은 PR에서 함께 올린다.
 * 서버 값이 이보다 크면 이 빌드는 필수 업데이트 창을 띄운다.
 */
export const CLIENT_COMPAT_VERSION = 1;

export function needsClientUpdate(
  minVersion: number,
  clientVersion: number = CLIENT_COMPAT_VERSION,
): boolean {
  return minVersion > clientVersion;
}

/**
 * 서버가 이 빌드가 아는 함수·열을 더 이상 갖고 있지 않을 때의 오류. PostgREST가 스키마 캐시에서
 * 함수(`PGRST202`)나 열(`PGRST204`)을 찾지 못했거나, Postgres가 함수(`42883`)나 열(`42703`)이
 * 없다고 답한 경우다. 이런 실패가 나면 필수 업데이트가 필요한지 바로 확인한다.
 */
const INCOMPATIBILITY_CODES = new Set([
  "PGRST202",
  "PGRST204",
  "42883",
  "42703",
]);

export function isClientIncompatibilityError(error: unknown): boolean {
  if (!error || typeof error !== "object" || !("code" in error)) return false;
  return (
    typeof error.code === "string" && INCOMPATIBILITY_CODES.has(error.code)
  );
}

/**
 * 요청이 서버와 맞지 않아 실패했을 때 필수 업데이트 확인을 바로 다시 부른다. 조회 캐시(`query-client`)가
 * 보내고 루트의 `useRequiredUpdate`가 받는다. React 밖에서도 부르므로 훅과 분리해 둔다.
 */
const checkListeners = new Set<() => void>();

export function requestClientCompatCheck(): void {
  for (const listener of checkListeners) listener();
}

export function subscribeClientCompatCheck(listener: () => void): () => void {
  checkListeners.add(listener);
  return () => checkListeners.delete(listener);
}
