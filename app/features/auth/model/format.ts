export function readErrorCode(error: unknown): string {
  return typeof error === "object" && error && "code" in error
    ? String(error.code)
    : "";
}

/** 인증을 안 끝낸 계정의 로그인 실패. 로그인 화면이 가입 화면으로 이어 주는 데 쓴다. */
export function isEmailNotConfirmedError(error: unknown): boolean {
  return readErrorCode(error) === "email_not_confirmed";
}

/**
 * 호스팅 Auth가 메일을 받을 수 없다고 본 주소. 로컬 Auth가 받아 준 주소(예: example.com)도
 * 배포 환경에서는 여기 걸릴 수 있다.
 */
export function isInvalidEmailAddressError(error: unknown): boolean {
  return readErrorCode(error) === "email_address_invalid";
}

export const DUPLICATE_STUDENT_NUMBER_MESSAGE =
  "이미 등록된 학번입니다. 학번을 확인하고, 맞다면 관리자에게 문의해 주세요.";

/**
 * 다른 프로필이 이미 쓰는 학번으로 제출했다. 클라이언트는 다른 사람의 학번을 볼 수 없어
 * 미리 막지 못하고, `profiles_student_number_key`의 unique 위반으로만 알 수 있다.
 */
export function isDuplicateStudentNumberError(error: unknown): boolean {
  return (
    readErrorCode(error) === "23505" &&
    typeof error === "object" &&
    error !== null &&
    "message" in error &&
    String(error.message).includes("profiles_student_number_key")
  );
}

/** Supabase auth 에러를 문구로 바꾼다. 출력이 화면이라 `data/`가 아닌 여기에 두고 client 대역 없이 테스트한다. */
/**
 * 프로필 제출이나 동의 기록에 보낸 이용약관 판이 DB가 시행 중으로 아는 판과 다르다. 화면이 옛
 * 빌드라 다시 시도해도 같은 판을 보내므로 새로고침해야 풀린다.
 */
function isOutdatedTermsError(error: unknown): boolean {
  return (
    readErrorCode(error) === "22023" &&
    typeof error === "object" &&
    error !== null &&
    "message" in error &&
    String(error.message).includes("current terms agreement required")
  );
}

/**
 * 졸업한 기수를 재학생으로 신청했다. 재학 기수는 오늘 날짜로 정해지므로 서버만 판정한다. 다시 제출해도
 * 같으므로 사용자 유형을 졸업생으로 고쳐야 한다.
 */
export function isGraduatedCohortError(error: unknown): boolean {
  return (
    readErrorCode(error) === "22023" &&
    typeof error === "object" &&
    error !== null &&
    "message" in error &&
    String(error.message).includes("graduated cohort cannot apply as student")
  );
}

export function getAuthErrorMessage(error: unknown): string {
  const code = readErrorCode(error);

  if (isOutdatedTermsError(error)) {
    return "앱이 새 버전으로 바뀌었어요. 새로고침한 뒤 다시 시도해 주세요.";
  }

  if (isGraduatedCohortError(error)) {
    return "이미 졸업한 기수입니다. 사용자 유형을 졸업생으로 바꿔 신청해 주세요.";
  }

  if (code === "invalid_credentials") {
    return "이메일 또는 비밀번호가 올바르지 않습니다.";
  }
  if (code === "email_not_confirmed") {
    return "이메일 인증이 끝나지 않은 계정이에요. 같은 이메일로 다시 가입하면 인증 코드를 새로 보내 드려요.";
  }
  if (code === "email_address_invalid") {
    return "사용할 수 없는 이메일 주소입니다. 메일을 받을 수 있는 주소를 입력해 주세요.";
  }
  if (code === "user_already_exists" || code === "email_exists") {
    return "이미 가입된 이메일입니다.";
  }
  if (code === "otp_expired" || code === "otp_disabled") {
    return "인증 코드가 만료되었거나 올바르지 않습니다.";
  }
  if (code === "over_email_send_rate_limit") {
    return "인증 메일을 너무 자주 요청했습니다. 잠시 후 다시 시도해 주세요.";
  }
  if (code === "over_request_rate_limit") {
    return "요청이 너무 잦습니다. 잠시 후 다시 시도해 주세요.";
  }
  if (code === "reauthentication_needed") {
    return "본인 확인이 필요합니다. 인증 코드를 다시 받아 주세요.";
  }
  if (code === "reauthentication_not_valid") {
    return "인증 코드가 올바르지 않습니다. 메일을 다시 확인해 주세요.";
  }
  if (code === "same_password") {
    return "지금 쓰고 있는 비밀번호와 다른 비밀번호를 입력해 주세요.";
  }
  if (code === "weak_password") {
    return "비밀번호가 너무 단순합니다. 다른 비밀번호를 입력해 주세요.";
  }

  return "요청을 처리하지 못했습니다. 잠시 후 다시 시도해 주세요.";
}
