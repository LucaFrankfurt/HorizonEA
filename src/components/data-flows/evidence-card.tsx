import { ArrowRight } from "lucide-react";
import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { pagePrincipal } from "@/lib/auth/page";
import { hasRole } from "@/lib/auth/principal";
import { formatTimestamp } from "@/lib/dates";
import { getDb } from "@/lib/db/client";
import { connections, type Application, type Interface } from "@/lib/db/schema";
import type { InterfaceEvidence } from "@/lib/observed";
import { formatNumber } from "@/lib/utils";
import { CONNECTIONS, explainEvidence } from "./evidence-text";

interface Props {
  iface: Interface;
  evidence: InterfaceEvidence;
  /** The end that opens the connection. */
  caller: Pick<Application, "name" | "hostingModel">;
}

/** What the connections have seen of an interface: calls from traces, and addresses that are configured. */
export async function EvidenceCard({ iface, evidence, caller }: Props) {
  const mayOpen = hasRole(await pagePrincipal(), "editor");
  const [before, after] = explainEvidence({ iface, evidence, caller, mayDecide: mayOpen }).split(CONNECTIONS);
  const names = new Map(evidence.flows.length ? (await (await getDb()).select({ id: connections.id, name: connections.name }).from(connections)).map(({ id, name }) => [id, name]) : []);
  return (
    <Card>
      <CardHeader className={evidence.flows.length ? undefined : "pb-5"}>
        <CardTitle>What was seen</CardTitle>
        <CardDescription>
          {before}
          {after !== undefined && (
            <Link href="/settings/connections" className="text-primary underline underline-offset-4">
              {CONNECTIONS}
            </Link>
          )}
          {after}
        </CardDescription>
      </CardHeader>
      {evidence.flows.length > 0 && (
        <CardContent>
          <ul className="flex flex-col divide-y">
            {evidence.flows.map((flow) => {
              const seen = flow.evidence === "traces";
              const details = [
                seen ? flow.calls !== null && `${formatNumber(flow.calls)} ${flow.calls === 1 ? "call" : "calls"} within 24 hours` : flow.detail && `set in ${flow.detail}`,
                flow.protocol,
                `${seen ? "last seen" : "last found"} ${formatTimestamp(flow.lastSeenAt)}`,
              ];
              return (
                <li key={flow.id} className="flex flex-col gap-1 py-2.5 text-sm first:pt-0 last:pb-0">
                  <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <Badge tone={seen ? "green" : "blue"}>{seen ? "Seen in traces" : "Configured"}</Badge>
                    <span>
                      {flow.from.name}
                      <ArrowRight aria-label="calls" className="mx-1.5 inline size-3.5 text-muted-foreground" />
                      {flow.to.name}
                    </span>
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {details.filter(Boolean).join(" · ")} · in{" "}
                    {mayOpen ? (
                      <Link href={`/settings/connections/${flow.connectionId}`} className="text-primary underline underline-offset-4">
                        {names.get(flow.connectionId)}
                      </Link>
                    ) : (
                      names.get(flow.connectionId)
                    )}
                  </p>
                </li>
              );
            })}
          </ul>
        </CardContent>
      )}
    </Card>
  );
}
