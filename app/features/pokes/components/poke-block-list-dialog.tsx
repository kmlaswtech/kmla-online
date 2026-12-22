import { useQuery } from "@tanstack/react-query";

import { pokeBlocksQuery } from "~/features/pokes/data/cache";
import { UserAvatar } from "~/shared/components/user-avatar";
import { Button } from "~/shared/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "~/shared/ui/dialog";
import { Spinner } from "~/shared/ui/spinner";

/**
 * 콕 찌르기를 차단한 사람 목록(기능 명세 §12.5). 콕 찌르기 화면에서 사람을 길게 눌러 연다. 해제하면 목록을 다시
 * 읽어 그 사람이 빠진다. 열 때만 읽는다.
 */
export function PokeBlockListDialog({
  open,
  onOpenChange,
  onUnblock,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** 실패는 부르는 쪽이 알린다. 해제되면 부르는 쪽이 이 목록을 무효화해 그 사람이 빠진다. */
  onUnblock: (profileId: number) => void;
}) {
  const blocks = useQuery({ ...pokeBlocksQuery(), enabled: open });
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle>콕 찌르기를 차단한 사람</DialogTitle>
        </DialogHeader>
        {blocks.isPending ? (
          <div className="flex justify-center py-6">
            <Spinner />
          </div>
        ) : blocks.isError ? (
          <p role="alert" className="py-6 text-center text-sm text-destructive">
            목록을 불러오지 못했습니다.
          </p>
        ) : blocks.data.length === 0 ? (
          <p className="py-6 text-center text-sm text-muted-foreground">
            차단한 사람이 없습니다.
          </p>
        ) : (
          <ul className="-mx-1 flex max-h-[60dvh] flex-col overflow-y-auto">
            {blocks.data.map((person) => (
              <li
                key={person.profileId}
                className="flex items-center gap-3 px-1 py-2"
              >
                <UserAvatar
                  src={person.avatarUrl}
                  name={person.name}
                  size="lg"
                />
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate font-medium">{person.name}</span>
                  {person.cohortLabel ? (
                    <span className="truncate text-[13px] text-muted-foreground">
                      {person.cohortLabel}
                    </span>
                  ) : null}
                </span>
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={() => onUnblock(person.profileId)}
                >
                  차단 해제
                </Button>
              </li>
            ))}
          </ul>
        )}
      </DialogContent>
    </Dialog>
  );
}
