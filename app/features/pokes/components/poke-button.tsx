import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "~/shared/lib/toast";

import { PokeUndoButton } from "~/features/pokes/components/poke-undo-button";
import { StrongPokeBurst } from "~/features/pokes/components/strong-poke-burst";
import { pokeBlockChanged, pokeKeys } from "~/features/pokes/data/cache";
import { pokeProfile, setPokeBlock } from "~/features/pokes/data/mutations";
import { getPokeState } from "~/features/pokes/data/queries";
import type { PokeState } from "~/features/pokes/model/types";
import { Button } from "~/shared/ui/button";

/**
 * 다른 사람 프로필의 `콕 찌르기`(기능 명세 §12.5). 상대가 되찌르기 전에는 `콕 찔렀어요`로 막는다.
 * 상태를 읽는 동안에도 누를 수 있다. 이미 찔렀으면 서버가 세지 않고 그 사실만 돌려준다. 누르면 0.7초 동안
 * `되돌리기`로 기다렸다가 보낸다. 푹 찌르기였으면 이 화면에 있는 동안 `푹 찔렀어요`로 보인다.
 * 찌른 뒤에는 서버 결과로 버튼 상태를 바로 바꾼다(캐시 병합). 누르면 버튼 글자가 콕콕 찌르는 모션으로 반응하고, 실패만 토스트로 알린다.
 * 내가 콕 찌르기를 차단한 사람이면 같은 자리에 `콕 찌르기 차단 해제`를 둔다. 콕 찌르기 화면에 그 사람이 나오지 않아도 여기서 풀 수 있다.
 */
export function PokeButton({
  profileId,
  className,
}: {
  profileId: number;
  className?: string;
}) {
  const queryClient = useQueryClient();
  const { data: state } = useQuery({
    queryKey: pokeKeys.state(profileId),
    queryFn: () => getPokeState(profileId),
  });
  const [poking, setPoking] = useState(false);
  // 서버 상태는 푹 여부를 돌려주지 않아 다시 읽으면 지워진다. 이 버튼에 있는 동안만 기억한다.
  const [strong, setStrong] = useState(false);
  const [burstKey, setBurstKey] = useState<number | null>(null);
  const waiting = state?.waiting ?? false;
  const [unblocking, setUnblocking] = useState(false);

  async function unblock() {
    setUnblocking(true);
    try {
      await setPokeBlock(profileId, false);
      pokeBlockChanged(queryClient, profileId, false);
    } catch {
      toast.error("차단을 해제하지 못했습니다.");
    } finally {
      setUnblocking(false);
    }
  }

  async function poke() {
    setPoking(true);
    try {
      const result = await pokeProfile(profileId);
      queryClient.setQueryData<PokeState>(pokeKeys.state(profileId), {
        waiting: true,
        blocked: false,
      });
      setStrong(result.strong);
      if (result.strong) setBurstKey(Date.now());
    } catch {
      toast.error("콕 찌르지 못했습니다.");
    } finally {
      setPoking(false);
    }
  }

  if (state?.blocked) {
    return (
      <Button
        type="button"
        variant="secondary"
        size="sm"
        className={className}
        disabled={unblocking}
        onClick={() => void unblock()}
      >
        콕 찌르기 차단 해제
      </Button>
    );
  }

  return (
    <>
      {/* 버튼이 사라진 뒤에 보내도 캐시는 고쳐지고 실패 토스트도 뜬다. */}
      <PokeUndoButton
        send={() => void poke()}
        busy={poking}
        waiting={waiting}
        strong={strong}
        className={className}
      />
      <StrongPokeBurst playKey={burstKey} label="푹 찔렀습니다!" />
    </>
  );
}
