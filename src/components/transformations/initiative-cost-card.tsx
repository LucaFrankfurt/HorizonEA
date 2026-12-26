import Link from "next/link";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { formatPayback, type AffectedApplication, type CostSide, type InitiativeCosts } from "@/lib/costs";
import { formatDate } from "@/lib/dates";
import { formatCurrency } from "@/lib/utils";

const CHANGE = { introduced: "New", removed: "Ends", kept: "Stays" };
const PAYBACK = { "costs missing": "Unknown", "costs rise": "None", "costs unchanged": "None", "budget missing": "Unknown" };

function Figure({ label, value, children }: { label: string; value: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-0.5">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="flex flex-col gap-0.5">
        <span className="tabular text-xl font-semibold tracking-tight">{value}</span>
        <span className="text-xs text-muted-foreground">{children}</span>
      </dd>
    </div>
  );
}

function sideText({ amount, missing }: CostSide) {
  if (amount === null) return "Not recorded";
  return missing.length ? `At least ${formatCurrency(amount)}` : formatCurrency(amount);
}

function Amount({ app, side }: { app: AffectedApplication; side: "before" | "after" }) {
  if (app.change === (side === "before" ? "introduced" : "removed")) return <span className="text-muted-foreground">—</span>;
  return app[side] === null ? <span className="italic text-muted-foreground">Not recorded</span> : formatCurrency(app[side]);
}

/** Run costs before and after an initiative, and how long its budget takes to pay back. */
export function InitiativeCostCard({ costs, today }: { costs: InitiativeCosts | null; today: string }) {
  if (!costs) {
    return (
      <Card>
        <CardHeader>
          <CardTitle>Run costs and payback</CardTitle>
        </CardHeader>
        <CardContent>
          <p className="text-sm text-muted-foreground">No application is mapped, so there are no run costs to compare.</p>
        </CardContent>
      </Card>
    );
  }
  const { before, after, applications, payback, notes } = costs;
  const day = (side: CostSide) => `per year, ${side.date === today ? "today" : formatDate(side.date)}`;
  return (
    <Card>
      <CardHeader>
        <CardTitle>Run costs and payback</CardTitle>
        <CardDescription>What the mapped applications cost before and after the initiative.</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <dl className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          <Figure label="Before" value={sideText(before)}>
            {day(before)}
          </Figure>
          <Figure label="After" value={sideText(after)}>
            {day(after)}
          </Figure>
          <Figure label="Payback" value={payback.status === "pays back" ? formatPayback(payback.years!) : PAYBACK[payback.status]}>
            {payback.explanation}
          </Figure>
        </dl>
        <div className="rounded-lg border">
          <Table>
            <THead>
              <TR className="hover:bg-transparent">
                <TH>Application</TH>
                <TH className="hidden sm:table-cell">Change</TH>
                <TH className="text-right">Before</TH>
                <TH className="text-right">After</TH>
              </TR>
            </THead>
            <TBody>
              {applications.map((app) => (
                <TR key={app.id}>
                  <TD>
                    <Link href={`/applications/${app.id}`} className="font-medium hover:text-primary hover:underline">
                      {app.name}
                    </Link>
                  </TD>
                  <TD className="hidden text-muted-foreground sm:table-cell">{CHANGE[app.change]}</TD>
                  <TD className="tabular whitespace-nowrap text-right">
                    <Amount app={app} side="before" />
                  </TD>
                  <TD className="tabular whitespace-nowrap text-right">
                    <Amount app={app} side="after" />
                  </TD>
                </TR>
              ))}
            </TBody>
          </Table>
        </div>
        <ul className="flex flex-col gap-1 text-xs text-muted-foreground">
          {notes.map((note) => (
            <li key={note}>{note}</li>
          ))}
        </ul>
      </CardContent>
    </Card>
  );
}
