import { Toast } from "@base-ui/react/toast";
import type { ReactNode } from "react";

/** 토스트마다 화면 컴포넌트(`~/shared/ui/toast`)에 넘기는 값. */
export interface ToastData {
  /** 사용자가 닫을 수 있는가. 상황이 끝나야 사라지는 안내(연결 끊김)는 닫을 수 없다. */
  dismissible: boolean;
}

export interface ToastOptions {
  /** 같은 id로 다시 띄우면 새로 쌓지 않고 그 자리의 내용을 바꾼다. */
  id?: string;
  description?: ReactNode;
  action?: {
    label: string;
    onClick: () => void;
    disabled?: boolean;
    /** 누른 뒤에도 토스트를 남긴다. 진행 상태를 같은 자리에 이어서 보여 줄 때 쓴다. */
    keepOpen?: boolean;
  };
  /** 시간이 지나도 사라지지 않는다. `toast.dismiss(id)`로 닫는다. */
  persistent?: boolean;
  dismissible?: boolean;
  /** 사용자가 직접 닫았을 때만 부른다. 앱이 `toast.dismiss`로 닫을 때는 부르지 않는다. */
  onDismiss?: () => void;
}

type ToastType = "success" | "error" | "info";

/**
 * 앱의 모든 토스트가 지나는 한 곳. 호출하는 쪽은 Base UI Toast를 직접 알지 않으므로, 구현을
 * 바꿔도 이 파일과 `~/shared/ui/toast`만 고치면 된다. 화면은 루트의 `<Toaster />`가 그린다.
 */
export const toastManager = Toast.createToastManager<ToastData>();

let sequence = 0;
const closingByApp = new Set<string>();

/*
 * Base UI Provider는 effect에서 구독을 시작하고, 구독자가 없을 때 온 요청은 버린다. 루트의 다른
 * 컴포넌트(`PwaPrompts` 등)의 effect가 `<Toaster />`보다 먼저 돌므로, 연결되기 전 요청은 모아 두었다가
 * 연결될 때 순서대로 보낸다.
 */
let connected = false;
const pending: (() => void)[] = [];

function run(request: () => void) {
  if (connected) request();
  else pending.push(request);
}

/** `<Toaster />`가 구독을 마친 뒤 부른다. 돌려준 함수는 내려갈 때 부른다. */
export function connectToaster(): () => void {
  connected = true;
  for (const request of pending.splice(0)) request();
  return () => {
    connected = false;
  };
}

function show(
  type: ToastType | undefined,
  title: ReactNode,
  options: ToastOptions = {},
): string {
  const id = options.id ?? `toast-${++sequence}`;
  const { action, onDismiss } = options;
  // 이미 사라진 토스트를 앱이 닫았던 표시가 남아 있으면, 사용자가 닫은 것을 앱이 닫은 것으로 오인한다.
  closingByApp.delete(id);
  run(() => {
    toastManager.add({
      id,
      type,
      title,
      description: options.description,
      // 0이면 저절로 사라지지 않는다. 지정하지 않으면 `<Toaster />`의 기본 시간을 따른다.
      timeout: options.persistent ? 0 : undefined,
      priority: type === "error" ? "high" : "low",
      actionProps: action
        ? {
            children: action.label,
            disabled: action.disabled,
            onClick: () => {
              action.onClick();
              if (action.keepOpen) return;
              closingByApp.add(id);
              toastManager.close(id);
            },
          }
        : undefined,
      onClose: () => {
        if (closingByApp.delete(id)) return;
        onDismiss?.();
      },
      data: { dismissible: options.dismissible ?? true },
    });
  });
  return id;
}

export const toast = Object.assign(
  (title: ReactNode, options?: ToastOptions) => show(undefined, title, options),
  {
    success: (title: ReactNode, options?: ToastOptions) =>
      show("success", title, options),
    error: (title: ReactNode, options?: ToastOptions) =>
      show("error", title, options),
    info: (title: ReactNode, options?: ToastOptions) =>
      show("info", title, options),
    /** id를 주면 그 토스트만, 없으면 모두 닫는다. */
    dismiss: (id?: string) => {
      if (id !== undefined) closingByApp.add(id);
      run(() => toastManager.close(id));
    },
  },
);
