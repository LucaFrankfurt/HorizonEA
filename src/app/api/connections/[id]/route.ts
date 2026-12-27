import { NextResponse } from "next/server";
import { errorResponse, json, readJson } from "@/lib/api/crud";
import { authorize } from "@/lib/auth/request";
import { deleteConnection, getConnection, updateConnection } from "@/lib/connections/store";
import { getDb } from "@/lib/db/client";

type Ctx = { params: Promise<{ id: string }> };

export async function GET(req: Request, ctx: Ctx) {
  try {
    await authorize(req, "editor");
    return json(await getConnection(await getDb(), (await ctx.params).id));
  } catch (error) {
    return errorResponse(error);
  }
}

export async function PATCH(req: Request, ctx: Ctx) {
  try {
    await authorize(req, "admin");
    return json(await updateConnection(await getDb(), (await ctx.params).id, await readJson(req)));
  } catch (error) {
    return errorResponse(error);
  }
}

export async function DELETE(req: Request, ctx: Ctx) {
  try {
    await authorize(req, "admin");
    await deleteConnection(await getDb(), (await ctx.params).id);
    return new NextResponse(null, { status: 204 });
  } catch (error) {
    return errorResponse(error);
  }
}
