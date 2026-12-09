import { AdminPersonRow } from "~/features/admin/components/member-list";
import {
  RosterFilterBar,
  RosterMoreButton,
  useRosterFilter,
} from "~/features/admin/components/roster-filter";
import type { RosterMember } from "~/features/admin/model/types";
import { Card, CardContent, CardHeader, CardTitle } from "~/shared/ui/card";

/**
 * 권한을 줄 사람을 고르는 후보 목록. 승인된 사용자 전체를 처음부터 이름순으로 보이고, 전체 인원
 * 화면과 같은 검색과 유형·기수 드롭다운으로 좁힌다.
 */
export function CandidatePicker({
  label,
  candidates,
  status,
  action,
}: {
  /** 목록과 검색창의 접근성 이름. 예: `앱 관리자 후보`. */
  label: string;
  candidates: RosterMember[];
  status: (person: RosterMember) => React.ReactNode;
  action: (person: RosterMember) => React.ReactNode;
}) {
  const filter = useRosterFilter(candidates, "picker");
  return (
    <Card className="rounded-none md:rounded-xl">
      <CardHeader className="gap-4">
        <CardTitle>관리자 후보</CardTitle>
        <RosterFilterBar filter={filter} searchLabel={`${label} 검색`} />
      </CardHeader>
      <CardContent className="px-0">
        {filter.visible.length ? (
          <ul aria-label={label}>
            {filter.shown.map((person) => (
              <AdminPersonRow
                key={person.profile_id}
                person={person}
                status={status(person)}
                action={action(person)}
              />
            ))}
          </ul>
        ) : (
          <p className="px-4 py-8 text-center text-sm text-muted-foreground">
            조건에 맞는 사용자가 없습니다.
          </p>
        )}
        <RosterMoreButton filter={filter} />
      </CardContent>
    </Card>
  );
}
