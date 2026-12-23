# 알림 및 Web Push 기술 설계

이 문서는 알림 기능 명세를 구현하기 위한 데이터, 전달, 클라이언트 동기화와 보안 경계를 정의한다.
제품 동작의 정본은 [알림 기능 명세](functional-spec/notifications.md)이며, 수동 검증은
[알림 수동 인수 테스트](NOTIFICATION_MANUAL_TESTING.md)를 따른다.

## 1. 범위

현재 구현은 원본 기능이 이미 존재하는 다음 이벤트를 지원한다.

- 댓글, 답글, 게시물·댓글 반응, 그룹 게시물·댓글 멘션
- 타임라인 게시물 작성과 타임라인 당사자의 삭제
- 새 그룹 게시물
- 가입 요청, 승인, 거절, 역할, 소유권, 공식 그룹 자동 가입·가입 대상 이탈, 그룹 정책, 그룹 삭제
- 운영자의 게시물·댓글 삭제
- 익명 활동 제한과 제한 사유·만료 시각의 인앱 표시
- 가입 승인·차단·해제, 앱 관리자와 공강 관리자 권한 변경
- 관리자 선예약으로 종료된 장기 공강 예약
- 콕 찌르기(기능 명세 §14.14)
- 가입 승인·차단·해제 이메일

메시지 알림(§11)과 예약 리마인더는 원본 기능 도입 시 추가할 범위다. 비밀번호 변경·초기화의
보안 이메일은 이 알림 worker의 현재 지원 범위에 포함하지 않는다.
그룹 초대는 수신자를 지정하지 않는 공유 링크이므로 초대 알림을 만들지 않는다(기능 명세 §14.4).
노래방 참여자 알림은 현재 제공하지 않으며, 계정 탈퇴(기능 명세 §4.6) 완료 이메일도 보내지 않는다.
탈퇴한 계정에게는 새 알림을 만들지 않고, 탈퇴할 때 받은 알림·전달 대기열·구독을 지운다.

댓글 스레드를 삭제할 때에는 직접 선택한 댓글 작성자에게만 알린다. 그룹을 삭제한 소유자 본인에게는
알리지 않는다.

## 2. 원칙

- `public.notifications`가 인앱 알림의 정본이며 Web Push와 이메일은 전달 채널이다.
- 원본 mutation과 인앱 알림·outbox 생성은 같은 Postgres transaction에서 확정한다.
- 외부 Push Service와 이메일 제공자 호출은 transaction 밖의 Edge Function에서 수행한다.
- Push 또는 이메일 실패가 인앱 알림이나 원본 사용자 작업을 되돌리지 않는다.
- 알림 수신자, 중복 방지, 집계, 신원 보호와 전달 가능 여부는 서버가 결정한다.
- 브라우저는 임의 수신자, 중요도, 목적지 URL 또는 발송 채널을 지정하지 않는다.
- 메시지 unread와 메시지 Push는 일반 알림함과 분리한다.

## 3. 데이터 모델

### 3.1 인앱 알림

`public.notifications`에는 수신자가 보아도 안전한 표현 정보만 저장한다.

- 수신자와 알림 종류·중요도
- 최초 생성 시각과 마지막 활동 시각, 읽은 시각
- 표시 신원 종류와 공개 가능한 프로필 참조 또는 고정 표시명
- 집계된 행위자 수
- 그룹·게시물·댓글 등 구조화된 목적지 참조
- 삭제된 대상에 사용할 최소한의 안전한 제목

익명 활동의 실제 사용자와 운영 조치를 수행한 운영자는 public 행에 저장하지 않는다. 임의 JSON payload와
임의 URL도 저장하지 않는다.

반응 집계 알림에 새로운 사용자의 반응이 추가되면 `last_activity_at`을 갱신하고 읽지 않음으로 되돌려
목록 상단에 배치한다. 같은 사용자의 반응 변경·취소·재등록은 새 활동으로 처리하지 않는다. 최근 24시간
badge, 목록 구분과 30일 보존은 `last_activity_at`을 기준으로 한다.

답글 집계 알림도 새 답글마다 같은 방식으로 갱신한다. 표시 행위자와 `comment_id`는 가장 최근 답글을
가리키고, `actor_count`는 활동 수가 아니라 서로 다른 작성자 수다.

### 3.2 계정 공통 설정

`public.notification_preferences`는 다음 유형별 Web Push opt-out을 계정 공통으로 저장한다.

- 댓글·답글 등 콘텐츠
- 타임라인
- 그룹 가입·역할 등 그룹 상태
- 계정·권한
- 학교 기능
- 콕 찌르기

보통·높음 중요도 유형은 기본 활성화한다. 운영 조치는 유형별 opt-out을 제공하지 않는다.

### 3.3 그룹 설정

그룹 콘텐츠의 인앱 알림과 Web Push는 실제 수준
`coalesce(group_memberships.notification_level, groups.default_notification_level)`(`direct`, `all`)
하나가 함께 정한다. 그룹별로 Push만 켜고 끄는 열은 두지 않는다. 멤버 값은 멤버가 직접 고른 경우에만
채우고, 새 멤버십은 가입 경로와 관계없이 비어 있어 그룹 기본값을 따른다. 그래서 운영진이 기본값을
바꾸면 고르지 않은 멤버에게 바로 적용되고, 설정 화면은 멤버 값이 있는 그룹만 "바꾼 그룹"으로 보여 준다.

`notify_post_published`는 실제 수준이 `all`인 멤버에게만 새 그룹 게시물(`group_posted`)을 만들고,
`notification_push_allowed`는 발송 직전에 같은 실제 수준으로 Push를 다시 판단한다. 직접 관련 활동은 두 수준 모두에서 인앱과 Push로 가고, 유형별 설정(`content_push_enabled` 등
`notification_preferences` 열)과 Web Push 전체 설정이 그보다 우선한다. 그룹 콘텐츠를 모두 끄는
수준은 없다(기능 명세 §7.16). 공개 RPC는 `set_my_group_notification_level`이며, `null`을 넘기면 멤버
값을 지워 기본값을 따르게 한다.

공식 그룹 가입 대상에서 벗어나 멤버십이 지워지면 `notify_official_groups_left`가 보통 중요도의
`official_group_left` 알림을 보낸다. 프로필 한 번의 변경으로 여러 그룹에서 빠지면 하나로 묶고,
더는 열 수 없는 그룹이라 `group_id` 대신 그룹 이름을 표시 이름에 싣는다.

