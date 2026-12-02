CREATE INDEX utility_reservations_repeat_request_idx ON public.utility_reservations USING btree (repeat_request_id)
  WHERE (repeat_request_id IS NOT NULL);
