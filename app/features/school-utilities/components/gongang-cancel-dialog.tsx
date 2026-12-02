import { useState } from "react";
import { ConfirmDialog } from "~/shared/components/confirm-dialog";
import {
  deleteUtilityReservation,
  type UtilityReservation,
} from "../data/reservations";
import { fullDateLabel } from "../model/korea-date";
import { reservationCancelErrorMessage } from "../model/reservation-error";

export function GongangCancelDialog({
  date,
  reservation,
  isOwn,
  onClose,
  onComplete,
}: {
  date: string;
  reservation: UtilityReservation;
  isOwn: boolean;
  onClose: () => void;
  onComplete: (error: string) => void;
}) {
  const [pending, setPending] = useState(false);
  const subject = isOwn ? "선택한" : `${reservation.applicantName}님의`;

  async function cancel() {
    setPending(true);
    try {
      await deleteUtilityReservation(
        reservation.id,
        reservation.recurring ? date : undefined,
      );
      onComplete("");
    } catch (error) {
      onComplete(reservationCancelErrorMessage(error));
    }
  }

  return (
    <ConfirmDialog
      title="예약 취소"
      description={
        reservation.recurring
          ? `${subject} 반복 예약을 ${fullDateLabel(date)}부터 종료합니다.`
          : reservation.repeatRequestStatus === "pending"
            ? `${subject} 예약을 취소합니다. 매주 반복 신청도 함께 취소돼요.`
            : `${subject} 예약을 취소합니다.`
      }
      confirmLabel="예약 취소"
      destructive
      pending={pending}
      onCancel={() => {
        if (!pending) onClose();
      }}
      onConfirm={() => void cancel()}
    />
  );
}
