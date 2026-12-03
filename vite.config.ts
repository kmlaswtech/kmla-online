import { execSync } from "node:child_process";

import { reactRouter } from "@react-router/dev/vite";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig, loadEnv } from "vite";
import { viteStaticCopy } from "vite-plugin-static-copy";

/**
 * `VITE_SITE_URL`이 비어 있으면 Vercel이 빌드 환경에 넣어 주는 배포 도메인으로 채운다.
 *
 * 이 값은 링크 미리보기 카드의 `og:image`를 절대 URL로 만드는 데만 쓴다. 크롤러는
 * JavaScript를 실행하지 않아 런타임 `location`으로 대신할 수 없고, 상대 경로를 풀지 못하는
 * 수집기에서는 이미지가 빠진다. 그렇다고 사람이 스코프마다 도메인을 손으로 등록해야 하면
 * 그 등록이 빠진 배포가 조용히 상대 경로로 나간다.
 *
 * `VERCEL_PROJECT_PRODUCTION_URL`은 Vercel이 바로 이 용도로 노출하는 값이고 Preview 빌드에도
 * 들어 있다. Preview가 production origin을 가리키게 되지만, 카드 이미지는 어느 환경이든
 * 같은 브랜드 카드 한 장이라 가리키는 곳이 달라도 결과가 같다.
 *
 * 명시적으로 넣은 값이 항상 이긴다 — `loadEnv`는 `.env` 파일과 `process.env`의 `VITE_` 값을
 * 모두 보므로, 둘 중 하나라도 있으면 여기서 손대지 않는다.
 */
function fillSiteUrlFromVercel(mode: string): void {
  if (loadEnv(mode, process.cwd(), "VITE_").VITE_SITE_URL) return;

  const host = process.env.VERCEL_PROJECT_PRODUCTION_URL;
  if (!host) return;

  // 프로토콜은 빠져 있다.
  process.env.VITE_SITE_URL = `https://${host}`;
}

/**
 * 앱이 보여주는 버전. 사람이 번호를 매기지 않고 빌드한 커밋과 시각으로 대신한다(기능 명세 §15.12).
 *
 * Vercel 빌드는 커밋을 환경 변수로 넣어 준다. 얕은 clone이라 `git`에 기대지 않고 그 값을 먼저 쓰며,
 * 로컬 빌드에서만 `git`으로 읽는다. 둘 다 없으면 커밋 없이 시각만 남긴다.
 */
function readBuildCommit(): string | null {
  const fromVercel = process.env.VERCEL_GIT_COMMIT_SHA;
  if (fromVercel) return fromVercel.slice(0, 7);
  try {
    return execSync("git rev-parse --short=7 HEAD", {
      stdio: ["ignore", "pipe", "ignore"],
    })
      .toString()
      .trim();
  } catch {
    return null;
  }
}

export default defineConfig(({ mode }) => {
  fillSiteUrlFromVercel(mode);

  return {
    define: {
      __APP_BUILD__: JSON.stringify({
        commit: readBuildCommit(),
        builtAt: new Date().toISOString(),
      }),
    },
    plugins: [
      tailwindcss(),
      reactRouter(),
      viteStaticCopy({
        targets: ["cmaps", "iccs", "standard_fonts", "wasm"].map(
          (directory) => ({
            src: `node_modules/pdfjs-dist/${directory}/*`,
            dest: `pdf-preview/${directory}`,
            rename: { stripBase: true },
          }),
        ),
      }),
    ],
    resolve: {
      tsconfigPaths: true,
    },
    // The SPA prerender imports the root graph in Node, which resolves
    // workbox-window to its UMD build without named exports. Bundle its ESM.
    ssr: {
      noExternal: ["workbox-window"],
    },
  };
});

// The service worker is NOT generated here. React Router's SPA build runs as
// several Vite environments and writes build/client/index.html in a prerender
// pass that finishes after every plugin's `closeBundle` hook, so vite-plugin-pwa
// globs an empty directory (vite-pwa/vite-plugin-pwa#809). `scripts/build-sw.mjs`
// runs workbox-build against the finished output instead — see `pnpm run build`.
