import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { CLIENT_COMPAT_VERSION } from "~/shared/lib/client-compat";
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

const { PwaPrompts } = await import("~/shared/components/pwa-prompts");
const { requestClientCompatCheck, resetRequiredUpdateForTests } =
  await import("~/shared/hooks/use-required-update");

const REQUIRED = "새 버전이 필요합니다";

describe("required update", () => {
  beforeEach(() => {
    mocks.fetchMinClientVersion.mockResolvedValue(CLIENT_COMPAT_VERSION + 1);
    mocks.serviceWorker.updateReady = false;
    mocks.appUpdate.checkForUpdate = vi.fn().mockResolvedValue("latest");
  });
  afterEach(() => {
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

  it("lets unsaved writing finish once, then asks again on the next check", async () => {
    setUnsavedWork("post-editor", true);
    render(<PwaPrompts />);

    await screen.findByRole("dialog", { name: REQUIRED });
    await userEvent.click(
      screen.getByRole("button", { name: "작성을 마치고 업데이트" }),
    );
    expect(
      screen.queryByRole("dialog", { name: REQUIRED }),
    ).not.toBeInTheDocument();

    act(() => requestClientCompatCheck());

    await screen.findByRole("dialog", { name: REQUIRED });
    expect(
      screen.queryByRole("button", { name: "작성을 마치고 업데이트" }),
    ).not.toBeInTheDocument();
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