재학생↔졸업생 전환(`sync_profile_official_memberships`의 `school_status_changed`)에서는 그룹별
`official_group_left`도, `official_group_joined`도 보내지 않는다. 가입 알림 트리거는 멤버십이 왜
생겼는지 모르므로, 동기화가 삽입하는 동안만 트랜잭션 로컬 설정 `app.silent_official_join`을 켠다.
재학생이 졸업생이 되면 `profiles_notify_graduated` 트리거의 `notify_profile_graduated`가
`profile_graduated` 알림 하나를 보낸다. 3월 1일 일괄 전환에는 행위자가 없어
`notify_profile_changed`가 아닌 별도 트리거로 둔다. 이 알림은 `notification_push_allowed`에서 운영
조치처럼 분류별 Push 설정을 건너뛴다.

### 3.4 기기별 Push 구독

`private.web_push_subscriptions` 한 행을 하나의 Push 가능 브라우저 설치본으로 취급하며 별도 `devices`
테이블을 만들지 않는다. endpoint와 `p256dh`, `auth` 키는 capability secret이므로 private schema에 두고
등록 이후 클라이언트에 다시 반환하지 않는다.

Web Push 전체 켜기·끄기는 기기별이다. 사용자가 끄거나 로그아웃하면 현재 endpoint의 서버 연결을 먼저
제거하고 브라우저 구독을 해제한다. 유형별·그룹별 설정은 계정 공통이다. endpoint는 전역 unique이며
현재 인증 사용자만 등록·해제할 수 있다.

### 3.5 중복과 집계

`private.notification_event_keys`가 원본 활동의 안정적인 event key를 보관한다. 멘션은
`post-mention:<post>:<profile>` 형태의 key를 써서, 수정 때마다 멘션 행을 지우고 다시 넣어도
이미 알린 대상은 조용하고 처음 등장한 대상만 새 알림을 받는다. 반응은 행위자별 event
key와 대상별 aggregate key를 분리해 변경·취소·재등록은 막고 여러 행위자는 한 알림으로 집계한다.
소유권 이전, 답글과 댓글, 멘션과 직접 활동도 하나의 의미 있는 알림으로 정규화한다.

답글은 답글별 event key(`comment:<reply>`)와 부모 댓글별 aggregate key(`comment-replies:<parent>`)를
쓴다. 같은 사람이 여러 번 답할 수 있으므로 반응처럼 행위자별 key로 인원을 세지 않고,
`private.sync_comment_reply_notification`이 event key가 그 알림을 가리키는 살아 있는 답글에서 가장 최근
답글과 서로 다른 작성자 수를 다시 계산한다. 작성자는 표시 신원과 프로필의 쌍으로 구분해 같은 사람의
실명·익명 답글을 합치지 않고, 운영진 명의는 하나로 센다. 새 답글은 insert 트리거가 작성자를 직접 넘기고,
그 답글이 방금 알림을 올린 활동이므로 `created_at`(트랜잭션 시작 시각)과 관계없이 가장 최근 답글로 둔다.
답글 삭제(`delete_post_comment`)도 같은 함수로 남은 답글에 맞춘다. 지금 보이는 답글은 그대로 두고, 보이던 답글이 지워질 때만 `created_at`으로 다음 답글을 골라 `last_activity_at`을 그 답글로 되돌린다. 지운 답글의 대기 중인 Push delivery(이미 lease를 잡고 보내는 중인 행 제외)를 지우며, 남은 답글이 없을 때만 알림을 지운다. 읽음 상태는 지운 답글 전에 읽었는지 알 수 없어 되돌리지 않는다. 집계 활동은 `last_activity_at`을 앞으로만 옮긴다. 게시물에 바로 단 댓글은 집계하지 않는다.

### 3.6 전달 outbox

`private.notification_delivery_outbox`와 delivery attempt는 채널, 발송 가능 시각, attempt, lease,
성공·suppressed·dead-letter 상태와 안정적인 delivery ID를 저장한다. worker는 `FOR UPDATE SKIP LOCKED`
lease로 작업을 claim한다. 만료 lease를 포함한 claim 횟수가 hard limit에 도달하면 해당 작업만
dead-letter 처리하여 나머지 작업의 claim을 막지 않는다.

Push 발송 직전에 기기 상태, 최신 유형·그룹 설정과 현재 대상 접근 권한을 다시 확인한다. subscription이
알림의 마지막 활동보다 나중에 활성화된 경우 과거 알림을 새 기기로 보내지 않는다. 집계 알림은 행이 먼저
있고 활동이 뒤에 붙으므로 최초 생성 시각이 아니라 `last_activity_at`과 비교한다.

알림 Push는 알림 행이 아니라 그 Push를 일으킨 활동의 event key(`notification_event_key`) 단위로 중복을
막는다. 집계된 답글 알림은 한 행에서 답글마다 delivery를 만든다. 반응은 집계되어도 Push 허용 검사에서
빠진다. 답글 집계 알림은 새 답글마다 보존 기간이 늘어나므로, 끝난 delivery는 알림과 따로 30일 뒤 지운다.
가입 승인·거절 같은 직접 결과 알림은 현재 그룹 멤버십이 없어도 수신자에게 전달한다.

outbox 행의 원본은 알림, 메시지, 이용 정지 중 정확히 하나다. 이용 정지(기능 명세 §14.12)와 수동 해제는
알림 행 없이 `suspension_id`를 가리키는 email delivery만 만들고, 제목과 본문(사유, 한국 시간 해제 예정
시각)은 claim 때 정지 이력에서 만든다. 정지 메일은 발송 직전에 그 정지가 아직 유효한지 확인하고, 완료된 행은 메시지 Push 행처럼 30일 뒤 지운다. 정지 기간에는 `emit_notification`이 그 수신자의 알림을 만들지 않고,
메시지 Push를 예약하지 않으며(event key는 남겨 해제 뒤 같은 사건을 다시 알리지 않는다), 이미 쌓인 Push와 메일도 발송 직전 확인에서 suppressed로 끝낸다.

## 4. 공개 API

클라이언트는 다음의 좁은 authenticated RPC만 사용한다.

- `list_my_notifications`
- `mark_all_my_notifications_read`
- `get_my_recent_unread_notification_count`
- `get_my_notification_preferences`
- `update_my_notification_preferences`
- `set_my_group_notification_level`
- `register_my_web_push_subscription`
- `unregister_my_web_push_subscription`
- `get_my_web_push_status`
- `resolve_my_notification_destination`
- `mark_post_opened`

목록은 `(last_activity_at, id)` 커서를 사용한다. 목적지 resolver는 알림 소유권과 현재 접근 권한을
확인하고 읽음 처리한 뒤 허용된 앱 내부 목적지만 반환한다.

