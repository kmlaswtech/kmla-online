import { execSync } from "node:child_process";

import { reactRouter } from "@react-router/dev/vite";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig, loadEnv, type Rolldown } from "vite";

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

/** 로그인 화면이 정적으로 부르는 모듈. 로그인 전에 앱 전체의 공용 코드를 받지 않게 따로 묶는다. */
const LOGIN_ENTRIES =
  /\/app\/(root|entry\.client|routes\/auth\/login)\.tsx(\?|$)/;

/** 로그인 화면이 쓰는 모듈이면 `base`, 아니면 이 묶음에서 뺀다. */
function loginChunkName() {
  const loginModules = new Map<string, boolean>();

  return (
    id: string,
    context: { getModuleInfo: (id: string) => Rolldown.ModuleInfo | null },
  ): string | null => {
    const known = loginModules.get(id);
    if (known !== undefined) return known ? "base" : null;

    const seen = new Set([id]);
    let usedByLogin = false;
    for (const current of seen) {
      if (LOGIN_ENTRIES.test(current) || loginModules.get(current)) {
        usedByLogin = true;
        break;
      }
      for (const importer of context.getModuleInfo(current)?.importers ?? []) {
        seen.add(importer);
      }
    }
    if (usedByLogin) loginModules.set(id, true);
    // 끝까지 올라가도 없었으면 지나온 모듈도 모두 로그인 화면과 무관하다.
    else for (const current of seen) loginModules.set(current, false);
    return usedByLogin ? "base" : null;
  };
}

/**
 * 여러 화면이 함께 쓰는 모듈을 큰 파일 몇 개로 합친다. 서비스 워커는 설치하거나 업데이트할 때 바뀐 파일을
 * 모두 받고, 호스팅은 파일마다 요청 하나로 센다. 작은 파일이 많으면 설치된 앱이 캐시에서 하나씩 꺼내는
 * 시간도 첫 화면을 늦춘다.
 */
const sharedChunkGroups = () => [
  { name: loginChunkName(), minShareCount: 2, priority: 2 },
  { name: "shared", minShareCount: 5, priority: 1 },
  // 몇 화면만 함께 쓰는 모듈은 쓰는 화면이 비슷한 것끼리 20 kB 안팎으로 묶는다. 하나로 다 합치면 홈이
  // 쓰지 않는 코드까지 읽는다.
  {
    name: "part",
    minShareCount: 2,
    entriesAware: true,
    entriesAwareMergeThreshold: 20_000,
  },
];

export default defineConfig(({ mode }) => {
  fillSiteUrlFromVercel(mode);

  return {
    define: {
      __APP_BUILD__: JSON.stringify({
        commit: readBuildCommit(),
        builtAt: new Date().toISOString(),
      }),
    },
    plugins: [tailwindcss(), reactRouter()],
    environments: {
      client: {
        build: {
          rolldownOptions: {
            output: {
              codeSplitting: {
                groups: sharedChunkGroups(),
              },
            },
          },
        },
      },
    },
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
