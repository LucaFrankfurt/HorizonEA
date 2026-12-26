import { handleMcpRequest } from "@/lib/mcp/http";

/**
 * /api/mcp – Model Context Protocol endpoint (Streamable HTTP).
 * Does its own authentication (see src/lib/mcp/auth.ts), so src/proxy.ts lets it through.
 * GET and DELETE belonged to 2025 sessions; the handler answers them with 405.
 */
export { handleMcpRequest as GET, handleMcpRequest as POST, handleMcpRequest as DELETE, handleMcpRequest as OPTIONS };
