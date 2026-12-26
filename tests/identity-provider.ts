import { createHash, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { exportJWK, generateKeyPair, SignJWT, type JWTPayload } from "jose";

export const CLIENT = { id: "horizon", secret: "client-secret" };

/**
 * A small OpenID Connect provider for tests. Everybody who arrives is signed in
 * as `person` at once; `idToken` and `tamper` change what it answers.
 */
export async function startIdentityProvider(port = 0) {
  const [signing, foreign] = await Promise.all([generateKeyPair("RS256"), generateKeyPair("RS256")]);
  const jwk = { ...(await exportJWK(signing.publicKey)), kid: "k1", alg: "RS256", use: "sig" };
  const codes = new Map<string, { nonce: string; challenge: string; redirectUri: string; claims: JWTPayload }>();
  const accessTokens = new Map<string, JWTPayload>();

  const provider = {
    issuer: "",
    /** Claims of the person who signs in. */
    person: { sub: "ada", name: "Ada Lovelace", email: "ada@example.com", email_verified: true } as JWTPayload,
    /** Claims that only the userinfo endpoint answers. */
    userinfoOnly: [] as string[],
    /** Replaces claims of the next ID tokens, e.g. a wrong nonce. */
    idToken: {} as JWTPayload,
    /** Signs with a key that is not published. */
    foreignKey: false,
    /** Error instead of a code, as when somebody cancels. */
    refusal: "",
    requests: [] as string[],
    sign(claims: JWTPayload, { foreignKey = false, expiresIn = 300 } = {}) {
      const now = Math.floor(Date.now() / 1000);
      return new SignJWT({ iss: provider.issuer, iat: now, exp: now + expiresIn, ...claims }).setProtectedHeader({ alg: "RS256", kid: "k1" }).sign((foreignKey ? foreign : signing).privateKey);
    },
    /** An access token for the MCP endpoint. */
    accessToken(claims: JWTPayload = {}, options?: { foreignKey?: boolean; expiresIn?: number }) {
      return provider.sign({ ...provider.person, aud: "http://localhost:3000/api/mcp", ...claims }, options);
    },
    close: () => new Promise((resolve) => (server.closeAllConnections(), server.close(resolve))),
  };

  const server = createServer(async (req, res) => {
    const url = new URL(req.url!, provider.issuer);
    provider.requests.push(url.pathname);
    const send = (status: number, body: unknown) => res.writeHead(status, { "content-type": "application/json", "access-control-allow-origin": "*" }).end(JSON.stringify(body));
    switch (url.pathname) {
      case "/.well-known/openid-configuration":
        return send(200, {
          issuer: provider.issuer,
          authorization_endpoint: `${provider.issuer}/authorize`,
          token_endpoint: `${provider.issuer}/token`,
          userinfo_endpoint: `${provider.issuer}/userinfo`,
          jwks_uri: `${provider.issuer}/jwks`,
          response_types_supported: ["code"],
          subject_types_supported: ["public"],
          id_token_signing_alg_values_supported: ["RS256"],
          code_challenge_methods_supported: ["S256"],
        });
      case "/jwks":
        return send(200, { keys: [jwk] });
      case "/authorize": {
        const query = url.searchParams;
        const back = new URL(query.get("redirect_uri")!);
        back.searchParams.set("state", query.get("state")!);
        if (provider.refusal) back.searchParams.set("error", provider.refusal);
        else {
          const code = randomUUID();
          codes.set(code, { nonce: query.get("nonce")!, challenge: query.get("code_challenge")!, redirectUri: query.get("redirect_uri")!, claims: { ...provider.person } });
          back.searchParams.set("code", code);
        }
        return res.writeHead(302, { location: back.href }).end();
      }
      case "/token": {
        let body = "";
        for await (const chunk of req) body += chunk;
        const form = new URLSearchParams(body);
        const grant = codes.get(form.get("code") ?? "");
        codes.delete(form.get("code") ?? "");
        const isMcpClient = form.get("client_id") === "mcp-client"; // public: PKCE only
        if (!isMcpClient && req.headers.authorization !== `Basic ${Buffer.from(`${CLIENT.id}:${encodeURIComponent(CLIENT.secret).replace("-", "%2D")}`).toString("base64")}`) return send(401, { error: "invalid_client" });
        const challenge = createHash("sha256").update(form.get("code_verifier") ?? "").digest("base64url");
        if (!grant || grant.challenge !== challenge || grant.redirectUri !== form.get("redirect_uri")) return send(400, { error: "invalid_grant" });
        if (isMcpClient) return send(200, { access_token: await provider.sign({ ...grant.claims, aud: form.get("resource")! }), token_type: "Bearer", expires_in: 300 });
        const accessToken = randomUUID();
        accessTokens.set(accessToken, grant.claims);
        const claims = Object.fromEntries(Object.entries(grant.claims).filter(([name]) => !provider.userinfoOnly.includes(name)));
        const idToken = await provider.sign({ ...claims, aud: CLIENT.id, nonce: grant.nonce, ...provider.idToken }, { foreignKey: provider.foreignKey });
        return send(200, { access_token: accessToken, token_type: "Bearer", expires_in: 300, id_token: idToken });
      }
      case "/userinfo": {
        const claims = accessTokens.get(req.headers.authorization?.slice(7) ?? "");
        return claims ? send(200, claims) : send(401, { error: "invalid_token" });
      }
      default:
        return send(404, {});
    }
  });
  await new Promise<void>((resolve) => server.listen(port, "127.0.0.1", resolve));
  provider.issuer = `http://localhost:${(server.address() as AddressInfo).port}`;
  return provider;
}
