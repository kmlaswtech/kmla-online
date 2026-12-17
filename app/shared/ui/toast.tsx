import * as React from "react";
import { Toast as ToastPrimitive } from "@base-ui/react/toast";
import { CircleCheckIcon, InfoIcon, OctagonXIcon, XIcon } from "lucide-react";

import {
  connectToaster,
  type ToastData,
  toastManager,
} from "~/shared/lib/toast";
import { cn } from "~/shared/lib/utils";
import { Button } from "~/shared/ui/button";

/*
 * shadcn 레지스트리 base-vega `toast`에서 가져와 이 앱의 자리와 닫기 규칙(기능 명세 §3.7)에 맞게
 * 고쳤다. 원본은 오른쪽 아래에 쌓는다.
 *  - 하단 탭바가 있는 좁은 화면(`md` 미만, 탭바와 같은 기준)은 화면 위(안전 영역 아래), 그 밖에는 아래
 *    가운데에 띄운다. 탭바가 아래를 차지하는 화면에서만 위로 피한다. `--toast-dir`이 쌓이는 방향
 *    (1: 아래로, -1: 위로)이고, 밀어서 닫는 방향도 이 자리를 따른다.
 *  - 닫기 버튼은 마우스가 주 입력인 기기(`desktop-pointer`)에서만 보인다. 화면 폭과 관계없이 터치 기기는
 *    밀어서 닫고, 손가락이 X를 잘못 누르지 않게 한다.
 *  - 대화상자(z-50)와 이미지 뷰어·그 메뉴(z-60, z-70) 안에서 뜬 토스트도 보이도록 그 위(z-80)에 둔다.
 *  - 레지스트리 dependency인 `button`은 다시 받지 않았다. 앱의 `Button`을 그대로 쓴다.
 */

const WIDE_QUERY = "(min-width: 48rem)";

function subscribeWide(listener: () => void) {
  const query = window.matchMedia(WIDE_QUERY);
  query.addEventListener("change", listener);
  return () => query.removeEventListener("change", listener);
}

function ToastProvider({ ...props }: ToastPrimitive.Provider.Props) {
  return <ToastPrimitive.Provider {...props} />;
}

function ToastPortal({ ...props }: ToastPrimitive.Portal.Props) {
  return <ToastPrimitive.Portal data-slot="toast-portal" {...props} />;
}

function ToastViewport({ className, ...props }: ToastPrimitive.Viewport.Props) {
  return (
    <ToastPrimitive.Viewport
      data-slot="toast-viewport"
      aria-label="알림"
      className={cn(
        "pointer-events-none fixed inset-x-0 top-[calc(var(--app-safe-t)+1rem)] z-80 mx-auto w-[min(28rem,calc(100%-2rem))] outline-none [--toast-dir:1] md:top-auto md:bottom-4 md:[--toast-dir:-1]",
        className,
      )}
      {...props}
    />
  );
}

function Toast({ className, ...props }: ToastPrimitive.Root.Props) {
  return (
    <ToastPrimitive.Root
      data-slot="toast"
      className={cn(
        "group/toast pointer-events-auto absolute inset-x-0 top-0 z-[calc(1000-var(--toast-index))] origin-top rounded-2xl border bg-popover text-popover-foreground shadow-lg will-change-transform outline-none select-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 md:top-auto md:bottom-0 md:origin-bottom",
        "[--gap:0.75rem] [--height:var(--toast-frontmost-height,var(--toast-height))] [--offset-y:calc(var(--toast-dir)*(var(--toast-offset-y)+var(--toast-index)*var(--gap))+var(--toast-swipe-movement-y))] [--peek:0.75rem] [--scale:calc(max(0,1-(var(--toast-index)*0.1)))] [--shrink:calc(1-var(--scale))]",
        "h-(--height) [transform:translateX(var(--toast-swipe-movement-x))_translateY(calc(var(--toast-swipe-movement-y)+var(--toast-dir)*(var(--toast-index)*var(--peek)+var(--shrink)*var(--height))))_scale(var(--scale))] [transition:transform_500ms_cubic-bezier(0.22,1,0.36,1),opacity_500ms,height_150ms]",
        "after:absolute after:bottom-full after:left-0 after:h-[calc(var(--gap)+1px)] after:w-full after:content-[''] md:after:top-full md:after:bottom-auto",
        "data-expanded:h-(--toast-height) data-expanded:[transform:translateX(var(--toast-swipe-movement-x))_translateY(var(--offset-y))]",
        "data-limited:opacity-0 data-starting-style:[transform:translateY(calc(var(--toast-dir)*-150%))]",
        "[&[data-ending-style]:not([data-limited]):not([data-swipe-direction])]:[transform:translateY(calc(var(--toast-dir)*-150%))]",
        "data-ending-style:data-[swipe-direction=down]:[transform:translateY(calc(var(--toast-swipe-movement-y)+150%))]",
        "data-ending-style:data-[swipe-direction=left]:[transform:translateX(calc(var(--toast-swipe-movement-x)-150%))_translateY(var(--offset-y))]",
        "data-ending-style:data-[swipe-direction=right]:[transform:translateX(calc(var(--toast-swipe-movement-x)+150%))_translateY(var(--offset-y))]",
        "data-ending-style:data-[swipe-direction=up]:[transform:translateY(calc(var(--toast-swipe-movement-y)-150%))]",
        "data-expanded:data-ending-style:data-[swipe-direction=down]:[transform:translateY(calc(var(--toast-swipe-movement-y)+150%))]",
        "data-expanded:data-ending-style:data-[swipe-direction=left]:[transform:translateX(calc(var(--toast-swipe-movement-x)-150%))_translateY(var(--offset-y))]",
        "data-expanded:data-ending-style:data-[swipe-direction=right]:[transform:translateX(calc(var(--toast-swipe-movement-x)+150%))_translateY(var(--offset-y))]",
        "data-expanded:data-ending-style:data-[swipe-direction=up]:[transform:translateY(calc(var(--toast-swipe-movement-y)-150%))]",
        className,
      )}
      {...props}
    />
  );
}

