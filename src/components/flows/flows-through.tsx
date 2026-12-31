import Link from "next/link";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import type { FlowPart } from "@/lib/flows";

/** The named flows that need an interface or an application. Nothing when there are none. */
export function FlowsThrough({ parts, noun }: { parts: FlowPart[]; noun: "interface" | "application" }) {
  if (!parts.length) return null;
  return (
    <Card>
      <CardHeader>
        <CardTitle>Flows through it ({parts.length})</CardTitle>
        <CardDescription>
          {noun === "interface" ? "What runs over this interface from beginning to end, with the steps that do." : "What runs through this application from beginning to end, with the steps it takes part in or passes on."}
        </CardDescription>
      </CardHeader>
      <CardContent>
        <ul className="flex flex-col divide-y">
          {parts.map(({ flow, steps }) => (
            <li key={flow.id} className="py-2 text-sm first:pt-0 last:pb-0 [overflow-wrap:anywhere]">
              <Link href={`/flows/${flow.id}`} className="font-medium hover:text-primary hover:underline">
                {flow.name}
              </Link>
              <p className="text-xs text-muted-foreground">
                {steps.map((step, i) => (
                  <span key={step.id}>
                    {i > 0 && " · "}
                    <Link href={`/flows/${flow.id}#step-${step.id}`} className="hover:text-foreground hover:underline">
                      {step.name}
                    </Link>
                  </span>
                ))}
              </p>
            </li>
          ))}
        </ul>
      </CardContent>
    </Card>
  );
}
