/** Starts the standalone build the way the Docker image does. `next start` does not support `output: "standalone"`. */
import { cpSync, existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const app = path.join(root, ".next/standalone");
if (!existsSync(path.join(app, "server.js"))) throw new Error("No production build found. Run npm run build first.");
cpSync(path.join(root, ".next/static"), path.join(app, ".next/static"), { recursive: true });
cpSync(path.join(root, "public"), path.join(app, "public"), { recursive: true });

// The tests must work without endoflife.date, so a small extract takes the place of its index.
const index = readFileSync(path.join(root, "e2e/endoflife.json"));
const { fetch } = globalThis;
globalThis.fetch = async (input, init) => (String(input) === "https://endoflife.date/api/v1/products/full" ? new Response(index) : fetch(input, init));

await import(pathToFileURL(path.join(app, "server.js")).href);
