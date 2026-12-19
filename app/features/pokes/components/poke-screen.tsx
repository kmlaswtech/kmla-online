import { ContextMenu } from "@base-ui/react/context-menu";
import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import { BanIcon, CircleCheckIcon, UsersIcon } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Link, useFetcher, useRevalidator } from "react-router";
import { toast } from "~/shared/lib/toast";

// 배럴은 알림 화면 컴포넌트를 끌고 온다. 뱃지 키만 필요하다.
import { notificationKeys } from "~/features/notifications/data/cache";
import { PokeBlockListDialog } from "~/features/pokes/components/poke-block-list-dialog";
import { PokeUndoButton } from "~/features/pokes/components/poke-undo-button";
import { StrongPokeBurst } from "~/features/pokes/components/strong-poke-burst";
import {
  pokeKeys,
  pokeSuggestionsQuery,
  pokeBlockChanged,
} from "~/features/pokes/data/cache";
import { markMyPokesSeen, setPokeBlock } from "~/features/pokes/data/mutations";
import { closePokeNotifications } from "~/features/pokes/data/push-cards";
import type { PokePerson, ReceivedPoke } from "~/features/pokes/model/types";
import { RelativeTime } from "~/shared/components/relative-time";
import { UserAvatar } from "~/shared/components/user-avatar";
import { cn } from "~/shared/lib/utils";
import { Badge } from "~/shared/ui/badge";
import { Button } from "~/shared/ui/button";
import { useInfiniteScroll } from "~/shared/hooks/use-infinite-scroll";
import { Spinner } from "~/shared/ui/spinner";

/** `clientAction`이 돌려주는 모양. 라우트 모듈의 타입을 feature가 가져오지 않도록 여기서 적는다. */
export type PokeActionData =
  | {
      poked: boolean;
      strong: boolean;
      profileId: number;
      pokeCount: number;
      strongCount: number;
    }
  | { error: string };

const MENU_ITEM_CLASS =
  "flex cursor-pointer items-center gap-3 rounded-lg px-3 py-2.5 text-sm outline-hidden select-none data-highlighted:bg-accent data-highlighted:text-accent-foreground [&_svg]:size-4 [&_svg]:shrink-0";

/**
 * 방금 찌르거나 차단한 사람은 목록에서 빠져도 이 화면에 있는 동안 제자리에 남긴다. 행이 바로 사라지면
 * 손 모션이 끊기고, 누른 자리가 갑자기 다른 사람으로 바뀐다. 순서는 `next`를 따르고, 빠진 사람만 이전 목록에서
 * 바로 앞에 있던 사람 뒤에 끼운다. 추천의 다음 페이지는 아래에, 받은 목록의 새 찌르기는 위에 붙는다.
 */
function keepInPlace<Item extends PokePerson>(
  previous: Item[],
  next: Item[],
  kept: ReadonlySet<number>,
): Item[] {
  const nextIds = new Set(next.map((item) => item.profileId));
  const result = [...next];
  let anchor: number | null = null;
  for (const item of previous) {
    if (!nextIds.has(item.profileId) && kept.has(item.profileId)) {
      const at =
        anchor === null
          ? 0
          : result.findIndex((shown) => shown.profileId === anchor) + 1;
      result.splice(at, 0, item);
    }
    if (nextIds.has(item.profileId) || kept.has(item.profileId)) {
      anchor = item.profileId;
    }
  }
  return result;
}

function useKeptList<Item extends PokePerson>(
  items: Item[],
  kept: ReadonlySet<number>,
): Item[] {
  const [source, setSource] = useState(items);
  const [view, setView] = useState(items);
  if (source !== items) {
    setSource(items);
    setView(keepInPlace(view, items, kept));
  }
  return view;
}

/**
 * 콕 찌르기 화면(기능 명세 §12.5). 받은 콕 찌르기와 추천을 차례로 둔다. 추천은 무한 스크롤이다.
 * 찌르기는 0.7초 동안 `되돌리기`로 기다렸다가 라우트 `clientAction`으로 보내고 loader 재검증으로 받은 목록을
 * 고친다. 누르면 글자가 콕콕 찌르는 모션으로 반응하고 토스트는 실패에만 띄운다.
 * 사람을 길게 누르면(컴퓨터에서는 우클릭) 그 사람의 콕 찌르기를 차단하거나 차단한 사람 목록을 여는 메뉴가 뜬다.
 */
