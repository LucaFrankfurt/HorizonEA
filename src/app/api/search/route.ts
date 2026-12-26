import { ApiError, errorResponse, json } from "@/lib/api/crud";
import { authorize } from "@/lib/auth/request";
import { loadModel } from "@/lib/data/model";
import { searchRecords } from "@/lib/data/search";

/** GET /api/search?q=… – finds records of every type by name and other texts, a few per type. */
export async function GET(req: Request) {
  try {
    await authorize(req, "viewer");
    const q = new URL(req.url).searchParams.get("q") ?? "";
    if (q.length > 200) throw new ApiError(400, "Invalid query parameter", { q: "At most 200 characters" });
    return json({ hits: searchRecords(await loadModel(), q) });
  } catch (error) {
    return errorResponse(error);
  }
}
