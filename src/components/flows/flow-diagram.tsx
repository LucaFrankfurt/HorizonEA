import type { DataObject } from "@/lib/db/schema";
import type { FlowStage } from "@/lib/flows";
import type { InterfaceStatus } from "@/lib/observed";
import type { DiagramApplication } from "./way-diagram";

/** The steps of a flow, one below the other, between the applications next to each other. Stub: replaced by the part that builds the diagrams. */
export function FlowDiagram({
  stages,
  applications,
}: {
  stages: FlowStage[];
  applications: Record<string, DiagramApplication>;
  objects: Record<string, Pick<DataObject, "name" | "classification" | "personalData">>;
  interfaces: Record<string, string>;
  /** By interface: whether a real call was seen. */
  observed?: Record<string, InterfaceStatus>;
}) {
  return (
    <ol>
      {stages.flat().map(({ step, number, from, to }) => (
        <li key={step.id}>
          {number} {applications[from].name} → {applications[to].name}: {step.name}
        </li>
      ))}
    </ol>
  );
}
