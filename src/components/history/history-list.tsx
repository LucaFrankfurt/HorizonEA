import { ArrowRight } from "lucide-react";
import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { nounOf } from "@/lib/api/nouns";
import type { HistoryEntry } from "@/lib/audit";
import { formatTimestamp } from "@/lib/dates";
import { ACTION_META, fieldLabel, fieldValue, SOURCE_LABELS } from "@/lib/history-labels";
import { resourceBySlug } from "@/lib/import-export";
import { pluralize } from "@/lib/utils";
import { RestoreButton } from "./restore-button";

/** Collections with a page per record. */
const PAGES: Record<string, string> = { applications: "/applications", technologies: "/technologies", assets: "/assets", initiatives: "/transformations", interfaces: "/interfaces", "data-objects": "/data-objects", flows: "/flows" };

const noun = (collection: string) => {
  const text = nounOf(resourceBySlug(collection)!.key);
  return text[0].toUpperCase() + text.slice(1);
};

function Fields({ entry }: { entry: HistoryEntry }) {
  const fields = entry.fields.filter(({ from, to }) => (from ?? "") !== (to ?? ""));
  if (!fields.length) return entry.action === "update" ? <p className="mt-1 text-xs text-muted-foreground">Saved without changing a field</p> : null;
  const list = (
    <dl className="mt-2 grid grid-cols-1 gap-x-4 gap-y-1 text-sm sm:grid-cols-[minmax(8rem,auto)_1fr]">
      {fields.map(({ field, from, to, fromName, toName }) => (
        <div key={field} className="contents">
          <dt className="text-xs text-muted-foreground sm:pt-0.5">{fieldLabel(field)}</dt>
          <dd className="mb-1 min-w-0 whitespace-pre-wrap break-words sm:mb-0">
            {entry.action === "update" ? (
              <>
                <span className="sr-only">from </span>
                <span className="text-muted-foreground">{fieldValue(field, from, fromName)}</span>
                <ArrowRight aria-hidden className="mx-1.5 inline size-3.5 text-muted-foreground" />
                <span className="sr-only"> to </span>
                {fieldValue(field, to, toName)}
              </>
            ) : entry.action === "delete" ? (
              fieldValue(field, from, fromName)
            ) : (
              fieldValue(field, to, toName)
            )}
          </dd>
        </div>
      ))}
    </dl>
  );
  if (entry.action === "update") return list;
  return (
    <details className="mt-1">
      <summary className="w-fit cursor-pointer rounded text-xs text-muted-foreground hover:text-foreground">{pluralize(fields.length, "value")}</summary>
      {list}
    </details>
  );
}

/** Entries of the change history. `canRestore` shows the restore action for deleted records. */
export function HistoryList({ entries, canRestore }: { entries: HistoryEntry[]; canRestore: boolean }) {
  return (
    <ul className="divide-y">
      {entries.map((entry) => {
        const { label, tone } = ACTION_META[entry.action];
        const page = entry.collection && entry.exists ? PAGES[entry.collection] : undefined;
        const counts = Object.entries(entry.counts ?? {}).filter(([, count]) => count);
        return (
          <li key={entry.id} className="flex flex-col gap-2 py-3 first:pt-0 last:pb-0 sm:flex-row sm:items-start sm:gap-4">
            <div className="min-w-0 flex-1">
              <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
                <Badge tone={tone}>{label}</Badge>
                {entry.collection && <span className="text-muted-foreground">{noun(entry.collection)}</span>}
                {entry.name &&
                  (page ? (
                    <Link href={`${page}/${entry.recordId}`} className="min-w-0 break-words font-medium hover:text-primary hover:underline">
                      {entry.name}
                    </Link>
                  ) : (
                    <span className="min-w-0 break-words font-medium">{entry.name}</span>
                  ))}
              </p>
              <p className="mt-1 text-xs text-muted-foreground">
                <span className="font-medium text-foreground">{entry.by}</span> · <time dateTime={entry.at}>{formatTimestamp(entry.at)}</time> · via{" "}
                {SOURCE_LABELS[entry.source] ?? entry.source}
              </p>
              {entry.partOf && (
                <p className="mt-1 text-xs text-muted-foreground">
                  Because {noun(entry.partOf.collection).toLowerCase()} {entry.partOf.name ?? ""} was {ACTION_META[entry.partOf.action].label.toLowerCase()}
                </p>
              )}
              {entry.linked > 0 && (
                <Link href={`/settings/history?change=${entry.changeId}`} className="mt-1 block w-fit text-xs text-primary underline-offset-4 hover:underline">
                  Together with {pluralize(entry.linked, "linked record")}
                </Link>
              )}
              {!entry.collection && (
                <p className="mt-1 text-xs text-muted-foreground">
                  {counts.length ? `Loaded ${counts.map(([slug, count]) => `${count} ${slug.replace(/-/g, " ")}`).join(", ")}. ` : ""}
                  The history does not keep the previous records. To get them back, import a JSON snapshot.
                </p>
              )}
              <Fields entry={entry} />
            </div>
            {canRestore && entry.restorable && <RestoreButton entryId={entry.id} name={entry.name ?? noun(entry.collection!)} linked={entry.linked} />}
            {canRestore && entry.needs && <p className="shrink-0 text-xs text-muted-foreground sm:max-w-52 sm:text-right">Restore the {entry.needs} first</p>}
          </li>
        );
      })}
    </ul>
  );
}
