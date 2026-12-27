import type { ConnectionKind, ItemKind } from "@/lib/connections/types";

export const KIND_LABELS: Record<ConnectionKind, string> = { coolify: "Coolify", github: "GitHub" };

export const ITEM_LABELS: Record<ItemKind, string> = { server: "Server", application: "Application", service: "Service", database: "Database", repository: "Repository" };
