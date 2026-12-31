"use client";

import { useViewMode } from "@/components/layout/view-mode";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { VIEW_MODES } from "@/lib/delta";
import { pluralize } from "@/lib/utils";
import { WayDiagram } from "./way-diagram";
import { ChangeLegend } from "./change-legend";
import { diagramNames, waysIn, type WaysModel } from "./ways";

/** The picture on the page of a data object, in the landscape chosen in the header. */
export function DataObjectWay({ model }: { model: WaysModel }) {
  const { mode } = useViewMode();
  const [{ object, way }] = waysIn(model, mode);
  return (
    <Card>
      <CardHeader>
        <CardTitle>The way it takes</CardTitle>
        <CardDescription>
          Where it comes from, what it goes through and who gets it at the end. Follows from the interfaces that carry it. {VIEW_MODES.find((m) => m.value === mode)!.label}.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <WayDiagram way={way} object={object} {...diagramNames(model, mode)} />
        {!way.edges.length && (
          <p className="text-sm text-muted-foreground">
            {model.interfaces.length
              ? `In the other one ${pluralize(model.interfaces.length, "interface carries", "interfaces carry")} it: use the switch at the top.`
              : "Its way is drawn here as soon as it is added to the interfaces that carry it."}
          </p>
        )}
        {mode === "delta" && <ChangeLegend />}
      </CardContent>
    </Card>
  );
}
