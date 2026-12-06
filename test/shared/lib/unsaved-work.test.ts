import { afterEach, describe, expect, it, vi } from "vitest";

import {
  hasUnsavedWork,
  resetUnsavedWorkForTests,
  setUnsavedWork,
  subscribeUnsavedWork,
} from "~/shared/lib/unsaved-work";

describe("unsaved work registry", () => {
  afterEach(() => resetUnsavedWorkForTests());

  it("reports unsaved work while any source holds some", () => {
    expect(hasUnsavedWork()).toBe(false);
    setUnsavedWork("post-editor", true);
    setUnsavedWork("room:1", true);
    setUnsavedWork("post-editor", false);
    expect(hasUnsavedWork()).toBe(true);
    setUnsavedWork("room:1", false);
    expect(hasUnsavedWork()).toBe(false);
  });

  it("notifies subscribers only when the answer changes", () => {
    const listener = vi.fn();
    const unsubscribe = subscribeUnsavedWork(listener);

    setUnsavedWork("a", true);
    setUnsavedWork("b", true);
    setUnsavedWork("a", false);
    setUnsavedWork("b", false);
    unsubscribe();
    setUnsavedWork("a", true);

    expect(listener).toHaveBeenCalledTimes(2);
  });
});