`mark_post_opened`는 게시물 상세 화면이 뜰 때마다 한 번 부른다. loader는 댓글·반응 제출이나 다른 화면의 동작으로도
다시 돌아, 거기서 부르면 보는 도중 온 알림이나 피드에서 닫아 둔 글의 알림까지 읽음이 되기 때문이다. 한 트랜잭션에서
그 글을 그룹 새 게시물 수에서 빼고(`private.record_post_read`, §7.19) 호출자에게 온 그 `post_id`의 안 읽은 활동 알림
(새 글, 댓글, 답글, 반응, 멘션)을 읽음 처리한 뒤, 새 글이었는지와 읽음으로 바뀐 알림 수를 돌려준다. 댓글 운영 조치
알림도 그 글의 `post_id`를 싣지만, 글을 연 것이 그 조치를 확인한 것은 아니므로 남긴다. 바뀌는 것은 호출자 자신의
알림뿐이라 게시물 열람 권한은 따로 확인하지 않는다.
예전 `mark_post_read`는 업데이트를 수락하지 않은 PWA를 위해 같은 helper로 새 글 수만 처리하며, 그 번들이 사라진 뒤의
릴리스에서 지운다.

`list_my_notifications`는 저장된 `group_id` 옆에 그 그룹의 이름도 함께 반환한다. 수신자 본인의 알림만
돌려주는 definer 함수 안에서 이름을 붙이므로 목록 화면이 그룹마다 별도 조회를 만들지 않는다. 그룹
삭제는 하드 삭제다. `delete_group`이 그 그룹을 가리키는 기존 알림을 먼저 지운 뒤 그룹 행을 지우고,
그룹 삭제 알림은 `group_id` 없이 그룹 이름을 제목에 실어 보낸다(삭제 및 보존 정책 §5.2). 따라서
이름이 비어서 나오는 알림은 그룹 삭제 알림과 애초에 그룹과 무관한 알림뿐이다.

같은 함수는 댓글·답글 알림에 `comment_excerpt`(댓글 본문 앞 200자)를, 반응 알림에 `reaction`(표시된
반응자의 현재 반응 종류)을 함께 반환한다. 두 값 모두 알림 행에 복사하지 않고 조회 시점에 조인하므로
댓글 수정·삭제와 반응 변경·제거가 그대로 반영된다. 본문은 `private.can_read_post`가 참이고 댓글이
삭제 표시되지 않았을 때만 싣는다.

알림 Push의 제목과 본문은 `title`을 그대로 쓰지 않는다. `claim_notification_deliveries`가 Web Push
delivery마다 `private.notification_push_content`를 불러 행위자 표시 이름, 그룹 이름, 게시물 제목을 발송
시점에 조인해 만든다(기능 명세 §14.13). 댓글 본문은 싣지 않는다. 이메일 delivery는 `title`과 kind별
고정 문구를 그대로 쓴다. payload 형식은 바뀌지 않으므로 서비스 워커와 전달 worker는 문자열만 받는다.

## 5. 보안

- `public.notifications`는 수신자 본인에게만 SELECT를 허용하고 쓰기는 RPC로 제한한다.
- public table의 불필요한 `MAINTAIN`, `REFERENCES`, `TRIGGER`, `TRUNCATE` 권한을 회수한다.
- subscription, event key, outbox와 실제 익명 신원은 client role에서 모두 회수한다.
- definer 함수는 `search_path = ''`과 내부 호출자 검증을 사용한다.
- Push payload에는 opaque notification/delivery ID와 안전한 제목·본문·tag만 넣는다.
- Push payload에 사용자 내부 ID, 실제 익명 신원, 운영자 신원, 원문, 파일명, endpoint와 외부 URL을
  넣지 않는다.

## 6. 전달 worker

Supabase Cron이 30초마다 claim할 delivery나 5초 안에 발송 시각이 되는 delivery(§11.2의 대기 범위)가 있는지 보고, 있을 때만 `pg_net`으로 `dispatch-notifications`
Edge Function을 호출한다(`private.invoke_notification_dispatcher_if_due`). 큐가 빈 시간이 대부분이라 무조건
부르면 빈 호출만 하루 2,880번 나간다. worker는 전용
shared secret을 검증하고 service role로 bounded batch를 처리한다. 배치 안의 항목은 최대 10개씩 겹쳐
보낸다. 같은 구독으로 가는 항목은 한 줄로 보내 기기에 도착하는 순서를 지킨다. 순서대로 보내면 느린 Push service 몇 곳만으로 lease를 넘겨 다음 실행이 같은 항목을 다시 보낸다.

worker는 delivery를 lease한 뒤 각 항목을 외부 서비스로 보내기 직전에
`prepare_notification_delivery`로 lease 소유권, 최신 설정과 대상 접근 권한을 다시 확인한다. 다른
dispatcher는 만료되지 않은 lease를 suppress하거나 가져가지 않는다. 최종 확인에서 더 이상 전달할 수
없는 항목은 외부 호출 없이 suppress한다.

- Web Push 2xx는 성공 처리한다.
- 404와 410은 subscription에 `gone_at`을 표시하고 delivery를 dead로 끝낸다. 행을 바로 지우면 outbox와
  시도 기록이 CASCADE로 사라져 진단 근거가 없어지므로 표시만 하고, `gone` 구독은 큐잉과 전달에서
  제외한 뒤 30일 보관 후 정리한다.
- Web Push 401과 403은 `gone`이 아니라 dead로 둔다. 서버 VAPID 설정이 잘못돼도 같은 응답이 와서, 구독
  탓으로 돌리면 설정 실수 한 번에 모든 구독이 죽은 것으로 표시된다. VAPID 키를 바꿔 어긋난 구독은
  클라이언트가 구독의 `applicationServerKey`를 현재 키와 비교해 교체한다(§8).
- delivery가 쌓인 뒤 구독이 새 키로 다시 등록됐다면 그 404·410은 옛 키에 대한 답이라 `gone_at`을
  표시하지 않는다.
- Push는 모두 `urgency: high`로 보낸다. 사용자가 켜 둔 알림만 Push로 나가고 카드가 실제로 뜨므로, normal로
  보내 Android 절전 상태에서 기기가 깰 때까지 미뤄지게 둘 이유가 없다.
- Push 요청은 10초에서 끊고 재시도한다. 응답 없는 Push service 하나가 worker를 붙잡으면 배치가 lease를
  넘긴다.
- 429와 5xx는 제한된 exponential backoff로 재시도한다.
- 영구 payload·key 오류는 dead-letter 처리한다.
- 로그에는 안정적인 내부 작업 ID와 집계만 남기고 endpoint·키·이메일 주소를 남기지 않는다.

Production 앱 이벤트 이메일은 Resend를 사용한다. 로컬은 Supabase 개발 환경의 Mailpit을 사용한다.
비밀 값은 Edge Function secret에만 두며 브라우저에는 VAPID 공개 키만 제공한다.

