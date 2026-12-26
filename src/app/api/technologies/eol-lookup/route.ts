import { inArray } from "drizzle-orm";
import { z } from "zod";
import { ApiError, errorResponse, json, readJson } from "@/lib/api/crud";
import { authorize } from "@/lib/auth/request";
import { getDb } from "@/lib/db/client";
import { technologies } from "@/lib/db/schema";
import { applyEolDates, lookupEolDates } from "@/lib/eol-lookup";
import { zodIssues } from "@/lib/validation";

const date = z.string().nullable();
const lookupSchema = z.strictObject({ ids: z.array(z.guid()).max(1000).optional() });
const applySchema = z.strictObject({
  accept: z
    .array(
      z.strictObject({
        id: z.guid(),
        revision: z.number().int(),
        product: z.string().min(1).max(100),
        cycle: z.string().min(1).max(60),
        releaseDate: date,
        eolDate: date,
        extendedSupportEndDate: date,
      }),
    )
    .min(1)
    .max(1000),
});

function parse<T>(schema: z.ZodType<T>, body: unknown): T {
  const parsed = schema.safeParse(body);
  if (!parsed.success) throw new ApiError(422, "Validation failed", zodIssues(parsed.error));
  return parsed.data;
}

/** POST /api/technologies/eol-lookup {ids?} – compares lifecycle dates with endoflife.date. Changes nothing. */
export async function POST(req: Request) {
  try {
    await authorize(req, "editor");
    const { ids } = parse(lookupSchema, await readJson(req));
    const db = await getDb();
    const rows = await db
      .select()
      .from(technologies)
      .where(ids ? inArray(technologies.id, ids) : undefined)
      .orderBy(technologies.name, technologies.version);
    return json({ proposals: await lookupEolDates(rows) });
  } catch (error) {
    return errorResponse(error);
  }
}

/** PATCH /api/technologies/eol-lookup {accept} – stores accepted proposals, all or none. */
export async function PATCH(req: Request) {
  try {
    const by = await authorize(req, "editor");
    const { accept } = parse(applySchema, await readJson(req));
    return json({ updated: await applyEolDates(await getDb(), accept, by) });
  } catch (error) {
    return errorResponse(error);
  }
}