export function PokeScreen({ received }: { received: ReceivedPoke[] }) {
  const queryClient = useQueryClient();
  // 방금 찌른 사람과 그 찌르기가 푹이었는지. 푹이면 화면에 남은 동안 `푹 찔렀어요`와 `푹` 배지로 보인다.
  const [poked, setPoked] = useState<ReadonlyMap<number, boolean>>(
    () => new Map(),
  );
  const revalidator = useRevalidator();
  // 이 화면에서 차단하거나 해제한 사람과 지금 차단 중인지. 해제한 뒤에도 행은 제자리에 둔다.
  const [blocks, setBlocks] = useState<ReadonlyMap<number, boolean>>(
    () => new Map(),
  );
  const [blockListOpen, setBlockListOpen] = useState(false);
  const kept = useMemo(
    () => new Set([...poked.keys(), ...blocks.keys()]),
    [poked, blocks],
  );
  const receivedView = useKeptList(received, kept);
  const suggestionPages = useInfiniteQuery(pokeSuggestionsQuery());
  // 추천 순서는 날짜가 바뀌면 다시 섞인다. 자정을 넘겨 이어 읽은 페이지에 이미 본 사람이 또 올 수 있어 한 번만 둔다.
  const suggestions = useMemo(() => {
    const seen = new Set<number>();
    return (
      suggestionPages.data?.pages
        .flatMap((page) => page.people)
        .filter((person) => {
          if (seen.has(person.profileId)) return false;
          seen.add(person.profileId);
          return true;
        }) ?? []
    );
  }, [suggestionPages.data]);
  // 추천은 캐시에서 읽어 받은 목록보다 늦게 바뀐다. 화면을 켜 둔 채 찔린 사람은 받은 목록에만 둔다.
  const receivedIds = new Set(receivedView.map((poke) => poke.profileId));
  const suggestionView = useKeptList(suggestions, kept).filter(
    (person) => !receivedIds.has(person.profileId),
  );
  const sentinelRef = useInfiniteScroll(
    () => void suggestionPages.fetchNextPage(),
    {
      enabled: suggestionPages.hasNextPage,
      pending: suggestionPages.isFetchingNextPage,
    },
  );
  // 받은 목록에 새 찌르기가 들어오면 읽음 처리하고, 보지 못한 푹 찌르기는 효과를 한 번 보여 준다. 처음 열 때와
  // 화면을 켜 둔 채 찔려 Realtime 재검증으로 목록이 바뀔 때 모두 해당한다. 되찌르기 뒤 재검증처럼 새 찌르기가
  // 없으면 건너뛴다. loader에서 읽음 처리하면 재검증마다 효과 표시와 읽음이 엇갈린다.
  const [seenPokes, setSeenPokes] = useState<ReadonlySet<string> | null>(null);
  const [readRequest, setReadRequest] = useState(0);
  const [burst, setBurst] = useState<{ key: number; label: string } | null>(
    null,
  );
  const showBurst = (label: string) =>
    setBurst((current) => ({ key: (current?.key ?? 0) + 1, label }));
  const receivedKeys = received.map(
    (poke) => `${poke.profileId}:${poke.pokedAt}`,
  );
  if (seenPokes === null || receivedKeys.some((key) => !seenPokes.has(key))) {
    const strong = received.find(
      (poke, index) =>
        poke.strongEffectPending && !seenPokes?.has(receivedKeys[index]),
    );
    setSeenPokes(new Set([...(seenPokes ?? []), ...receivedKeys]));
    setReadRequest((count) => count + 1);
    if (strong) {
      showBurst(`${strong.name}님이 회원님을 푹 찔렀습니다!`);
    }
  }

  useEffect(() => {
    if (readRequest === 0) return;
    void closePokeNotifications();
    markMyPokesSeen()
      .then(() =>
        queryClient.invalidateQueries({ queryKey: notificationKeys.badge() }),
      )
      .catch(() => undefined);
  }, [readRequest, queryClient]);

  function handleResult(data: PokeActionData) {
    if ("error" in data) {
      toast.error(data.error);
      return;
    }
    setPoked((current) => new Map(current).set(data.profileId, data.strong));
    // 프로필 버튼 상태만 다시 읽는다. 추천은 쌓인 페이지를 전부 다시 읽게 되므로 화면이 `콕 찔렀어요`로 남긴다.
    void queryClient.invalidateQueries({ queryKey: pokeKeys.states() });
    if (data.strong) {
      showBurst("푹 찔렀습니다!");
    }
  }

  /**
   * 차단은 누른 즉시 행에 반영하고 실패하면 되돌린다. 성공하면 캐시를 맞추고 받은 목록을 재검증한다.
   */
  async function setBlocked(profileId: number, blocked: boolean) {
    setBlocks((current) => new Map(current).set(profileId, blocked));
    try {
      await setPokeBlock(profileId, blocked);
    } catch {
      setBlocks((current) => new Map(current).set(profileId, !blocked));
      toast.error(
        blocked ? "차단하지 못했습니다." : "차단을 해제하지 못했습니다.",
      );
      return;
    }
    pokeBlockChanged(queryClient, profileId, blocked);
    void revalidator.revalidate();
  }

  const rowBlockProps = (profileId: number) => ({
    blocked: blocks.get(profileId) === true,
    onBlock: (blocked: boolean) => void setBlocked(profileId, blocked),
    onShowBlocks: () => setBlockListOpen(true),
  });

  return (
    <div className="flex flex-col gap-8 px-4 pt-4 pb-10 sm:px-0">
      {/* 되찌를 사람이 없으면 구역째 두지 않는다. 빈 안내 문구는 남는 공간만 차지한다. */}
      {receivedView.length > 0 ? (
        <PokeSection title="받은 콕 찌르기">
          {receivedView.map((poke) => (
            <PokeRow
              key={poke.profileId}
              person={poke}
              waiting={poked.has(poke.profileId)}
              strong={poked.get(poke.profileId) === true}
              received={poke}
              badge={poke.lastStrong ? <StrongBadge /> : null}
              onResult={handleResult}
              {...rowBlockProps(poke.profileId)}
            />
          ))}
        </PokeSection>
      ) : null}

      {suggestionView.length > 0 ? (
        <PokeSection title="추천">
          {suggestionView.map((person) => (
            <PokeRow
              key={person.profileId}
              person={person}
              waiting={poked.has(person.profileId)}
              strong={poked.get(person.profileId) === true}
              meta={person.cohortLabel}
              onResult={handleResult}
              {...rowBlockProps(person.profileId)}
            />
          ))}
          {suggestionPages.hasNextPage ? (
            <li ref={sentinelRef} className="flex justify-center py-4">
              {suggestionPages.isFetchingNextPage ? <Spinner /> : null}
            </li>
          ) : null}
        </PokeSection>
      ) : null}

      <StrongPokeBurst
        playKey={burst?.key ?? null}
        label={burst?.label ?? ""}
      />
      <PokeBlockListDialog
        open={blockListOpen}
        onOpenChange={setBlockListOpen}
        onUnblock={(profileId) => void setBlocked(profileId, false)}
      />
    </div>
  );
}

