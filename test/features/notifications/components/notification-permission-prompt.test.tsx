import { act, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { NotificationPermissionPrompt } from "~/features/notifications/components/notification-permission-prompt";
import { setPromptActive } from "~/shared/lib/prompt-coordinator";
import { renderRoute } from "../../../router";

const mocks = vi.hoisted(() => ({
  enableWebPush: vi.fn(),
  getPushSupport: vi.fn(),
}));
const toast = vi.hoisted(() => Object.assign(vi.fn(), { error: vi.fn() }));

vi.mock("~/features/notifications/data/push", () => mocks);
vi.mock("~/shared/lib/toast", () => ({ toast }));

describe("NotificationPermissionPrompt", () => {
  beforeEach(() => {
    window.localStorage.clear();
    mocks.getPushSupport.mockResolvedValue({
      state: "available",
      permission: "default",
      subscribed: false,
    });
    mocks.enableWebPush.mockResolvedValue({
      state: "available",
      permission: "granted",
      subscribed: true,
    });
  });

  afterEach(() => {
    setPromptActive("service-worker", false);
    setPromptActive("required-update", false);
    vi.clearAllMocks();
  });

  it("브라우저 권한을 요청하기 전에 자체 안내 창을 띄운다", async () => {
    renderRoute(() => <NotificationPermissionPrompt profileId={42} />);

    expect(await screen.findByText("알림을 켜시겠어요?")).toBeInTheDocument();
    expect(mocks.enableWebPush).not.toHaveBeenCalled();
  });

  it("알림 받기를 선택한 뒤에만 Web Push를 켠다", async () => {
    const { user } = renderRoute(() => (
      <NotificationPermissionPrompt profileId={42} />
    ));

    await user.click(await screen.findByRole("button", { name: "알림 받기" }));

    expect(mocks.enableWebPush).toHaveBeenCalledOnce();
    await waitFor(() =>
      expect(screen.queryByText("알림을 켜시겠어요?")).not.toBeInTheDocument(),
    );
  });

  // 첫 방문에는 워커가 활성화될 때까지 구독이 수십 초 기다린다. 그동안 모달이 화면을 막으면 안 된다.
  it("알림 받기를 누르면 구독이 끝나기를 기다리지 않고 창을 닫는다", async () => {
    mocks.enableWebPush.mockReturnValue(new Promise(() => undefined));
    const { user } = renderRoute(() => (
      <NotificationPermissionPrompt profileId={42} />
    ));

    await user.click(await screen.findByRole("button", { name: "알림 받기" }));

    await waitFor(() =>
      expect(screen.queryByText("알림을 켜시겠어요?")).not.toBeInTheDocument(),
    );
  });

  // 권한을 허용한 뒤의 실패는 다음 실행이 이어서 켠다. 창이 닫힌 지 한참 뒤 "다시 시도하라"고 하면 틀린 안내다.
  it("켜기에 실패해도 창을 닫은 뒤에는 알리지 않는다", async () => {
    mocks.enableWebPush.mockRejectedValue(
      new Error("Service worker is not ready"),
    );
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { user } = renderRoute(() => (
      <NotificationPermissionPrompt profileId={42} />
    ));

    await user.click(await screen.findByRole("button", { name: "알림 받기" }));

    await waitFor(() =>
      expect(screen.queryByText("알림을 켜시겠어요?")).not.toBeInTheDocument(),
    );
    expect(toast.error).not.toHaveBeenCalled();
  });

  /**
   * 회귀: 권한을 허용한 기기인데도 서버 구독 확인이 "아니오"로 오면 안내가 떴다. 앱을 열 때 빠진
   * 서버 기록을 다시 등록하는 동안이나 확인 요청이 실패한 경우다. 설정의 스위치는 켜져 있는데 안내가 떴다.
   */
  it("권한을 이미 허용한 기기에는 서버 구독 확인과 관계없이 띄우지 않는다", async () => {
    mocks.getPushSupport.mockResolvedValue({
      state: "available",
      permission: "granted",
      subscribed: false,
    });

    renderRoute(() => <NotificationPermissionPrompt profileId={42} />);

    await waitFor(() => expect(mocks.getPushSupport).toHaveBeenCalledOnce());
    expect(screen.queryByText("알림을 켜시겠어요?")).not.toBeInTheDocument();
  });

  it("다른 안내가 떠 있는 동안 미뤘다가 사라지면 띄운다", async () => {
    setPromptActive("service-worker", true);
    renderRoute(() => <NotificationPermissionPrompt profileId={42} />);

    await waitFor(() => expect(mocks.getPushSupport).toHaveBeenCalledOnce());
    expect(screen.queryByText("알림을 켜시겠어요?")).not.toBeInTheDocument();

    act(() => setPromptActive("service-worker", false));
    expect(await screen.findByText("알림을 켜시겠어요?")).toBeInTheDocument();
  });

  it("필수 업데이트 창이 떠 있는 동안 미룬다", async () => {
    setPromptActive("required-update", true);
    renderRoute(() => <NotificationPermissionPrompt profileId={42} />);

    await waitFor(() => expect(mocks.getPushSupport).toHaveBeenCalledOnce());
    expect(screen.queryByText("알림을 켜시겠어요?")).not.toBeInTheDocument();

    act(() => setPromptActive("required-update", false));
    expect(await screen.findByText("알림을 켜시겠어요?")).toBeInTheDocument();
  });

  it("닫은 계정에는 다시 표시하지 않는다", async () => {
    const view = renderRoute(() => (
      <NotificationPermissionPrompt profileId={42} />
    ));

    await view.user.click(
      await screen.findByRole("button", { name: "나중에" }),
    );
    view.unmount();

    renderRoute(() => <NotificationPermissionPrompt profileId={42} />);

    await waitFor(() => expect(mocks.getPushSupport).toHaveBeenCalledOnce());
    expect(screen.queryByText("알림을 켜시겠어요?")).not.toBeInTheDocument();
  });
});
