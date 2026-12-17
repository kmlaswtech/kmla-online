import { Toast } from "@base-ui/react/toast";
import type { ReactNode } from "react";

/** 토스트마다 화면 컴포넌트(`~/shared/ui/toast`)에 넘기는 값. */
export interface ToastData {
  /** 닫기 버튼과 밀어서 닫기를 둘지. */
  dismissible: boolean;
  /** 액션 버튼을 채워 보여 줄지. */
  emphasizedAction: boolean;
}

export interface ToastOptions {
  /** 같은 id로 다시 띄우면 새로 쌓지 않고 그 자리의 내용을 바꾼다. */
  id?: string;
  /** 제목 아래 한두 문장. 이유나 다음에 할 일을 적는다. 읽을 시간이 더 필요해 조금 더 오래 띄운다. */
  description?: ReactNode;
  action?: {
    label: string;
    onClick: () => void;
    disabled?: boolean;
    /** 누른 뒤에도 토스트를 남긴다. 진행 상태를 같은 자리에 이어서 보여 줄 때 쓴다. */
    keepOpen?: boolean;
    /** 채운 버튼으로 보여 준다. 기본은 테두리 버튼이다. 안내의 목적이 그 버튼을 누르게 하는 것일 때 쓴다. */
    emphasized?: boolean;
  };
  /** 시간이 지나도 사라지지 않는다. `toast.dismiss(id)`로 닫는다. */
  persistent?: boolean;
  /**
   * `false`면 닫기 버튼과 밀어서 닫기를 두지 않는다. Base UI는 포커스한 토스트를 Escape로 닫으므로,
   * 반드시 남아야 하는 안내는 `onClose`에서 다시 띄운다.
   */
  dismissible?: boolean;
  /** 어떤 이유로든 닫힐 때 부른다. */
  onClose?: () => void;
}

/** 설명이 있는 토스트가 떠 있는 시간. 한 줄짜리는 `<Toaster />`의 기본 시간을 따른다. */
const DESCRIBED_TOAST_MS = 5000;

type ToastType = "success" | "error" | "info";

/**
 * 앱의 모든 토스트가 지나는 한 곳. 호출하는 쪽은 Base UI Toast를 직접 알지 않으므로, 구현을
 * 바꿔도 이 파일과 `~/shared/ui/toast`만 고치면 된다. 화면은 루트의 `<Toaster />`가 그린다.
 */
export const toastManager = Toast.createToastManager<ToastData>();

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

let sequence = 0;

function show(
  type: ToastType | undefined,
  title: ReactNode,
  options: ToastOptions = {},
): string {
  const id = options.id ?? `toast-${++sequence}`;
  const { action } = options;
  run(() => {
    toastManager.add({
      id,
      type,
      title,
      description: options.description,
      // 0이면 저절로 사라지지 않는다. 지정하지 않으면 `<Toaster />`의 기본 시간을 따른다.
      timeout: options.persistent
        ? 0
        : options.description
          ? DESCRIBED_TOAST_MS
          : undefined,
      priority: type === "error" ? "high" : "low",
      actionProps: action
        ? {
            children: action.label,
            disabled: action.disabled,
            onClick: () => {
              action.onClick();
              if (!action.keepOpen) toastManager.close(id);
            },
          }
        : undefined,
      onClose: options.onClose,
      data: {
        dismissible: options.dismissible ?? true,
        emphasizedAction: action?.emphasized ?? false,
      },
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
    dismiss: (id?: string) => run(() => toastManager.close(id)),
  },
);
