import Link from "next/link";
import { pluralize } from "@/lib/utils";

export interface Segment {
  label: string;
  value: number;
  color: string;
  /** List with exactly these records. */
  href?: string;
}

/** One whole split into parts – 2px surface gaps between segments, legend with counts below. */
export function SegmentedBar({
  segments,
  unit = "item",
  format,
}: {
  segments: Segment[];
  unit?: string;
  /** How values are written, e.g. as an amount of money. Default: the number, in tooltips with the unit. */
  format?: (value: number) => string;
}) {
  const text = format ?? String;
  const total = segments.reduce((s, x) => s + x.value, 0);
  const visible = segments.filter((s) => s.value > 0);
  return (
    <div className="flex flex-col gap-2.5">
      <div className="flex h-3 w-full gap-[2px] overflow-hidden rounded-[4px]" role="img" aria-label={segments.map((s) => `${s.label}: ${text(s.value)}`).join(", ")}>
        {total === 0 ? (
          <div className="h-full w-full bg-muted" />
        ) : (
          visible.map((s) => (
            <div
              key={s.label}
              className="h-full first:rounded-l-[4px] last:rounded-r-[4px]"
              style={{ width: `${(s.value / total) * 100}%`, background: s.color }}
              title={`${s.label}: ${format ? format(s.value) : pluralize(s.value, unit)} (${Math.round((s.value / total) * 100)}%)`}
            />
          ))
        )}
      </div>
      <div className="flex flex-wrap gap-x-4 gap-y-1">
        {segments.map((s) => (
          <span key={s.label} className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
            <span className="size-2 rounded-full" style={{ background: s.color }} />
            {s.href ? (
              <Link href={s.href} className="hover:text-primary hover:underline">
                {s.label}
              </Link>
            ) : (
              s.label
            )}
            <span className="tabular font-medium text-foreground">{text(s.value)}</span>
          </span>
        ))}
      </div>
    </div>
  );
}
