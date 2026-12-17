import { listNotifications } from "~/features/notifications/data/queries";
import { describeUnavailableTarget } from "~/features/notifications/model/notifications";
import type { NotificationItem } from "~/features/notifications/model/types";
import { toast } from "~/shared/lib/toast";

function show(message: { title: string; description: string }) {
  toast.info(message.title, {
    // 열리지 않는 행을 연달아 눌러도 쌓지 않는다.
    id: "notification-unavailable",
    description: message.description,
  });
}

/**
 * 누른 알림의 대상을 열 수 없을 때 이유를 알린다. 행 안이 아니라 토스트인 이유: 여는 순간 읽음 처리 신호로
 * 알림함을 다시 읽는데, 지워진 글의 알림은 그때 행째 사라진다.
 */
export function showUnavailableNotification(item: NotificationItem): void {
  const message = describeUnavailableTarget(item);
  if (message) show(message);
}

/** Push로 열어 알림의 내용을 모를 때. 최근 알림에서 찾고, 없으면 대상과 함께 지워진 것으로 본다. */
export async function showUnavailableNotificationById(
  notificationId: string,
): Promise<void> {
  let items: NotificationItem[];
  try {
    items = await listNotifications(null);
  } catch {
    // 안내를 못 해도 알림함은 열린다. 조회 실패는 알림함 loader가 알린다.
    return;
  }
  const item = items.find((candidate) => candidate.id === notificationId);
  if (item) {
    showUnavailableNotification(item);
    return;
  }
  show({
    title: "알림을 열 수 없습니다",
    description: "게시물이나 댓글이 삭제되었을 수 있습니다.",
  });
}