## 7. 서비스 워커와 클릭

기존 Workbox `generateSW`의 app shell·업데이트 정책을 유지하고 `scripts/build-sw.mjs`가 Push handler(`public/push-sw.js`)를 `sw.js` 앞에 붙인다.
handler는 `push`와 `notificationclick`을 처리한다. 높음 중요도는 notification ID tag를, 낮음·보통은
카테고리 tag를 사용한다. 동일 delivery ID는 기존 카드의 집계 수를 다시 늘리지 않는다. payload 검증의
제목·본문 한도는 서버의 `private.notification_push_content`(160자·240자)와 같고, 서버처럼 code point로 센다. 검증에 실패한 Push는 버리지 않고 내용
없는 "새 알림" 카드를 띄우며, 이 카드는 알림함만 연다. 같은 tag로 덮어쓰되 다시 알리고, 홈 화면 배지에 1로 센다. `userVisibleOnly` 구독에서 카드를 띄우지 않으면
브라우저 기본 카드가 뜨거나 알림이 흔적 없이 사라진다.

카테고리 tag는 같은 브라우저에서 계정을 바꿔도 카드가 섞이지 않도록 opaque subscription ID로 범위를
나눈다. 기존 알림은 `getNotifications()`로 읽어 최신 알림과 누적 개수로 교체하고(제목 `카테고리 알림 N개`, 본문
`최신 제목 — 최신 본문`), 동시에 도착한 Push는
worker 안에서 직렬화한다. 처리한 delivery ID를 카드 data에 보관해 순서가 뒤섞인 재전달도 중복 집계하지
않는다. 재전달이어도 카드는 띄운다. `userVisibleOnly` 구독에서 아무것도 띄우지 않으면 브라우저가 기본 카드를
대신 띄우거나 WebKit이 구독을 끊으므로, 그 delivery가 담긴 카드를 그대로 소리 없이 다시 띄운다. 카드 data에는 서로 다른 notification ID 목록(`notificationIds`)도 보관하고 개수는 이 목록으로 센다.
답글 집계 알림은 답글마다 delivery가 생기지만 notification은 하나라, delivery 수로 세면 알림 하나가 묶음이
된다. 이 목록이 생기기 전에 띄운 카드는 몇 개의 알림인지 모르므로 delivery 수로 묶음 여부를 판단한다.
한 건인 카드는 notification resolver를 열고, 둘 이상인 카드는 일반 알림함을 연다. 보통 중요도
교체는 `renotify`하고 낮음 중요도 교체는 조용히 갱신한다. 콕 찌르기(`poke`) 카테고리만은 누적하지 않고
가장 최근 delivery 하나로 카드를 바꾼다(§12). 서버 알림이 이미 찌른 사람을 하나로 모으므로 카드가 다시 세면 같은 사람을
두 번 센다. 표준 Web Notifications API에는 네이티브 앱의
펼침형 그룹 API가 없으므로 카테고리별 대표 카드가 정식 동작이다.

iOS·iPadOS의 WebKit은 같은 tag로 다시 띄운 카드를 교체하지 않고 하나 더 쌓는다(실기기 확인). 누적하면
이전 카드는 남고 새 카드는 `N개` 제목과 알림함 주소(`navigate`)를 단 채 쌓여, 첫 카드 말고는 자기 알림을
열지 못한다. 그래서 서비스 워커는 iOS 기기(`iPhone`·`iPad`·`iPod`, UA의 브라우저 표시와 무관)와 Chrome
계열이 아닌 WebKit user agent에서 모든 카테고리를 콕 찌르기처럼 가장 최근 delivery 하나만 담아 띄우고, 묶음은
OS의 앱별 스택에 맡긴다. iPadOS는 Mac으로 보고하고 서비스 워커에서는 터치 지원으로 가를 수 없어 macOS
Safari도 같은 경로를 탄다. macOS Safari가 같은 tag 카드를 교체하는지는 확인하지 못했으므로, 이 경로의
tag는 카테고리 tag 뒤에 notification ID를 붙여(`<카테고리 tag>:<notification ID>`) 교체하는 플랫폼에서도
다른 알림의 카드를 지우지 않게 한다. 같은 알림의 다음 Push(답글 집계)는 그 알림의 카드를 바꾼다. 카테고리
tag를 접두어로 남겨 앱이 접두어로 카드를 찾아 닫는 경로(콕 찌르기)를 유지한다. iOS에서는 같은 tag 카드가
여러 장일 수 있어 재전달 확인은 모든 카드의 delivery ID를 본다. 재전달 카드를 다시 띄울 때는 한 장 더
쌓이지 않도록 그 카드를 먼저 닫는다.

알림 카드는 컬러 아이콘(`pwa-192x192.png`)과 함께 단색 badge(`badge-96x96.png`)를 지정하고
`lang`을 `ko`로 둔다. Android 상태바와 잠금 화면은 컬러 아이콘이 아니라 알파 채널만 읽는
badge를 쓰므로, 주지 않으면 브라우저 기본 도형이 대신 나간다. 두 이미지는
`scripts/generate-brand-assets.mjs`가 `public/logo.svg`에서 파생한다.

앱이 떠 있지 않은 동안에는 서비스 워커가 홈 화면 아이콘 배지(Badging API)를 유지한다. 값은
지금 떠 있는 알림 카드들이 담은 서로 다른 알림 수에 메시지 카드 수(대화마다 하나)를 더한 값이며 push, 클릭,
닫기에서 다시 계산한다. 보이는 앱 창이 있으면 그 창이 서버 값을 쓰고 있으므로 덮지 않는다. 서버가 세는 읽지
않은 수가 정답이고 앱이 뜨는 즉시 그 값으로 덮이므로, 이 값은 앱이 없는 구간을 메우는
근사치다. Badging API가 없는 환경은 정상 경로이며 push 표시를 막지 않는다.

`pushsubscriptionchange`에서는 `oldSubscription.options`로 다시 구독하기만 한다. 서비스
워커에는 로그인 세션이 없어 새 endpoint를 서버에 올릴 수 없고, 그 절반은 앱이 다음에 뜰 때
§8의 재동기화가 맡는다. 죽은 옛 endpoint는 전달 worker가 410을 받아 `gone`으로 표시한다(§6). 이 파일은 Vite가
빌드하지 않는 정적 파일이라 VAPID 공개키를 읽을 수 없고, 옛 구독의 생성 옵션이 그 자리를
대신한다.

