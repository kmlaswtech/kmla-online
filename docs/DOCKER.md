# Supabase 개발·배포 환경 가이드

이 저장소를 clone한 개발자가 로컬 Supabase를 실행하고 dev/prod 환경을 구분하기 위한 가이드입니다.
DB 변경과 migration 검토 절차의 정본은 [Database workflow](../supabase/README.md)입니다.

---

## 1. 왜 필요한가

- 프로덕션 DB를 건드리지 않고 스키마 변경, 마이그레이션 실험, Auth 설정 변경 등을 안전하게 할 수 있음
- 팀 협업 환경과 유사한 워크플로우를 경험할 수 있음
- 선언적 schema와 검토된 migration을 로컬에서 재현하고 검증할 수 있음

---

## 2. 전제 조건

Node는 [`.nvmrc`](../.nvmrc)의 버전을, 패키지 매니저는 pnpm을 사용하고
[Docker Desktop](https://www.docker.com/products/docker-desktop/)을 실행합니다.
이 프로젝트의 로컬 개발 기준은 Docker Desktop이며 다른 컨테이너 런타임은 검증된 대안으로 안내하지 않습니다.

---

## 3. 저장소 CLI 준비

저장소 루트에서 의존성을 설치합니다. CLI는 devDependency이며 package script는 설치된 CLI를 사용합니다.

```bash
pnpm install
pnpm exec supabase --version
```

전역 CLI 대신 package script 또는 `pnpm exec supabase`를 사용합니다. CI는
`pnpm install --frozen-lockfile`로 `pnpm-lock.yaml`의 버전을 설치합니다. CLI를 업그레이드할 때는 manifest와 lockfile 변경을
함께 검토하고 [DB 검증 절차](../supabase/README.md#ddl-changes)를 수행합니다.

---

## 4. 로컬 Supabase 실행

```bash
cp .env.example .env.local
pnpm run db:start
```

기존 `.env.local`이 있으면 복사로 덮어쓰지 말고 §6의 로컬 값을 확인합니다.
저장소에 [supabase/config.toml](../supabase/config.toml), schema, migration이 이미 있으므로
`supabase init`은 실행하지 않습니다. init은 새 프로젝트를 만들 때 쓰는 명령입니다.
`db:start`가 출력한 API URL과 publishable key를 `.env.local`에 채운 뒤 다음을 실행합니다.

```bash
pnpm run db:types
pnpm run dev
```

`db:start` 실행이 완료되면 터미널에 Studio, API, Database, Auth Keys, Storage 등의 정보가 출력됩니다.
전체 서비스 URL 목록은 아래 **[9. 로컬 서비스 URL 한눈에 보기](#9-로컬-서비스-url-한눈에-보기)** 를 참고하세요.

> 출력되는 모든 값은 **로컬 전용**입니다. remote 프로젝트의 키와 혼동하지 마세요.

---

## 5. 원격 프로젝트 연결

dev(`trftjcieogrewqptgidd`)는 Vercel Preview, prod(`nvgtzkylunpefdvonioo`)는 Production을 받칩니다.

```bash
pnpm exec supabase login
pnpm run link:dev
```

링크는 dev에 둡니다. 첫 링크 시 DB 비밀번호를 묻고, 비워도 됩니다 (`SUPABASE_DB_PASSWORD`).

### 5.1 dev

dev 프로젝트에는 `dev`에 merge된 것만 올라갑니다. `dev` push가 들어오면
`.github/workflows/deploy-dev.yml`이 `ci.yml`의 검사를 돌리고, 통과하면 그 커밋의 migration,
모든 Edge Function, `dev` Vercel Preview를 순서대로 배포합니다. DB가 먼저이므로 Preview가
schema보다 앞서지 않습니다. 더 새 push가 있으면 오래된 실행은 배포를 건너뜁니다.

- PR 브랜치의 migration이나 함수를 dev에 직접 push하지 않습니다. merge되지 않은 버전이 dev
  history에 남으면 이후의 모든 push가 거부되고, 닫힌 PR의 DDL이 dev에 남습니다.
- PR이 추가하는 migration은 base 브랜치의 최신 버전보다 커야 하고, base에 이미 있는 migration은
  고치거나 지울 수 없습니다. CI의 `migrations` job(`scripts/check-migration-order.mjs`)이
  검사합니다. 실패하면 base를 rebase하고 `pnpm run db:diff`로 migration을 다시 만듭니다.
- 이 검사는 PR의 마지막 push 시점의 base를 봅니다. 그 사이 다른 PR이 먼저 merge되면 dev 배포의
  `db push`가 실패할 수 있습니다. 아직 배포되지 않은 그 migration의 버전을 새로 매기는 PR로
  고칩니다. `dev` branch protection에서 "Require branches to be up to date before merging"을
  켜면 merge 전에 막을 수 있습니다.

아래 수동 명령은 드리프트 확인과 장애 복구에만 쓰며, `dev` 브랜치 head에서 실행합니다.
`db:diff:dev`와 `db:push:dev`는 실행 전에 dev로 다시 링크하므로 현재 링크 상태와 무관합니다.
로컬 `db:*` 명령은 원격 링크를 바꾸지 않습니다. Function 시크릿은 workflow가 배포하지 않습니다.

```bash
git switch dev && git pull
pnpm run db:diff:dev      # 드리프트 확인
pnpm run db:push:dev
pnpm run fn:deploy:dev
pnpm run fn:secrets:dev
```

필요한 `Development` Environment 설정은 [README의 환경 표](../README.md#환경-prod--dev)에 있습니다.

### 5.2 prod

`main` push가 들어오면 `.github/workflows/release.yml`이 `ci.yml`의 검사를 먼저 돌리고, 통과하면
곧바로 migration, 모든 Edge Function, Vercel Production을 순서대로 배포합니다. 별도의 승인 단계는
없습니다. `main`에는 저장소 admin만 merge할 수 있으므로(`Main admins only` ruleset) release PR을
merge하는 것이 곧 prod 배포 결정입니다. `Production` Environment의 승인 대기는 merge 권한과 같은
사람에게 같은 결정을 한 번 더 묻는 것이라 없앴습니다. 대신 배포 전에 필요한 일(prod 시크릿 등)은
merge 전에 끝냅니다. `Production` Environment는 prod 시크릿을 담고 배포 브랜치를 `main`으로
제한하는 데만 씁니다. 필요한 secret/variable과 ruleset은 [README의 환경 표](../README.md#환경-prod--dev)에
있습니다.
에이전트는 `main`에 merge하거나 prod에 쓰지 않으며 dev 검증 결과를 사용자에게 전달합니다.
일반 배포에서는 수동 prod push로 이 절차를 우회하지 않습니다.
`dev` → `main` 릴리즈 PR은 [§5.5](#55-릴리즈-대기-목록과-릴리즈-pr)의 `/release`로 만듭니다.

첫 릴리즈 PR을 merge하기 전에는 운영 DB를 백업하고 migration history와 실제 스키마가 저장소와 정렬되었는지
확인합니다. 기존 스키마의 버전을 검증 없이 `migration repair`로 일괄 등록하지 않습니다.
Function/Vault 시크릿과 Auth URL은 릴리스 workflow가 변경하지 않습니다.

> ⚠️ 원격 push에 `--include-seed` 금지 (`seed.sql`은 `auth.users`에 직접 insert),
> `supabase config push` 금지 (`config.toml`의 `site_url`이 로컬 값).

### 5.3 원격 프로젝트를 새로 만들었을 때

마이그레이션이 담지 않는 것 네 가지를 따로 채웁니다.

1. Edge Function 시크릿 — [supabase/.env.example](../supabase/.env.example) 참고
2. Vault 시크릿 — [Remote project secrets](../supabase/README.md#remote-project-secrets)
3. Auth URL 설정 — Dashboard
4. OAuth 서버와 Custom Access Token Hook — Dashboard, migration을 push한 뒤에 켭니다([Remote project secrets](../supabase/README.md#remote-project-secrets))

그 다음 [원격 최초 관리자 설정](../supabase/REMOTE_ADMIN_SETUP.md)을 따릅니다.

### 5.4 PR Preview

`dev` 대상 PR마다 `.github/workflows/preview.yml`이 Vercel Preview를 배포합니다. Preview는 dev
프로젝트에 붙고, URL은 vercel[bot] 코멘트에 나옵니다. API로 만든 배포에도 vercel[bot]이 코멘트를
남기는 것은 #420에서 확인했고, Vercel 프로젝트의 GitHub 코멘트 설정을 끄면 사라집니다. Preview를
건너뛰거나 배포에 실패하면 `preview.yml`이 따로 코멘트를 남기고, 이후 Preview가 배포되면 그
코멘트를 지웁니다. 건너뛴 PR에 vercel[bot] 코멘트가 남아 있다면 이전 커밋의 Preview입니다.

- PR이 `supabase/migrations/`, `supabase/schemas/`, `supabase/functions/`,
  `supabase/config.toml` 중 하나라도 바꾸면 Preview를 배포하지 않습니다. 대신 `local-review`
  라벨과 안내 코멘트를 남깁니다. 이런 변경은 merge된 뒤에야 dev에 배포되므로 그 전의 Preview는
  옛 schema에 붙기 때문입니다. 리뷰는 [§10](#10-pr-로컬-리뷰)의 절차로 로컬에서 합니다.
- workflow는 `pull_request_target`으로 실행되므로, PR의 base와 관계없이 기본 브랜치(`main`)에
  있는 정의와 스크립트가 쓰이고 PR 코드는 체크아웃하지 않습니다. PR 커밋은 Vercel이 자체
  서버에서 빌드합니다. 그래서 `preview.yml`과 `scripts/release/`를 바꾼 내용은 `main`에 릴리스된
  뒤부터 적용됩니다.
- GitHub은 2026-12-02부터 public 저장소의 `pull_request_target`을 기본으로 막습니다. 저장소
  Settings → Actions → Policies의 "Allow Preview pull_request_target" 정책이
  `.github/workflows/preview.yml`에만 이 이벤트를 허용합니다. 정책이 없어지면 PR Preview,
  `local-review` 라벨, 코멘트가 모두 멈춥니다. 다른 workflow에는 `pull_request_target`을 쓰지 않으며,
  이 workflow의 경로나 이름을 바꾸면 정책의 대상 경로도 함께 바꿉니다.
- fork PR에는 Preview가 없습니다. Vercel이 외부 코드를 팀 도메인에서 Preview 변수로 빌드하게 되기
  때문입니다. 대신 저장소 브랜치로 다시 열거나 로컬에서 리뷰하라는 코멘트를 한 번 남깁니다.
  저장소 쓰기 권한이 있으면 fork 대신 이 저장소에 브랜치를 push합니다.
- `main` 대상 PR(릴리스)에는 Preview가 없습니다. 같은 커밋이 이미 `dev` Preview에 있습니다.

### 5.5 릴리즈 대기 목록과 릴리즈 PR

`.github/workflows/release-dashboard.yml`이 릴리즈 전후의 정리를 맡습니다. 배포와 승인은
§5.2의 `release.yml`이 그대로 하고, 이 workflow는 목록·PR·태그·이슈만 만듭니다.

근거: [ADR-0002](adr/0002-release-dashboard-and-calver.md), [ADR-0003](adr/0003-generate-release-notices.md)

| 시점                                                         | 하는 일                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `dev` 배포나 `release.yml`이 끝날 때, `/release`를 처리한 뒤 | `release-dashboard` 라벨의 고정 이슈 "릴리즈 대기 목록"을 다시 씁니다. 이 workflow가 연 릴리즈 PR이 있으면 그 본문도 갱신합니다. 이 둘을 쓰는 job은 하나이고 모든 실행이 한 concurrency group을 쓰므로, 갱신이 서로 덮어쓰지 않습니다.                                                                                                                                                                                   |
| 그 이슈에 `/release` 댓글                                    | 저장소 admin인지와 `dev` head 배포 성공을 확인한 뒤 `dev` → `main` PR을 만들고 결과를 댓글로 남깁니다. 확인하는 사이 `dev`가 움직여 다른 커밋이 PR에 들어갔다면 댓글로 알립니다. 이미 열려 있으면 다시 쓰지 않고 그 PR과 `dev` head 배포 상태만 알립니다. 열린 PR은 head가 `dev`를 따라가고 본문은 `dev` 배포마다 갱신되기 때문입니다. 배포 없이 원본 PR 본문만 고쳤다면 Actions 탭에서 workflow를 실행해 다시 그립니다. |
| `release.yml` 성공 후                                        | 이번 릴리즈의 변경으로 사용자 공지 초안을 생성하고, 배포된 커밋에 CalVer 태그와 GitHub Release를 만든 뒤, 공지 초안이나 할 일이 있으면 `release-follow-up` 라벨의 체크리스트 이슈를 엽니다. 단계마다 이미 있으면 건너뛰므로, 실패한 job을 다시 실행하면 빠진 단계만 채웁니다.                                                                                                                                            |

- 대기 목록은 `main`이 아니라 마지막 릴리즈 태그와 `dev`를 비교합니다. 태그는 prod 배포가 성공한
  커밋에만 생기므로, 릴리즈 PR을 merge했지만 배포가 아직 끝나지 않았거나 실패한 변경은 목록에서
  사라지지 않고 "prod 배포 대기"로 따로 보입니다. 이 절은 `main` head의 `release.yml` 실행을 보고
  배포 중, 실패, 배포 후 태그 생성 중을 구분해 적습니다. 실패한 변경은 `release.yml`을 다시 실행하거나
  다음 릴리즈 PR과 함께 나갑니다. 릴리즈 노트와 체크리스트도 직전 태그 이후의 변경을 모두 담습니다.
  첫 태그가 생기기 전에는 `main...dev`를 쓰고, 첫 릴리즈의 노트는 그 merge commit의 첫 parent(merge
  전 `main`)와 비교해 만듭니다.
- 변경 목록은 `dev`의 squash 커밋을 PR로 되짚어 만듭니다. PR 없이 `dev`에 들어간 커밋은 따로
  표시됩니다. 배포 영향(DB, Edge Function, `VITE_*` 변수, Function 시크릿, `config.toml`)은 변경
  파일로 판단합니다.
- 할 일은 각 PR 본문의 `## 릴리즈` 절과 변경 파일에서 모읍니다. 릴리즈 workflow가 바꾸지
  않는 프로젝트별 설정(§5.3)이 여기에 해당합니다. 승인 전에 필요한 일은 릴리즈 PR 본문을 보고 먼저
  끝냅니다.
- 사용자 공지는 PR에서 모으지 않고 릴리즈 후 생성합니다. 작성자마다 판단이 달라 버그 수정이나 UI
  변경이 빠지기 쉬웠기 때문입니다. `notice` job이 직전 태그 이후 PR의 제목과 `## 왜`·`## 바뀌는 동작`
  절, PR 없이 들어간 커밋의 메시지를 Gemini에 넘기고, 체크리스트 이슈 맨 위에 초안을 마크다운 원문
  코드 블록으로 넣습니다. 사람이 다듬어 게시합니다.
  - 프롬프트는 `scripts/release/notice-prompt.md`입니다. 지시는 system instruction으로, 변경 사항은
    user 메시지로 나눠 PR 본문이 지시로 읽히지 않게 합니다.
  - 모델이 `없음`을 돌려주면 "공지할 변화가 없습니다"만 적고, 할 일도 없으면 이슈를 열지 않습니다.
  - 생성이 실패해도(키 누락, 할당량, GitHub·Gemini 오류) 태그와 체크리스트는 만들고, 직접 작성하라는
    항목과 실행 기록 링크를 남깁니다. 체크리스트가 이미 있으면 모델을 부르지 않습니다.
  - 초안이 비교한 직전 릴리즈가 `publish`의 것과 다르면 초안을 쓰지 않고 직접 작성 항목을 남깁니다.
    앞 릴리즈의 태그가 생기기 전에 다음 릴리즈의 초안을 만들면 앞 릴리즈 변경까지 담기기 때문입니다.
  - 키는 App 키와 분리된 `Release notice` Environment에 있습니다 ([README의 환경 표](../README.md#환경-prod--dev)).
    모델은 Variable `GEMINI_MODEL`이라 코드 릴리즈 없이 바꿀 수 있습니다. 쉼표로 나눈 목록
    (`gemini-a,gemini-b`)이면 앞 모델부터 씁니다. 모델 뒤에 `:high`처럼 thinking 수준(`minimal`·
    `low`·`medium`·`high`·`xhigh`)을 붙이면 고정하고, 없으면 모델 기본값을 씁니다. 모델이 지원하는
    수준은 모델마다 다르고, 지원하지 않는 수준은 400으로 바로 실패합니다.
  - Gemini Interactions API를 `store: false`로 불러 입력을 Google 쪽에 보관하지 않습니다.
  - 503 같은 서버 오류, 408, 네트워크 실패는 같은 모델로 15초, 30초 기다리며 세 번까지 시도합니다.
    429도 같은 방식으로 다시 시도하되, `error.code`가 `quota_exceeded`(할당량 소진)면 바로 다음
    모델로 넘어갑니다. 요청 시간 초과(120초), 404(지원이 끝난 모델), 잘렸거나 읽을 수 없는 응답도
    다음 모델로 넘어가고, 요청·키 오류(400·401·403)와 설정 누락·잘못된 thinking 수준은 바로
    실패합니다.
  - 모델 호출 전체는 7분 안에서 끝냅니다. 기다리면 7분을 넘길 때는 기다리지 않고 다음 모델을
    시도합니다. 시도마다 실패 이유를 실행 기록에 한 줄로 남기고, 경고에는 마지막 이유를 적습니다.
  - 예전 템플릿의 `- 공지:` 줄은 읽지 않습니다.
- 본문은 자유 형식이라 관대하게 읽고, 놓친 것은 드러냅니다 (`scripts/release/plan.mjs`).

  | 본문                                           | 처리                                                                                        |
  | ---------------------------------------------- | ------------------------------------------------------------------------------------------- |
  | `## 릴리즈` 또는 `## 릴리스`                   | 다음 `##` 제목까지가 절입니다                                                               |
  | 목록 줄(`-`, `*`, `+`, `1.`), 들여쓴 하위 목록 | 한 줄이 한 할 일입니다. `할 일:` 접두어는 떼고, `공지:`로 시작하는 줄은 무시합니다          |
  | `[ ]`·`[x]` 체크박스                           | 떼고 읽습니다                                                                               |
  | 항목 아래 들여쓴 줄                            | 앞 항목에 이어 붙입니다                                                                     |
  | HTML 주석, 코드 블록                           | 무시합니다. 코드 블록 안의 `##`도 절을 끝내지 않습니다                                      |
  | 그 밖의 줄(목록이 아닌 문장, 소제목)           | 대기 목록과 릴리즈 PR에 "읽지 못한 줄"로 표시하고, 체크리스트 이슈에 확인 항목으로 남깁니다 |

  옮겨 적는 제목과 본문의 `@멘션`은 알림이 가지 않게, `Fixes #350` 같은 closing keyword는 릴리즈 PR이
  `main`에 merge될 때 이슈를 닫지 않게 바꿉니다. 코드 span 안은 그대로 둡니다. 코드 블록은 CommonMark처럼
  같은 문자로 된, 여는 것 이상 길이의 fence에서 닫힙니다.

- 태그는 한국 날짜의 `vYYYY.M.D`이고, 같은 날 두 번째 릴리즈부터 `.2`, `.3`을 붙입니다. 0을 채우지
  않아 semver 파서로도 읽힙니다. 실패한 릴리즈에는 태그가 생기지 않으므로 태그는 prod에
  나간 커밋만 가리킵니다.
- 릴리즈 PR은 GitHub App 토큰으로 엽니다. `GITHUB_TOKEN`이 연 PR에는 `ci.yml`이 돌지 않기
  때문입니다. App 키는 `Release automation` Environment에 있고, 권한 확인은 키가 없는 job이
  먼저 합니다. 필요한 설정은 [README의 환경 표](../README.md#환경-prod--dev)에 있습니다.
- `issue_comment`·`workflow_run`은 기본 브랜치의 workflow를 실행하므로 이 workflow와
  `scripts/release/`의 변경은 `main`에 릴리즈된 뒤부터 적용됩니다. 손으로 다시 그리려면 Actions 탭에서
  workflow를 실행합니다. 로컬에서는 쓰지 않고 본문만 확인할 수 있습니다.

  ```bash
  DRY_RUN=1 GITHUB_TOKEN=$(gh auth token) GITHUB_REPOSITORY=kmlaswtech/kmla-online \
    node scripts/release/release.mjs dashboard
  ```

  공지 초안은 배포된 커밋을 `RELEASED_SHA`로 주면 모델 입력을 출력하고, `GEMINI_API_KEY`와
  `GEMINI_MODEL`도 주면 초안까지 출력합니다.

  ```bash
  DRY_RUN=1 GITHUB_TOKEN=$(gh auth token) GITHUB_REPOSITORY=kmlaswtech/kmla-online \
    RELEASED_SHA=$(git rev-parse origin/main) node scripts/release/release.mjs notice
  ```

- 에이전트는 `/release` 댓글로 PR을 열 수는 있어도 릴리즈 PR을 merge하거나 `Production`을 승인하지
  않습니다.

---

## 6. 환경 변수 교체 (remote → local)

로컬 앱에는 remote 키 대신 로컬 스택의 URL과 키를 사용합니다. 환경을 바꿔도 remote 키 자체가
폐기되는 것은 아닙니다. 아래 명령어로 로컬 값을 확인하세요:

```bash
pnpm run db:status
```

`.env.local` 파일에서 다음 값을 교체합니다:

| 변수                            | remote 값                   | local 값                                            |
| ------------------------------- | --------------------------- | --------------------------------------------------- |
| `VITE_SUPABASE_URL`             | `https://<ref>.supabase.co` | `http://127.0.0.1:54621`                            |
| `VITE_SUPABASE_PUBLISHABLE_KEY` | remote publishable key      | `pnpm run db:status`에 표시된 local publishable key |

`service_role` 또는 secret key는 프런트엔드 설정이 아닙니다. `VITE_*`에는 절대 넣지 않습니다.
Edge Function 전용 값은 [supabase/.env.example](../supabase/.env.example)을 참고합니다.

> 로컬 `.env.local`은 항상 로컬 스택을 가리킵니다. 원격 값은 여기 넣지 않습니다 —
> 배포 환경의 값은 Vercel의 Production / Preview 환경변수로 관리합니다. `README.md`의
> [환경 (prod / dev)](../README.md#환경-prod--dev) 참고.

앱의 `.env.local`을 바꿨다면 실행 중인 Vite 개발 서버를 종료하고 다시 시작합니다.
Supabase 컨테이너를 재시작할 필요는 없습니다.

```bash
pnpm run dev
```

---

## 7. Studio 확인

[http://127.0.0.1:54623](http://127.0.0.1:54623) 에 접속하면 로컬 DB를 Studio에서 관리할 수 있습니다.

### DB 변경과 원격 드리프트

Studio에서 한 변경만 남기지 않습니다. DDL은 `supabase/schemas/`를 먼저 수정하고,
`pnpm run db:diff <name>`으로 migration 초안을 만든 뒤 전문 검토·로컬 적용·검증을 수행합니다.
전체 순서와 diff에 담기지 않는 변경은 [DB 가이드](../supabase/README.md#ddl-changes)를 따릅니다.

`db pull`은 원격 DB를 로컬에 적용하는 동기화 명령이 아닙니다. migration 파일을 만들고
선택에 따라 원격 migration history도 변경하므로 일반 개발·충돌 해결 절차에서 사용하지 않습니다.
원격에만 있는 변경을 받아야 한다면 먼저 대상 환경·migration history·실제 schema를 확인하고
담당자와 수용 범위를 결정한 뒤 선언적 원본과 migration을 함께 정렬합니다. 운영 DB의 baseline과
history 조정은 [원격 DB 절차](../supabase/README.md#remote-projects)의 별도 검토 대상입니다.

---

## 8. 자주 실수하는 지점

| 상황                  | 설명                                                                                               |
| --------------------- | -------------------------------------------------------------------------------------------------- |
| 원격 연결 실패        | 대상 project ref, 인증 토큰과 DB 비밀번호를 확인. 원격에 맞추려고 로컬 config를 자동 덮어쓰지 않음 |
| 로컬에서 auth가 안 됨 | Provider의 콜백 URL에`http://127.0.0.1:54621/auth/v1/callback`이 등록되었는지 확인                 |
| "Keys don't match"    | `.env.local`의 URL과 key가 같은 로컬 프로젝트 값인지 `pnpm run db:status`로 확인                   |
| Studio가 안 열림      | `pnpm run db:start`의 성공 여부와 Docker Desktop 실행 상태 확인                                    |
| migration 충돌        | 저장소 migration 이력과 schemas를 비교하고 DB 가이드에 따라 검토. `db pull`로 자동 해결하지 않음   |

---

## 9. 로컬 서비스 URL 한눈에 보기

`pnpm run db:start` 실행 후 접속할 수 있는 서비스입니다. 포트의 정본은
[supabase/config.toml](../supabase/config.toml)입니다.

| 구분 | 서비스                | URL                                                       |
| ---- | --------------------- | --------------------------------------------------------- |
| 🔧   | Studio                | http://127.0.0.1:54623                                    |
| 🔧   | Mailpit (이메일 확인) | http://127.0.0.1:54624                                    |
| 🌐   | Project URL           | http://127.0.0.1:54621                                    |
| 🌐   | REST API              | http://127.0.0.1:54621/rest/v1                            |
| 🌐   | GraphQL               | http://127.0.0.1:54621/graphql/v1                         |
| 🌐   | Edge Functions        | http://127.0.0.1:54621/functions/v1                       |
| ⛁    | Database (직접 연결)  | `postgresql://postgres:postgres@127.0.0.1:54622/postgres` |
| 📦   | Storage S3            | http://127.0.0.1:54621/storage/v1/s3                      |

> 인증 키는 `pnpm run db:status`로 확인하세요. 프런트엔드에는 publishable key만 사용합니다.
> 로컬 키는 실행할 때마다 달라질 수 있습니다. 절대 버전 관리에 포함하지 마세요.

---

## 10. PR 로컬 리뷰

`local-review` 라벨이 붙은 PR은 Preview 대신 로컬 스택에서 확인합니다. pgTAP, lint, advisors,
drift, chromium E2E는 CI가 같은 로컬 스택에서 이미 돌리므로, 로컬 리뷰는 화면과 사용 흐름에
집중합니다.

```bash
gh pr checkout <PR 번호>
pnpm install --frozen-lockfile
pnpm run db:start && pnpm run db:reset   # migration과 seed를 처음부터 적용
pnpm run dev
```

seed 계정은 [DB 가이드](../supabase/README.md)에 있습니다(예: `student@kmla.hs.kr` /
`password123`). Edge Function을 바꾼 PR은 `pnpm exec supabase functions serve`로 함수도 띄웁니다.

### 10.1 모바일과 PWA

Service Worker는 production 빌드에서만 등록됩니다. 앱 셸 캐시, 업데이트 안내, Web Push를 보려면
개발 서버 대신 빌드 결과를 띄웁니다.

```bash
pnpm run build && pnpm run preview --port 4173
```

브라우저는 `localhost`를 안전한 출처로 취급하므로 Service Worker와 Push가 동작합니다. 휴대폰에서
LAN IP(`http://192.168.x.x`)로 열면 안전하지 않은 출처라 동작하지 않고, 앱이 휴대폰 자신의
`127.0.0.1`에서 Supabase를 찾으므로 로그인도 실패합니다. 아래 방법은 기기에서도 `localhost`로
열기 때문에 `.env.local`을 바꾸지 않아도 됩니다.

| 방법                                        | 확인할 수 있는 것                                                                   |
| ------------------------------------------- | ----------------------------------------------------------------------------------- |
| Chrome DevTools 기기 모드 + Application     | 화면 크기, 터치, Service Worker 업데이트, 오프라인, Push 테스트 메시지, 저장소 정리 |
| Android 실기기(USB) 또는 Emulator           | 실제 Android Chrome: 설치, Service Worker, Push, 가상 키보드, 입력 보조 막대        |
| Xcode iOS Simulator                         | 실제 Mobile Safari: safe area, 키보드와 `visualViewport`, 홈 화면 추가              |
| Playwright `mobile-chrome`, `mobile-safari` | 자동 회귀. WebKit은 실제 iOS Safari가 아니므로 수동 확인을 대신하지 않음            |

**Android.** 기기의 `localhost`를 Mac으로 넘긴 뒤 기기 Chrome에서 `http://localhost:4173`을
엽니다. Mac Chrome의 `chrome://inspect`로 디버깅합니다. Emulator에서 Push를 보려면 Google Play가
포함된 시스템 이미지를 씁니다.

```bash
adb reverse tcp:4173 tcp:4173     # 앱
adb reverse tcp:54621 tcp:54621   # 로컬 Supabase API
```

**iOS.** Simulator의 `localhost`는 Mac이므로 Safari에서 `http://localhost:4173`을 바로 엽니다.
Mac Safari의 개발자 메뉴로 디버깅합니다. iOS 실기기에는 이런 포트 전달이 없으므로, 실기기와
iOS Web Push는 merge 후 `dev` Preview에서 확인합니다.

---

## 11. 참고 링크

- [Supabase Local Development 공식 문서](https://supabase.com/docs/guides/local-development)
- [Supabase CLI Reference](https://supabase.com/docs/reference/cli/introduction)
- [Supabase Auth — Social Login (Google)](https://supabase.com/docs/guides/auth/social-login/auth-google)
- [Supabase CLI GitHub Releases](https://github.com/supabase/cli/releases)
