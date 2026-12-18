// build/client/index.html에 스크립트 CSP를 <meta>로 넣는다.
//
// 세션 토큰이 localStorage에 있어서, 본문 렌더링이 뚫려 스크립트가 끼어들면 계정을 통째로 빼앗긴다.
// 그때도 이 빌드가 만든 스크립트만 돌게 한다. 인라인 스크립트는 빌드마다 내용이 달라져 `vercel.json`에
// 해시를 적어 둘 수 없으므로 HTML과 함께 만든다. 오프라인 캐시에서 열려도 HTML과 정책이 어긋나지 않는다.
//
// index.html을 고치는 마지막 단계여야 하고, 바뀐 파일이 precache되도록 build-sw.mjs보다 먼저 돈다.
// `frame-ancestors`는 <meta>에서 무시되므로 `vercel.json`의 헤더에 있다.

import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const indexHtml = resolve(process.cwd(), "build/client/index.html");
const CHARSET = '<meta charSet="utf-8"/>';

function fail(message) {
  console.error(`[csp] ${message}`);
  process.exit(1);
}

const html = readFileSync(indexHtml, "utf8");

const scripts = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)];
const inline = scripts.filter(([, attributes]) => !/\ssrc=/.test(attributes));
if (inline.length === 0) fail("index.html has no inline script to allow.");

const hashes = new Set(
  inline.map(
    ([, , code]) =>
      `'sha256-${createHash("sha256").update(code).digest("base64")}'`,
  ),
);

const policy = [
  // 사진·동영상 변환 코덱이 WebAssembly다.
  `script-src 'self' 'wasm-unsafe-eval' ${[...hashes].join(" ")}`,
  // HEIC·GIF·AAC 변환 라이브러리가 blob 주소로 worker를 띄운다.
  "worker-src 'self' blob:",
  "base-uri 'none'",
].join("; ");

// 정책은 <meta> 뒤에 나오는 스크립트에만 걸리므로 모든 스크립트보다 앞에 둔다.
const at = html.indexOf(CHARSET);
if (at === -1 || at > scripts[0].index) {
  fail(`index.html must have ${CHARSET} before the first script.`);
}

const end = at + CHARSET.length;
writeFileSync(
  indexHtml,
  `${html.slice(0, end)}<meta http-equiv="Content-Security-Policy" content="${policy}"/>${html.slice(end)}`,
);

console.log(`[csp] allowed ${hashes.size} inline scripts in index.html`);
