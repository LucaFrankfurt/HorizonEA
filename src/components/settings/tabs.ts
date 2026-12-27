import type { Role } from "@/lib/domain";

export const SETTINGS_TABS: { href: string; label: string; role: Role }[] = [
  { href: "/settings/history", label: "Change history", role: "viewer" },
  { href: "/settings/connections", label: "Connections", role: "editor" },
  { href: "/settings/users", label: "Users", role: "admin" },
  { href: "/settings/tokens", label: "API tokens", role: "admin" },
  { href: "/settings/webhooks", label: "Webhooks", role: "admin" },
];
