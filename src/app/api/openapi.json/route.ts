import { errorResponse, json } from "@/lib/api/crud";
import { openApiDocument } from "@/lib/api/openapi";
import { authorize } from "@/lib/auth/request";

/** GET /api/openapi.json – machine-readable description of the REST API. */
export async function GET(req: Request) {
  try {
    await authorize(req, "viewer");
    return json(openApiDocument());
  } catch (error) {
    return errorResponse(error);
  }
}
