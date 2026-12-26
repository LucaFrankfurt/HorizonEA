import { asc, eq } from "drizzle-orm";
import { z } from "zod";
import { ApiError, errorResponse, json, readJson } from "@/lib/api/crud";
import { authorize } from "@/lib/auth/request";
import { getDb } from "@/lib/db/client";
import { savedViews } from "@/lib/db/schema";
import { zodIssues } from "@/lib/validation";

const schema = z.strictObject({
  name: z.string().trim().min(1, "Required").max(80),
  // Only pages of this app: the view becomes a link.
  path: z.string().max(200).regex(/^\/[a-z-]+(\/[a-z-]+)*$/, "Must be a page of this app"),
  query: z.string().max(2000),
});

/** GET /api/views?path=/applications – saved views of a page, or of all pages. */
export async function GET(req: Request) {
  try {
    await authorize(req, "viewer");
    const path = new URL(req.url).searchParams.get("path");
    const db = await getDb();
    return json(
      await db
        .select()
        .from(savedViews)
        .where(path ? eq(savedViews.path, path) : undefined)
        .orderBy(asc(savedViews.path), asc(savedViews.name)),
    );
  } catch (error) {
    return errorResponse(error);
  }
}

/** POST /api/views {name, path, query} – saves a view; an existing one of that name on the page is replaced. */
export async function POST(req: Request) {
  try {
    const by = await authorize(req, "editor");
    const parsed = schema.safeParse(await readJson(req));
    if (!parsed.success) throw new ApiError(422, "Validation failed", zodIssues(parsed.error));
    const db = await getDb();
    const [view] = await db
      .insert(savedViews)
      .values({ ...parsed.data, createdBy: by.name })
      .onConflictDoUpdate({ target: [savedViews.path, savedViews.name], set: { query: parsed.data.query, createdBy: by.name, updatedAt: new Date() } })
      .returning();
    return json(view, 201);
  } catch (error) {
    return errorResponse(error);
  }
}
