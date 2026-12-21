import { useTheme } from "next-themes";
import { useEffect } from "react";

// app.css의 `--background`(라이트 oklch(1 0 0), 다크 #18191a)를 hex로 옮긴 값.
// Android는 이 색의 밝기로 상태바 아이콘 색을 정한다. 값이 없으면 OS 다크 모드를 따라가
// 라이트 앱 위에 흰 아이콘이 그려진다.
const THEME_COLORS = { light: "#ffffff", dark: "#18191a" } as const;

// next-themes가 테마를 저장하는 키(기본값)와 같다. 고른 적이 없거나 `system`이면 OS 설정을 따른다.
// 저장소가 막혀 있어도 OS 설정으로 정한다.
const INIT_THEME_COLOR = `(() => {
  let theme;
  try { theme = localStorage.getItem("theme"); } catch {}
  if (theme !== "light" && theme !== "dark") {
    theme = matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  }
  if (theme === "dark") {
    document.querySelector('meta[name="theme-color"]').content = "${THEME_COLORS.dark}";
  }
})();`;

/**
 * 정적 문서에는 라이트 값을 두고, 바로 뒤의 스크립트가 첫 페인트 전에 앱 테마로 맞춘다 — 하이드레이션을
 * 기다리면 다크 화면 위에 라이트 상태바가 잠깐 보인다. `media` 분기는 앱 설정이 아니라 OS 설정만
 * 따르므로 쓰지 않는다.
 */
export function ThemeColorMeta() {
  return (
    <>
      {/* 빈 itemProp은 React의 metadata 끌어올리기와 content 맞추기에서 뺀다. 스크립트가 하이드레이션
          전에 content를 바꾸므로 그 노드를 그대로 이어받아야 한다. */}
      <meta
        name="theme-color"
        content={THEME_COLORS.light}
        itemProp=""
        suppressHydrationWarning
      />
      <script dangerouslySetInnerHTML={{ __html: INIT_THEME_COLOR }} />
    </>
  );
}

export function ThemeColorSync() {
  const { resolvedTheme } = useTheme();

  useEffect(() => {
    const meta = document.querySelector('meta[name="theme-color"]');
    if (!meta) return;
    const dark = resolvedTheme === "dark";
    // 갤럭시 Chrome 설치 앱은 값이 바뀔 때만 아이콘 대비를 다시 계산했다. 정적 값과 같은
    // 라이트로 켜면 흰 아이콘이 남으므로, 반대 색을 거쳐 변화로 인식시킨다.
    meta.setAttribute("content", dark ? THEME_COLORS.light : THEME_COLORS.dark);
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() =>
        meta.setAttribute(
          "content",
          dark ? THEME_COLORS.dark : THEME_COLORS.light,
        ),
      );
    });
    return () => cancelAnimationFrame(frame);
  }, [resolvedTheme]);

  return null;
}
