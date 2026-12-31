import { formatDate, toISO } from "@/lib/dates";
import type { Application, Interface } from "@/lib/db/schema";
import type { InterfaceEvidence } from "@/lib/observed";
import { pluralize } from "@/lib/utils";

/** The page where people say what an address or a service is. The card makes a link of these words. */
export const CONNECTIONS = "Settings → Connections";

/** What the findings about an interface mean, and what to do next. */
export function explainEvidence({
  iface,
  evidence: { status, undecided, lastSeenAt, flows },
  caller: { name: caller, hostingModel },
  mayDecide,
}: {
  iface: Pick<Interface, "architectureState">;
  evidence: InterfaceEvidence;
  /** The end that opens the connection. */
  caller: Pick<Application, "name" | "hostingModel">;
  /** Whether to send the reader to the connections, which viewers cannot open. */
  mayDecide: boolean;
}): string {
  const [first, ...others] = undecided;
  const [which, them] = others.length ? ["One of them", "them"] : ["It", "it"];
  /** What to do first: as long as an address is undecided, the calls may go there. */
  const elsewhere =
    first &&
    `But ${caller} also calls ${first}${others.length ? ` and ${pluralize(others.length, "other address", "other addresses")}` : ""}, and nobody has said what answers there. ${which} may be this interface.${mayDecide ? ` Decide about ${them} under ${CONNECTIONS}.` : ""}`;
  if (status === "seen") return "These calls really happened within the last 30 days.";
  if (lastSeenAt) return `The last recorded call was on ${formatDate(toISO(lastSeenAt.getTime()))}, more than 30 days ago. ${elsewhere ?? "It may be a rare one: ask the owner before you remove this interface."}`;
  if (flows.some((flow) => flow.evidence === "traces")) {
    return `Calls were recorded on a part of the way only, and other interfaces take that part as well. So nothing shows that this one is used. ${elsewhere ?? "That is a hint and no proof: ask the owner before you remove it."}`;
  }
  if (status === "configured") return `An address for this interface is set, but no call was recorded. It may be called rarely, or ${caller} sends no traces.`;
  if (status === "not seen" && elsewhere) return `None of the recorded calls fits yet. ${elsewhere}`;
  if (status === "not seen") return `${caller} sends traces, but none of them shows this call. That is a hint and no proof: the call may be rare, or its library leaves no trace. Ask the owner before you remove it.`;
  if (iface.architectureState === "To-Be") return "This interface is planned (To-Be), so there is nothing to see yet.";
  if (hostingModel === "SaaS") return `${caller} is an external service (SaaS), so its calls do not show up in the traces of your own applications.`;
  return `Nothing that could have seen it is connected.${mayDecide ? ` To compare it with real calls, connect Grafana or Coolify under ${CONNECTIONS} and say there which item is ${caller}.` : ""}`;
}
