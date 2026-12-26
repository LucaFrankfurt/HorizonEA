import { Badge } from "@/components/ui/badge";
import type { Role } from "@/lib/domain";
import type { Tone } from "@/lib/risk";

const ROLE_TONE: Record<Role, Tone> = { viewer: "gray", editor: "blue", admin: "violet" };

export const RoleBadge = ({ role }: { role: Role }) => (
  <Badge tone={ROLE_TONE[role]} className="capitalize">
    {role}
  </Badge>
);
