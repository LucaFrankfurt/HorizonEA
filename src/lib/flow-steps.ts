import { eq } from "drizzle-orm";
import { z } from "zod";
import { ApiError } from "./api/errors";
import { createIn, lockRecord, updateIn, type Row } from "./api/records";
import type { Principal } from "./auth/principal";
import { withChanges } from "./changes";
import type { Database } from "./db/client";
import { applications, flowSteps, interfaceDataObjects, interfaces, type DataObject, type FlowStep } from "./db/schema";
import { draftSteps } from "./flow-view";
import { modelIn } from "./flows";
import { flowSchema, zodIssues } from "./validation";

const orderSchema = z.strictObject({ steps: z.array(z.array(z.guid("Must be a valid id").toLowerCase()).min(1, "Name at least one step").max(500)).max(500) });

/**
 * Puts the steps of a flow in a new order, all or nothing. Those in one list
 * happen at the same time. An order that was made for other steps than the flow
 * has by now is refused, because it would push somebody else's new step aside.
 */
export async function orderSteps(db: Database, flowId: string, input: Record<string, unknown>, by: Principal): Promise<FlowStep[]> {
  const parsed = orderSchema.safeParse(input);
  if (!parsed.success) throw new ApiError(422, "Validation failed", zodIssues(parsed.error));
  const { steps } = parsed.data;
  const ids = steps.flat();
  if (new Set(ids).size !== ids.length) throw new ApiError(422, "Validation failed", { steps: "Name every step only once" });

  return withChanges(db, by, async (tx, changes) => {
    // Nobody can add a step meanwhile: that needs the flow, too.
    await lockRecord(tx, "flow", flowId);
    const stored = await tx.select({ id: flowSteps.id }).from(flowSteps).where(eq(flowSteps.flowId, flowId)).orderBy(flowSteps.id).for("update");
    if (stored.length !== ids.length || stored.some(({ id }) => !ids.includes(id))) throw new ApiError(409, "The steps of this flow have changed in the meantime. Look at them again, then change the order");
    const ordered: Row[] = [];
    for (const [index, stage] of steps.entries()) for (const id of stage) ordered.push(await updateIn(tx, changes, "flowStep", id, { position: index + 1 }));
    return ordered as unknown as FlowStep[];
  });
}

const draftSchema = flowSchema.extend({ state: z.enum(["As-Is", "To-Be"]).optional() });

/**
 * Creates a flow with a step for every interface that carries the data object,
 * all or nothing: a start to put in order. With `state`, only the interfaces of
 * that architecture state.
 */
export async function flowFromWay(db: Database, dataObjectId: string, input: Record<string, unknown>, by: Principal): Promise<Row> {
  const parsed = draftSchema.safeParse(input);
  if (!parsed.success) throw new ApiError(422, "Validation failed", zodIssues(parsed.error));
  const { state, ...details } = parsed.data;

  return withChanges(db, by, async (tx, changes) => {
    const object = (await lockRecord(tx, "dataObject", dataObjectId)) as unknown as DataObject;
    const model = {
      applications: await tx.select().from(applications),
      interfaces: await tx.select().from(interfaces).orderBy(interfaces.name),
      dataObjects: [object],
      interfaceDataObjects: await tx.select().from(interfaceDataObjects).where(eq(interfaceDataObjects.dataObjectId, object.id)).orderBy(interfaceDataObjects.createdAt),
    };
    const steps = draftSteps(state ? modelIn(model, state === "As-Is" ? "as-is" : "to-be") : model, object);
    if (!steps.length) throw new ApiError(422, `No interface carries ${object.name}${state ? ` in the ${state} state` : ""}, so there is nothing to make steps of`);
    const flow = await createIn(tx, changes, "flow", details);
    for (const [index, step] of steps.entries()) await createIn(tx, changes, "flowStep", { ...step, flowId: flow.id, dataObjectId: object.id, position: index + 1 });
    return flow;
  });
}
