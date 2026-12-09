import { useCallback, useEffect, useState } from "react";
import { toast } from "~/shared/lib/toast";
import { Button } from "~/shared/ui/button";
import { Spinner } from "~/shared/ui/spinner";
import { ConfirmDialog } from "~/shared/components/confirm-dialog";
import {
  loadPendingGongangRepeats,
  reviewGongangRepeat,
} from "../data/gongang-repeat-requests";
import { gongangCellLabel } from "../model/gongang-slots";
import { fullDateLabel } from "../model/korea-date";
import { gongangRepeatReviewErrorMessage } from "../model/reservation-error";
import { ReservationLoadError } from "./reservation-load-error";

export function GongangRepeatRequests({
  onReviewed,
}: {
  onReviewed: () => void;
}) {
  const [requests, setRequests] = useState<Awaited<
    ReturnType<typeof loadPendingGongangRepeats>
  > | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState(false);
  // 반려는 되돌릴 수 없고 승인 버튼 바로 옆이라 한 번 더 묻는다.
  const [rejectTarget, setRejectTarget] = useState<{
    id: number;
    applicantName: string;
  } | null>(null);
  const reload = useCallback(() => {
    setLoadFailed(false);
    setAttempt((value) => value + 1);
  }, []);

  useEffect(() => {
    window.addEventListener("focus", reload);
    return () => window.removeEventListener("focus", reload);
  }, [reload]);

  useEffect(() => {
    let active = true;
    void loadPendingGongangRepeats()
      .then((results) => {
        if (active) setRequests(results);
      })
      .catch(() => {
        if (active) setLoadFailed(true);
      });
    return () => {
      active = false;
    };
  }, [attempt]);

  async function review(id: number, approve: boolean) {
    setBusy(true);
    try {
      await reviewGongangRepeat(id, approve);
      setRequests(
        (current) => current?.filter((request) => request.id !== id) ?? [],
      );
      toast.success(
        approve ? "반복 신청을 승인했어요." : "반복 신청을 반려했어요.",
      );
      onReviewed();
    } catch (error) {
      const { message, alreadyReviewed } =
        gongangRepeatReviewErrorMessage(error);
      toast.error(message);
      if (alreadyReviewed) reload();
    } finally {
      setBusy(false);
      setRejectTarget(null);
    }
  }

  return (
    <section aria-label="매주 반복 신청" className="space-y-2 border-b pb-4">
      <h2 className="text-base font-semibold">매주 반복 신청</h2>
      {/* 뒤에서 다시 읽다 실패해도 이미 받은 목록은 남긴다. */}
      {loadFailed && (
        <ReservationLoadError
          message="반복 신청을 불러오지 못했어요."
          onRetry={reload}
        />
      )}
      {!requests ? (
        !loadFailed && <Spinner aria-label="반복 신청 불러오는 중" />
      ) : requests.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          대기 중인 신청이 없어요.
        </p>
      ) : (
        <ul className="divide-y rounded-lg border">
          {requests.map((request) => (
            <li
              key={request.id}
              className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 p-3"
            >
              <div className="min-w-0 flex-auto space-y-1 text-sm">
                <p className="font-medium break-words">
                  {request.applicant_name}
                </p>
                <p className="text-muted-foreground">
                  {fullDateLabel(request.reservation_date)} ·{" "}
                  {gongangCellLabel(
                    request.reservation_date,
                    request.slot,
                    request.location ?? "",
                  )}
                </p>
                <p className="break-words">{request.detail}</p>
              </div>
              <div className="ml-auto flex gap-2">
                <Button
                  variant="outline"
                  className="min-h-11"
                  disabled={busy}
                  aria-label={`${request.applicant_name} 반복 반려`}
                  onClick={() =>
                    setRejectTarget({
                      id: request.id,
                      applicantName: request.applicant_name,
                    })
                  }
                >
                  반려
                </Button>
                <Button
                  className="min-h-11"
                  disabled={busy}
                  aria-label={`${request.applicant_name} 반복 승인`}
                  onClick={() => void review(request.id, true)}
                >
                  승인
                </Button>
              </div>
            </li>
          ))}
        </ul>
      )}
      {rejectTarget && (
        <ConfirmDialog
          title="반복 신청 반려"
          description={`${rejectTarget.applicantName}님의 매주 반복 신청을 반려합니다. 첫 날짜 예약은 그대로 남아요.`}
          confirmLabel="반려"
          destructive
          pending={busy}
          onCancel={() => {
            if (!busy) setRejectTarget(null);
          }}
          onConfirm={() => void review(rejectTarget.id, false)}
        />
      )}
    </section>
  );
}
