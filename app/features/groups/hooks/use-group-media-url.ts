import { useQuery } from "@tanstack/react-query";

import { groupKeys, GROUP_STALE_TIME } from "~/features/groups/data/cache";
import { createGroupMediaUrls } from "~/features/groups/data/files";

/**
 * 그룹 아이콘·커버 경로의 signed URL. 목록과 상세는 서명을 기다리지 않고 먼저 그리고, 이미지만 이 훅이
 * 뒤에서 채운다. 요청 묶기와 URL 유효 기간은 공용 서명 캐시가 맡는다. 여기 남긴 값은 다시 들어왔을 때
 * 이미지가 깜박이지 않게 첫 렌더에 바로 쓴다.
 */
export function useGroupMediaUrl(path: string | null): string | null {
  const { data } = useQuery({
    queryKey: groupKeys.mediaUrl(path ?? ""),
    queryFn: async () =>
      (await createGroupMediaUrls([path])).get(path ?? "") ?? null,
    enabled: path !== null,
    staleTime: GROUP_STALE_TIME,
    retry: false,
  });
  return data ?? null;
}
