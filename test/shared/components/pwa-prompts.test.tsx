import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { CLIENT_COMPAT_VERSION } from "~/shared/lib/client-compat";
import { toast } from "~/shared/lib/toast";
import { Toaster } from "~/shared/ui/toast";
import {
  resetUnsavedWorkForTests,
  setUnsavedWork,
} from "~/shared/lib/unsaved-work";

const mocks = vi.hoisted(() => ({
  fetchMinClientVersion: vi.fn(),
  serviceWorker: {
    updateReady: false,
    applyingUpdate: false,
    updateAppliedElsewhere: false,
    applyUpdate: vi.fn(),
  },
  appUpdate: {
    checkForUpdate: null as (() => Promise<string>) | null,
  },
  reload: vi.fn(),
  offline: false,
}));

vi.mock("~/shared/supabase/client-compat", () => ({
  fetchMinClientVersion: mocks.fetchMinClientVersion,
}));
vi.mock("~/shared/hooks/use-service-worker", () => ({
  useServiceWorker: () => mocks.serviceWorker,
  useAppUpdate: () => ({
    ...mocks.serviceWorker,
    checkForUpdate: mocks.appUpdate.checkForUpdate,
  }),
}));
vi.mock("~/shared/hooks/use-stale-chunk-recovery", () => ({
  useStaleChunkRecovery: () => undefined,
}));
vi.mock("~/shared/hooks/use-in-app-escape", () => ({
  useInAppEscape: () => undefined,
}));
vi.mock("~/shared/components/install-prompt", () => ({
  InstallPrompt: () => null,
}));
vi.mock("~/shared/lib/reload-page", () => ({ reloadPage: mocks.reload }));
vi.mock("~/shared/hooks/use-offline", () => ({
  useOffline: () => mocks.offline,
}));

const { PwaPrompts } = await import("~/shared/components/pwa-prompts");
const { requestClientCompatCheck, resetRequiredUpdateForTests } =
  await import("~/shared/hooks/use-required-update");

const REQUIRED = "새 버전이 필요합니다";

async function deferUpdate(user: Pick<typeof userEvent, "click">) {
  await screen.findByRole("dialog", { name: REQUIRED });
  await user.click(
    screen.getByRole("button", { name: "작성을 마치고 업데이트" }),
  );
  await waitFor(() =>
    expect(
      screen.queryByRole("dialog", { name: REQUIRED }),
    ).not.toBeInTheDocument(),
  );
}

