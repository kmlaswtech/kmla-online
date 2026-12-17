import { UsersIcon } from "lucide-react";

import { Avatar, AvatarFallback, AvatarImage } from "~/shared/ui/avatar";

export function GroupAvatar({
  name,
  iconUrl,
  className,
}: {
  name: string;
  iconUrl: string | null;
  className?: string;
}) {
  return (
    <Avatar className={className}>
      {iconUrl ? <AvatarImage src={iconUrl} alt="" /> : null}
      <AvatarFallback>
        {name.trim().slice(0, 1) || <UsersIcon aria-hidden />}
      </AvatarFallback>
    </Avatar>
  );
}
