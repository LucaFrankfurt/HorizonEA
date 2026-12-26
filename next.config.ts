import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Self-contained server bundle for the Docker image.
  output: "standalone",
  // Database drivers must not be bundled: PGlite ships a WASM binary and
  // `pg` has optional native bindings.
  serverExternalPackages: ["@electric-sql/pglite", "pg"],
  // Migrations are read from disk at runtime; make sure tracing ships them.
  outputFileTracingIncludes: {
    "/**": ["./drizzle/**/*"],
  },
  // Never ship the local embedded database with the build output.
  outputFileTracingExcludes: {
    "/**": ["./data/**/*"],
  },
  experimental: {
    // Above the import limit (src/lib/import-limit.ts): longer bodies are cut off here without an error.
    proxyClientMaxBodySize: "22mb",
  },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          // No other site may frame the app and trick people into clicking its buttons.
          { key: "Content-Security-Policy", value: "frame-ancestors 'none'" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "same-origin" },
        ],
      },
      {
        source: "/:path*",
        has: [{ type: "header", key: "x-forwarded-proto", value: "https" }],
        headers: [{ key: "Strict-Transport-Security", value: "max-age=31536000" }],
      },
    ];
  },
  poweredByHeader: false,
  devIndicators: false,
};

export default nextConfig;
