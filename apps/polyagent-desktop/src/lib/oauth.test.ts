import { describe, expect, it } from "vitest";
import { brokerStatus, prepareMcpOauth } from "./oauth-flow";
import {
  authorizationServerMetadataUrls,
  codeChallengeS256,
  dynamicClientRegistrationBody,
  parseWwwAuthenticate,
  resourceMetadataUrls,
  selectScopes,
  supportsPublicDcr,
  tokenNeedsRefresh,
  tokenRequestBody,
} from "./oauth";

describe("oauth", () => {
  it("builds the RFC 7636 S256 challenge and keeps the verifier out of it", async () => {
    const verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
    const challenge = await codeChallengeS256(verifier);
    expect(challenge).toBe("E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM");
    expect(challenge).not.toBe(verifier);
  });

  it("parses a 401 challenge and orders discovery URLs", () => {
    const header = 'Bearer realm="OAuth", resource_metadata="https://mcp.notion.com/.well-known/oauth-protected-resource/mcp", scope="default"';
    expect(parseWwwAuthenticate(header)).toEqual({
      resourceMetadata: "https://mcp.notion.com/.well-known/oauth-protected-resource/mcp",
      scope: "default",
    });
    expect(resourceMetadataUrls("https://api.githubcopilot.com/mcp/")).toEqual([
      "https://api.githubcopilot.com/.well-known/oauth-protected-resource/mcp",
      "https://api.githubcopilot.com/.well-known/oauth-protected-resource",
    ]);
    expect(authorizationServerMetadataUrls("https://github.com/login/oauth")).toEqual([
      "https://github.com/.well-known/oauth-authorization-server/login/oauth",
      "https://github.com/.well-known/openid-configuration/login/oauth",
      "https://github.com/login/oauth/.well-known/openid-configuration",
    ]);
  });

  it("selects scopes, refreshes only near expiry, and registers a public client", () => {
    expect(selectScopes("read write", ["read"])).toBe("read");
    expect(selectScopes("default", ["other"])).toBe("other");
    expect(selectScopes("default", [])).toBe("default");
    expect(selectScopes(undefined, ["openid", "email"])).toBe("openid email");
    expect(tokenNeedsRefresh(1_000, 1_000)).toBe(true);
    expect(tokenNeedsRefresh(120_000, 1_000)).toBe(false);
    expect(tokenNeedsRefresh(undefined, 1_000)).toBe(false);
    const body = dynamicClientRegistrationBody("http://127.0.0.1:9/callback");
    expect(body.token_endpoint_auth_method).toBe("none");
    expect(JSON.stringify(body)).not.toContain("secret");
    expect(supportsPublicDcr({ registration_endpoint: "https://mcp.example/register", authorization_endpoint: "https://mcp.example/authorize", token_endpoint: "https://mcp.example/token", token_endpoint_auth_methods_supported: ["none"] })).toBe(true);
    expect(supportsPublicDcr({ authorization_endpoint: "https://github.com/login/oauth/authorize", token_endpoint: "https://github.com/login/oauth/access_token" })).toBe(false);
  });

  it("reads the broker's configured flag so the UI can hide dead presets", async () => {
    const configured = (async () => Response.json({ provider: "github", configured: true })) as typeof fetch;
    const missing = (async () => Response.json({ provider: "x", configured: false })) as typeof fetch;
    const down = (async () => new Response("no", { status: 500 })) as typeof fetch;
    expect(await brokerStatus("github", configured)).toBe("ready");
    expect(await brokerStatus("x", missing)).toBe("setup_needed");
    expect(await brokerStatus("x", down)).toBe("setup_needed");
  });

  it("discovers a server, registers with PKCE, and does not send the verifier to the browser", async () => {
    const calls: string[] = [];
    const fetchImpl = (async (url: string, init?: RequestInit) => {
      calls.push(`${init?.method ?? "GET"} ${url}`);
      if (String(url) === "https://mcp.example/mcp") {
        return new Response("", { status: 401, headers: { "WWW-Authenticate": 'Bearer resource_metadata="https://mcp.example/.well-known/oauth-protected-resource", scope="default"' } });
      }
      if (String(url).includes("oauth-protected-resource")) {
        return Response.json({ resource: "https://mcp.example/mcp", authorization_servers: ["https://mcp.example"], scopes_supported: ["default"] });
      }
      if (String(url).includes("oauth-authorization-server")) {
        return Response.json({
          authorization_endpoint: "https://mcp.example/authorize",
          token_endpoint: "https://mcp.example/token",
          registration_endpoint: "https://mcp.example/register",
          token_endpoint_auth_methods_supported: ["none"],
          code_challenge_methods_supported: ["S256"],
        });
      }
      if (String(url) === "https://mcp.example/register") {
        return Response.json({ client_id: "public-client", token_endpoint_auth_method: "none" });
      }
      return new Response("missing", { status: 404 });
    }) as typeof fetch;

    const prepared = await prepareMcpOauth("https://mcp.example/mcp", "http://127.0.0.1:43123/callback", fetchImpl);
    expect(prepared?.clientId).toBe("public-client");
    expect(prepared?.authorizationUrl).toContain("code_challenge_method=S256");
    expect(prepared?.authorizationUrl).toContain("resource=https%3A%2F%2Fmcp.example%2Fmcp");
    expect(prepared?.authorizationUrl).not.toContain(prepared?.verifier ?? "missing-verifier");
    expect(calls.some((call) => call.startsWith("POST https://mcp.example/register"))).toBe(true);
    const refresh = tokenRequestBody({ grantType: "refresh_token", refreshToken: "refresh-me", clientId: "public-client", resource: "https://mcp.example/mcp" });
    expect(refresh.get("grant_type")).toBe("refresh_token");
    expect(refresh.get("code_verifier")).toBeNull();
  });
});