function ToastContent({ className, ...props }: ToastPrimitive.Content.Props) {
  return (
    <ToastPrimitive.Content
      data-slot="toast-content"
      className={cn(
        "flex h-full items-center gap-3 overflow-hidden p-4 transition-opacity duration-250 ease-[cubic-bezier(0.22,1,0.36,1)] data-behind:opacity-0 data-expanded:opacity-100",
        className,
      )}
      {...props}
    />
  );
}

function ToastTitle({ className, ...props }: ToastPrimitive.Title.Props) {
  return (
    <ToastPrimitive.Title
      data-slot="toast-title"
      className={cn("text-sm font-medium", className)}
      {...props}
    />
  );
}

function ToastDescription({
  className,
  ...props
}: ToastPrimitive.Description.Props) {
  return (
    <ToastPrimitive.Description
      data-slot="toast-description"
      className={cn(
        "text-sm text-balance break-keep text-muted-foreground",
        className,
      )}
      {...props}
    />
  );
}

function ToastAction({
  className,
  render = <Button variant="outline" size="sm" />,
  ...props
}: ToastPrimitive.Action.Props) {
  return (
    <ToastPrimitive.Action
      data-slot="toast-action"
      render={render}
      className={cn("shrink-0", className)}
      {...props}
    />
  );
}

function ToastClose({
  className,
  children,
  render = <Button variant="ghost" size="icon-sm" />,
  ...props
}: ToastPrimitive.Close.Props) {
  return (
    <ToastPrimitive.Close
      data-slot="toast-close"
      aria-label="알림 닫기"
      render={render}
      className={cn(
        "relative hidden shrink-0 text-muted-foreground after:absolute after:-inset-2 after:content-[''] hover:text-foreground desktop-pointer:inline-flex",
        className,
      )}
      {...props}
    >
      {children ?? <XIcon aria-hidden="true" />}
    </ToastPrimitive.Close>
  );
}

const TOAST_ICONS: Record<string, React.ReactNode> = {
  success: <CircleCheckIcon aria-hidden="true" />,
  info: <InfoIcon aria-hidden="true" />,
  error: <OctagonXIcon className="text-destructive" aria-hidden="true" />,
};

function ToastIcon({
  type,
  className,
}: {
  type: string | undefined;
  className?: string;
}) {
  const icon = type ? TOAST_ICONS[type] : undefined;
  if (!icon) return null;
  return (
    <span
      data-slot="toast-icon"
      className={cn(
        "shrink-0 [&_svg]:pointer-events-none [&_svg:not([class*='size-'])]:size-4",
        className,
      )}
    >
      {icon}
    </span>
  );
}

function ToastList() {
  const { toasts } = ToastPrimitive.useToastManager<ToastData>();
  const wide = React.useSyncExternalStore(
    subscribeWide,
    () => window.matchMedia(WIDE_QUERY).matches,
    () => false,
  );
  // 좁은 화면은 위에 뜨므로 위로 밀어 닫는다.
  const swipeDirection: ToastPrimitive.Root.Props["swipeDirection"] = wide
    ? ["down", "right"]
    : ["up", "left", "right"];

  return toasts.map((toastItem) => {
    const dismissible = toastItem.data?.dismissible !== false;
    // 설명이 있으면 아이콘과 닫기 버튼을 줄 사이가 아니라 제목 줄에 맞춘다.
    const described = Boolean(toastItem.description);
    return (
      <Toast
        key={toastItem.id}
        toast={toastItem}
        swipeDirection={dismissible ? swipeDirection : []}
      >
        <ToastContent>
          <ToastIcon
            type={toastItem.type}
            className={cn(described && "mt-0.5 self-start")}
          />
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            <ToastTitle />
            <ToastDescription />
          </div>
          <ToastAction
            render={
              <Button
                variant={
                  toastItem.data?.emphasizedAction ? "default" : "outline"
                }
                size="sm"
              />
            }
          />
          {dismissible ? (
            <ToastClose className={cn(described && "-my-1.5 self-start")} />
          ) : null}
        </ToastContent>
      </Toast>
    );
  });
}

/** 앱의 토스트를 그린다. 루트에 한 번 둔다. 띄우기는 `~/shared/lib/toast`의 `toast`로 한다. */
function Toaster({
  children,
  ...props
}: Omit<ToastPrimitive.Provider.Props, "toastManager">) {
  // 자식인 Provider의 구독 effect가 먼저 돈 뒤에 연결한다.
  React.useEffect(connectToaster, []);

  return (
    // 기본 5초는 연달아 작업할 때 길게 남아 3초로 줄였다.
    <ToastProvider toastManager={toastManager} timeout={3000} {...props}>
      {children}
      <ToastPortal>
        <ToastViewport>
          <ToastList />
        </ToastViewport>
      </ToastPortal>
    </ToastProvider>
  );
}

export {
  Toaster,
  Toast,
  ToastAction,
  ToastClose,
  ToastContent,
  ToastDescription,
  ToastPortal,
  ToastProvider,
  ToastTitle,
  ToastViewport,
};
