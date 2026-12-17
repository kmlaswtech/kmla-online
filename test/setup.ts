import "@testing-library/jest-dom/vitest";

// Vitest runs with `globals: false`, so there is no global `afterEach` at the
// time @testing-library/react is imported and its auto-cleanup never registers.
// eslint-disable-next-line testing-library/no-manual-cleanup
import { cleanup } from "@testing-library/react";
import { afterEach, vi } from "vitest";
import { resetQueryClientForTests } from "~/shared/lib/query-client";

afterEach(() => {
  cleanup();
  resetQueryClientForTests();
  vi.restoreAllMocks();
});

/* eslint-disable @typescript-eslint/no-empty-function --
   The stubs below exist only to satisfy `instanceof`-style feature checks;
   empty bodies are the whole point. */

// jsdom의 구현은 창 폭(1024px)으로 실제 판정해 테스트가 기본으로 데스크톱 화면이 된다. 기본은 어떤
// 조건에도 맞지 않는 화면으로 두고, 넓은 화면이나 터치가 필요한 테스트가 직접 바꾼다.
window.matchMedia = (query: string) => ({
  matches: false,
  media: query,
  onchange: null,
  addEventListener: () => {},
  removeEventListener: () => {},
  addListener: () => {},
  removeListener: () => {},
  dispatchEvent: () => false,
});

// jsdom은 레이아웃을 계산하지 않아 스크롤 관련 메서드를 아예 구현하지 않는다. 이미지 뷰어의
// 필름스트립처럼 활성 항목을 화면 안으로 밀어 넣는 코드는 이것이 없으면 마운트 중에 죽는다.
if (!Element.prototype.scrollIntoView) {
  Element.prototype.scrollIntoView = () => {};
}

if (!Element.prototype.scrollTo) {
  Element.prototype.scrollTo = () => {};
}

// 포인터 캡처는 jsdom의 구현을 쓰지 않는다. 그 구현은 실제로 눌린 포인터만 받는데, 합성한
// pointerdown은 포인터를 활성으로 만들지 않아 끌기 테스트가 첫 동작에서 NotFoundError로 죽는다.
Element.prototype.setPointerCapture = () => {};
Element.prototype.releasePointerCapture = () => {};
Element.prototype.hasPointerCapture = () => false;

if (!globalThis.ResizeObserver) {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

/* eslint-enable @typescript-eslint/no-empty-function */
