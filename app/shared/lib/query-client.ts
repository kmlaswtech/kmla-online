import { MutationCache, QueryCache, QueryClient } from "@tanstack/react-query";

import {
  isClientIncompatibilityError,
  requestClientCompatCheck,
} from "~/shared/lib/client-compat";

/** 서버가 이 빌드가 아는 함수·열을 잃었으면 필수 업데이트 확인을 바로 다시 한다(기능 명세 §3.7). */
function checkCompatibilityOnError(error: unknown) {
  if (isClientIncompatibilityError(error)) requestClientCompatCheck();
}

let queryClient: QueryClient | undefined;

export function getQueryClient() {
  queryClient ??= new QueryClient({
    queryCache: new QueryCache({ onError: checkCompatibilityOnError }),
    mutationCache: new MutationCache({ onError: checkCompatibilityOnError }),
    defaultOptions: {
      queries: {
        gcTime: 10 * 60 * 1000,
        retry: 1,
        refetchOnWindowFocus: false,
      },
      mutations: {
        retry: 0,
      },
    },
  });

  return queryClient;
}

export function resetQueryClientForTests() {
  queryClient?.clear();
  queryClient = undefined;
}
