import { getSupabase } from "~/shared/supabase/client";

export async function requestGongangRepeat(input: {
  reservationDate: string;
  slot: string;
  location: string;
  detail: string;
}) {
  const { error } = await getSupabase().rpc("request_gongang_repeat", {
    p_date: input.reservationDate,
    p_slot: input.slot,
    p_location: input.location,
    p_detail: input.detail,
  });
  if (error) throw error;
}

export async function loadPendingGongangRepeats() {
  const { data, error } = await getSupabase()
    .from("gongang_repeat_requests")
    .select(
      "reservation:utility_reservations!gongang_repeat_requests_reservation_id_fkey!inner(id, reservation_date, slot, location, detail, applicant_name)",
    )
    .eq("status", "pending")
    .order("reservation_id");
  if (error) throw error;
  return data.map(({ reservation }) => reservation);
}

export async function reviewGongangRepeat(
  reservationId: number,
  approve: boolean,
) {
  const { error } = await getSupabase().rpc("review_gongang_repeat", {
    p_reservation_id: reservationId,
    p_approve: approve,
  });
  if (error) throw error;
}
