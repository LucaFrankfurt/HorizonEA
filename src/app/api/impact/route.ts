import type { NextRequest } from "next/server";
import { ApiError, errorResponse, json } from "@/lib/api/crud";
import { idParameter, parseParameters } from "@/lib/api/query";
import { RESOURCES } from "@/lib/api/resources";
import { authorize } from "@/lib/auth/request";
import { loadDeployments } from "@/lib/data/flows";
import { loadModelFrom } from "@/lib/data/portfolio";
import { getDb } from "@/lib/db/client";
import { IMPACT_STARTS, impactReport, LANDSCAPES, withFoundEnvironments } from "@/lib/impact";
import { rowsOf } from "@/lib/mcp/lookup";
import { looseEnum } from "@/lib/validation";

/**
 * GET /api/impact?applicationId=…|assetId=…|technologyId=…&state=As-Is|To-Be
 * Every application that is affected when this one, the asset or the technology goes away.
 */
export async function GET(req: NextRequest) {
  try {
    await authorize(req, "viewer");
    const query = parseParameters(req.nextUrl.searchParams, {
      applicationId: idParameter,
      assetId: idParameter,
      technologyId: idParameter,
      state: looseEnum(LANDSCAPES),
    });
    const [type, ...others] = IMPACT_STARTS.filter((start) => query[`${start}Id`]);
    if (!type || others.length) throw new ApiError(400, "Give exactly one of applicationId, assetId and technologyId");
    const db = await getDb();
    const model = await loadModelFrom(db);
    const id = query[`${type}Id`]!.toLowerCase();
    if (!rowsOf(model, type).some((row) => row.id === id)) throw new ApiError(404, `${RESOURCES[type].label}: record not found`);
    return json(impactReport(withFoundEnvironments(model, await loadDeployments(model, db)), { type, id }, query.state));
  } catch (error) {
    return errorResponse(error);
  }
}
