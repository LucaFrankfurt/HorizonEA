import { z } from "zod";
import { ApiError } from "./api/errors";
import { createIn } from "./api/records";
import type { Principal } from "./auth/principal";
import { withChanges } from "./changes";
import type { Database } from "./db/client";
import { dataObjects, interfaceDataObjects } from "./db/schema";
import { dataObjectSchema, interfaceDataObjectSchema, zodIssues } from "./validation";

const schema = z.strictObject({
  dataObjects: z
    .array(
      dataObjectSchema.pick({ name: true, classification: true, personalData: true }).extend({
        interfaces: z.array(interfaceDataObjectSchema.pick({ direction: true, notes: true }).extend({ id: interfaceDataObjectSchema.shape.interfaceId })).min(1, "Name at least one interface").max(2000),
      }),
    )
    .min(1, "Name at least one data object")
    .max(500),
});

/**
 * Creates data objects and links them to interfaces, all or nothing. An object
 * that exists under the name only gets the links: a list on somebody's screen
 * may be older than what others have decided about it. Another letter case is the
 * same name, unless there is one that is written exactly like it.
 */
export async function linkDataObjects(db: Database, input: Record<string, unknown>, by: Principal): Promise<{ created: number; linked: number }> {
  const parsed = schema.safeParse(input);
  if (!parsed.success) throw new ApiError(422, "Validation failed", zodIssues(parsed.error));

  return withChanges(db, by, async (tx, changes) => {
    const stored = await tx.select({ id: dataObjects.id, name: dataObjects.name }).from(dataObjects);
    const ids = new Map([...stored.map(({ id, name }) => [name.toLowerCase(), id] as const), ...stored.map(({ id, name }) => [name, id] as const)]);
    const pair = (interfaceId: string, dataObjectId: string) => `${interfaceId} ${dataObjectId}`;
    const links = new Set((await tx.select().from(interfaceDataObjects)).map((link) => pair(link.interfaceId, link.dataObjectId)));
    const report = { created: 0, linked: 0 };
    for (const { interfaces, ...object } of parsed.data.dataObjects) {
      let dataObjectId = ids.get(object.name) ?? ids.get(object.name.toLowerCase());
      if (!dataObjectId) {
        dataObjectId = String((await createIn(tx, changes, "dataObject", object)).id);
        ids.set(object.name.toLowerCase(), dataObjectId);
        report.created++;
      }
      for (const { id: interfaceId, ...link } of interfaces) {
        if (links.has(pair(interfaceId, dataObjectId))) continue;
        links.add(pair(interfaceId, dataObjectId));
        await createIn(tx, changes, "interfaceDataObject", { ...link, interfaceId, dataObjectId });
        report.linked++;
      }
    }
    return report;
  });
}
