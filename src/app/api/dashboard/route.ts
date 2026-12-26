import { errorResponse, json } from "@/lib/api/crud";
import { authorize } from "@/lib/auth/request";
import { buildDashboard } from "@/lib/data/dashboard";
import { loadModel } from "@/lib/data/model";

/** GET /api/dashboard – KPIs, EOL warnings and risk radar as JSON (for reporting tools). */
export async function GET(req: Request) {
  try {
    await authorize(req, "viewer");
    return json(buildDashboard(await loadModel()));
  } catch (error) {
    return errorResponse(error);
  }
}
