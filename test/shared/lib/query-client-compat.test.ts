import { afterEach, describe, expect, it, vi } from "vitest";

/** PostgREST 오류처럼 `code`를 가진 실패. */
function postgrestError(code: string) {
  return Object.assign(new Error("request failed"), { code });
}

import { subscribeClientCompatCheck } from "~/shared/lib/client-compat";
import {
  getQueryClient,
  resetQueryClientForTests,
} from "~/shared/lib/query-client";

describe("query failures and the required update", () => {
  afterEach(() => resetQueryClientForTests());

  // 서버가 바뀌어 이 빌드가 아는 함수·열이 사라지면 필수 업데이트 확인을 바로 다시 한다(§3.7).
  it("asks for a compatibility check when a query or mutation hits a missing function", async () => {
    const listener = vi.fn();
    const unsubscribe = subscribeClientCompatCheck(listener);
    const client = getQueryClient();

    await client
      .fetchQuery({
        queryKey: ["missing-function"],
        queryFn: () => Promise.reject(postgrestError("PGRST202")),
        retry: false,
      })
      .catch(() => undefined);
    await client
      .getMutationCache()
      .build(client, {
        mutationFn: () => Promise.reject(postgrestError("42703")),
      })
      .execute(undefined)
      .catch(() => undefined);
    unsubscribe();

    expect(listener).toHaveBeenCalledTimes(2);
  });

  it("leaves other failures alone", async () => {
    const listener = vi.fn();
    const unsubscribe = subscribeClientCompatCheck(listener);

    await getQueryClient()
      .fetchQuery({
        queryKey: ["denied"],
        queryFn: () => Promise.reject(postgrestError("42501")),
        retry: false,
      })
      .catch(() => undefined);
    unsubscribe();

    expect(listener).not.toHaveBeenCalled();
  });
});
