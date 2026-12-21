import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef } from "react";

import { myScrapIdsQuery, setPostScrapped } from "~/features/posts/data/cache";
import { addPostScrap, removePostScrap } from "~/features/posts/data/mutations";
import { getScrapErrorMessage } from "~/features/posts/model/format";
import { toast } from "~/shared/lib/toast";

/**
 * 게시물 하나의 스크랩 상태. 내 스크랩 ID 쿼리 하나를 모든 버튼이 함께 읽고, 누르는 즉시 캐시를 고친 뒤
 * 실패하면 되돌린다. ID를 읽는 동안에는 지금 상태를 모르므로 누르지 못하게 `ready`로 알린다. 읽기가
 * 실패했으면 버튼을 죽여 두지 않고, 누를 때 알리며 다시 읽는다.
 */
export function usePostScrap(postId: string) {
  const queryClient = useQueryClient();
  const {
    data: scrapped = false,
    isSuccess,
    isPending,
    refetch,
  } = useQuery({
    ...myScrapIdsQuery(),
    select: (ids) => ids.includes(postId),
  });
  // 응답을 기다리는 동안의 연타가 담기와 빼기를 엇갈려 보내지 않게 한다.
  const busy = useRef(false);

  const toggle = async () => {
    if (busy.current) return;
    if (!isSuccess) {
      toast.error("스크랩 상태를 불러오지 못했습니다. 다시 시도해 주세요.");
      void refetch();
      return;
    }
    const next = !scrapped;
    busy.current = true;
    setPostScrapped(queryClient, postId, next);
    try {
      await (next ? addPostScrap(postId) : removePostScrap(postId));
    } catch (cause) {
      setPostScrapped(queryClient, postId, !next);
      toast.error(getScrapErrorMessage(cause));
    } finally {
      busy.current = false;
    }
  };

  return { scrapped, ready: !isPending, toggle: () => void toggle() };
}
