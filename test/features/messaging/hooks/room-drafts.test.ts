import { afterEach, describe, expect, it } from "vitest";

import {
  roomDraftKey,
  updateRoomDraft,
} from "~/features/messaging/hooks/room-drafts";
import {
  hasUnsavedWork,
  resetUnsavedWorkForTests,
} from "~/shared/lib/unsaved-work";

describe("room drafts", () => {
  afterEach(() => resetUnsavedWorkForTests());

  // 대화방 초안은 탭 메모리에만 있어 다시 불러오면 사라진다. 필수 업데이트 창(§3.7)이 알아야 한다.
  it("counts a typed message or staged file as unsaved work until cleared", () => {
    const key = roomDraftKey("viewer", "room-a");

    updateRoomDraft(key, { text: "보내지 않은 글" });
    expect(hasUnsavedWork()).toBe(true);

    updateRoomDraft(key, { text: "" });
    expect(hasUnsavedWork()).toBe(false);

    updateRoomDraft(key, { files: [new File(["x"], "a.txt")] });
    expect(hasUnsavedWork()).toBe(true);

    updateRoomDraft(key, { files: [] });
    expect(hasUnsavedWork()).toBe(false);
  });
});
