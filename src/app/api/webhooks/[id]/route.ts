import { NextResponse } from "next/server";
import { errorResponse, json, readJson } from "@/lib/api/crud";
import { authorize } from "@/lib/auth/request";
import { getDb } from "@/lib/db/client";
import { deleteWebhook, updateWebhook } from "@/lib/webhook-admin";

type Ctx = { params: Promise<{ id: string }> };

export async function PATCH(req: Request, ctx: Ctx) {
  try {
    await authorize(req, "admin");
    return json(await updateWebhook(await getDb(), (await ctx.params).id, await readJson(req)));
  } catch (error) {
    return errorResponse(error);
  }
}

export async function DELETE(req: Request, ctx: Ctx) {
  try {
    await authorize(req, "admin");
    await deleteWebhook(await getDb(), (await ctx.params).id);
    return new NextResponse(null, { status: 204 });
  } catch (error) {
    return errorResponse(error);
  }
}
