import { NextResponse } from "next/server";
import { errorResponse, json, readJson } from "@/lib/api/crud";
import { authorize } from "@/lib/auth/request";
import { deleteUser, updateUser } from "@/lib/auth/users";
import { getDb } from "@/lib/db/client";

type Ctx = { params: Promise<{ id: string }> };

/** PATCH /api/users/:id – any of { email, name, role, active, password } */
export async function PATCH(req: Request, ctx: Ctx) {
  try {
    await authorize(req, "admin");
    return json(await updateUser(await getDb(), (await ctx.params).id, await readJson(req)));
  } catch (error) {
    return errorResponse(error);
  }
}

export async function DELETE(req: Request, ctx: Ctx) {
  try {
    await authorize(req, "admin");
    await deleteUser(await getDb(), (await ctx.params).id);
    return new NextResponse(null, { status: 204 });
  } catch (error) {
    return errorResponse(error);
  }
}
