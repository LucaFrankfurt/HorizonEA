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
import { formatNumber, pluralize } from "@/lib/utils";

const CONNECTIONS = (
  <Link href="/settings/connections" className="text-primary underline underline-offset-4">
    Settings → Connections
  </Link>
);

interface Props {
  iface: Interface;
  evidence: InterfaceEvidence;
  /** The end that opens the connection. */
  caller: Pick<Application, "name" | "hostingModel">;
}

function Explanation({ iface, evidence: { status, undecided }, caller: { name: caller, hostingModel } }: Props) {
  if (status === "seen") return <>These calls really happened within the last 30 days.</>;
  if (status === "configured") return <>An address for this interface is set, but no call was recorded. It may be called rarely, or {caller} sends no traces.</>;
  if (status === "not seen" && undecided.length) {
    const [first, ...others] = undecided;
    return (
      <>
        None of the recorded calls fits yet. But {caller} also calls {first}
        {others.length > 0 && <> and {pluralize(others.length, "other address", "other addresses")}</>}, and nobody has said what answers there. {others.length ? "One of them" : "It"} may be this interface. Decide about{" "}
        {others.length ? "them" : "it"} under {CONNECTIONS}.
      </>
    );
  }
  if (status === "not seen") return <>{caller} sends traces, but none of them shows this call. That is a hint and no proof: the call may be rare, or its library leaves no trace. Ask the owner before you remove it.</>;
  if (iface.architectureState === "To-Be") return <>This interface is planned (To-Be), so there is nothing to see yet.</>;
  if (hostingModel === "SaaS") return <>{caller} is an external service (SaaS), so its calls do not show up in the traces of your own applications.</>;
  return (
    <>
      Nothing that could have seen it is connected. To compare it with real calls, connect Grafana or Coolify under {CONNECTIONS} and say there which item is {caller}.
    </>
  );
}

/** What the connections have seen of an interface: calls from traces, and addresses that are configured. */
export async function EvidenceCard({ iface, evidence, caller }: Props) {
  const mayOpen = hasRole(await pagePrincipal(), "editor");
  const names = new Map(evidence.flows.length ? (await (await getDb()).select({ id: connections.id, name: connections.name }).from(connections)).map(({ id, name }) => [id, name]) : []);
  return (
    <Card>
      <CardHeader className={evidence.flows.length ? undefined : "pb-5"}>
        <CardTitle>What was seen</CardTitle>
        <CardDescription>
          <Explanation iface={iface} evidence={evidence} caller={caller} />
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
