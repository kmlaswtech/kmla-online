/**
 * 첫 화면이 쓸 RPC를 앱 코드보다 먼저 보낸다.
 *
 * 그대로 두면 요청은 JS를 다 읽고 실행한 뒤에야 나간다. `<head>`의 작은 스크립트가 저장된 세션으로 같은
 * 요청을 먼저 띄워 두고, Supabase client의 `fetch`가 주소·본문·토큰이 모두 같은 첫 요청에 그 응답을
 * 넘긴다. 하나라도 다르면 평소대로 새로 요청하므로, 여기서 실패해도 앱이 느려질 뿐이다.
 *
 * 한 시간 넘게 닫아 둔 앱은 토큰이 만료돼 있다. 그때는 갱신 요청을 먼저 보내고 새 토큰으로 RPC를 잇는다.
 * 갱신 응답도 auth-js에 그대로 넘기므로 세션을 저장하고 판정하는 일은 여전히 auth-js가 한다. 응답을
 * 넘기기 전에 앱이 닫혀도, Supabase는 방금 쓴 refresh token을 다시 받아 준다.
 */

/** RPC 응답을 이보다 늦게 집으면 낡았을 수 있어 새로 요청한다. */
const EARLY_RPC_TTL_MS = 10_000;

/** auth-js가 저장된 토큰을 갱신하기 시작하는 만료 전 여유(`EXPIRY_MARGIN_MS`). */
const AUTH_EXPIRY_MARGIN_MS = 90_000;

interface EarlyRequests {
  startedAt: number;
  /** RPC를 보낸 토큰. 갱신이 실패하면 `null`. */
  authorization: Promise<string | null>;
  rpcs: Partial<Record<string, Promise<Response>>>;
  refresh: { url: string; body: string; response: Promise<Response> } | null;
}

declare global {
  interface Window {
    __earlyRpc?: EarlyRequests;
  }
}

interface ScriptConfig {
  path: string;
  key: string;
  storageKey: string;
  refreshUrl: string;
  rpcUrls: string[];
  margin: number;
}

/**
 * 문자열로 바뀌어 `<head>`에서 첫 페인트 전에 돈다. 바깥 값을 참조하면 안 된다. 만료가 여유 바로 앞이면 앱이
 * 켜질 때쯤 auth-js가 갱신할 수도 있어 보내지 않는다.
 */
const SCRIPT = `(function(c){try{
if(location.pathname!==c.path)return;
var s=JSON.parse(localStorage.getItem(c.storageKey)||"null");
if(!s||!s.access_token||!s.refresh_token||!s.expires_at)return;
var left=s.expires_at*1000-Date.now()-c.margin,token,refresh=null;
if(left>15000)token=Promise.resolve(s.access_token);
else if(left<0){
var body=JSON.stringify({refresh_token:s.refresh_token});
var res=fetch(c.refreshUrl,{method:"POST",body:body,headers:{apikey:c.key,"Content-Type":"application/json;charset=UTF-8","X-Supabase-Api-Version":"2024-01-01"}});
refresh={url:c.refreshUrl,body:body,response:res};
token=res.then(function(r){if(!r.ok)throw 0;return r.clone().json()}).then(function(j){if(!j.access_token)throw 0;return j.access_token})
}else return;
var rpcs={};
c.rpcUrls.forEach(function(u){
rpcs[u]=token.then(function(t){return fetch(u,{method:"POST",body:"{}",headers:{apikey:c.key,Authorization:"Bearer "+t,"Content-Type":"application/json","Content-Profile":"public"}})});
rpcs[u].catch(function(){})});
window.__earlyRpc={startedAt:Date.now(),rpcs:rpcs,refresh:refresh,authorization:token.then(function(t){return "Bearer "+t},function(){return null})}
}catch(_){}})`.replaceAll("\n", "");

/**
 * `path`로 앱을 열었을 때 인자 없는 RPC들을 미리 보낸다. 프리렌더되는 `<head>`에 그리므로 값은 모두 빌드
 * 시점에 정해진다. 환경 변수가 없는 빌드에서는 아무것도 그리지 않는다.
 */
export function EarlyRpcScript({
  path,
  rpcs,
  storageKey,
}: {
  path: string;
  rpcs: readonly string[];
  /** 세션이 담긴 `localStorage` 키. */
  storageKey: (supabaseUrl: string) => string;
}) {
  const url = import.meta.env.VITE_SUPABASE_URL?.replace(/\/+$/, "");
  const key = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY;
  if (!url || !key) return null;

  const config: ScriptConfig = {
    path,
    key,
    storageKey: storageKey(url),
    refreshUrl: `${url}/auth/v1/token?grant_type=refresh_token`,
    rpcUrls: rpcs.map((name) => `${url}/rest/v1/rpc/${name}`),
    margin: AUTH_EXPIRY_MARGIN_MS,
  };
  const json = JSON.stringify(config).replaceAll("<", "\\u003c");

  return <script dangerouslySetInnerHTML={{ __html: `${SCRIPT}(${json})` }} />;
}

/** 이 요청과 똑같이 먼저 보낸 것이 있으면 꺼낸다. 응답 본문은 한 번만 읽을 수 있어 꺼내면 지운다. */
async function takeEarlyResponse(
  url: string,
  init: RequestInit,
): Promise<Response | null> {
  const early = window.__earlyRpc;
  if (!early || init.method !== "POST") return null;

  const { refresh } = early;
  if (refresh && refresh.url === url && refresh.body === init.body) {
    // 이 refresh token은 이미 쓰였으므로 늦게 집어도 이 응답을 쓴다.
    early.refresh = null;
    return refresh.response;
  }

  const response = early.rpcs[url];
  if (response === undefined || init.body !== "{}") return null;
  delete early.rpcs[url];

  const authorization = new Headers(init.headers).get("Authorization");
  if (authorization !== (await early.authorization)) return null;
  if (Date.now() - early.startedAt > EARLY_RPC_TTL_MS) return null;
  return response;
}

/** 먼저 보낸 요청이면 그 응답을 넘기고, 아니거나 그 요청이 실패했으면 평소처럼 요청한다. */
export const fetchWithEarlyRpc: typeof fetch = async (input, init) => {
  if (typeof input === "string" && init) {
    const response = await takeEarlyResponse(input, init).catch(() => null);
    if (response) return response;
  }
  return fetch(input, init);
};
