import { McpServer, type McpRequestContext } from "@modelcontextprotocol/server";
import packageJson from "../../../package.json";
import { registerConnectionTools } from "./connection-tools";
import type { McpContext } from "./context";
import { registerPrompts } from "./prompts";
import { registerReadTools } from "./read-tools";
import { registerResources } from "./resources";
import { registerWriteTools } from "./write-tools";

const INSTRUCTIONS = `HorizonEA is an enterprise architecture repository: applications, technologies with end-of-life dates, IT assets, interfaces with the data they carry, flows that go over them step by step, and the initiatives that move the landscape from As-Is to To-Be.

Start with get_portfolio_summary for the overview or search when you look for something specific. List tools return compact rows with total and nextOffset; get tools return one record with everything linked to it. Records can be addressed by name or id. Risk, EOL status and delta are computed by HorizonEA: quote them instead of deriving your own. The resource horizon://data-model explains every field and rule.`;

const READ_ONLY_NOTE = "\n\nThis connection is read-only: there are no tools that change data.";
const WRITE_NOTE =
  "\n\nLook a record up before you change it, and reuse existing names and business domains. Prefer import_records (dry run first) for more than a few records.";

/** The SDK asks for a fresh server per HTTP request, or per connection on stdio. */
export function createHorizonServer(ctx: McpContext, era: McpRequestContext["era"], transport: "http" | "stdio"): McpServer {
  // Stateless HTTP has no channel to push anything to a 2025-era client, so do not promise it.
  const canNotify = era === "modern" || transport === "stdio";
  const server = new McpServer(
    { name: "horizon-ea", title: "HorizonEA", version: packageJson.version },
    {
      instructions: INSTRUCTIONS + (ctx.access === "write" ? WRITE_NOTE : READ_ONLY_NOTE),
      capabilities: {
        // The sets of tools and prompts are fixed for the life of a process.
        tools: { listChanged: false },
        prompts: { listChanged: false },
        resources: { listChanged: canNotify, ...(era === "modern" ? { subscribe: true } : {}) },
      },
      // Tools and prompts change only with a new release. Private: the tool list depends on the caller's access.
      cacheHints: Object.fromEntries(
        (["server/discover", "tools/list", "prompts/list", "resources/templates/list"] as const).map((method) => [method, { ttlMs: 300_000, cacheScope: "private" as const }]),
      ),
      maxToolInputElements: 200_000,
    },
  );
  registerReadTools(server, ctx);
  if (ctx.access === "write") {
    registerWriteTools(server, ctx);
    registerConnectionTools(server, ctx);
  }
  registerResources(server, ctx);
  registerPrompts(server, ctx);
  return server;
}