클릭 시 payload URL을 열지 않고 `/noti/open/:notificationId`만 구성한다. 기존 앱 창이 있으면 focus한 뒤
창에 이동을 부탁하고(`postMessage`), 앱(`use-service-worker-navigation`)이 1초 안에 답하면 router로 옮겨 가게
둔다. 창을 다시 불러오지 않기 위해서다. 답이 없으면(로그인 전 화면, 옛 버전의 창) navigate로 그 주소를 열고,
창이 없으면 새 창을 연다. 보이는 창을 숨은 탭보다 먼저 고르고, 이 워커가 제어하지 않는 창이라 navigate가
거부되면 새 창으로 연다. resolver route는 인증, 현재 계정, 대상 접근 권한과 읽음
처리를 다시 확인한다. 로그인하지 않았다면 안전하게 검증한 상대 `next` 경로를 로그인 후 복원한다.

resolver route는 history에 남지 않는다. 남으면 뒤로가기가 resolver의 loader를 다시 돌려 목적지로
되돌려 보내므로 사용자가 알림으로 들어온 화면에서 빠져나갈 수 없다. 인증된 목적지는 resolver
route가 history에 확정된 다음 그 entry를 replace한다. SPA navigation의 loader에서 즉시 replace하면
아직 현재 entry인 출발 화면을 덮어쓴다. 로그인과 알림함으로 빠지는 갈래는 loader가 즉시 replace하며 로그인 화면도 같은 이유로
남기지 않는다.

밑에 무엇을 깔지는 **돌아갈 내역이 있는가** 하나로 갈린다. 앱이 이미 떠 있던 창이면 그것으로
끝이며, 알림함에서 눌렀든 push를 눌렀든 뒤로가기는 사용자가 보고 있던 화면으로 돌아간다. 알림을
한 번 눌렀으면 history entry도 하나다.

앱이 종료된 상태에서 열린 창에는 돌아갈 화면 자체가 없으므로, `/` → `/noti`를 밑에 깔고 그 위에
목적지를 얹는다. 알림함에서 알림을 연 것과 같은 자리로 돌아가게 하려는 것이다. 목적지가 앱 안에서
놓인 자리(그룹 게시물이면 `/groups/:slug`)는 깔지 않는다. 목적지가 알림함 자신이면(대상이 사라진
경우) `/`만 깐다. 깔아 둔 화면은 실제로 그리지 않으므로 사용자가 실제로 뒤로 갔을 때 비로소 그
화면의 loader가 돈다.

게시물은 그룹 화면 위에 얹히는 오버레이지만, 그렇다고 뒤로가기 내역에 그룹을 끼워 넣지는 않는다.
가본 적 없는 화면이 뒤로가기에서 나오고 알림을 연달아 확인할 때마다 뒤로가기가 한 번씩 더 들기
때문이다. 게시물에서 그룹으로 가는 길은 상세 머리의 그룹 링크가 맡는다 — 뒤로가기에 숨겨 두는
것보다 보이는 편이 낫다.

착지점 밖에서 깔아 둘 화면은 `app/shared/lib/back-stack.ts`가 라우트별 직속 부모로 **선언**한다. 경로에서
세그먼트를 떼어 부모를 유추하지 않는다 — `/profile/:pubId`에서 한 칸 떼면 나오는 `/profile`은 그
사람 화면의 상위가 아니라 "내 프로필"이다. 이 표는 뒤로가기 내역이 없을 때 채울 값만 정의한다.
앱 안에서 이동해 들어온 경우의 뒤로가기는 이 표와 무관하게 "내가 온 곳"으로 남으며, 기존 내역을
이 값으로 덮어쓰지 않는다.

착지점을 거치지 않고 화면으로 바로 열리는 알림(메시지 → `/messenger/:roomId`, 묶음 카드 → `/noti`)과
직접 연 링크는 이 표로 깐다. `app/entry.client.tsx`가 라우터가 history를 읽기 전에
`seedColdStartBackStack()`을 부르며, 표에 선언된 화면만 깐다. 저장된 로그인 세션이 없으면 깔지
않는다. 게이트가 목적지와 깔아 둔 화면을 모두 로그인으로 돌려보내 뒤로가기가 로그인만 되풀이하기
때문이다. 목적지 entry에는 바로 밑이 선언된
부모라는 표시를 남겨, 대화방의 뒤로 버튼이 목록을 한 칸 더 쌓지 않고 깔아 둔 목록으로 돌아가게 한다.

OS 뒤로가기(Android 뒤로 버튼·제스처, iOS 스와이프)는 Chrome과 WebKit 모두 페이지가 사용자 조작 없이 쌓은
history entry를 건너뛴다. 목적지 밑에 깔아 둔 화면(알림함이나 선언된 부모 화면)과, 알림 클릭으로 router가 옮겨 가기 전 화면이 그렇다.
`history.back()`은 이 규칙에 걸리지 않아 인앱 뒤로 버튼은 영향이 없다. 플랫폼마다 다음처럼 막는다.

- **iOS**: 카드마다 `navigate`(Safari Declarative Web Push)에 클릭이 여는 것과 같은 주소를 싣는다. iOS는
  이 값이 있으면 `notificationclick` 없이 앱을 직접 그 주소로 연다. 브라우저가 만든 이동이라 스와이프가
  건너뛰지 않는다. 앱이 꺼져 있었으면 기기에서는 착지점이 첫 entry로 열려(`history.length` 1) 위 규칙대로
  홈과 알림함을 깐다. 스와이프는 깔린 알림함을 건너뛰어 곧장 홈으로 가며, 인앱 뒤로 버튼은 알림함으로 간다.
  앱이 떠 있었으면 그 창이 목적지로 이동하고 스와이프는 보던 화면으로 간다. 클릭에서 `openWindow`로 열면
  iOS는 about:blank 웹뷰 위에 새 창을 띄우고, 깔아 둔 화면이 모두 건너뛰어져 스와이프가 빈 화면으로
  나간다. iOS에서는 클릭 처리가 돌지 않으므로 클릭 때의 홈 화면 배지 재계산도 없고, 앱이 뜨면서 서버 값으로
  덮는다.
- **Android**: Chrome은 `navigate`를 쓰지 않으므로 위의 클릭 처리로 연다. 셸 레이아웃의
  `useAndroidBackWatcher`가 밑에 앱 entry가 있는 동안(`idx > 0`) CloseWatcher를 켜 두고, OS 뒤로가기를
  받으면 `history.back()`으로 한 칸 돌아간다. 깔아 둔 화면은 history 맨 아래에 있어 언제 다시 지나갈지
  모르므로 세션 내내 켜 둔다. 맨 아래에서는 꺼서 OS 뒤로가기가 앱을 닫게 둔다. 데스크톱의 Esc도 같은
  요청으로 오므로 Android에서만 켠다.

스크립트(`client.navigate()` 포함)로 홈을 먼저 띄운 뒤 목적지로 옮기는 방식은 두 플랫폼 모두 홈 entry가
건너뛰어져 쓰지 않는다.

