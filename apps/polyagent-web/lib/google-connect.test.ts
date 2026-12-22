import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createHash } from "node:crypto";
import {
  GOOGLE_HOSTED_CONNECTOR,
  GOOGLE_PKCE_KEY,
  buildGoogleStartUrl,
  clearPkceState,
  createOAuthState,
  createPkcePair,
  parseGoogleCallbackParams,
  readPkceState,
  redeemGoogleCode,
  refreshGoogleToken,
  revokeGoogleToken,
  savePkceState,
} from "./google-connect.ts";

function stubSessionStorage() {
  const store = new Map<string, string>();
  (globalThis as unknown as { sessionStorage: Storage }).sessionStorage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, value);
    },
    removeItem: (key: string) => {
      store.delete(key);
    },
    clear: () => store.clear(),
    key: (index: number) => [...store.keys()][index] ?? null,
    get length() {
      return store.size;
    },
  };
  return store;
}

function stubFetch(handler: (url: string, init?: RequestInit) => Response) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  (globalThis as unknown as { fetch: typeof fetch }).fetch = (async (url: string | URL, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    return handler(String(url), init);
  }) as typeof fetch;
  return calls;
}

describe("google web connect", () => {
  it("creates a PKCE pair whose challenge is the S256 of the verifier", async () => {
    const { verifier, challenge } = await createPkcePair();
    assert.match(verifier, /^[A-Za-z0-9._~-]{43,128}$/);
    const expected = createHash("sha256").update(verifier).digest("base64url");
    assert.equal(challenge, expected);
    assert.match(createOAuthState(), /^[A-Za-z0-9_-]{32}$/);
  });

  it("builds a start URL for the combined Google connector and this origin's /chat", () => {
    const url = new URL(buildGoogleStartUrl("https://polyagent.cloud", "state-value-1", "challenge-value"));
    assert.equal(url.origin + url.pathname, "https://polyagent.cloud/api/oauth/google/start");
    assert.equal(url.searchParams.get("state"), "state-value-1");
    assert.equal(url.searchParams.get("code_challenge"), "challenge-value");
    assert.equal(url.searchParams.get("connector"), GOOGLE_HOSTED_CONNECTOR);
    assert.equal(url.searchParams.get("connector"), "google");
    assert.equal(url.searchParams.get("web_redirect"), "https://polyagent.cloud/chat");
    assert.equal(url.searchParams.get("desktop_redirect"), null);
  });

  it("parses the broker's /chat return and rejects an incomplete one", () => {
    assert.deepEqual(
      parseGoogleCallbackParams("?code=auth-code&state=state-value-1&ticket=ticket-value"),
      { code: "auth-code", state: "state-value-1", ticket: "ticket-value" },
    );
    assert.equal(parseGoogleCallbackParams("?code=auth-code&state=state-value-1"), null);
    assert.equal(parseGoogleCallbackParams(""), null);
    assert.equal(parseGoogleCallbackParams("?error=access_denied&state=state-value-1"), null);
  });

  it("keeps the PKCE verifier across the redirect in sessionStorage only", () => {
    const store = stubSessionStorage();
    assert.equal(readPkceState(), null);
    savePkceState({ state: "state-value-1", verifier: "verifier-value" });
    assert.equal(store.get(GOOGLE_PKCE_KEY), JSON.stringify({ state: "state-value-1", verifier: "verifier-value" }));
    assert.deepEqual(readPkceState(), { state: "state-value-1", verifier: "verifier-value" });
    clearPkceState();
    assert.equal(store.get(GOOGLE_PKCE_KEY), undefined);
    assert.equal(readPkceState(), null);
  });

  it("redeems a code for tokens and reports a broker error plainly", async () => {
    const calls = stubFetch((url) => {
      if (url === "/api/oauth/google/redeem") {
        return Response.json({ accessToken: "web-access", refreshToken: "web-refresh", account: "ada@example.com" });
      }
      return new Response("no", { status: 404 });
    });
    const redeemed = await redeemGoogleCode({ code: "auth-code", verifier: "verifier-value", ticket: "ticket-value" });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, "/api/oauth/google/redeem");
    const sent = JSON.parse(String(calls[0].init.body));
    assert.equal(sent.code, "auth-code");
    assert.equal(sent.code_verifier, "verifier-value");
    assert.equal(sent.ticket, "ticket-value");
    assert.ok("connection" in redeemed);
    if ("connection" in redeemed) {
      assert.equal(redeemed.connection.accessToken, "web-access");
      assert.equal(redeemed.connection.refreshToken, "web-refresh");
      assert.equal(redeemed.connection.account, "ada@example.com");
    }
    stubFetch(() => Response.json({ error: "This login expired. Connect again." }, { status: 400 }));
    const failed = await redeemGoogleCode({ code: "auth-code", verifier: "verifier-value", ticket: "ticket-value" });
    assert.ok("error" in failed);
    if ("error" in failed) assert.match(failed.error, /expired/);
  });

  it("refreshes with the refresh token and keeps the old one when none is returned", async () => {
    const calls = stubFetch((url) => {
      if (url === "/api/oauth/google/refresh") return Response.json({ accessToken: "next-access", expiresIn: 3600 });
      return new Response("no", { status: 404 });
    });
    const refreshed = await refreshGoogleToken("web-refresh");
    assert.equal(calls.length, 1);
    assert.equal(JSON.parse(String(calls[0].init.body)).refresh_token, "web-refresh");
    assert.ok("accessToken" in refreshed);
    if ("accessToken" in refreshed) {
      assert.equal(refreshed.accessToken, "next-access");
      assert.equal(refreshed.refreshToken, undefined);
    }
    stubFetch(() => Response.json({ error: "Refresh failed." }, { status: 400 }));
    const failed = await refreshGoogleToken("dead-refresh");
    assert.ok("error" in failed);
  });

  it("revokes best-effort and never throws", async () => {
    const calls = stubFetch(() => Response.json({ revoked: true }));
    await revokeGoogleToken("web-refresh");
    assert.equal(calls.length, 1);
    assert.equal(JSON.parse(String(calls[0].init.body)).token, "web-refresh");
    stubFetch(() => {
      throw new Error("network down");
    });
    await revokeGoogleToken("web-refresh");
  });
});
