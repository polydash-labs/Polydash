import { describe, expect, it } from "vitest";
import { connectWithBroker, refreshConnectorSecret, revokeConnectorSecret, type OAuthDeps } from "./oauth-flow";
import type { ConnectorSecret } from "./oauth";

function brokerDeps(overrides: Partial<OAuthDeps> = {}): { deps: OAuthDeps; opened: string[] } {
  const opened: string[] = [];
  const deps: OAuthDeps = {
    listen: async () => 43123,
    wait: async () => ({ code: "auth-code", state: "state-value", ticket: "ticket-value" }),
    open: async (url) => {
      opened.push(url);
    },
    now: () => 1_000_000,
    ...overrides,
  };
  return { deps, opened };
}

describe("x broker connect", () => {
  it("signs in through the broker and stores the account label", async () => {
    const calls: Array<{ url: string; body: string }> = [];
    let state = "";
    const { deps, opened } = brokerDeps({
      open: async (url) => {
        opened.push(url);
        state = new URL(url).searchParams.get("state") ?? "";
      },
      wait: async () => ({ code: "auth-code", state, ticket: "ticket-value" }),
      fetchImpl: (async (url: string, init?: RequestInit) => {
        calls.push({ url: String(url), body: String(init?.body ?? "") });
        if (String(url).includes("/status")) return Response.json({ provider: "x", configured: true });
        if (String(url).includes("/redeem")) {
          const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
          expect(body.code).toBe("auth-code");
          expect(body.ticket).toBe("ticket-value");
          expect(typeof body.code_verifier).toBe("string");
          return Response.json({ accessToken: "x-access", refreshToken: "x-refresh", expiresIn: 7200, account: "@polydash" });
        }
        return new Response("no", { status: 404 });
      }) as typeof fetch,
    });
    const outcome = await connectWithBroker({ provider: "x", connector: "x", deps });
    expect(opened).toHaveLength(1);
    const start = new URL(opened[0]);
    expect(start.origin + start.pathname).toBe("https://polyagent.cloud/api/oauth/x/start");
    expect(start.searchParams.get("connector")).toBe("x");
    expect(start.searchParams.get("desktop_redirect")).toBe("http://127.0.0.1:43123/callback");
    expect(start.searchParams.get("code_challenge")?.length).toBe(43);
    expect(start.searchParams.get("state")).toBe(state);
    expect(calls.some((call) => call.url.includes("/redeem"))).toBe(true);
    expect(outcome.kind).toBe("connected");
    if (outcome.kind !== "connected") return;
    expect(outcome.secret.tier).toBe("broker");
    expect(outcome.secret.provider).toBe("x");
    expect(outcome.secret.connector).toBe("x");
    expect(outcome.secret.accessToken).toBe("x-access");
    expect(outcome.secret.refreshToken).toBe("x-refresh");
    expect(outcome.secret.expiresAt).toBe(1_000_000 + 7_200_000);
    expect(outcome.account).toBe("@polydash");
  });

  it("reports setup needed without opening the browser", async () => {
    const { deps, opened } = brokerDeps({
      fetchImpl: (async () => Response.json({ provider: "x", configured: false })) as typeof fetch,
    });
    const outcome = await connectWithBroker({ provider: "x", connector: "x", deps });
    expect(outcome).toEqual({ kind: "setup_needed" });
    expect(opened).toHaveLength(0);
  });

  it("discards the login when the returned state does not match", async () => {
    const { deps } = brokerDeps({
      wait: async () => ({ code: "auth-code", state: "someone-else", ticket: "ticket-value" }),
      fetchImpl: (async () => Response.json({ provider: "x", configured: true })) as typeof fetch,
    });
    await expect(connectWithBroker({ provider: "x", connector: "x", deps })).rejects.toThrow(/state did not match/);
  });
});

describe("x broker refresh and revoke", () => {
  const stale: ConnectorSecret = {
    accessToken: "old-access",
    refreshToken: "old-refresh",
    expiresAt: 1_000,
    tier: "broker",
    provider: "x",
    connector: "x",
    account: "@polydash",
  };

  it("stores the rotated refresh token X returns", async () => {
    const fetchImpl = (async (url: string, init?: RequestInit) => {
      expect(String(url)).toBe("https://polyagent.cloud/api/oauth/x/refresh");
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      expect(body.refresh_token).toBe("old-refresh");
      return Response.json({ accessToken: "next-access", refreshToken: "next-refresh", expiresIn: 7200 });
    }) as typeof fetch;
    const next = await refreshConnectorSecret(stale, fetchImpl, 1_000_000);
    expect(next?.accessToken).toBe("next-access");
    expect(next?.refreshToken).toBe("next-refresh");
    expect(next?.expiresAt).toBe(1_000_000 + 7_200_000);
    expect(next?.account).toBe("@polydash");
  });

  it("keeps the old refresh token when X returns none", async () => {
    const fetchImpl = (async () => Response.json({ accessToken: "next-access", expiresIn: 7200 })) as typeof fetch;
    const next = await refreshConnectorSecret(stale, fetchImpl, 1_000_000);
    expect(next?.accessToken).toBe("next-access");
    expect(next?.refreshToken).toBe("old-refresh");
  });

  it("does not refresh a token that is not near expiry", async () => {
    let calls = 0;
    const fetchImpl = (async () => {
      calls += 1;
      return Response.json({});
    }) as typeof fetch;
    const fresh: ConnectorSecret = { ...stale, expiresAt: 1_000_000 + 3_600_000 };
    const next = await refreshConnectorSecret(fresh, fetchImpl, 1_000_000);
    expect(next).toBe(fresh);
    expect(calls).toBe(0);
  });

  it("revokes the refresh token as well as the access token", async () => {
    const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
    const fetchImpl = (async (url: string, init?: RequestInit) => {
      calls.push({ url: String(url), body: JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown> });
      return Response.json({ revoked: true });
    }) as typeof fetch;
    await revokeConnectorSecret(stale, fetchImpl);
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe("https://polyagent.cloud/api/oauth/x/revoke");
    expect(calls[0].body.token).toBe("old-access");
    expect(calls[0].body.refresh_token).toBe("old-refresh");
  });

  it("revokes with the access token alone when there is no refresh token", async () => {
    const calls: Array<Record<string, unknown>> = [];
    const fetchImpl = (async (_url: string, init?: RequestInit) => {
      calls.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>);
      return Response.json({ revoked: true });
    }) as typeof fetch;
    await revokeConnectorSecret({ ...stale, refreshToken: undefined }, fetchImpl);
    expect(calls).toHaveLength(1);
    expect(calls[0].token).toBe("old-access");
    expect("refresh_token" in calls[0]).toBe(false);
  });
});
