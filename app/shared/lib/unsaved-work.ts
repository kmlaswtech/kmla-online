import { useEffect, useSyncExternalStore } from "react";

/**
 * 저장하지 않은 작성 내용이 있는지 앱 전체에서 한 곳에 모은다. 필수 업데이트 창(기능 명세 §3.7)은
 * 다시 불러오면 사라질 내용이 있을 때 한 번 미룰 수 있게 한다. 편집기는 키별로 켜고 끈다.
 */
const sources = new Set<string>();
const listeners = new Set<() => void>();

export function setUnsavedWork(key: string, active: boolean): void {
  const before = sources.size > 0;
  if (active) sources.add(key);
  else sources.delete(key);
  if (before !== sources.size > 0) {
    for (const listener of listeners) listener();
  }
}

export function hasUnsavedWork(): boolean {
  return sources.size > 0;
}

export function subscribeUnsavedWork(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function resetUnsavedWorkForTests(): void {
  sources.clear();
  listeners.clear();
}

/** 컴포넌트가 작성 중인 동안 켜 두고, 내려가거나 저장하면 끈다. */
export function useUnsavedWork(key: string, active: boolean): void {
  useEffect(() => {
    setUnsavedWork(key, active);
    return () => setUnsavedWork(key, false);
  }, [key, active]);
}

export function useHasUnsavedWork(): boolean {
  return useSyncExternalStore(
    subscribeUnsavedWork,
    hasUnsavedWork,
    () => false,
  );
}
