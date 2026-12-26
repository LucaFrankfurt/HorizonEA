import { ApiError, errorResponse, json } from "@/lib/api/crud";
import { authorize } from "@/lib/auth/request";
import { withChanges } from "@/lib/changes";
import { getDb } from "@/lib/db/client";
import { clearDatabase } from "@/lib/db/collections";
import { seedDatabase } from "@/lib/db/seed";
import { demoResetAllowed } from "@/lib/env";

/**
 * POST /api/demo-data          – wipe everything and load the demo data set
 * POST /api/demo-data?empty=1  – wipe everything (start from scratch)
 * Works only where ALLOW_DEMO_RESET is on, see `src/lib/env.ts`.
 */
export async function POST(req: Request) {
  try {
    const by = await authorize(req, "admin");
    if (!demoResetAllowed()) throw new ApiError(403, "Demo data reset is switched off on this instance. Set ALLOW_DEMO_RESET=true to allow it");
    const db = await getDb();
    if (["1", "true"].includes(new URL(req.url).searchParams.get("empty") ?? "")) {
      await withChanges(db, by, async (tx, changes) => {
        await clearDatabase(tx);
        changes.push({ action: "clear", key: null, counts: {} });
      }, { exclusive: true });
      return json({ cleared: true });
    }
    const seeded = await withChanges(db, by, async (tx, changes) => {
      const counts = await seedDatabase(tx, { reset: true });
      changes.push({ action: "seed", key: null, counts });
      return counts;
    }, { exclusive: true });
    return json({ seeded });
  } catch (error) {
    return errorResponse(error);
  }
}
