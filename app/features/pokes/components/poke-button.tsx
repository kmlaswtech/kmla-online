import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";

import { PokeUndoButton } from "~/features/pokes/components/poke-undo-button";
import { StrongPokeBurst } from "~/features/pokes/components/strong-poke-burst";
import { pokeKeys } from "~/features/pokes/data/cache";
import { pokeProfile } from "~/features/pokes/data/mutations";
import { getPokeState } from "~/features/pokes/data/queries";
import { usePokeJab } from "~/features/pokes/hooks/use-poke-jab";
import type { PokeState } from "~/features/pokes/model/types";

/**
 * 다른 사람 프로필의 `콕 찌르기`(기능 명세 §12.5). 상대가 되찌르기 전에는 `콕 찔렀어요`로 막는다.
 * 상태를 읽는 동안에도 누를 수 있다. 이미 찔렀으면 서버가 세지 않고 그 사실만 돌려준다. 누르면 0.7초 동안
 * `되돌리기`로 기다렸다가 보낸다. 푹 찌르기였으면 이 화면에 있는 동안 `푹 찔렀어요`로 보인다.
 * 찌른 뒤에는 서버 결과로 버튼 상태를 바로 바꾼다(캐시 병합). 성공은 토스트 대신 버튼 글자가 콕콕 찌르는 모션으로 알리고, 실패만 토스트로 알린다.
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
  const [labelRef, jab] = usePokeJab<HTMLSpanElement>();
  const waiting = state?.waiting ?? false;

  async function poke() {
    setPoking(true);
    try {
      const result = await pokeProfile(profileId);
      queryClient.setQueryData<PokeState>(pokeKeys.state(profileId), {
        waiting: true,
      });
      setStrong(result.strong);
      if (result.poked) jab();
      if (result.strong) setBurstKey(Date.now());
    } catch {
      toast.error("콕 찌르지 못했습니다.");
    } finally {
      setPoking(false);
    }
  }

  return (
    <>
      {/* 버튼이 사라진 뒤에 보내도 캐시는 고쳐지고 실패 토스트도 뜬다. */}
      <PokeUndoButton
        send={() => void poke()}
        busy={poking}
        waiting={waiting}
        strong={strong}
        labelRef={labelRef}
        className={className}
      />
      <StrongPokeBurst playKey={burstKey} label="푹 찔렀습니다!" />
    </>
  );
}
