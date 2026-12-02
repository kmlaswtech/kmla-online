import { test as base } from "@playwright/test";

export { expect, type Locator, type Page } from "@playwright/test";

/**
 * 모든 E2E 테스트가 쓰는 `test`.
 *
 * Playwright의 WebKit은 서비스 워커가 등록된 페이지에서 `pushManager.getSubscription()`을 부르면
 * 페이지 프로세스가 종료된다. 앱 없이 빈 페이지에서도 재현되고 `catch`로 막을 수 없다(#392).
 * 로그인이 이 API를 부르므로 WebKit에서만 "구독 없음"으로 답한다. 서비스 워커를 통째로 막으면
 * 설치 테스트가 돌지 않는다. 그 대신 WebKit의 실제 구독 조회는 E2E가 검증하지 않는다.
 */
export const test = base.extend({
  context: async ({ context, browserName }, provide) => {
    // 모바일에서는 문서를 열고 5초 뒤 PWA 설치 안내가 떠 화면을 가린다.
    await context.addInitScript(() => {
      localStorage.setItem(
        "kmla-online:pwa-install-preference",
        JSON.stringify({ dismissCount: 0, installed: false, neverShow: true }),
      );
    });
    if (browserName === "webkit") {
      await context.addInitScript(() => {
        if ("PushManager" in window) {
          PushManager.prototype.getSubscription = () => Promise.resolve(null);
        }
      });
    }
    await provide(context);
  },
});

/**
 * API를 mock하는 테스트에 `test.use(mockedApi)`로 쓴다. Linux WebKit에서는 서비스 워커가 제어하는
 * 페이지의 요청이 `page.route`를 거치지 않고 실제 서버로 간다(#392).
 */
export const mockedApi: Parameters<typeof test.use>[0] = {
  serviceWorkers: async ({ browserName }, provide) => {
    await provide(browserName === "webkit" ? "block" : "allow");
  },
};
