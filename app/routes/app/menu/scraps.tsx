import { defineAppChrome, PageHeader } from "~/features/app-shell";
import { loadScrappedPosts, ScrappedPostsScreen } from "~/features/posts";

import type { Route } from "./+types/scraps";

export const handle = defineAppChrome({
  header: "sticky",
  bottomNav: "none",
  contentWidth: "3xl",
  pullToRefresh: true,
});

/** 목록을 못 읽어도 화면은 그대로 두고 안내만 바꾼다. */
export async function clientLoader() {
  try {
    return { posts: await loadScrappedPosts() };
  } catch {
    return { posts: null };
  }
}

export default function ScrapsPage({ loaderData }: Route.ComponentProps) {
  return (
    <>
      <PageHeader title="스크랩" back="/menu" />
      <ScrappedPostsScreen posts={loaderData.posts} />
    </>
  );
}
