import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getNotificationPreferences: vi.fn(),
  getPushSupport: vi.fn(),
  listMyGroupNotificationPreferences: vi.fn(),
  updateGroupNotificationLevel: vi.fn(),
  updateNotificationPreferences: vi.fn(),
}));

vi.mock("~/features/notifications", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  ...mocks,
}));

import { clientAction, clientLoader } from "~/routes/app/notification-settings";

const preferences = {
  account_push_enabled: true,
  content_push_enabled: true,
  group_push_enabled: false,
  school_push_enabled: true,
  timeline_push_enabled: false,
};

describe("notification settings route", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getNotificationPreferences.mockResolvedValue(preferences);
    mocks.getPushSupport.mockResolvedValue({ state: "unsupported" });
    mocks.listMyGroupNotificationPreferences.mockResolvedValue([]);
  });

  it("loads account preferences and device state in parallel", async () => {
    const loaded = await clientLoader();
    expect(loaded).toMatchObject({ preferences, groupPreferences: [] });
    await expect(loaded.pushSupport).resolves.toEqual({ state: "unsupported" });
    expect(mocks.getNotificationPreferences).toHaveBeenCalledOnce();
    expect(mocks.getPushSupport).toHaveBeenCalledOnce();
    expect(mocks.listMyGroupNotificationPreferences).toHaveBeenCalledOnce();
  });

  // 기기 상태 확인은 서버 RPC까지 거친다. 그동안 설정 목록 전체를 막지 않는다.
  it("does not wait for the device push state", async () => {
    mocks.getPushSupport.mockReturnValue(new Promise(() => undefined));

    await expect(clientLoader()).resolves.toMatchObject({ preferences });
  });

  it("shows a failed device check only in the push card", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    mocks.getPushSupport.mockRejectedValue(new Error("offline"));

    const loaded = await clientLoader();
    await expect(loaded.pushSupport).resolves.toBeNull();
  });

  it("writes a complete preference snapshot", async () => {
    await clientAction({
      request: new Request("https://example.com/settings/noti", {
        method: "POST",
        body: new URLSearchParams({
          intent: "preferences",
          account_push_enabled: "true",
          content_push_enabled: "false",
          group_push_enabled: "true",
          school_push_enabled: "false",
          timeline_push_enabled: "true",
          poke_push_enabled: "false",
        }),
      }),
    } as never);

    expect(mocks.updateNotificationPreferences).toHaveBeenCalledWith({
      account_push_enabled: true,
      content_push_enabled: false,
      group_push_enabled: true,
      school_push_enabled: false,
      timeline_push_enabled: true,
      poke_push_enabled: false,
    });
  });

  it("writes the group notification level", async () => {
    await clientAction({
      request: new Request("https://example.com/settings/noti", {
        method: "POST",
        body: new URLSearchParams({
          intent: "group-preferences",
          groupId: "11111111-1111-4111-8111-111111111111",
          level: "direct",
        }),
      }),
    } as never);

    expect(mocks.updateGroupNotificationLevel).toHaveBeenCalledWith(
      "11111111-1111-4111-8111-111111111111",
      "direct",
    );
  });

  it("clears the member level to follow the group default", async () => {
    await clientAction({
      request: new Request("https://example.com/settings/noti", {
        method: "POST",
        body: new URLSearchParams({
          intent: "group-preferences",
          groupId: "11111111-1111-4111-8111-111111111111",
          level: "default",
        }),
      }),
    } as never);

    expect(mocks.updateGroupNotificationLevel).toHaveBeenCalledWith(
      "11111111-1111-4111-8111-111111111111",
      null,
    );
  });

  it("rejects the retired none level", async () => {
    const result = await clientAction({
      request: new Request("https://example.com/settings/noti", {
        method: "POST",
        body: new URLSearchParams({
          intent: "group-preferences",
          groupId: "11111111-1111-4111-8111-111111111111",
          level: "none",
        }),
      }),
    } as never);

    expect(result).toMatchObject({ init: { status: 400 } });
    expect(mocks.updateGroupNotificationLevel).not.toHaveBeenCalled();
  });

  it("returns a recoverable error when a preference update fails", async () => {
    mocks.updateNotificationPreferences.mockRejectedValueOnce(
      new Error("network unavailable"),
    );

    // 던지면 화면이 에러 바운더리로 떨어진다. 저장 실패는 다시 눌러 볼 수 있어야 한다.
    await expect(
      clientAction({
        request: new Request("https://example.com/settings/noti", {
          method: "POST",
          body: new URLSearchParams({
            intent: "preferences",
            account_push_enabled: "true",
            content_push_enabled: "true",
            group_push_enabled: "true",
            school_push_enabled: "true",
            timeline_push_enabled: "true",
          }),
        }),
      } as never),
    ).resolves.toMatchObject({
      data: { error: "알림 설정을 저장하지 못했습니다." },
      init: { status: 503 },
    });
  });
});
