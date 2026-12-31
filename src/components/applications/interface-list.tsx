"use client";

import { ArrowLeftRight, ArrowRight } from "lucide-react";
import Link from "next/link";
import { DataObjectBadge, DeltaBadge, StateBadge } from "@/components/badges";
import { DeleteButton } from "@/components/forms/delete-button";
import type { Option } from "@/components/forms/entity-form";
import { useViewMode } from "@/components/layout/view-mode";
import type { CarriedObject } from "@/lib/data-flows";
import { interfaceDelta, visibleInMode } from "@/lib/delta";
import type { Interface } from "@/lib/db/schema";
import { lostSteps } from "@/lib/flow-view";
import { EditInterface } from "./application-actions";

export interface InterfaceRow extends Interface {
  partnerId: string;
  partnerName: string;
  viaName: string | null;
  outbound: boolean;
  objects: CarriedObject[];
  /** How many steps of flows go over it. */
  steps: number;
}

export function InterfaceList({ rows, applications }: { rows: InterfaceRow[]; applications: Option[] }) {
  const { mode } = useViewMode();
  const visible = rows.filter((r) => visibleInMode(r.architectureState, mode));
  if (!visible.length) {
    return <p className="py-6 text-center text-sm text-muted-foreground">No interfaces in this architecture state.</p>;
  }
  const groups = [
    { title: "Outbound (calls or sends to)", items: visible.filter((r) => r.outbound) },
    { title: "Inbound (called by or receives from)", items: visible.filter((r) => !r.outbound) },
  ];
  return (
    <div className="flex flex-col gap-4">
      {groups.map(
        (g) =>
          g.items.length > 0 && (
            <div key={g.title}>
              <p className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">{g.title}</p>
              <ul className="divide-y rounded-lg border">
                {g.items.map((r) => (
                  <li key={r.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2">
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="flex items-center gap-1.5 text-sm">
                        {r.direction === "Bidirectional" ? (
                          <ArrowLeftRight className="size-3.5 shrink-0 text-muted-foreground" />
                        ) : (
                          <ArrowRight className={`size-3.5 shrink-0 text-muted-foreground ${r.outbound ? "" : "rotate-180"}`} />
                        )}
                        <Link href={`/applications/${r.partnerId}`} className="truncate font-medium hover:text-primary hover:underline">
                          {r.partnerName}
                        </Link>
                      </span>
                      <span className="truncate text-xs text-muted-foreground">
                        <Link href={`/interfaces/${r.id}`} className="text-foreground underline underline-offset-2 hover:text-primary">
                          {r.name}
                        </Link>{" "}
                        · {r.integrationPattern}
                        {r.protocol ? ` · ${r.protocol}` : ""}
                        {r.viaName ? ` · passed on by ${r.viaName}` : ""}
                        {r.dataFlow && !r.objects.length ? ` · ${r.dataFlow}` : ""}
                      </span>
                      {r.objects.length > 0 && (
                        <span className="mt-1 flex flex-wrap gap-1">
                          {r.objects.map((object) => (
                            <DataObjectBadge key={object.linkId} object={object} />
                          ))}
                        </span>
                      )}
                    </span>
                    {mode === "delta" ? <DeltaBadge status={interfaceDelta(r)} /> : <StateBadge value={r.architectureState} />}
                    <span className="flex">
                      <EditInterface iface={r} applications={applications} />
                      <DeleteButton url={`/api/interfaces/${r.id}`} name={`interface "${r.name}"`} consequence={`Its links to data objects are deleted as well.${lostSteps(r.steps, "over it")} The data objects stay.`} compact />
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          ),
      )}
    </div>
  );
}
