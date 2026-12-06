/**
 * 생성된 RPC 인자 타입은 SQL `null`을 표현하지 못한다(`supabase gen types`가 인자를 non-null로 적는다).
 * RPC가 `null`로 받아야 하는 인자에만 써서 그 사실을 호출부에 드러낸다.
 */
export function sqlNull<T>(value: T | null): T {
  return value as T;
}
