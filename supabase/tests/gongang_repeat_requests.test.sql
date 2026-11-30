begin;
create extension if not exists pgtap with schema extensions;
select no_plan();

select set_config('test.gongang_repeat_today', ((now() at time zone 'Asia/Seoul')::date)::text, true);
select set_config('request.jwt.claim.sub', '10000000-0000-0000-0000-000000000001', true);
set local role authenticated;

select lives_ok(format($sql$select public.request_gongang_repeat(%L,'study-1','floor_2','반복 요청')$sql$,
  current_setting('test.gongang_repeat_today')),
  'a student submits a repeat request and books the first date');
select is((select recurring from public.utility_reservations where detail = '반복 요청'), false,
  'only the first date is booked while approval is pending');
select set_config('test.gongang_repeat_id',
  (select id::text from public.utility_reservations where detail = '반복 요청'), true);
select is((select status from public.gongang_repeat_requests where reservation_id = current_setting('test.gongang_repeat_id')::bigint), 'pending',
  'an applicant sees the pending state for their first reservation');
select throws_ok(format('select public.review_gongang_repeat(%s,true)', current_setting('test.gongang_repeat_id')),
  '42501', 'gongang manager permission required', 'a student cannot approve a repeat request');
select throws_ok(format($sql$insert into public.utility_reservations
  (profile_id,mode,reservation_date,slot,location,detail,applicant_name,recurring,repeat_request_id)
  values(0,'gongang',%L,'study-1','floor_2','승인 우회','',true,%s)$sql$,
  current_setting('test.gongang_repeat_today'), current_setting('test.gongang_repeat_id')),
  '42501', 'gongang repeat approval required', 'clients cannot stamp an approval reference');

select lives_ok(format($sql$select public.request_gongang_repeat(%L,'study-2','floor_4','반려할 요청')$sql$,
  current_setting('test.gongang_repeat_today')), 'a separate slot can be requested');
select set_config('test.gongang_reject_id',
  (select id::text from public.utility_reservations where detail = '반려할 요청'), true);

select lives_ok(format($sql$select public.request_gongang_repeat(%L,'study-1','floor_10','취소할 요청')$sql$,
  current_setting('test.gongang_repeat_today')), 'a third slot can be requested');
select set_config('test.gongang_cancel_id',
  (select id::text from public.utility_reservations where detail = '취소할 요청'), true);
select lives_ok(format('select public.cancel_utility_reservation(%s)', current_setting('test.gongang_cancel_id')),
  'the applicant can cancel the first reservation while approval is pending');

select set_config('request.jwt.claim.sub', '10000000-0000-0000-0000-000000000100', true);
select is((select count(*) from public.gongang_repeat_requests where status = 'pending'), 2::bigint,
  'a delegated manager sees pending requests and cancellations leave no queued request');
select lives_ok(format('select public.review_gongang_repeat(%s,true)', current_setting('test.gongang_repeat_id')),
  'a delegated gongang manager approves the repeat');
select lives_ok(format('select public.review_gongang_repeat(%s,false)', current_setting('test.gongang_reject_id')),
  'a delegated gongang manager rejects another repeat');
select throws_ok(format('select public.review_gongang_repeat(%s,true)', current_setting('test.gongang_repeat_id')),
  '22023', 'gongang repeat request is no longer pending', 'a second approval cannot duplicate the recurrence');

select set_config('request.jwt.claim.sub', '10000000-0000-0000-0000-000000000001', true);
select is((select status from public.gongang_repeat_requests where reservation_id = current_setting('test.gongang_repeat_id')::bigint), 'approved',
  'the applicant sees the approval');
select is((select reservation_date from public.utility_reservations where detail = '반복 요청' and recurring),
  current_setting('test.gongang_repeat_today')::date + 7, 'an approved repeat starts on the next occurrence');
select is((select profile_id from public.utility_reservations where detail = '반복 요청' and recurring),
  (select profile_id from public.utility_reservations where id = current_setting('test.gongang_repeat_id')::bigint),
  'the approved repeat belongs to the applicant');
select is((select status from public.gongang_repeat_requests where reservation_id = current_setting('test.gongang_reject_id')::bigint), 'rejected',
  'the applicant sees the rejection');
select is((select count(*) from public.utility_reservations where detail = '반려할 요청' and not recurring), 1::bigint,
  'rejection keeps the first reservation');
select is((select count(*) from public.utility_reservations where detail = '반려할 요청' and recurring), 0::bigint,
  'rejection never creates a recurrence');

select lives_ok(format($sql$select public.request_gongang_repeat(%L,'study-2','floor_10','겹치는 요청')$sql$,
  current_setting('test.gongang_repeat_today')), 'a request initially books only the free first date');
select set_config('test.gongang_conflict_id',
  (select id::text from public.utility_reservations where detail = '겹치는 요청'), true);
select set_config('request.jwt.claim.sub', '10000000-0000-0000-0000-000000000100', true);
select lives_ok(format($sql$insert into public.gongang_schedule (schedule_date, slot, location, reserved, detail)
  values (%L::date + 7,'study-2','floor_10',true,'관리자 선예약')$sql$,
  current_setting('test.gongang_repeat_today')), 'a pending request does not block the next weekly occurrence');
select throws_ok(format('select public.review_gongang_repeat(%s,true)', current_setting('test.gongang_conflict_id')),
  '23505', 'reserved by gongang manager', 'approval cannot overwrite a conflicting prebooking');
select is((select status from public.gongang_repeat_requests where reservation_id = current_setting('test.gongang_conflict_id')::bigint), 'pending',
  'a failed approval leaves the request pending');

select lives_ok(format('select public.cancel_utility_reservation(%s)', current_setting('test.gongang_conflict_id')),
  'a delegated manager can cancel another student’s one-time gongang reservation');
select is((select count(*) from public.gongang_repeat_requests where reservation_id = current_setting('test.gongang_conflict_id')::bigint),
  0::bigint, 'cancelling the first booking also clears its pending request');
select lives_ok(format('select public.cancel_utility_reservation(%s, %L)',
  (select id from public.utility_reservations where repeat_request_id = current_setting('test.gongang_repeat_id')::bigint),
  current_setting('test.gongang_repeat_today')::date + 14),
  'a delegated manager can end another student’s repeat from a selected occurrence');
select is((select recurring_until from public.utility_reservations where repeat_request_id = current_setting('test.gongang_repeat_id')::bigint),
  current_setting('test.gongang_repeat_today')::date + 14, 'manager cancellation preserves earlier occurrences');

select public.cancel_utility_reservation(
  (select id from public.utility_reservations where repeat_request_id = current_setting('test.gongang_repeat_id')::bigint),
  current_setting('test.gongang_repeat_today')::date + 7);
select public.cancel_utility_reservation(current_setting('test.gongang_repeat_id')::bigint);
select lives_ok(format($sql$insert into public.utility_reservations
  (profile_id,mode,reservation_date,slot,location,detail,applicant_name,recurring)
  values(0,'gongang',%L,'study-1','floor_2','대체 반복 예약','',true)$sql$,
  current_setting('test.gongang_repeat_today')),
  'an approved repeat cancelled before its first occurrence does not block another repeat');

select * from finish();
rollback;
