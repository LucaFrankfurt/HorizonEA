import { defineConfig, devices } from "@playwright/test";

const PORT = Number(process.env.E2E_PORT ?? 3400);
/**
 * What a personal .env or the shell may set. The build copies .env, so without
 * this the tests would change the database it names. An empty value wins over .env.
 */
const NEUTRAL = Object.fromEntries(
  ["DATABASE_URL", "APP_URL", "ADMIN_EMAIL", "ADMIN_PASSWORD", "OIDC_ISSUER", "OIDC_CLIENT_ID", "OIDC_CLIENT_SECRET", "GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET", "GOOGLE_ALLOWED_DOMAINS", "BASIC_AUTH_PASSWORD", "AUTH_DISABLED", "MCP_TOKEN", "MCP_READ_TOKEN", "MCP_ENABLED", "ALLOW_DEMO_RESET", "ALLOW_REPLACE_IMPORT"].map((name) => [name, ""]),
);
const server = (port: number, env: Record<string, string>) => ({
  command: "node e2e/server.mjs",
  url: `http://127.0.0.1:${port}/api/health`,
  env: {
    ...NEUTRAL,
    PORT: String(port),
    HOSTNAME: "127.0.0.1",
    PGLITE_DATA_DIR: "memory://",
    SEED_DEMO_DATA: "true",
    ENCRYPTION_KEY: "only for the end-to-end tests",
    CONNECTION_ALLOW_PRIVATE: "true",
    EOL_LOOKUP: "true",
    ...env,
  },
  reuseExistingServer: false,
});

/** Runs against the production build: `npm run build` first. Each server has its own in-memory demo database. */
export default defineConfig({
  testDir: "e2e",
  // The tests share one database, so they run one after the other.
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  timeout: 30_000,
  reporter: process.env.CI ? [["github"], ["html", { open: "never" }]] : "list",
  use: { trace: "retain-on-failure", screenshot: "only-on-failure" },
  projects: [
    { name: "app", testIgnore: /login\.spec/, use: { ...devices["Desktop Chrome"], baseURL: `http://127.0.0.1:${PORT}` } },
    { name: "login", testMatch: /login\.spec/, use: { ...devices["Desktop Chrome"], baseURL: `http://127.0.0.1:${PORT + 1}` } },
  ],
  webServer: [server(PORT, { AUTH_DISABLED: "true" }), server(PORT + 1, { ADMIN_EMAIL: "admin@example.com", ADMIN_PASSWORD: "correct horse battery", GOOGLE_CLIENT_ID: "e2e", GOOGLE_CLIENT_SECRET: "e2e" })],
});
