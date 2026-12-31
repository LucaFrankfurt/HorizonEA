import type { ConnectionKind, ItemKind } from "@/lib/connections/types";

export const KIND_LABELS: Record<ConnectionKind, string> = { coolify: "Coolify", github: "GitHub", grafana: "Grafana" };

export const ITEM_LABELS: Record<ItemKind, string> = { server: "Server", application: "Application", service: "Service", database: "Database", repository: "Repository", telemetry: "Sends traces", host: "Called address" };