describe("required update", () => {
  beforeEach(() => {
    mocks.fetchMinClientVersion.mockResolvedValue(CLIENT_COMPAT_VERSION + 1);
    mocks.serviceWorker.updateReady = false;
    mocks.appUpdate.checkForUpdate = vi.fn().mockResolvedValue("latest");
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.clearAllMocks();
    resetUnsavedWorkForTests();
    resetRequiredUpdateForTests();
  });

  it("blocks the app with an update dialog when the server needs a newer build", async () => {
    render(<PwaPrompts />);

    const dialog = await screen.findByRole("dialog", { name: REQUIRED });
    expect(dialog).toBeVisible();
    await userEvent.keyboard("{Escape}");
    expect(screen.getByRole("dialog", { name: REQUIRED })).toBeVisible();
  });

  it("stays quiet while this build is compatible", async () => {
    mocks.fetchMinClientVersion.mockResolvedValue(CLIENT_COMPAT_VERSION);
    render(<PwaPrompts />);

    await waitFor(() => expect(mocks.fetchMinClientVersion).toHaveBeenCalled());
    expect(
      screen.queryByRole("dialog", { name: REQUIRED }),
    ).not.toBeInTheDocument();
  });

  it("stays quiet when the check cannot reach the server", async () => {
    mocks.fetchMinClientVersion.mockRejectedValue(new Error("offline"));
    render(<PwaPrompts />);

    await waitFor(() => expect(mocks.fetchMinClientVersion).toHaveBeenCalled());
    expect(
      screen.queryByRole("dialog", { name: REQUIRED }),
    ).not.toBeInTheDocument();
  });

  it("applies a downloaded build and hides the optional update banner", async () => {
    mocks.serviceWorker.updateReady = true;
    render(<PwaPrompts />);

    await screen.findByRole("dialog", { name: REQUIRED });
    expect(
      screen.queryByText("새 버전이 준비됐습니다."),
    ).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "업데이트" }));

    expect(mocks.serviceWorker.applyUpdate).toHaveBeenCalled();
  });

  it("says the update is being prepared when no newer build is out yet", async () => {
    render(<PwaPrompts />);

    await screen.findByRole("dialog", { name: REQUIRED });
    await userEvent.click(screen.getByRole("button", { name: "업데이트" }));

    expect(mocks.appUpdate.checkForUpdate).toHaveBeenCalled();
    expect(
      await screen.findByText(/업데이트를 준비하고 있습니다/),
    ).toBeVisible();
  });

  it("reloads the page where there is no service worker", async () => {
    mocks.appUpdate.checkForUpdate = null;
    render(<PwaPrompts />);

    await screen.findByRole("dialog", { name: REQUIRED });
    await userEvent.click(screen.getByRole("button", { name: "업데이트" }));

    expect(mocks.reload).toHaveBeenCalled();
  });

  // 사진을 첨부하려고 카메라를 열었다 돌아오는 것도 화면 복귀다. 미루기를 끝내면 쓰던 글을 잃는다.
  it("lets unsaved writing finish even when the app is left and reopened", async () => {
    setUnsavedWork("post-editor", true);
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    render(<PwaPrompts />);
    await deferUpdate(userEvent);

    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
      window.dispatchEvent(new Event("online"));
      requestClientCompatCheck();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(
      screen.queryByRole("dialog", { name: REQUIRED }),
    ).not.toBeInTheDocument();
  });

  it("asks again, without deferring, once the writing is saved", async () => {
    setUnsavedWork("post-editor", true);
    render(<PwaPrompts />);
    await deferUpdate(userEvent);

    act(() => setUnsavedWork("post-editor", false));

    await screen.findByRole("dialog", { name: REQUIRED });
    expect(
      screen.queryByRole("button", { name: "작성을 마치고 업데이트" }),
    ).not.toBeInTheDocument();
  });

  it("asks again within an hour even while still writing", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    setUnsavedWork("post-editor", true);
    render(<PwaPrompts />);
    await deferUpdate(user);

    act(() => {
      vi.advanceTimersByTime(60 * 60 * 1000);
    });

    await screen.findByRole("dialog", { name: REQUIRED });
    expect(
      screen.queryByRole("button", { name: "작성을 마치고 업데이트" }),
    ).not.toBeInTheDocument();
  });

  it("does not apply an update started before deferring", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    mocks.appUpdate.checkForUpdate = vi.fn().mockResolvedValue("found");
    setUnsavedWork("post-editor", true);
    const { rerender } = render(<PwaPrompts />);

    await screen.findByRole("dialog", { name: REQUIRED });
    await user.click(screen.getByRole("button", { name: "업데이트" }));
    await waitFor(() =>
      expect(mocks.appUpdate.checkForUpdate).toHaveBeenCalledOnce(),
    );
    await deferUpdate(user);

    mocks.serviceWorker.updateReady = true;
    rerender(<PwaPrompts />);
    act(() => {
      vi.advanceTimersByTime(30 * 1000);
    });

    expect(mocks.serviceWorker.applyUpdate).not.toHaveBeenCalled();
    expect(mocks.appUpdate.checkForUpdate).toHaveBeenCalledOnce();
  });

  // 받기 시작한 빌드의 설치가 실패하면 대기 상태가 오지 않는다. 버튼이 멈춘 채로 두지 않는다.
  it("tries again when a found build never becomes ready", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    mocks.appUpdate.checkForUpdate = vi.fn().mockResolvedValue("found");
    render(<PwaPrompts />);

    await screen.findByRole("dialog", { name: REQUIRED });
    await user.click(screen.getByRole("button", { name: "업데이트" }));
    await waitFor(() =>
      expect(mocks.appUpdate.checkForUpdate).toHaveBeenCalledOnce(),
    );
    act(() => {
      vi.advanceTimersByTime(30 * 1000);
    });

    await waitFor(() =>
      expect(mocks.appUpdate.checkForUpdate).toHaveBeenCalledTimes(2),
    );
  });

  it("checks again when a request fails because the server changed", async () => {
    mocks.fetchMinClientVersion.mockResolvedValue(CLIENT_COMPAT_VERSION);
    render(<PwaPrompts />);
    await waitFor(() =>
      expect(mocks.fetchMinClientVersion).toHaveBeenCalledTimes(1),
    );

    mocks.fetchMinClientVersion.mockResolvedValue(CLIENT_COMPAT_VERSION + 1);
    act(() => requestClientCompatCheck());

    expect(await screen.findByRole("dialog", { name: REQUIRED })).toBeVisible();
  });
});

