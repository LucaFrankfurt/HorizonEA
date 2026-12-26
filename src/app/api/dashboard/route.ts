import { errorResponse, json } from "@/lib/api/crud";
import { authorize } from "@/lib/auth/request";
import { buildDashboard } from "@/lib/data/dashboard";
import { loadModelFrom } from "@/lib/data/portfolio";
import { getDb } from "@/lib/db/client";

/** GET /api/dashboard – KPIs, EOL warnings and risk radar as JSON (for reporting tools). */
export async function GET(req: Request) {
  try {
    await authorize(req, "viewer");
    return json(buildDashboard(await loadModelFrom(await getDb())));
  } catch (error) {
    return errorResponse(error);
  }
}
