import { ApiError, errorResponse, json } from "@/lib/api/crud";
import { authorize } from "@/lib/auth/request";
import { withChanges } from "@/lib/changes";
import { getDb } from "@/lib/db/client";
import { clearDatabase, seedDatabase } from "@/lib/db/seed";

/**
 * POST /api/demo-data          – wipe everything and load the demo data set
 * POST /api/demo-data?empty=1  – wipe everything (start from scratch)
 * Disable with ALLOW_DEMO_RESET=false.
 */
export async function POST(req: Request) {
  try {
    const by = await authorize(req, "admin");
    if (process.env.ALLOW_DEMO_RESET === "false") throw new ApiError(403, "Demo data reset is disabled on this instance");
    const db = await getDb();
    if (new URL(req.url).searchParams.get("empty")) {
      await withChanges(db, by, async (tx, changes) => {
        await clearDatabase(tx);
        changes.push({ action: "clear", key: null, counts: {} });
      });
      return json({ cleared: true });
    }
    const seeded = await withChanges(db, by, async (tx, changes) => {
      const counts = await seedDatabase(tx, { reset: true });
      changes.push({ action: "seed", key: null, counts });
      return counts;
    });
    return json({ seeded });
  } catch (error) {
    return errorResponse(error);
  }
}