function toastRegion() {
  return within(screen.getByRole("region", { name: "알림" }));
}

function renderWithToaster() {
  return render(
    <>
      <PwaPrompts />
      <Toaster />
    </>,
  );
}

// 연결 끊김·새 버전 안내는 앱의 토스트와 같은 자리, 같은 모양으로 뜬다(기능 명세 §3.7).
describe("connection and update notices", () => {
  beforeEach(() => {
    mocks.fetchMinClientVersion.mockResolvedValue(CLIENT_COMPAT_VERSION);
    mocks.serviceWorker.updateReady = false;
    mocks.offline = false;
  });
  afterEach(() => {
    act(() => toast.dismiss());
    vi.clearAllMocks();
    resetRequiredUpdateForTests();
  });

  it("shows a notice that cannot be dismissed while offline", async () => {
    mocks.offline = true;
    renderWithToaster();

    expect(
      await toastRegion().findByText("인터넷에 연결되어 있지 않아요."),
    ).toBeInTheDocument();
    expect(screen.queryByLabelText("알림 닫기")).not.toBeInTheDocument();
  });

  it("offers a refresh while a new build waits", async () => {
    mocks.serviceWorker.updateReady = true;
    renderWithToaster();

    expect(
      await toastRegion().findByText("새 버전이 준비됐습니다."),
    ).toBeInTheDocument();
    await userEvent.click(
      toastRegion().getByRole("button", { name: "새로고침" }),
    );

    expect(mocks.serviceWorker.applyUpdate).toHaveBeenCalled();
  });

  it("keeps the update notice until the build is applied", async () => {
    mocks.serviceWorker.updateReady = true;
    renderWithToaster();

    await toastRegion().findByText("새 버전이 준비됐습니다.");
    expect(screen.queryByLabelText("알림 닫기")).not.toBeInTheDocument();
  });

  // Base UI는 포커스한 토스트를 Escape로 닫는다. 닫을 수 없는 안내는 바로 다시 띄운다.
  it("brings the offline notice back when it is closed with Escape", async () => {
    mocks.offline = true;
    renderWithToaster();

    const notice = await toastRegion().findByRole("dialog", {
      name: "인터넷에 연결되어 있지 않아요.",
    });
    act(() => notice.focus());
    await userEvent.keyboard("{Escape}");

    await waitFor(() =>
      expect(
        toastRegion().getByText("인터넷에 연결되어 있지 않아요."),
      ).toBeInTheDocument(),
    );
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(
      toastRegion().getByText("인터넷에 연결되어 있지 않아요."),
    ).toBeInTheDocument();
  });
});
