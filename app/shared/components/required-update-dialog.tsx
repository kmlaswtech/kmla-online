import type { RequiredUpdateStatus } from "~/shared/hooks/use-required-update";
import { Button } from "~/shared/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "~/shared/ui/dialog";
import { Spinner } from "~/shared/ui/spinner";

/**
 * 필수 업데이트 창(기능 명세 §3.7). 닫을 수 없다. 작성 중인 내용이 있으면 한 번만 미룰 수 있다.
 */
export function RequiredUpdateDialog({
  open,
  canDefer,
  status,
  onUpdate,
  onDefer,
}: {
  open: boolean;
  canDefer: boolean;
  status: RequiredUpdateStatus;
  onUpdate: () => void;
  onDefer: () => void;
}) {
  const updating = status === "updating";

  return (
    // 바깥을 누르거나 Escape를 눌러도 닫히지 않는다. 닫는 길은 업데이트와 한 번의 미루기뿐이다.
    <Dialog open={open} onOpenChange={() => undefined}>
      <DialogContent className="max-w-sm" showCloseButton={false}>
        <DialogHeader>
          <DialogTitle>새 버전이 필요합니다</DialogTitle>
          <DialogDescription>
            서버가 바뀌어 지금 쓰는 앱으로는 일부 기능이 동작하지 않습니다.
            업데이트하면 바로 이어서 쓸 수 있습니다.
          </DialogDescription>
        </DialogHeader>
        {canDefer ? (
          <p className="text-sm text-muted-foreground">
            작성 중인 내용이 있으면 먼저 마치고 업데이트할 수 있습니다. 다만
            지금 앱으로는 저장이 실패할 수 있습니다.
          </p>
        ) : null}
        {status === "preparing" ? (
          <p role="status" className="text-sm text-muted-foreground">
            업데이트를 준비하고 있습니다. 잠시 후 다시 시도합니다.
          </p>
        ) : null}
        <DialogFooter>
          {canDefer ? (
            <Button type="button" variant="outline" onClick={onDefer}>
              작성을 마치고 업데이트
            </Button>
          ) : null}
          <Button type="button" disabled={updating} onClick={onUpdate}>
            {updating ? <Spinner data-icon="inline-start" /> : null}
            업데이트
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