## 8. 클라이언트 동기화

알림 첫 페이지는 route `clientLoader`, 읽음 변경은 `clientAction`과 fetcher를 사용한다. 이전 페이지는
커서 기반으로 추가 로딩한다. 수신자 본인 행의 `public.notifications` Realtime INSERT·UPDATE는 알림함과 셸
badge를 갱신하며, 삭제와 놓친 신호는 창 복귀 시 revalidation이 맡는다. Realtime은 바뀐 행마다 따로 오므로
`모두 읽음` 한 번이 안 읽은 알림 수만큼 신호가 된다. 신호는 300ms 동안 모아 한 번만 처리한다.

복귀 신호는 `focus`와 `visibilitychange`를 함께 듣는다. 설치형 PWA를 배경에서 되살릴 때 `focus`가
오지 않는 경우가 있어 한쪽만으로는 배지가 이전 값에 머문다. 두 이벤트는 같은 복귀에서 함께 오는
쪽이 보통이므로 짧은 간격 안의 두 번째 신호는 버리고, 창이 보이지 않는 동안 온 신호도 버린다.

셸 badge 값(알림과 메시지의 합)은 앱 셸의 `UnreadBadgeSync`가 홈 화면 아이콘 배지와 브라우저 탭 제목·아이콘에
반영한다(기능 명세 §3.2). 두 쿼리 중 하나라도 첫 응답 전이면 0으로 지우지 않고 기다린다. 탭 아이콘은
SVG 아이콘에 점을 덧그린 data URL로 모든 `rel="icon"` 링크를 바꾸고, 제목은 자식 라우트 `meta`가 바꿔도
다시 붙도록 표시하는 동안 `<head>` 변경을 지켜본다. 셸이 뜰 때와 화면으로 돌아올 때(5분에 한 번까지) 브라우저가 들고 있는 Push
구독이 서버에도 있는지 확인하고, 없으면 다시 등록한다 — §7의 `pushsubscriptionchange`가
브라우저 쪽만 되살리기 때문이다. 설치형 앱은 며칠씩 종료되지 않고 배경에서 되살아나므로 뜰 때만 확인하면
그동안 죽은 구독을 고치지 못한다. 끈 기기에는 구독을 새로 만들지 않는다. 앱에서 알림을 끄면 권한은
granted로 남은 채 구독만 해지되므로, 새로 구독하면 사용자가 끈 알림이 저절로 켜진다.
켜 둔 기기는 계정 단위 `localStorage` 표시(`kmla-online:web-push-enabled:v1`)로 구별한다. 서버 등록이 끝나거나
서버가 구독을 확인해 주면 남기고, 알림 끄기·로그아웃·탈퇴·권한 회수·다른 계정 로그인은 지운다. 이 표시가 있는데
브라우저에 구독이 없으면 브라우저가 스스로 지운 것(iOS가 카드 없는 Push를 이유로 끊는 경우 등)이므로 다시 구독한다.
또 다른 예외는 켜기를 마치지 못한 기기다. 첫 방문의 서비스 워커는 앱 셸 전체를 한 파일씩 받은 뒤에야 활성화되어,
권한을 허용한 뒤 구독까지 수십 초를 기다릴 수 있다(상한 2분). 그 사이 앱을 닫거나 실패하면 권한만 남아 끈
기기와 구별되지 않으므로, 권한을 허용할 때 계정 단위 `localStorage` 표시(`kmla-online:web-push-enabling:v1`)를
남기고 서버 등록이 끝나면 지운다. 셸이 뜰 때 이 표시가 있으면 알리지 않고 이어서 구독한다. 알림 끄기·로그아웃·
탈퇴·권한 회수·다른 계정 로그인은 표시를 지우고, 활성화를 기다리던 켜기도 대기 뒤 표시가 없으면 구독하지 않는다.
브라우저는 `pushsubscriptionchange` 없이 죽은 구독을 계속 돌려줄 수 있고, 같은 키로 다시 올라온 `gone`
endpoint는 서버가 살리지 않는다. 등록 RPC는 그 구독으로 실제 발송되는지를 돌려주며, false면 해지 후 새로
구독해 한 번 더 올린다. 사용자가 알림을 켤 때도 같은 경로를 거친다. 구독이 이전 VAPID 키로 만들어졌으면 서버 상태를 읽지 않고 바로 교체한다. 알림을 켤 때 새 구독까지 거부되면 스위치만 꺼진 채 두지 않고 오류로 알린다.

Push 권한 설명은 승인 사용자의 gate 아래에서 표시한다. 사용자 동작 안에서만 브라우저 권한을 요청하고,
기기·계정별 prompt 상태는 versioned localStorage key에 저장한다. 서비스 워커 업데이트, iOS 설치 안내,
Push 권한과 일반 설치 안내가 겹치지 않도록 전역 PWA prompt 우선순위를 둔다.

## 9. 지원 환경

다음 환경을 정식 수동 인수 테스트 범위로 사용한다.

- 데스크톱 Chrome과 Safari
- Android Chrome
- iPhone·iPad 설치형 PWA

iOS/iPadOS의 일반 Safari 탭에는 설치 안내를 제공하고 설치형 PWA에서 Push 권한을 요청한다. 실제 HTTPS
스테이징, 여러 실제 기기, 잠금 화면, 종료·오프라인·재부팅과 서비스 워커 교체는 자동 테스트를
대체하지 않고 수동 체크리스트로 검증한다.

## 10. 검증

- pgTAP: grants, RLS, 수신자, 중복·집계, 원자성, fanout, lease·retry·retention
- Vitest: route, 설정·권한 상태, formatter, 안전한 목적지, service worker 계약
- Edge Function 테스트: 최신 설정, payload allowlist, Push 응답과 Resend/Mailpit adapter
- Playwright: production worker 생성, permission 상태, 로그인 복귀와 click resolver
- 수동: `NOTIFICATION_MANUAL_TESTING.md` 전체 및 출시 전 필수 시나리오

## 11. 메시지 Push

> **상태**: 구현.
> 데이터 모델과 암호화는 [메시지 기술 설계](MESSAGING_TECHNICAL_DESIGN.md)를 따른다.

메시지 Push는 `public.notifications`를 만들지 않는다(§2). 같은 outbox, worker와 서비스 워커를 쓰되 원본
참조가 알림이 아니라 메시지다.

### 11.1 큐잉

- 메시지 전송 RPC가 같은 transaction에서 수신 멤버의 활성 구독마다 web_push delivery를 만든다. outbox
  행은 `notification_id` 대신 메시지 참조를 가지며 둘 중 정확히 하나만 채우도록 제약한다.
