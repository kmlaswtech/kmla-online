/**
 * 콕 찌르기 Push 카드를 알림센터에서 닫는다. 콕 찌르기 화면을 열었으면 카드를 남길 이유가 없다. 카드의
 * tag는 서비스 워커(`public/push-sw.js`)가 정하는 `notification-category:poke:<묶음 키>`이고, 묶음 키는
 * 구독마다 달라 접두어로 찾는다. 서비스 워커나 Notifications API가 없는 환경은 정상 경로이므로 실패는
 * 삼킨다.
 */
export async function closePokeNotifications(): Promise<void> {
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) {
    return;
  }
  try {
    const registration = await navigator.serviceWorker.getRegistration();
    const cards = (await registration?.getNotifications()) ?? [];
    for (const card of cards) {
      if (card.tag.startsWith("notification-category:poke:")) card.close();
    }
  } catch {
    // 지원하지 않거나 권한이 없는 환경.
  }
}
