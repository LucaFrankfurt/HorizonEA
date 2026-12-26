import { createMcpHandler, type McpHttpHandler } from "@modelcontextprotocol/server";
import { getDb } from "../db/client";
import { hasRole, SYSTEM, type Principal } from "../auth/principal";
import { onDataChange } from "../events";
import { authorizeMcp } from "./auth";
import { notifyClients } from "./resources";
import { createHorizonServer } from "./server";

declare global {
  var __horizonMcpHandler: McpHttpHandler | undefined;
}
let handler: McpHttpHandler | undefined;

/**
 * Stateless Streamable HTTP: every request gets its own server instance, so any
 * replica can answer it. Serves protocol revision 2026-07-28 and, from the same
 * code, clients that still open with the 2025 `initialize` handshake.
 */
function getHandler(): McpHttpHandler {
  if (handler) return handler;
  handler = createMcpHandler(
    ({ era, authInfo }) => {
      const principal = (authInfo?.extra?.principal as Principal | undefined) ?? { ...SYSTEM, name: "Unknown", role: "viewer" };
      return createHorizonServer({ access: hasRole(principal, "editor") ? "write" : "read", getDb, principal }, era, "http");
    },
    { onerror: (error) => console.error(`[horizon-ea] MCP: ${error.message}`) },
  );
  // Changes made by other replicas arrive here as well, see src/lib/events.ts.
  const { notify } = handler;
  onDataChange("mcp", (change) => notifyClients(change, { listChanged: () => notify.resourcesChanged(), updated: (uri) => notify.resourceUpdated(uri) }));

  // Subscriptions are responses that never end by themselves. End them when the server
  // stops, or it would wait for them, and after a hot reload, so that clients reconnect.
  if (globalThis.__horizonMcpHandler) void globalThis.__horizonMcpHandler.close();
  else for (const signal of ["SIGTERM", "SIGINT"] as const) process.once(signal, () => void globalThis.__horizonMcpHandler?.close());
  return (globalThis.__horizonMcpHandler = handler);
}

/**
 * Lets web pages call the endpoint. `*` is safe here: browsers do not combine it
 * with cookies or a stored login, and authorizeMcp still refuses foreign origins
 * that send no token.
 */
const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Expose-Headers": "WWW-Authenticate" };
const PREFLIGHT = {
  ...CORS,
  "Access-Control-Allow-Methods": "POST",
  "Access-Control-Allow-Headers": "authorization, content-type, mcp-protocol-version, mcp-method, mcp-name",
  "Access-Control-Max-Age": "86400",
};

/** How often an open subscription is checked again. */
export const recheck = { intervalMs: 60_000 };

/**
 * A subscription is a response that stays open, so the check at its start is not
 * enough: it ends when the token was revoked, or the account lost its role.
 */
function endWhenRefused(response: Response, request: Request, principal: Principal): Response {
  if (!response.body || !response.headers.get("content-type")?.startsWith("text/event-stream")) return response;
  const reader = response.body.getReader();
  let timer: ReturnType<typeof setInterval>;
  const body = new ReadableStream<Uint8Array>({
    start() {
      timer = setInterval(async () => {
        const now = await authorizeMcp(request).catch(() => undefined); // e.g. the database is away: look again later
        const refused = now instanceof Response ? now.status === 401 || now.status === 403 : now && now.role !== principal.role;
        if (refused) await reader.cancel().catch(() => {});
      }, recheck.intervalMs);
      timer.unref();
    },
    async pull(controller) {
      try {
        const { done, value } = await reader.read();
        if (!done) return controller.enqueue(value);
        controller.close();
      } catch (error) {
        controller.error(error);
      }
      clearInterval(timer);
    },
    cancel(reason) {
      clearInterval(timer);
      return reader.cancel(reason);
    },
  });
  return new Response(body, { status: response.status, headers: response.headers });
}

export async function handleMcpRequest(request: Request): Promise<Response> {
  if (process.env.MCP_ENABLED === "false") return Response.json({ error: "The MCP endpoint is disabled on this instance" }, { status: 404 });
  // A preflight never carries credentials, so it is answered before the access check.
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: PREFLIGHT });

  const principal = await authorizeMcp(request);
  // The token itself is not passed on: nothing behind this point needs it.
  const response =
    principal instanceof Response
      ? principal
      : endWhenRefused(await getHandler().fetch(request, { authInfo: { token: "", clientId: principal.name, scopes: [], extra: { principal } } }), request, principal);
  for (const [name, value] of Object.entries(CORS)) response.headers.set(name, value);
  return response;
}
