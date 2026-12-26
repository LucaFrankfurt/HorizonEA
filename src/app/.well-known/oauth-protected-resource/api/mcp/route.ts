import { handleMetadataRequest } from "@/lib/mcp/oauth";

/**
 * /.well-known/oauth-protected-resource/api/mcp – tells MCP clients where to
 * sign in for /api/mcp (RFC 9728). Public by design: it is read before signing in.
 */
export { handleMetadataRequest as GET, handleMetadataRequest as OPTIONS };
