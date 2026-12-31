import type { DataObject } from "@/lib/db/schema";
import type { Way } from "@/lib/flows";

export interface DiagramApplication {
  name: string;
  /** SaaS. */
  external: boolean;
}

/** The way of a data object from left to right. Stub: replaced by the part that builds the diagrams. */
export function WayDiagram({ way, object, applications }: { way: Way; object: Pick<DataObject, "id" | "name" | "classification" | "personalData">; applications: Record<string, DiagramApplication>; interfaces: Record<string, string> }) {
  return (
    <p>
      {object.name}: {way.applicationIds.map((id) => applications[id].name).join(", ")}
    </p>
  );
}