function PokeSection({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) {
  return (
    <section aria-label={title} className="flex flex-col gap-1">
      <h2 className="px-1 pb-1 text-sm font-semibold text-muted-foreground">
        {title}
      </h2>
      <ul className="flex flex-col">{children}</ul>
    </section>
  );
}

function StrongBadge() {
  return <Badge className="bg-rose-600 text-white">푹</Badge>;
}

function PokeRow({
  person,
  meta,
  received,
  badge,
  waiting,
  strong,
  blocked,
  onResult,
  onBlock,
  onShowBlocks,
}: {
  person: PokePerson;
  meta?: ReactNode;
  /** 받은 콕 찌르기 행이면 찌른 시각과 횟수를 `meta` 자리에 보인다. */
  received?: ReceivedPoke;
  badge?: ReactNode;
  waiting: boolean;
  /** 내가 방금 푹 찔렀다. 받은 푹 배지 대신 내 푹 찌르기를 보인다. */
  strong: boolean;
  /** 내가 이 화면에서 차단했다. 행을 흐리게 남기고 버튼을 `차단 해제`로 바꾼다. */
  blocked: boolean;
  onResult: (data: PokeActionData) => void;
  onBlock: (blocked: boolean) => void;
  onShowBlocks: () => void;
}) {
  const fetcher = useFetcher<PokeActionData>({
    key: `poke:${person.profileId}`,
  });
  const reported = useRef<PokeActionData | undefined>(undefined);

  // 결과는 한 번만 알린다. 재검증으로 목록이 바뀌기 전에 `data`가 먼저 들어온다.
  useEffect(() => {
    const result = fetcher.data;
    if (!result || result === reported.current) return;
    reported.current = result;
    onResult(result);
  }, [fetcher.data, onResult]);

  const shownBadge = strong ? <StrongBadge /> : badge;
  // 누른 순간 횟수를 하나 올려 보이고, 되돌리면 내린다. 받은 목록은 재검증해도 방금 찌른 행을 예전 값으로 남기므로
  // 보낸 뒤에는 서버가 돌려준 횟수를 쓴다. 횟수는 늘기만 해서, 이 행의 fetcher에 남은 예전 결과보다 목록이 새로우면
  // 큰 쪽이 맞다.
  const [undoPending, setUndoPending] = useState(false);
  const sent =
    fetcher.data && "pokeCount" in fetcher.data ? fetcher.data : null;
  // 재검증 중(`loading`)에는 결과가 이미 들어와 있어 더 올리지 않는다.
  const poking = undoPending || fetcher.state === "submitting";
  const receivedMeta = received ? (
    <>
      <RelativeTime value={received.pokedAt} />
      <span aria-hidden="true">·</span>
      <span>
        {Math.max(received.pokeCount, sent?.pokeCount ?? 0) + (poking ? 1 : 0)}
        번째
      </span>
      {Math.max(received.strongCount, sent?.strongCount ?? 0) > 0 ? (
        <>
          <span aria-hidden="true">·</span>
          <span>
            푹 {Math.max(received.strongCount, sent?.strongCount ?? 0)}번
          </span>
        </>
      ) : null}
    </>
  ) : null;
  const subtitle = blocked ? "콕 찌르기를 차단했어요" : (receivedMeta ?? meta);
  const BlockIcon = blocked ? CircleCheckIcon : BanIcon;

  return (
    <li className="flex items-center gap-3 rounded-lg px-1 py-2">
      {/* 메신저 대화 목록과 같이 컴퓨터에서는 우클릭, 폰·태블릿에서는 길게 눌러 연다. */}
      <ContextMenu.Root>
        <ContextMenu.Trigger
          render={
            <Link
              to={`/profile/${person.pubId}`}
              className={cn(
                "flex min-w-0 flex-1 items-center gap-3 rounded-md outline-none select-none focus-visible:ring-[3px] focus-visible:ring-ring/50",
                blocked && "opacity-50",
              )}
            />
          }
        >
          <UserAvatar src={person.avatarUrl} name={person.name} size="lg" />
          <span className="flex min-w-0 flex-col">
            <span className="flex min-w-0 items-center gap-1.5">
              <span className="truncate font-medium">{person.name}</span>
              {blocked ? null : shownBadge}
            </span>
            {subtitle ? (
              <span className="flex min-w-0 items-center gap-1 truncate text-[13px] text-muted-foreground">
                {subtitle}
              </span>
            ) : null}
          </span>
        </ContextMenu.Trigger>
        <ContextMenu.Portal>
          <ContextMenu.Positioner className="isolate z-50 outline-none">
            <ContextMenu.Popup className="min-w-44 origin-(--transform-origin) rounded-xl bg-popover p-1 text-popover-foreground shadow-md ring-1 ring-foreground/10 outline-none">
              <ContextMenu.Item
                className={MENU_ITEM_CLASS}
                onClick={() => onBlock(!blocked)}
              >
                <BlockIcon aria-hidden />
                {blocked ? "콕 찌르기 차단 해제" : "콕 찌르기 차단"}
              </ContextMenu.Item>
              <ContextMenu.Item
                className={MENU_ITEM_CLASS}
                onClick={onShowBlocks}
              >
                <UsersIcon aria-hidden />
                차단한 사람 보기
              </ContextMenu.Item>
            </ContextMenu.Popup>
          </ContextMenu.Positioner>
        </ContextMenu.Portal>
      </ContextMenu.Root>
      {/* 키가 있는 fetcher는 행이 사라져도 남는다. 추천에서 받은 목록으로 옮겨 다시 그려진 행이 같은 결과를 받는다. */}
      {blocked ? (
        <Button
          type="button"
          variant="secondary"
          size="sm"
          aria-label={`${person.name} 콕 찌르기 차단 해제`}
          onClick={() => onBlock(false)}
        >
          차단 해제
        </Button>
      ) : (
        <PokeUndoButton
          send={() =>
            void fetcher.submit(
              { intent: "poke", profileId: String(person.profileId) },
              { method: "post", action: "/pokes" },
            )
          }
          busy={fetcher.state !== "idle"}
          waiting={waiting}
          strong={strong}
          onPendingChange={setUndoPending}
        />
      )}
    </li>
  );
}
