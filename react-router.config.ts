import type { Config } from "@react-router/dev/config";

export default {
  // SPA mode: no runtime server. React Router still renders the root route at
  // build time to emit build/client/index.html, so the root route must stay
  // SSR-safe (no `window` access during the initial render).
  // Data loading lives in `clientLoader` / `clientAction`; authorization is
  // enforced by Supabase RLS, not by a server middleware.
  ssr: false,
  // 라우트를 로더·액션·화면 파일로 나누지 않는다. 서비스 워커가 설치와 업데이트 때 모든 파일을 받으므로
  // 파일 수가 곧 호스팅 요청 수다. 홈 데이터는 앱 코드보다 먼저 요청해 나누는 이득도 작다.
  splitRouteModules: false,
} satisfies Config;