- outbox에는 본문을 복사하지 않는다. 미리보기는 발송 직전에 복호화한다(§11.3).
- 발신자 본인, 대화 알림을 끈 멤버, 그룹의 `멘션만` 설정에서 멘션되지 않은 멤버는 큐잉하지 않는다.
- 편집으로 새로 멘션된 멤버는 편집 RPC가 그 멤버만 다시 큐잉한다. 메시지와 구독마다 delivery가 하나라서
  이미 큐잉된 구독은 건너뛴다(메시지 기술 설계 §8).
- 메시지 delivery의 `available_at`은 전송 시각 2초 뒤다. 그 사이 대화방을 보고 있던 수신자의 읽음 위치가
  갱신될 시간을 준다.

### 11.2 즉시 깨우기

30초 Cron만으로는 메시지가 늦다. 전송 RPC가 `pg_net`으로 dispatcher를 한 번 호출한다
(`private.wake_notification_dispatcher`). pg_net 요청은
transaction이 commit된 뒤에 나가므로 아직 보이지 않는 행을 찾는 일은 없다. 빠르게 오가는 대화에서 호출이
메시지마다 나가지 않도록, 1초 안에 이미 깨운 기록이 있으면 다시 호출하지 않는다. Cron은 놓친 호출과
재시도를 맡는 fallback으로 남는다.

dispatcher는 한 배치를 보낸 뒤 5초 안에 `available_at`이 되는 메시지 delivery가 있으면
(`next_message_delivery_at`) 그 시각까지 기다렸다 다시 claim한다. 깨운 직후에는 2초 대기 중인 행만 있고,
깨우기를 건너뛴 1초 사이의 메시지도 이 대기가 받는다. 한 호출이 기다리며 머무는 시간은 20초까지다.

### 11.3 발송 직전 확인

`prepare_notification_delivery`가 메시지 delivery에 대해 다음을 다시 확인하고, 하나라도 맞지 않으면 외부
호출 없이 suppress한다.

- 수신자가 아직 그 메시지를 볼 수 있는 멤버인가
- 메시지가 삭제되지 않았는가
- 대화 알림이 지금 꺼져 있지 않은가. `멘션만`이면 그 메시지가 수신자나 `@모든 사람`을 멘션하는가
- 수신자의 읽음 위치가 아직 그 메시지 앞인가. 대화방을 보고 있던 기기가 있으면 여기서 걸러지며, 계정
  기준이라 다른 기기로도 보내지 않는다. 그래서 앱은 대화방이 보이고 창에 포커스가 있고 최근 10분 안에 조작이
  있었을 때만 읽음 위치를 옮긴다(`app/shared/lib/user-presence.ts`). 다른 창 뒤에 열어 둔 PC나 대화방을 띄워 둔 채
  자리를 비운 PC가 폰의 알림을 막지 않게 한다.
- 같은 구독, 같은 대화에 더 새로운 pending delivery가 있는가. 있으면 오래된 쪽을 suppress하고 최신 하나만
  보낸다. 다만 상대가 2초보다 짧은 간격으로 계속 보내면 더 새로운 delivery가 늘 있어 아무것도 나가지 않으므로,
  그 구독으로 마지막 메시지 Push를 보낸 뒤 suppress된 안 읽은 메시지가 10초 넘게 기다렸으면 더 새로운 것이
  있어도 보낸다.

통과하면 같은 함수가 payload를 만든다. 수신자의 `알림에 메시지 내용 가리기`가 꺼져 있으면 본문을 복호화해
§7의 본문 한도(240자)로 자르고, 켜져 있으면 고정 안내 문구를 쓴다. 첨부만 있는 메시지는 첨부 종류를
본문으로 쓰고 파일 이름은 넣지 않는다. 설정은 `public.notification_preferences`의 계정 공통 열로 둔다.

Push service로 나간 payload는 브라우저 Push 암호화(RFC 8291)로 보호되지만, worker 로그와 오류 기록에는
여전히 본문을 남기지 않는다(§6).

### 11.4 서비스 워커

- 메시지 payload는 `type: "message"`와 대화·메시지·delivery ID, 제목, 본문만 담는 별도 형식으로 검증한다. 클릭 시 payload URL을 열지 않고
  `/messenger/:conversationId`를 직접 구성한다. 대화방 loader가 접근 권한을 다시 확인한다.
- tag는 서비스 워커가 정하는 대화별 값(`message:<대화 ID>`)이다. 카드는 구독한 기기마다 따로 뜨므로
  subscription 범위가 된다. 같은 대화의 새 메시지는 카드를 교체하고 `renotify`한다. 같은 delivery가 다시 오면
  같은 카드를 조용히 다시 띄운다. 아무것도 띄우지 않으면 브라우저가 기본 카드를 대신 띄울 수 있다. 메시지
  카드는 앱 아이콘 뱃지에 대화마다 1로 센다(§7).
- 앱에서 대화를 읽으면 앱이 그 대화의 카드를 `getNotifications({ tag })`로 찾아 닫는다.
- 서비스 워커는 화면에 그 대화가 열려 있는지로 카드를 생략하지 않는다. `userVisibleOnly` 구독에서 카드를
  생략하면 iOS가 구독을 끊을 수 있으므로, 억제는 §11.3의 서버 확인만 맡는다.
- 메시지 unread는 일반 알림함 badge와 따로 센다(§2).
- 카드 data에는 그 카드가 보이는 메시지 ID를 함께 싣는다(§11.5). 이 값이 생기기 전에 띄운 카드에는 없으므로
  두 모양을 모두 받는다.

### 11.5 삭제한 메시지의 카드

보낸 사람이 메시지를 지워도 이미 기기에 뜬 카드는 남는다. 아직 보내지 않은 Push는 §11.3의 확인이 막는다.

- `delete_messages`가 `private.enqueue_message_deleted_push()`를 부른다. 구독마다 그 대화에서 마지막으로 보낸
  메시지 Push가 지운 메시지이고 수신자가 아직 읽지 않았을 때만 `message_event = 'deleted'` 행을 예약한다.
  여러 개를 함께 지워도 구독마다 한 행이다. 카드로 나간 적 없는 메시지는 고칠 카드가 없다.
- 디스패처가 가져가 보내는 중(`leased`)인 Push도 대상이다. 이때는 그 lease가 끝날 때로 발송을 미룬다. 먼저
  나가면 늦게 도착한 원래 카드가 고친 카드를 덮는다. 발송 직전에는 원래 Push가 실제로 `sent`가 됐는지 본다.
- 발송 직전에는 아직 안 읽었고, 같은 대화의 더 새로운 메시지 Push가 그 구독에 나갔거나 기다리고 있지 않은지 다시
  본다. 새 메시지가 카드를 바꾸면 삭제 Push는 필요 없다.
