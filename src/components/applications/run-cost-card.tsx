import { DeleteButton } from "@/components/forms/delete-button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { annualCost, costStatus, nextCostChange, type CostStatus } from "@/lib/costs";
import { formatDate } from "@/lib/dates";
import type { Application, ApplicationCost } from "@/lib/db/schema";
import { formatCurrency } from "@/lib/utils";
import { AddCost, EditCost } from "./run-cost-actions";

const ORDER: CostStatus[] = ["current", "future", "ended"];

function validity({ validFrom, validTo }: ApplicationCost, status: CostStatus) {
  if (validFrom && validTo) return `${formatDate(validFrom)} – ${formatDate(validTo)}`;
  if (validFrom) return `${status === "future" ? "from" : "since"} ${formatDate(validFrom)}`;
  return validTo ? `until ${formatDate(validTo)}` : "no end date";
}

/** Yearly cost lines of an application with today's total. */
export function RunCostCard({ app, costs, today }: { app: Application; costs: ApplicationCost[]; today: string }) {
  const total = annualCost(costs, today);
  const next = nextCostChange(costs, today);
  const lines = costs
    .map((cost) => ({ cost, status: costStatus(cost, today) }))
    .sort((a, b) => ORDER.indexOf(a.status) - ORDER.indexOf(b.status));
  return (
    <Card>
      <CardHeader className="flex-row items-center justify-between">
        <div className="flex flex-col gap-1">
          <CardTitle>Run costs</CardTitle>
          <CardDescription>The total counts the lines valid today.</CardDescription>
        </div>
        <AddCost applicationId={app.id} />
      </CardHeader>
      <CardContent>
        {lines.length === 0 ? (
          <p className="text-sm text-muted-foreground">No run costs recorded.</p>
        ) : (
          <>
            <p className="text-sm text-muted-foreground">
              {total === null ? (
                "No cost is valid today."
              ) : (
                <>
                  <span className="tabular text-2xl font-semibold tracking-tight text-foreground">{formatCurrency(total)}</span> per year
                </>
              )}
            </p>
            {next && (
              <p className="text-xs text-muted-foreground">
                From {formatDate(next.date)}: {next.amount === null ? "no cost recorded" : `${formatCurrency(next.amount)} per year`}
              </p>
            )}
            <ul className="mt-2 flex flex-col divide-y">
              {lines.map(({ cost, status }) => (
                <li key={cost.id} className="flex items-center gap-2 py-2">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 text-sm">
                      <span className="font-medium">{cost.category}</span>
                      <span className={`tabular ml-auto ${status === "ended" ? "text-muted-foreground" : ""}`}>{formatCurrency(cost.annualAmount)}</span>
                    </div>
                    <p className="text-xs text-muted-foreground">
                      {validity(cost, status)}
                      {cost.notes ? ` · ${cost.notes}` : ""}
                    </p>
                    {status !== "current" && (
                      <Badge tone={status === "future" ? "blue" : "gray"} className="mt-1">
                        {status === "future" ? "Starts later" : "Ended"}
                      </Badge>
                    )}
                  </div>
                  <span className="flex">
                    <EditCost cost={cost} />
                    <DeleteButton url={`/api/application-costs/${cost.id}`} name={`${cost.category} cost of ${app.name}`} compact />
                  </span>
                </li>
              ))}
            </ul>
          </>
        )}
      </CardContent>
    </Card>
  );
}
