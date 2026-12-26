/** Loads .env files the way Next.js does, so that scripts and app use the same database. */
import path from "node:path";
import { fileURLToPath } from "node:url";
import nextEnv from "@next/env"; // CommonJS: no named exports

export const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
nextEnv.loadEnvConfig(root, process.env.NODE_ENV !== "production");

// Scripts may be started from any folder.
process.env.MIGRATIONS_DIR ??= path.join(root, "drizzle");
process.env.PGLITE_DATA_DIR ??= path.join(root, "data", "pglite");
