import { Coins } from "lucide-react";
import Link from "next/link";
import { SegmentedBar, type Segment } from "@/components/charts/segmented-bar";
import { Card } from "@/components/ui/card";
import type { CostOverview } from "@/lib/costs";
import { formatCurrency, pluralize } from "@/lib/utils";

/** There are eight series colours; what does not get one of its own is summed up. */
const MAX_SEGMENTS = 8;

/** Most expensive domain first. The colours belong to the rank, because only neighbours in their fixed order are safe to tell apart. */
function domainSegments(byDomain: Record<string, number>): Segment[] {
  const domains = Object.entries(byDomain).filter(([, amount]) => amount > 0);
  const own = domains.length > MAX_SEGMENTS ? domains.slice(0, MAX_SEGMENTS - 1) : domains;
  const rest = domains.slice(own.length);
  return [
    ...own.map(([label, value], i) => ({ label, value, color: `var(--series-${i + 1})`, href: `/applications?${new URLSearchParams({ mode: "delta", domain: label, sort: "-cost" })}` })),
    ...(rest.length ? [{ label: `${rest.length} other domains`, value: rest.reduce((sum, [, amount]) => sum + amount, 0), color: "var(--status-neutral)" }] : []),
  ];
}

/** Total run cost of the landscape and how it spreads over the business domains. */
export function RunCostTile({ costs }: { costs: CostOverview }) {
  const { annualTotal, byDomain, byCategory, operationalApplications, applicationsWithoutCosts } = costs;
  const recorded = Object.keys(byDomain).length > 0;
  const categories = Object.entries(byCategory).filter(([, amount]) => amount > 0);
  return (
    <Card className="mt-4 grid grid-cols-1 gap-x-8 gap-y-4 p-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
      <div className="flex flex-col gap-1">
        <div className="flex items-center gap-2 text-sm text-muted-foreground">
          <Coins className="size-4 text-primary" aria-hidden />
          <h3>Run costs per year</h3>
        </div>
        <p className="text-3xl font-semibold tracking-tight">{recorded ? formatCurrency(annualTotal, true) : "—"}</p>
        <p className="text-xs text-muted-foreground">
          Cost lines valid today.{" "}
          {applicationsWithoutCosts > 0 && (
            <Link href="/applications?mode=delta&lifecycle=Operational&withoutCosts=1" className="text-foreground hover:text-primary hover:underline">
              {applicationsWithoutCosts} of {pluralize(operationalApplications, "operational application")} without costs
            </Link>
          )}
        </p>
      </div>
      {recorded ? (
        <div className="flex flex-col justify-center gap-2.5">
          <p className="text-xs text-muted-foreground">By business domain</p>
          <SegmentedBar segments={domainSegments(byDomain)} format={(value) => formatCurrency(value, true)} />
          {categories.length > 0 && (
            <p className="text-xs text-muted-foreground">By category: {categories.map(([category, amount]) => `${category} ${formatCurrency(amount, true)}`).join(" · ")}</p>
          )}
        </div>
      ) : (
        <p className="self-center text-sm text-muted-foreground">Add run costs on an application page to see what each business domain costs.</p>
      )}
    </Card>
  );
}
