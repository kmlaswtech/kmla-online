import { describe, expect, it } from "vitest";

import {
  CLIENT_COMPAT_VERSION,
  isClientIncompatibilityError,
  needsClientUpdate,
} from "~/shared/lib/client-compat";

describe("required client update", () => {
  it("asks for an update only when the server needs a newer build", () => {
    expect(needsClientUpdate(CLIENT_COMPAT_VERSION + 1)).toBe(true);
    expect(needsClientUpdate(CLIENT_COMPAT_VERSION)).toBe(false);
    expect(needsClientUpdate(CLIENT_COMPAT_VERSION - 1)).toBe(false);
  });

  it("recognises errors from a server that no longer matches this build", () => {
    // PostgREST가 함수·열을 스키마 캐시에서 찾지 못하거나, Postgres가 함수·열이 없다고 답한 경우다.
    for (const code of ["PGRST202", "PGRST204", "42883", "42703"]) {
      expect(isClientIncompatibilityError({ code, message: "missing" })).toBe(
        true,
      );
    }
  });

  it("leaves ordinary failures alone", () => {
    for (const error of [
      { code: "42501", message: "permission denied" },
      { code: "PGRST116", message: "no rows" },
      new Error("network"),
      null,
      "42883",
    ]) {
      expect(isClientIncompatibilityError(error)).toBe(false);
    }
  });
});
