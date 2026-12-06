import type { OfficialGroupEligibilityValues } from "~/features/groups/model/types";
import { sqlNull } from "~/shared/supabase/rpc";

/** 가입 대상 RPC 인자. 고른 종류가 쓰지 않는 목록은 `null`로 보낸다(§7.1). */
export function eligibilityArgs(values: OfficialGroupEligibilityValues) {
  return {
    p_eligibility: values.eligibility,
    p_eligible_profile_types: sqlNull(
      values.eligibility === "profile_types" ? values.profileTypes : null,
    ),
    p_eligible_cohorts: sqlNull(
      values.eligibility === "cohorts" ? values.cohorts : null,
    ),
  };
}
