import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useEffect } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { toast } from "~/shared/lib/toast";
import { Toaster } from "~/shared/ui/toast";

function renderToaster() {
  return render(<Toaster />);
}

describe("toast", () => {
  afterEach(() => {
    act(() => toast.dismiss());
  });

  it("shows a message with a close button", async () => {
    renderToaster();

    act(() => {
      toast.success("저장했습니다.");
    });

    const region = screen.getByRole("region", { name: "알림" });
    expect(
      await within(region).findByText("저장했습니다."),
    ).toBeInTheDocument();
    // 묶음이 펼쳐지기 전(마우스·포커스 전)에는 Base UI가 닫기 버튼을 접근성 트리에서 숨긴다.
    expect(screen.getByLabelText("알림 닫기")).toBeInTheDocument();
  });

  // 루트의 다른 컴포넌트 effect가 `<Toaster />`의 구독보다 먼저 돈다(예: 오프라인으로 앱을 열 때).
  it("shows a toast requested before the toaster is ready", async () => {
    function EarlyNotice() {
      useEffect(() => {
        toast("인터넷에 연결되어 있지 않아요.");
      }, []);
      return null;
    }
    render(
      <>
        <EarlyNotice />
        <Toaster />
      </>,
    );

    expect(
      await screen.findByText("인터넷에 연결되어 있지 않아요."),
    ).toBeInTheDocument();
  });

  it("runs the action and closes", async () => {
    const onClick = vi.fn();
    renderToaster();

    act(() => {
      toast("게시물을 가렸습니다.", {
        action: { label: "실행 취소", onClick },
      });
    });
    await userEvent.click(
      await screen.findByRole("button", { name: "실행 취소" }),
    );

    expect(onClick).toHaveBeenCalledOnce();
    await vi.waitFor(() =>
      expect(
        screen.queryByText("게시물을 가렸습니다."),
      ).not.toBeInTheDocument(),
    );
  });

  it("fills an emphasized action and outlines the others", async () => {
    renderToaster();

    act(() => {
      toast("새 버전이 준비됐습니다.", {
        action: { label: "새로고침", onClick: vi.fn(), emphasized: true },
      });
      toast("게시물을 가렸습니다.", {
        action: { label: "실행 취소", onClick: vi.fn() },
      });
    });

    expect(await screen.findByRole("button", { name: "새로고침" })).toHaveClass(
      "bg-action",
    );
    expect(screen.getByRole("button", { name: "실행 취소" })).not.toHaveClass(
      "bg-action",
    );
  });

  // 연결 끊김처럼 상황이 끝날 때까지 떠 있어야 하는 안내(기능 명세 §3.7).
  it("keeps a persistent notice in one place until it is dismissed", async () => {
    renderToaster();

    act(() => {
      toast("인터넷에 연결되어 있지 않아요.", {
        id: "offline",
        persistent: true,
        dismissible: false,
      });
      toast("인터넷에 연결되어 있지 않아요.", {
        id: "offline",
        persistent: true,
        dismissible: false,
      });
    });

    expect(
      await screen.findAllByText("인터넷에 연결되어 있지 않아요."),
    ).toHaveLength(1);
    expect(screen.queryByLabelText("알림 닫기")).not.toBeInTheDocument();

    act(() => toast.dismiss("offline"));
    await vi.waitFor(() =>
      expect(
        screen.queryByText("인터넷에 연결되어 있지 않아요."),
      ).not.toBeInTheDocument(),
    );
  });
});
