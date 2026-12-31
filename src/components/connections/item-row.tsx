import { ExternalLink } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { formatDate, formatTimestamp } from "@/lib/dates";
import type { ItemView } from "@/lib/connections/store";
import type { FoundTechnology } from "@/lib/connections/types";
import { EOL_STATUS_META, eolStatus, techLabel } from "@/lib/risk";
import { cn } from "@/lib/utils";
import { ITEM_LABELS } from "./labels";

function FoundBadge({ found, today }: { found: FoundTechnology; today: string }) {
  const status = eolStatus(found.eolDate, today, found.extendedSupportEndDate);
  const label = techLabel({ name: found.name, version: found.cycle });
  const details = [found.version && `Version ${found.version}`, found.eolDate ? `End of life: ${formatDate(found.eolDate)}` : EOL_STATUS_META.unknown.label, `Found in ${found.sources.join(", ")}`];
  return (
    <Badge tone={EOL_STATUS_META[status].tone} title={details.filter(Boolean).join("\n")}>
      {label}
      {status !== "supported" && status !== "unknown" && ` · ${EOL_STATUS_META[status].label}`}
    </Badge>
  );
}

/** "The image tag does not fix the version: redis, minio" */
function Unresolved({ entries }: { entries: ItemView["unresolved"] }) {
  const byReason = new Map<string, Set<string>>();
  for (const { reason, name, version } of entries) byReason.set(reason, (byReason.get(reason) ?? new Set()).add([name, version].filter(Boolean).join(" ")));
  return (
    <ul className="flex flex-col gap-0.5 text-xs text-muted-foreground">
      {[...byReason].map(([reason, names]) => (
        <li key={reason}>
          {reason}: <span className="text-foreground">{[...names].join(", ")}</span>
        </li>
      ))}
    </ul>
  );
}

const supportEnd = (found: FoundTechnology) => found.extendedSupportEndDate ?? found.eolDate ?? "9999";

/** One thing at the source: what is known about it on the left, the decision on the right. */
export function ItemRow({ item, today, changed, children }: { item: ItemView; today: string; changed: boolean; children?: React.ReactNode }) {
  const technologies = [...(item.operatingSystem ? [item.operatingSystem] : []), ...item.technologies].sort((a, b) => supportEnd(a).localeCompare(supportEnd(b)));
  const facts = Object.entries(item.facts);
  return (
    <li className={cn("grid gap-x-6 gap-y-3 px-5 py-4 md:grid-cols-[minmax(0,1fr)_16rem]", changed && "bg-accent/50")}>
      <div className="flex min-w-0 flex-col gap-2 [overflow-wrap:anywhere]">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <h4 className="min-w-0 text-sm font-medium">
            {item.url ? (
              <a href={item.url} target="_blank" rel="noreferrer" className="underline-offset-4 hover:underline">
                {item.name}
                <ExternalLink aria-hidden className="mb-0.5 ml-1 inline size-3 text-muted-foreground" />
                <span className="sr-only"> (opens the source)</span>
              </a>
            ) : (
              item.name
            )}
          </h4>
          {(item.kind === "application" || item.kind === "service" || item.kind === "database") && <Badge dot={false}>{ITEM_LABELS[item.kind]}</Badge>}
          {item.missingSince && (
            <Badge tone="amber" title={`Since ${formatTimestamp(item.missingSince)}`}>
              {item.kind === "host" ? "No longer called" : item.kind === "telemetry" ? "Sends no traces any more" : "No longer at the source"}
            </Badge>
          )}
        </div>
        {facts.length > 0 && (
          <dl className="flex flex-wrap gap-x-4 gap-y-0.5 text-xs">
            {facts.map(([fact, value]) => (
              <div key={fact} className="line-clamp-2 min-w-0" title={value}>
                <dt className="inline text-muted-foreground">{fact}: </dt>
                <dd className="inline">{value}</dd>
              </div>
            ))}
          </dl>
        )}
        {technologies.length > 0 && (
          <ul className="flex flex-wrap gap-1.5" aria-label="Technologies">
            {technologies.map((found) => (
              <li key={`${found.product} ${found.cycle}`} className="max-w-full">
                <FoundBadge found={found} today={today} />
              </li>
            ))}
          </ul>
        )}
        {item.unresolved.length > 0 && <Unresolved entries={item.unresolved} />}
      </div>
      {children && <div className="min-w-0">{children}</div>}
    </li>
  );
}
