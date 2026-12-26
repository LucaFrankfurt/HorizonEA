import Link from "next/link";
import { planText, type EolPlan, type EolPlanStatus } from "@/lib/eol-plan";
import type { Tone } from "@/lib/risk";
import { TONE_VAR } from "@/components/ui/badge";

const TONE: Record<EolPlanStatus, Tone> = { none: "red", overdue: "red", late: "orange", undated: "amber", "in-time": "green" };

/** Whether an initiative covers an end of life in time, with a link to it. */
export function EolPlanNote({ label, plan }: { label: string; plan: EolPlan }) {
  return (
    <span className="flex items-baseline gap-1.5 text-xs text-muted-foreground">
      <span aria-hidden className="size-1.5 shrink-0 -translate-y-px rounded-full" style={{ background: TONE_VAR[TONE[plan.status]] }} />
      <span>
        {label}: {planText(plan)}
        {plan.initiative && (
          <>
            {" · "}
            <Link href={`/transformations/${plan.initiative.id}`} className="hover:text-primary hover:underline">
              {plan.initiative.name}
            </Link>
          </>
        )}
      </span>
    </span>
  );
}
