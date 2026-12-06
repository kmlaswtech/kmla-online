import { Settings2Icon } from "lucide-react";

import { BasicInfoCard } from "~/features/groups/components/group-basic-settings";
import { DangerSettings } from "~/features/groups/components/group-danger-settings";
import { EligibilitySettings } from "~/features/groups/components/group-eligibility-settings";
import { KindSettings } from "~/features/groups/components/group-kind-settings";
import { InviteSettings } from "~/features/groups/components/group-invite-settings";
import { GroupMediaSettings } from "~/features/groups/components/group-media-settings";
import { PolicySettings } from "~/features/groups/components/group-policy-settings";
import type { GroupDetail, GroupInvite } from "~/features/groups/model/types";
import { GroupCategoryManager, type GroupCategory } from "~/features/posts";
import { Badge } from "~/shared/ui/badge";

export function GroupSettings({
  group,
  categories,
  invite = null,
  canDeleteOfficial = false,
  canCreateOfficial = false,
}: {
  group: GroupDetail;
  categories: GroupCategory[];
  invite?: GroupInvite | null;
  canDeleteOfficial?: boolean;
  canCreateOfficial?: boolean;
}) {
  const canManage =
    group.member_role === "owner" || group.member_role === "admin";
  const canCurate = canManage || group.member_role === "manager";

  return (
    <div className="flex flex-col gap-4">
      <header className="px-4 pt-1 md:px-1">
        <div className="flex items-center gap-2">
          <Settings2Icon aria-hidden="true" className="size-5" />
          <h2 className="text-lg font-semibold tracking-tight">그룹 설정</h2>
          <Badge variant="secondary">
            {canDeleteOfficial && group.kind === "official"
              ? "앱 관리자"
              : group.member_role === "owner"
                ? "소유자"
                : group.member_role === "admin"
                  ? "관리자"
                  : "매니저"}
          </Badge>
        </div>
      </header>

      {canManage ? (
        <>
          <GroupMediaSettings group={group} />
          <BasicInfoCard group={group} />
        </>
      ) : null}

      {/* 매니저에게 보이는 유일한 카드라 canManage 밖에 둔다. */}
      {canCurate ? (
        <GroupCategoryManager
          groupId={group.group_id}
          categories={categories}
        />
      ) : null}

      {/* 가입 대상은 운영진에게 보여 주고 앱 관리자만 바꾼다. 앱 관리자는 멤버가 아니어도 본다(§7.14). */}
      {group.kind === "official" && (canManage || canDeleteOfficial) ? (
        <EligibilitySettings group={group} canEdit={canDeleteOfficial} />
      ) : null}

      {canManage ? (
        <>
          <PolicySettings group={group} />
          <InviteSettings group={group} invite={invite} />
        </>
      ) : null}

      {/* `canDeleteOfficial`은 앱 관리자 여부다. 전환 권한은 카드가 그룹 종류에 따라 판단한다(§7.21). */}
      <KindSettings
        group={group}
        isAppAdmin={canDeleteOfficial}
        canCreateOfficial={canCreateOfficial}
      />
      <DangerSettings group={group} canDeleteOfficial={canDeleteOfficial} />
    </div>
  );
}
