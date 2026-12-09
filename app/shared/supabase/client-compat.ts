import { getSupabase } from "~/shared/supabase/client";

/**
 * 서버가 요구하는 최소 호환 번호(기능 명세 §3.7). 서비스 워커·청크 복구와 같은 앱 인프라라 공용
 * Supabase 인프라에 둔다. 로그인 전 화면에서도 부른다.
 */
export async function fetchMinClientVersion(): Promise<number> {
  const { data, error } = await getSupabase().rpc("get_min_client_version");
  if (error) throw error;
  return data;
}
