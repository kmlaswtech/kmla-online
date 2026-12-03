import { useEffect, useRef, useState, type PointerEvent } from "react";

import { useClientNow } from "~/shared/hooks/use-client-now";
import {
  formatAbsoluteTime,
  formatExactTime,
  formatRelativeTime,
} from "~/shared/lib/time";
import { Tooltip, TooltipContent, TooltipTrigger } from "~/shared/ui/tooltip";

/** 목록을 훑으며 커서가 지나갈 때마다 카드가 깜빡이지 않도록 잠깐 머문 뒤에 띄운다. */
const TOOLTIP_DELAY = 300;

/**
 * ISO 타임스탬프를 "3분전"으로 그리고, 분이 넘어가면 스스로 고쳐 쓴다. 마우스를 올리면 정확한 시각을
 * 툴팁으로 보인다.
 *
 * 눈으로 읽는 사람과 스크린 리더가 서로 다른 문자열을 받는다. "3분전"은 목록을 훑을 때 빠르지만
 * 소리로 들으면 기준이 모호하고, 무엇보다 1분마다 값이 바뀌어 낭독 중에 갱신될 수 있다.
 *
 * 그 전달을 툴팁이나 `dateTime`에 맡기지 않는다 — `dateTime`은 대부분 아예 낭독되지 않는다. 확실히
 * 동작하는 방법은 보이는 쪽을 `aria-hidden`으로 감추고 읽히는 쪽을 `sr-only`로 따로 두는 것뿐이다.
 *
 * 툴팁은 마우스로 머물 때만 붙인다. 피드의 시각마다 툴팁을 달아 두면 행마다 창 이벤트 리스너와 훅이 쌓이고,
 * 손가락으로 누를 때는 시각이 대개 링크 안에 있어 띄울 이유가 없다.
 *
 * 값이 파싱되지 않으면 아무것도 그리지 않는다. 피드 한 행의 잘못된 타임스탬프가 "NaN일전"으로
 * 보이거나 `Intl`의 `RangeError`로 화면 전체를 죽이는 것보다 낫다.
 */
export function RelativeTime({
  value,
  className,
}: {
  value: string;
  className?: string;
}) {
  const now = useClientNow();
  const [open, setOpen] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  const relative = formatRelativeTime(value, now);
  const absolute = formatAbsoluteTime(value);
  if (relative === null || absolute === null) return null;

  const timeProps = {
    dateTime: value,
    className,
    onPointerEnter: (event: PointerEvent) => {
      if (event.pointerType !== "mouse") return;
      clearTimeout(timer.current);
      timer.current = setTimeout(() => setOpen(true), TOOLTIP_DELAY);
    },
    onPointerLeave: () => {
      clearTimeout(timer.current);
      setOpen(false);
    },
  };
  const label = (
    <>
      <span aria-hidden="true">{relative}</span>
      <span className="sr-only">{absolute}</span>
    </>
  );
  if (!open) return <time {...timeProps}>{label}</time>;

  return (
    <Tooltip open onOpenChange={(next) => !next && setOpen(false)}>
      <TooltipTrigger render={<time {...timeProps} />}>{label}</TooltipTrigger>
      <TooltipContent>{formatExactTime(value)}</TooltipContent>
    </Tooltip>
  );
}
