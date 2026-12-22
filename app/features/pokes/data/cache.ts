import {
  infiniteQueryOptions,
  queryOptions,
  type InfiniteData,
  type QueryClient,
} from "@tanstack/react-query";

import {
  listMyPokeBlocks,
  listPokeSuggestions,
} from "~/features/pokes/data/queries";
import type {
  PokeSuggestionCursor,
  PokeSuggestionPage,
} from "~/features/pokes/model/types";

export const pokeKeys = {
  states: () => ["pokes", "state"] as const,
  state: (profileId: number) => ["pokes", "state", profileId] as const,
  suggestions: () => ["pokes", "suggestions"] as const,
  blocks: () => ["pokes", "blocks"] as const,
};

/**
 * 추천은 하루 동안 순서가 고정되므로 잠깐 신선하다고 본다. 리페치는 쌓인 페이지를 전부 다시 읽으므로 찌르기나 알림
 * 신호로 무효화하지 않는다. 방금 찌른 사람은 화면이 `콕 찔렀어요`로 남기고, 받은 목록에 들어온 사람은 화면이 뺀다.
 */
const SUGGESTION_STALE_TIME = 5 * 60 * 1000;

export function pokeSuggestionsQuery() {
  return infiniteQueryOptions({
    queryKey: pokeKeys.suggestions(),
    queryFn: ({ pageParam }) => listPokeSuggestions(pageParam),
    initialPageParam: null as PokeSuggestionCursor | null,
    getNextPageParam: (lastPage) => lastPage.nextCursor,
    staleTime: SUGGESTION_STALE_TIME,
  });
}

/**
 * 당겨서 새로고침은 쌓인 추천 페이지를 다시 읽지 않고 첫 페이지부터 새로 시작한다. 무효화는 쌓인 페이지를 전부 다시
 * 읽는다.
 */
export function resetPokeSuggestions(queryClient: QueryClient) {
  return queryClient.resetQueries({ queryKey: pokeKeys.suggestions() });
}

/** 차단한 사람 목록. 차단하거나 해제할 때마다 무효화한다. */
export function pokeBlocksQuery() {
  return queryOptions({
    queryKey: pokeKeys.blocks(),
    queryFn: listMyPokeBlocks,
  });
}

/**
 * 차단하거나 해제한 뒤 캐시를 맞춘다. 콕 찌르기 화면과 프로필 버튼이 함께 쓴다.
 * 차단한 사람은 쌓인 추천 페이지에서 직접 뺀다. 추천은 5분 동안 다시 읽지 않아, 그대로 두면 화면을 나갔다 왔을 때
 * 차단한 사람이 다시 나온다. 커서는 서버가 정한 값이라 그대로 둔다. 해제한 사람은 추천을 낡은 것으로만 표시해 다음에
 * 읽을 때 돌아오게 한다. 바로 다시 읽으면 쌓인 페이지를 전부 읽고 보고 있던 행이 밀린다.
 */
export function pokeBlockChanged(
  queryClient: QueryClient,
  profileId: number,
  blocked: boolean,
) {
  if (blocked) {
    queryClient.setQueryData<
      InfiniteData<PokeSuggestionPage, PokeSuggestionCursor | null>
    >(pokeKeys.suggestions(), (current) =>
      current
        ? {
            ...current,
            pages: current.pages.map((page) => ({
              ...page,
              people: page.people.filter(
                (person) => person.profileId !== profileId,
              ),
            })),
          }
        : current,
    );
  } else {
    void queryClient.invalidateQueries({
      queryKey: pokeKeys.suggestions(),
      refetchType: "none",
    });
  }
  void queryClient.invalidateQueries({ queryKey: pokeKeys.states() });
  void queryClient.invalidateQueries({ queryKey: pokeKeys.blocks() });
}
