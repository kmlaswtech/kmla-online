import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { describe, expect, it, vi } from "vitest";

import { CLIENT_COMPAT_VERSION } from "~/shared/lib/client-compat";

const mocks = vi.hoisted(() => ({ fetchMinClientVersion: vi.fn() }));

vi.mock("~/shared/supabase/client-compat", () => ({
  fetchMinClientVersion: mocks.fetchMinClientVersion,
}));

const { ErrorBoundary } = await import("~/root");

type ErrorBoundaryProps = Parameters<typeof ErrorBoundary>[0];

describe("root error screen", () => {
  // 서버가 바뀌어 옛 앱의 화면 로딩이 실패하면 오류 화면에 떨어진다. 다시 시도해도 같은 빌드라
  // 여기서도 필수 업데이트를 띄워야 빠져나갈 수 있다(기능 명세 §3.7).
  it("asks for the required update when a screen failed to load", async () => {
    mocks.fetchMinClientVersion.mockResolvedValue(CLIENT_COMPAT_VERSION + 1);

    render(
      <MemoryRouter>
        <ErrorBoundary
          {...({ error: new Error("PGRST202") } as ErrorBoundaryProps)}
        />
      </MemoryRouter>,
    );

    expect(
      await screen.findByRole("dialog", { name: "새 버전이 필요합니다" }),
    ).toBeVisible();
  });
});