- 제목·본문은 수신자가 아직 읽지 않은 그 대화의 가장 최근 메시지로 정한다(같은 수신 설정을 따른다). 없으면
  `삭제된 메시지입니다.`를 쓴다.
- payload는 메시지 Push와 같은 모양에 `type: "message-deleted"`다. 서비스 워커는 같은 tag로 소리 없이
  (`renotify: false`, `silent: true`) 띄운다. 사용자가 그 카드를 이미 치웠으면 다시 띄우지 않는 것이 맞지만, 서버는
  카드가 치워졌는지 알 수 없고 `userVisibleOnly` 구독은 Push마다 이 앱의 카드가 보여야 한다(없으면 브라우저 기본
  카드("백그라운드에서 업데이트됨")나 구독 해지). 그래서 이 앱의 다른 카드가 떠 있을 때만 생략하고, 하나도 없으면
  소리 없이 띄운다. WebKit은 떠 있는 카드와 무관하게 Push마다 `showNotification` 호출을 요구하므로, 생략하는 대신
  떠 있는 카드 한 장을 닫고 같은 내용으로 소리 없이 다시 띄운다. 서버 확인 뒤 카드가 다른 메시지로 바뀌었으면 그 카드를 그대로 조용히 다시 띄운다.
- 카드를 고쳐 쓰며 대신 보인 메시지는 그 기기로 "보낸" 메시지 Push가 아니다. 그래서 그 메시지를 나중에 지워도
  카드는 다시 고치지 않는다. 드문 연속 삭제를 위해 발송 기록을 하나 더 두지 않았다.

### 11.6 메시지 공감

- 반응 INSERT trigger가 원본 메시지 작성자의 활성 구독마다 `message_event = 'reaction'` delivery를 예약한다. 메시지와 반응한 사람의 `message_reaction_notification_keys`로 중복을 막는다. 이 키는 delivery 보존 기간과 무관하게 메시지나 반응한 사용자가 삭제될 때까지 유지하고, 반응 변경·삭제와 자기 반응에는 예약하지 않는다.
- 기존 대화 알림 단계 및 정지 규칙을 적용한다. claim과 prepare에서 수신자·반응한 멤버의 참여 상태, 원본 메시지와 공감의 존재, 대화 알림 설정을 다시 확인한다. 원래 메시지의 읽음 위치는 공감의 확인 여부로 사용하지 않는다.
- 실제로 열린 대화방에서 반응을 표시한 경우 `mark_message_reactions_seen`으로 서버에서 받은 메시지 버전(`changed_at`)까지 해당 작성자의 대기 Push를 suppress한다. 아직 보지 못한 새 공감은 유지한다. 반응 예약은 `clock_timestamp()`를 사용하고 메시지 변경 시각을 기록하는 trigger보다 앞서 실행한다.
- 공감 카드는 기존 `type: "message"` 형식과 대화별 tag를 사용한다. 반응한 사람과 이모지를 표시하며 그룹에서는 제목에 대화 이름을 쓴다. 원문은 복호화하지 않으며 일반 메시지의 최신 Push 선택 및 unread 집계에는 포함하지 않는다.

## 12. 콕 찌르기

> **상태**: 구현.

콕 찌르기(기능 명세 §12.5, §14.14)는 `private.poke_pairs`에 두 사람 사이 한 행만 둔다. 행은 마지막으로 찌른 사람,
주고받은 횟수, 푹 찌르기 횟수와 찔린 사람이 아직 보지 못한 푹 찌르기 효과를 기억한다. 클라이언트 권한은 없고
`poke_profile`, `get_poke_state`, `list_my_pokes`, `mark_my_pokes_seen`, `list_poke_suggestions`,
`set_poke_block`, `list_my_poke_blocks` definer RPC만 쓴다. 되찌르기를 기다리는 기간(14일)은 `private.poke_awaits_reply()` 한 곳에서
정하고, 차례·받은 목록·알림 인원·추천이 모두 이 함수를 따른다.

- `poke_profile`은 쌍 단위 advisory lock으로 처음 찌르기의 경합도 직렬화한다. 마지막으로 찌른 사람이 기다리는 기간 안에
  다시 찌르면 세지 않고 `poked = false`를 돌려준다. 푹 찌르기는 `private.roll_strong_poke()`(1%)가 정한다.
- 알림은 `emit_notification`의 집계 경로를 쓴다. event key는 `poke:<low>:<high>:<횟수>`, aggregate key는
  `pokes:<수신자>`다. 집계 경로는 행위자만 바꾸므로 RPC가 이어서 `title`을 가장 최근 찌르기 문장으로 바꾸고,
  `private.sync_poke_notification`이 `actor_count`를 되찌를 차례이고 기다리는 기간이 남은 사람 수(최소 1)로 맞춘다.
  받은 목록과 같이 탈퇴·정지한 찌른 사람은 세지 않는다. 되찌르면 내 인원을, 탈퇴하면 그 사람이 찌르고 기다리던
  사람들의 인원을 다시 센다. 기간이 지나거나 찌른 사람이 정지되어 빠지는 찌르기는 다음 계산 때 반영된다.
- 콕 찌르기 차단은 `private.poke_blocks`(차단한 사람, 차단당한 사람)에 둔다. 쌍은 건드리지 않고 받은 목록·추천·알림
  인원을 읽을 때 `private.poke_blocked()`로 차단한 사람을 거른다. 회원 전원을 훑는 추천만 같은 조건을 직접 적는다. 차단당한 사람이 찌르면 `poke_profile`은 쌍과 횟수를 평소처럼 고치되
  `emit_notification`을 부르지 않고 푹 찌르기 효과도 남기지 않는다. 그래서 차단당한 사람이 받는 결과는 차단이 없을 때와
  같다. `set_poke_block`은 차단·해제 뒤 내 알림 인원을 다시 센다.
- 카테고리는 `poke`, 중요도는 보통이다. 유형별 opt-out은 `notification_preferences.poke_push_enabled`다.
  `update_my_notification_preferences`의 이 인자는 기본값이 `null`이라, 이전 앱의 다섯 인자 호출은 저장된 값을 남긴다.
- 목적지 resolver는 `poked`를 `/pokes`로 보낸다. Push 카드 제목은 `콕 찌르기`, 본문은 행위자 이름과 인원에 `title`을
  이은 문장이다.
- 서비스 워커는 §7의 카테고리 tag를 쓰되 개수를 쌓지 않는다. 이 카테고리를 모르는 이전 서비스 워커는 payload 검증에
  실패해 내용 없는 "새 알림" 카드를 띄우며, 업데이트를 수락하면 정상 카드로 바뀐다.
