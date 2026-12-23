import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  CONNECTOR_SCOPES,
  authorizeRedirect,
  envNames,
  handleCallback,
  handleRedeem,
  handleRefresh,
  handleRevoke,
  handleStart,
  handleStatus,
  isAllowedDesktopRedirect,
  isAllowedWebRedirect,
  isWebRedirectShape,
  pkceMatches,
  redirectUri,
  signTicket,
  verifyTicket,
} from "./oauth-broker.ts";

const env = {
  POLYAGENT_OAUTH_GOOGLE_CLIENT_ID: "google-client",
  POLYAGENT_OAUTH_GOOGLE_CLIENT_SECRET: "google-secret-value",
  POLYAGENT_OAUTH_GITHUB_CLIENT_ID: "github-client",
  POLYAGENT_OAUTH_GITHUB_CLIENT_SECRET: "github-secret-value",
  POLYAGENT_OAUTH_SLACK_CLIENT_ID: "slack-client",
  POLYAGENT_OAUTH_SLACK_CLIENT_SECRET: "slack-secret-value",
};

const verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
const challenge = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM";

describe("oauth broker", () => {
  it("uses the founder redirect and env names", () => {
    assert.equal(redirectUri("google"), "https://polyagent.cloud/api/oauth/google/callback");
    assert.equal(redirectUri("github"), "https://polyagent.cloud/api/oauth/github/callback");
    assert.equal(redirectUri("slack"), "https://polyagent.cloud/api/oauth/slack/callback");
    assert.equal(redirectUri("x"), "https://polyagent.cloud/api/oauth/x/callback");
    assert.equal(redirectUri("notion"), "https://polyagent.cloud/api/oauth/notion/callback");
    assert.equal(redirectUri("vercel"), "https://polyagent.cloud/api/oauth/vercel/callback");
    assert.deepEqual(envNames("google"), {
      id: "POLYAGENT_OAUTH_GOOGLE_CLIENT_ID",
      secret: "POLYAGENT_OAUTH_GOOGLE_CLIENT_SECRET",
    });
    assert.deepEqual(envNames("x"), { id: "POLYAGENT_OAUTH_X_CLIENT_ID", secret: "POLYAGENT_OAUTH_X_CLIENT_SECRET" });
    assert.ok(pkceMatches(verifier, challenge));
    assert.equal(pkceMatches(verifier, "not-the-challenge"), false);
  });

  it("explains a cut-short connect link to browsers, JSON to API callers", async () => {
    // Old Windows builds split the start URL at the first &, so the
    // browser arrived with state only and no code_challenge.
    const url = "https://polyagent.cloud/api/oauth/github/start?state=abcdefghij";
    const page = await handleStart(new Request(url, { headers: { Accept: "text/html" } }), "github", env);
    assert.equal(page.status, 400);
    assert.match(page.headers.get("content-type") ?? "", /text\/html/);
    assert.match(await page.text(), /cut short/);
    const api = await handleStart(new Request(url, { headers: { Accept: "application/json" } }), "github", env);
    assert.equal(api.status, 400);
    assert.match(await api.text(), /Missing PKCE/);
  });

  it("rejects a foreign redirect and an expired ticket", () => {
    assert.equal(isAllowedDesktopRedirect("http://127.0.0.1:43123/callback"), true);
    assert.equal(isAllowedDesktopRedirect("polyagent://oauth/callback"), true);
    assert.equal(isAllowedDesktopRedirect("https://evil.example/callback"), false);
    const ticket = signTicket({ p: "google", s: "state-value", c: challenge, n: "gmail", e: 1_000, r: "http://127.0.0.1:43123/callback" }, "google-secret-value");
    assert.equal(verifyTicket(ticket, "google-secret-value", 2_000), null);
    assert.ok(verifyTicket(ticket, "google-secret-value", 500));
    assert.equal(verifyTicket(ticket, "other-secret", 500), null);
  });

  it("shows setup needed when Google credentials are missing", async () => {
    const response = await handleStart(new Request("https://polyagent.cloud/api/oauth/google/start", { headers: { Accept: "application/json" } }), "google", {});
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.status, "setup_needed");
    const status = await handleStatus("google", {});
    assert.equal((await status.json()).configured, false);
  });

  it("sends Gmail through the Google client and blocks an open redirect", async () => {
    const bad = await handleStart(
      new Request(`https://polyagent.cloud/api/oauth/google/start?state=state-value-1&code_challenge=${challenge}&connector=gmail&desktop_redirect=https://evil.example/callback`),
      "google",
      env,
    );
    assert.equal(bad.status, 400);
    const start = await handleStart(
      new Request(`https://polyagent.cloud/api/oauth/google/start?state=state-value-1&code_challenge=${challenge}&connector=gmail&desktop_redirect=http://127.0.0.1:43123/callback`),
      "google",
      env,
      1_000,
    );
    assert.equal(start.status, 302);
    const location = new URL(start.headers.get("location") ?? "");
    assert.equal(location.origin + location.pathname, "https://accounts.google.com/o/oauth2/v2/auth");
    assert.equal(location.searchParams.get("redirect_uri"), "https://polyagent.cloud/api/oauth/google/callback");
    assert.equal(location.searchParams.get("scope"), CONNECTOR_SCOPES.gmail.join(" "));
    assert.equal(location.searchParams.get("code_challenge"), challenge);
    const slack = authorizeRedirect({ provider: "slack", clientId: "slack-client", connector: "slack", state: "ticket", challenge });
    assert.equal(new URL(slack).searchParams.get("user_scope"), CONNECTOR_SCOPES.slack.join(","));
  });

  it("revokes a Notion token server-side instead of dropping it locally only", async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const fetchImpl = (async (url: string, init?: RequestInit) => {
      calls.push({ url, init: init ?? {} });
      return Response.json({});
    }) as typeof fetch;
    const envWithNotion = {
      ...env,
      POLYAGENT_OAUTH_NOTION_CLIENT_ID: "notion-client",
      POLYAGENT_OAUTH_NOTION_CLIENT_SECRET: "notion-secret-value",
    };
    const revoked = await handleRevoke(
      new Request("https://polyagent.cloud/api/oauth/notion/revoke", { method: "POST", body: JSON.stringify({ token: "ntn-token" }) }),
      "notion",
      envWithNotion,
      fetchImpl,
    );
    const revokedBody = (await revoked.json()) as { revoked?: boolean };
    assert.equal(revokedBody.revoked, true);
    assert.equal(JSON.stringify(revokedBody).includes("notion-secret-value"), false);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, "https://api.notion.com/v1/oauth/revoke");
    assert.equal(calls[0].init.method, "POST");
    const headers = new Headers(calls[0].init.headers);
    assert.ok(headers.get("Authorization")?.startsWith("Basic "));
    assert.equal(headers.get("Notion-Version"), "2022-06-28");
    const body = JSON.parse(String(calls[0].init.body));
    assert.equal(body.token, "ntn-token");
    assert.equal(body.client_id, "notion-client");
    assert.equal(body.client_secret, "notion-secret-value");

    // No broker credentials: honest failure, no provider call.
    const unconfigured = await handleRevoke(
      new Request("https://polyagent.cloud/api/oauth/notion/revoke", { method: "POST", body: JSON.stringify({ token: "ntn-token" }) }),
      "notion",
      {},
      fetchImpl,
    );
    assert.equal((await unconfigured.json()).revoked, false);
    assert.equal(calls.length, 1);
  });

  it("returns the provider token to the desktop and does not echo the client secret", async () => {
    const ticket = signTicket({ p: "google", s: "state-value-1", c: challenge, n: "gmail", e: 5_000, r: "http://127.0.0.1:43123/callback" }, "google-secret-value");
    const callback = await handleCallback(
      new Request(`https://polyagent.cloud/api/oauth/google/callback?code=auth-code&state=${encodeURIComponent(ticket)}`),
      "google",
      env,
      1_000,
    );
    const back = new URL(callback.headers.get("location") ?? "");
    assert.equal(back.origin, "http://127.0.0.1:43123");
    assert.equal(back.searchParams.get("code"), "auth-code");
    assert.equal(back.searchParams.get("state"), "state-value-1");
    const fetchImpl = (async (url: string) => {
      if (String(url).includes("oauth2.googleapis.com/token")) {
        return Response.json({ access_token: "access-token", refresh_token: "refresh-token", expires_in: 3600 });
      }
      if (String(url).includes("userinfo")) return Response.json({ email: "ada@example.com" });
      return new Response("no", { status: 404 });
    }) as typeof fetch;
    const redeemed = await handleRedeem(
      new Request("https://polyagent.cloud/api/oauth/google/redeem", { method: "POST", body: JSON.stringify({ code: "auth-code", code_verifier: verifier, ticket }) }),
      "google",
      env,
      fetchImpl,
      1_000,
    );
    const body = await redeemed.json();
    assert.equal(body.accessToken, "access-token");
    assert.equal(body.account, "ada@example.com");
    assert.equal(JSON.stringify(body).includes("google-secret-value"), false);
    const mismatch = await handleRedeem(
      new Request("https://polyagent.cloud/api/oauth/google/redeem", { method: "POST", body: JSON.stringify({ code: "auth-code", code_verifier: `${verifier}x`, ticket }) }),
      "google",
      env,
      fetchImpl,
      1_000,
    );
    assert.equal(mismatch.status, 400);
    const refreshed = await handleRefresh(
      new Request("https://polyagent.cloud/api/oauth/google/refresh", { method: "POST", body: JSON.stringify({ refresh_token: "refresh-token" }) }),
      "google",
      env,
      (async () => Response.json({ access_token: "next-access", expires_in: 1800 })) as typeof fetch,
    );
    assert.equal((await refreshed.json()).accessToken, "next-access");
  });
});

describe("x broker", () => {
  const envWithX = {
    ...env,
    POLYAGENT_OAUTH_X_CLIENT_ID: "x-client",
    POLYAGENT_OAUTH_X_CLIENT_SECRET: "x-secret-value",
  };

  it("reports X as unconfigured and never pretends to work", async () => {
    const status = await handleStatus("x", {});
    assert.equal((await status.json()).configured, false);
    const start = await handleStart(
      new Request("https://polyagent.cloud/api/oauth/x/start", { headers: { Accept: "application/json" } }),
      "x",
      {},
    );
    assert.equal((await start.json()).status, "setup_needed");
    const redeem = await handleRedeem(
      new Request("https://polyagent.cloud/api/oauth/x/redeem", { method: "POST", body: JSON.stringify({ code: "c", code_verifier: verifier, ticket: "t" }) }),
      "x",
      {},
    );
    assert.equal((await redeem.json()).status, "setup_needed");
    const refresh = await handleRefresh(
      new Request("https://polyagent.cloud/api/oauth/x/refresh", { method: "POST", body: JSON.stringify({ refresh_token: "r" }) }),
      "x",
      {},
    );
    assert.equal((await refresh.json()).status, "setup_needed");
    let calls = 0;
    const fetchImpl = (async () => {
      calls += 1;
      return Response.json({});
    }) as typeof fetch;
    const revoked = await handleRevoke(
      new Request("https://polyagent.cloud/api/oauth/x/revoke", { method: "POST", body: JSON.stringify({ token: "t" }) }),
      "x",
      {},
      fetchImpl,
    );
    assert.equal((await revoked.json()).revoked, false);
    assert.equal(calls, 0);
  });

  it("sends X through the PKCE authorize URL with read+write scopes (posting approval-gated)", async () => {
    const start = await handleStart(
      new Request(`https://polyagent.cloud/api/oauth/x/start?state=state-value-1&code_challenge=${challenge}&connector=x&desktop_redirect=http://127.0.0.1:43123/callback`),
      "x",
      envWithX,
      1_000,
    );
    assert.equal(start.status, 302);
    const location = new URL(start.headers.get("location") ?? "");
    assert.equal(location.origin + location.pathname, "https://x.com/i/oauth2/authorize");
    assert.equal(location.searchParams.get("scope"), "tweet.read tweet.write users.read offline.access");
    assert.equal(location.searchParams.get("scope")?.includes("tweet.write"), true); // posting is approval-gated in chat
    assert.equal(location.searchParams.get("code_challenge"), challenge);
    assert.equal(location.searchParams.get("code_challenge_method"), "S256");
    assert.equal(location.searchParams.get("redirect_uri"), "https://polyagent.cloud/api/oauth/x/callback");
    assert.equal(location.searchParams.get("client_id"), "x-client");
    assert.ok((location.searchParams.get("state") ?? "").length > 20);
    const direct = authorizeRedirect({ provider: "x", clientId: "x-client", connector: "x", state: "ticket", challenge });
    assert.equal(new URL(direct).searchParams.get("scope"), CONNECTOR_SCOPES.x.join(" "));
  });

  it("exchanges an X code with Basic auth + PKCE and proves the account with users/me", async () => {
    const ticket = signTicket({ p: "x", s: "state-value-1", c: challenge, n: "x", e: 5_000, r: "http://127.0.0.1:43123/callback" }, "x-secret-value");
    const callback = await handleCallback(
      new Request(`https://polyagent.cloud/api/oauth/x/callback?code=auth-code&state=${encodeURIComponent(ticket)}`),
      "x",
      envWithX,
      1_000,
    );
    assert.equal(callback.status, 302);
    const back = new URL(callback.headers.get("location") ?? "");
    assert.equal(back.searchParams.get("code"), "auth-code");
    assert.equal(back.searchParams.get("state"), "state-value-1");
    assert.equal(back.searchParams.get("ticket"), ticket);

    const seen: Array<{ url: string; init: RequestInit }> = [];
    const fetchImpl = (async (url: string, init?: RequestInit) => {
      seen.push({ url, init: init ?? {} });
      if (String(url).includes("2/oauth2/token")) {
        const headers = new Headers(init?.headers);
        assert.equal(headers.get("Authorization"), `Basic ${Buffer.from("x-client:x-secret-value").toString("base64")}`);
        assert.equal(headers.get("Content-Type"), "application/x-www-form-urlencoded");
        const body = new URLSearchParams(String(init?.body ?? ""));
        assert.equal(body.get("grant_type"), "authorization_code");
        assert.equal(body.get("code"), "auth-code");
        assert.equal(body.get("code_verifier"), verifier);
        assert.equal(body.get("redirect_uri"), "https://polyagent.cloud/api/oauth/x/callback");
        assert.equal(body.get("client_id"), "x-client");
        return Response.json({ access_token: "x-access", refresh_token: "x-refresh", expires_in: 7200, token_type: "bearer" });
      }
      if (String(url).includes("2/users/me")) {
        assert.equal(new Headers(init?.headers).get("Authorization"), "Bearer x-access");
        return Response.json({ data: { id: "123", name: "Polydash", username: "polydash" } });
      }
      return new Response("no", { status: 404 });
    }) as typeof fetch;
    const redeemed = await handleRedeem(
      new Request("https://polyagent.cloud/api/oauth/x/redeem", { method: "POST", body: JSON.stringify({ code: "auth-code", code_verifier: verifier, ticket }) }),
      "x",
      envWithX,
      fetchImpl,
      1_000,
    );
    const body = await redeemed.json();
    assert.equal(body.accessToken, "x-access");
    assert.equal(body.refreshToken, "x-refresh");
    assert.equal(body.expiresIn, 7200);
    assert.equal(body.account, "@polydash");
    assert.equal(JSON.stringify(body).includes("x-secret-value"), false);
    assert.deepEqual(
      seen.map((call) => call.url),
      ["https://api.x.com/2/oauth2/token", "https://api.x.com/2/users/me"],
    );
  });

  it("rotates the X refresh token and keeps the old one only as a fallback", async () => {
    const rotated = await handleRefresh(
      new Request("https://polyagent.cloud/api/oauth/x/refresh", { method: "POST", body: JSON.stringify({ refresh_token: "old-refresh" }) }),
      "x",
      envWithX,
      (async (url: string, init?: RequestInit) => {
        const headers = new Headers(init?.headers);
        assert.equal(headers.get("Authorization"), `Basic ${Buffer.from("x-client:x-secret-value").toString("base64")}`);
        const form = new URLSearchParams(String(init?.body ?? ""));
        assert.equal(form.get("grant_type"), "refresh_token");
        assert.equal(form.get("refresh_token"), "old-refresh");
        assert.equal(String(url), "https://api.x.com/2/oauth2/token");
        return Response.json({ access_token: "next-access", refresh_token: "next-refresh", expires_in: 7200 });
      }) as typeof fetch,
    );
    const rotatedBody = await rotated.json();
    assert.equal(rotatedBody.accessToken, "next-access");
    // X refresh tokens are single-use: the new one must be what gets stored.
    assert.equal(rotatedBody.refreshToken, "next-refresh");

    const noRotation = await handleRefresh(
      new Request("https://polyagent.cloud/api/oauth/x/refresh", { method: "POST", body: JSON.stringify({ refresh_token: "old-refresh" }) }),
      "x",
      envWithX,
      (async () => Response.json({ access_token: "next-access", expires_in: 7200 })) as typeof fetch,
    );
    const fallbackBody = await noRotation.json();
    assert.equal(fallbackBody.accessToken, "next-access");
    assert.equal(fallbackBody.refreshToken, "old-refresh");
  });

  it("revokes both X tokens on disconnect", async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const fetchImpl = (async (url: string, init?: RequestInit) => {
      calls.push({ url, init: init ?? {} });
      return Response.json({});
    }) as typeof fetch;
    const revoked = await handleRevoke(
      new Request("https://polyagent.cloud/api/oauth/x/revoke", { method: "POST", body: JSON.stringify({ token: "x-access", refresh_token: "x-refresh" }) }),
      "x",
      envWithX,
      fetchImpl,
    );
    assert.equal((await revoked.json()).revoked, true);
    assert.equal(calls.length, 2);
    for (const call of calls) {
      assert.equal(call.url, "https://api.x.com/2/oauth2/revoke");
      assert.equal(new Headers(call.init.headers).get("Authorization"), `Basic ${Buffer.from("x-client:x-secret-value").toString("base64")}`);
    }
    assert.equal(new URLSearchParams(String(calls[0].init.body)).get("token_type_hint"), "access_token");
    assert.equal(new URLSearchParams(String(calls[0].init.body)).get("token"), "x-access");
    assert.equal(new URLSearchParams(String(calls[1].init.body)).get("token_type_hint"), "refresh_token");
    assert.equal(new URLSearchParams(String(calls[1].init.body)).get("token"), "x-refresh");

    const accessOnly = await handleRevoke(
      new Request("https://polyagent.cloud/api/oauth/x/revoke", { method: "POST", body: JSON.stringify({ token: "x-access" }) }),
      "x",
      envWithX,
      fetchImpl,
    );
    assert.equal((await accessOnly.json()).revoked, true);
    assert.equal(calls.length, 3);
  });
});

describe("linear and spotify broker", () => {
  const envWithBoth = {
    ...env,
    POLYAGENT_OAUTH_LINEAR_CLIENT_ID: "linear-client",
    POLYAGENT_OAUTH_LINEAR_CLIENT_SECRET: "linear-secret-value",
    POLYAGENT_OAUTH_SPOTIFY_CLIENT_ID: "spotify-client",
    POLYAGENT_OAUTH_SPOTIFY_CLIENT_SECRET: "spotify-secret-value",
  };

  it("uses the founder redirect and env names", () => {
    assert.equal(redirectUri("linear"), "https://polyagent.cloud/api/oauth/linear/callback");
    assert.equal(redirectUri("spotify"), "https://polyagent.cloud/api/oauth/spotify/callback");
    assert.deepEqual(envNames("linear"), { id: "POLYAGENT_OAUTH_LINEAR_CLIENT_ID", secret: "POLYAGENT_OAUTH_LINEAR_CLIENT_SECRET" });
    assert.deepEqual(envNames("spotify"), { id: "POLYAGENT_OAUTH_SPOTIFY_CLIENT_ID", secret: "POLYAGENT_OAUTH_SPOTIFY_CLIENT_SECRET" });
    // Linear asks for one read scope only; Spotify asks for reads plus
    // playback control (approval-gated play/pause), never playlist edits.
    assert.deepEqual(CONNECTOR_SCOPES.linear, ["read"]);
    assert.ok(CONNECTOR_SCOPES.spotify.includes("user-read-playback-state"));
    assert.ok(CONNECTOR_SCOPES.spotify.includes("user-modify-playback-state"));
    assert.equal(CONNECTOR_SCOPES.spotify.some((scope) => scope.includes("playlist-modify")), false);
    assert.equal(CONNECTOR_SCOPES.spotify.some((scope) => scope.includes("library-modify")), false);
  });

  it("reports both as unconfigured and never pretends to work", async () => {
    for (const provider of ["linear", "spotify"] as const) {
      const status = await handleStatus(provider, {});
      assert.equal((await status.json()).configured, false);
      const start = await handleStart(
        new Request(`https://polyagent.cloud/api/oauth/${provider}/start`, { headers: { Accept: "application/json" } }),
        provider,
        {},
      );
      assert.equal((await start.json()).status, "setup_needed");
      const redeem = await handleRedeem(
        new Request(`https://polyagent.cloud/api/oauth/${provider}/redeem`, { method: "POST", body: JSON.stringify({ code: "c", code_verifier: verifier, ticket: "t" }) }),
        provider,
        {},
      );
      assert.equal((await redeem.json()).status, "setup_needed");
    }
  });

  it("sends Calendar through the Google client with the calendar scope", async () => {
    const start = await handleStart(
      new Request(`https://polyagent.cloud/api/oauth/google/start?state=state-value-1&code_challenge=${challenge}&connector=gcal&desktop_redirect=http://127.0.0.1:43123/callback`),
      "google",
      env,
      1_000,
    );
    assert.equal(start.status, 302);
    const location = new URL(start.headers.get("location") ?? "");
    assert.equal(location.searchParams.get("scope"), CONNECTOR_SCOPES.gcal.join(" "));
    assert.ok(location.searchParams.get("scope")?.includes("calendar.readonly"));
    // Gmail and Drive scopes are not smuggled into the Calendar sign-in.
    assert.equal(location.searchParams.get("scope")?.includes("gmail.readonly"), false);
    assert.equal(location.searchParams.get("scope")?.includes("drive.readonly"), false);
    const wrong = await handleStart(
      new Request(`https://polyagent.cloud/api/oauth/google/start?state=state-value-1&code_challenge=${challenge}&connector=spotify&desktop_redirect=http://127.0.0.1:43123/callback`),
      "google",
      env,
      1_000,
    );
    assert.equal(wrong.status, 400);
  });

  it("sends Linear through its authorize URL with the read scope only", async () => {
    const start = await handleStart(
      new Request(`https://polyagent.cloud/api/oauth/linear/start?state=state-value-1&code_challenge=${challenge}&connector=linear&desktop_redirect=http://127.0.0.1:43123/callback`),
      "linear",
      envWithBoth,
      1_000,
    );
    assert.equal(start.status, 302);
    const location = new URL(start.headers.get("location") ?? "");
    assert.equal(location.origin + location.pathname, "https://linear.app/oauth/authorize");
    assert.equal(location.searchParams.get("scope"), "read");
    assert.equal(location.searchParams.get("redirect_uri"), "https://polyagent.cloud/api/oauth/linear/callback");
    assert.equal(location.searchParams.get("client_id"), "linear-client");
    const direct = authorizeRedirect({ provider: "linear", clientId: "linear-client", connector: "linear", state: "ticket", challenge });
    assert.equal(new URL(direct).searchParams.get("scope"), "read");
  });

  it("sends Spotify through its authorize URL with read scopes plus playback control", async () => {
    const start = await handleStart(
      new Request(`https://polyagent.cloud/api/oauth/spotify/start?state=state-value-1&code_challenge=${challenge}&connector=spotify&desktop_redirect=http://127.0.0.1:43123/callback`),
      "spotify",
      envWithBoth,
      1_000,
    );
    assert.equal(start.status, 302);
    const location = new URL(start.headers.get("location") ?? "");
    assert.equal(location.origin + location.pathname, "https://accounts.spotify.com/authorize");
    assert.equal(location.searchParams.get("scope"), CONNECTOR_SCOPES.spotify.join(" "));
    assert.equal(location.searchParams.get("redirect_uri"), "https://polyagent.cloud/api/oauth/spotify/callback");
    assert.equal(location.searchParams.get("client_id"), "spotify-client");
  });

  it("exchanges a Linear code and proves the account with the viewer query", async () => {
    const ticket = signTicket({ p: "linear", s: "state-value-1", c: challenge, n: "linear", e: 5_000, r: "http://127.0.0.1:43123/callback" }, "linear-secret-value");
    const seen: Array<{ url: string; init: RequestInit }> = [];
    const fetchImpl = (async (url: string, init?: RequestInit) => {
      seen.push({ url, init: init ?? {} });
      if (String(url).includes("api.linear.app/oauth/token")) {
        const form = new URLSearchParams(String(init?.body ?? ""));
        assert.equal(form.get("grant_type"), "authorization_code");
        assert.equal(form.get("code"), "auth-code");
        assert.equal(form.get("code_verifier"), verifier);
        assert.equal(form.get("redirect_uri"), "https://polyagent.cloud/api/oauth/linear/callback");
        assert.equal(form.get("client_id"), "linear-client");
        assert.equal(form.get("client_secret"), "linear-secret-value");
        return Response.json({ access_token: "lin-access", refresh_token: "lin-refresh", expires_in: 3600 });
      }
      if (String(url).includes("api.linear.app/graphql")) {
        assert.equal(new Headers(init?.headers).get("Authorization"), "Bearer lin-access");
        assert.equal(JSON.parse(String(init?.body ?? "{}")).query, "query { viewer { name email } }");
        return Response.json({ data: { viewer: { name: "Ada", email: "ada@example.com" } } });
      }
      return new Response("no", { status: 404 });
    }) as typeof fetch;
    const redeemed = await handleRedeem(
      new Request("https://polyagent.cloud/api/oauth/linear/redeem", { method: "POST", body: JSON.stringify({ code: "auth-code", code_verifier: verifier, ticket }) }),
      "linear",
      envWithBoth,
      fetchImpl,
      1_000,
    );
    const body = await redeemed.json();
    assert.equal(body.accessToken, "lin-access");
    assert.equal(body.refreshToken, "lin-refresh");
    assert.equal(body.account, "ada@example.com");
    assert.equal(JSON.stringify(body).includes("linear-secret-value"), false);
    assert.deepEqual(
      seen.map((call) => call.url),
      ["https://api.linear.app/oauth/token", "https://api.linear.app/graphql"],
    );
  });

  it("exchanges a Spotify code and proves the account with /v1/me", async () => {
    const ticket = signTicket({ p: "spotify", s: "state-value-1", c: challenge, n: "spotify", e: 5_000, r: "http://127.0.0.1:43123/callback" }, "spotify-secret-value");
    const fetchImpl = (async (url: string, init?: RequestInit) => {
      if (String(url).includes("accounts.spotify.com/api/token")) {
        const form = new URLSearchParams(String(init?.body ?? ""));
        assert.equal(form.get("grant_type"), "authorization_code");
        assert.equal(form.get("code"), "auth-code");
        assert.equal(form.get("client_id"), "spotify-client");
        return Response.json({ access_token: "sp-access", refresh_token: "sp-refresh", expires_in: 3600 });
      }
      if (String(url).includes("api.spotify.com/v1/me")) {
        assert.equal(new Headers(init?.headers).get("Authorization"), "Bearer sp-access");
        return Response.json({ display_name: "Jon", id: "jon123" });
      }
      return new Response("no", { status: 404 });
    }) as typeof fetch;
    const redeemed = await handleRedeem(
      new Request("https://polyagent.cloud/api/oauth/spotify/redeem", { method: "POST", body: JSON.stringify({ code: "auth-code", code_verifier: verifier, ticket }) }),
      "spotify",
      envWithBoth,
      fetchImpl,
      1_000,
    );
    const body = await redeemed.json();
    assert.equal(body.accessToken, "sp-access");
    assert.equal(body.account, "Jon");
    assert.equal(JSON.stringify(body).includes("spotify-secret-value"), false);
  });

  it("rotates refresh tokens for both providers", async () => {
    for (const [provider, tokenUrl] of [
      ["linear", "https://api.linear.app/oauth/token"],
      ["spotify", "https://accounts.spotify.com/api/token"],
    ] as const) {
      const refreshed = await handleRefresh(
        new Request(`https://polyagent.cloud/api/oauth/${provider}/refresh`, { method: "POST", body: JSON.stringify({ refresh_token: "old-refresh" }) }),
        provider,
        envWithBoth,
        (async (url: string, init?: RequestInit) => {
          assert.equal(String(url), tokenUrl);
          const form = new URLSearchParams(String(init?.body ?? ""));
          assert.equal(form.get("grant_type"), "refresh_token");
          assert.equal(form.get("refresh_token"), "old-refresh");
          return Response.json({ access_token: "next-access", refresh_token: "next-refresh", expires_in: 3600 });
        }) as typeof fetch,
      );
      const body = await refreshed.json();
      assert.equal(body.accessToken, "next-access");
      assert.equal(body.refreshToken, "next-refresh");
    }
  });

  it("says honestly that Linear and Spotify tokens cannot be revoked server-side", async () => {
    let calls = 0;
    const fetchImpl = (async () => {
      calls += 1;
      return Response.json({});
    }) as typeof fetch;
    for (const provider of ["linear", "spotify"] as const) {
      const revoked = await handleRevoke(
        new Request(`https://polyagent.cloud/api/oauth/${provider}/revoke`, { method: "POST", body: JSON.stringify({ token: "some-token" }) }),
        provider,
        envWithBoth,
        fetchImpl,
      );
      assert.equal((await revoked.json()).revoked, false);
    }
    // No provider call was made: there is no revoke endpoint to call.
    assert.equal(calls, 0);
  });
});

describe("hosted google web sign-in", () => {
  const envEnabled = { ...env, POLYAGENT_HOSTED_GOOGLE_ENABLED: "1" };
  const webRedirect = encodeURIComponent("https://polyagent.cloud/chat");

  it("requests all three Google read-only scopes in one grant, and no write scope", () => {
    assert.deepEqual(CONNECTOR_SCOPES.google, [
      "openid",
      "email",
      "https://www.googleapis.com/auth/gmail.readonly",
      "https://www.googleapis.com/auth/drive.readonly",
      "https://www.googleapis.com/auth/calendar.readonly",
    ]);
    assert.doesNotMatch(CONNECTOR_SCOPES.google.join(" "), /send|delete|modify|create|upload|drive\.file|gmail\.compose/);
  });

  it("only allows a same-host /chat web redirect", () => {
    assert.equal(isAllowedWebRedirect("https://polyagent.cloud/chat", "polyagent.cloud"), true);
    assert.equal(isAllowedWebRedirect("http://localhost:3000/chat", "localhost:3000"), true);
    assert.equal(isAllowedWebRedirect("https://evil.example/chat", "polyagent.cloud"), false);
    assert.equal(isAllowedWebRedirect("https://polyagent.cloud/connectors", "polyagent.cloud"), false);
    assert.equal(isAllowedWebRedirect("https://polyagent.cloud/chat?x=1", "polyagent.cloud"), false);
    assert.equal(isAllowedWebRedirect("http://polyagent.cloud/chat", "polyagent.cloud"), false);
    assert.equal(isWebRedirectShape("https://polyagent.cloud/chat"), true);
    assert.equal(isWebRedirectShape("https://polyagent.cloud/other"), false);
    const webTicket = signTicket({ p: "google", s: "state-value", c: challenge, n: "google", e: 5_000, r: "https://polyagent.cloud/chat" }, "google-secret-value");
    assert.ok(verifyTicket(webTicket, "google-secret-value", 1_000));
    assert.equal(verifyTicket(webTicket, "other-secret", 1_000), null);
  });

  it("refuses web sign-in while the flag is off, and the desktop flow is untouched", async () => {
    const off = await handleStart(
      new Request(`https://polyagent.cloud/api/oauth/google/start?state=state-value-1&code_challenge=${challenge}&connector=google&web_redirect=${webRedirect}`),
      "google",
      env,
      1_000,
    );
    // Browser gets a plain not-turned-on page, not a 503 naming an
    // env var; API callers get status:"setup_needed".
    assert.equal(off.status, 200);
    const offText = await off.text();
    assert.match(offText, /not turned on yet/i);
    assert.doesNotMatch(offText, /POLYAGENT_HOSTED_GOOGLE_ENABLED/);
    const offJson = await handleStart(
      new Request(`https://polyagent.cloud/api/oauth/google/start?state=state-value-1&code_challenge=${challenge}&connector=google&web_redirect=${webRedirect}`, { headers: { Accept: "application/json" } }),
      "google",
      env,
      1_000,
    );
    assert.equal(offJson.status, 200);
    assert.equal((await offJson.json()).status, "setup_needed");
    const desktop = await handleStart(
      new Request(`https://polyagent.cloud/api/oauth/google/start?state=state-value-1&code_challenge=${challenge}&connector=gmail&desktop_redirect=http://127.0.0.1:43123/callback`),
      "google",
      env,
      1_000,
    );
    assert.equal(desktop.status, 302);
  });

  it("rejects two redirects, a per-service web connector, and a foreign web host", async () => {
    const both = await handleStart(
      new Request(`https://polyagent.cloud/api/oauth/google/start?state=state-value-1&code_challenge=${challenge}&connector=google&web_redirect=${webRedirect}&desktop_redirect=http://127.0.0.1:43123/callback`),
      "google",
      envEnabled,
      1_000,
    );
    assert.equal(both.status, 400);
    const perService = await handleStart(
      new Request(`https://polyagent.cloud/api/oauth/google/start?state=state-value-1&code_challenge=${challenge}&connector=gmail&web_redirect=${webRedirect}`),
      "google",
      envEnabled,
      1_000,
    );
    assert.equal(perService.status, 400);
    const foreign = await handleStart(
      new Request(`https://polyagent.cloud/api/oauth/google/start?state=state-value-1&code_challenge=${challenge}&connector=google&web_redirect=${encodeURIComponent("https://evil.example/chat")}`),
      "google",
      envEnabled,
      1_000,
    );
    assert.equal(foreign.status, 400);
  });

  it("runs the web round trip: start, callback to /chat, redeem", async () => {
    const start = await handleStart(
      new Request(`https://polyagent.cloud/api/oauth/google/start?state=state-value-1&code_challenge=${challenge}&connector=google&web_redirect=${webRedirect}`),
      "google",
      envEnabled,
      1_000,
    );
    assert.equal(start.status, 302);
    const location = new URL(start.headers.get("location") ?? "");
    assert.equal(location.origin + location.pathname, "https://accounts.google.com/o/oauth2/v2/auth");
    assert.equal(location.searchParams.get("scope"), CONNECTOR_SCOPES.google.join(" "));
    assert.equal(location.searchParams.get("redirect_uri"), "https://polyagent.cloud/api/oauth/google/callback");
    const ticket = location.searchParams.get("state") ?? "";
    assert.ok(ticket.length > 0);
    const callback = await handleCallback(
      new Request(`https://polyagent.cloud/api/oauth/google/callback?code=auth-code&state=${encodeURIComponent(ticket)}`),
      "google",
      envEnabled,
      1_000,
    );
    const back = new URL(callback.headers.get("location") ?? "");
    assert.equal(back.origin + back.pathname, "https://polyagent.cloud/chat");
    assert.equal(back.searchParams.get("code"), "auth-code");
    assert.equal(back.searchParams.get("state"), "state-value-1");
    assert.equal(back.searchParams.get("ticket"), ticket);
    const fetchImpl = (async (url: string) => {
      if (String(url).includes("oauth2.googleapis.com/token")) {
        return Response.json({ access_token: "web-access", refresh_token: "web-refresh", expires_in: 3600 });
      }
      if (String(url).includes("userinfo")) return Response.json({ email: "ada@example.com" });
      return new Response("no", { status: 404 });
    }) as typeof fetch;
    const redeemed = await handleRedeem(
      new Request("https://polyagent.cloud/api/oauth/google/redeem", { method: "POST", body: JSON.stringify({ code: "auth-code", code_verifier: verifier, ticket }) }),
      "google",
      envEnabled,
      fetchImpl,
      1_000,
    );
    const body = await redeemed.json();
    assert.equal(body.accessToken, "web-access");
    assert.equal(body.refreshToken, "web-refresh");
    assert.equal(body.account, "ada@example.com");
    assert.equal(JSON.stringify(body).includes("google-secret-value"), false);
  });

  it("accepts a preview host's own /chat as its web redirect", async () => {
    const preview = "https://polyagent-web-git-stream-abc123-polydash.vercel.app";
    const start = await handleStart(
      new Request(`${preview}/api/oauth/google/start?state=state-value-1&code_challenge=${challenge}&connector=google&web_redirect=${encodeURIComponent(`${preview}/chat`)}`),
      "google",
      envEnabled,
      1_000,
    );
    assert.equal(start.status, 302);
    const ticket = new URL(start.headers.get("location") ?? "").searchParams.get("state") ?? "";
    const callback = await handleCallback(
      new Request(`https://polyagent.cloud/api/oauth/google/callback?code=auth-code&state=${encodeURIComponent(ticket)}`),
      "google",
      envEnabled,
      1_000,
    );
    assert.equal(new URL(callback.headers.get("location") ?? "").origin + new URL(callback.headers.get("location") ?? "").pathname, `${preview}/chat`);
  });

  it("reports hostedEnabled for google only", async () => {
    const on = (await (await handleStatus("google", envEnabled)).json()) as { configured?: boolean; hostedEnabled?: boolean };
    assert.equal(on.configured, true);
    assert.equal(on.hostedEnabled, true);
    const off = (await (await handleStatus("google", env)).json()) as { configured?: boolean; hostedEnabled?: boolean };
    assert.equal(off.configured, true);
    assert.equal(off.hostedEnabled, false);
    const github = (await (await handleStatus("github", envEnabled)).json()) as { configured?: boolean; hostedEnabled?: unknown };
    assert.equal(github.configured, true);
    assert.equal(github.hostedEnabled, undefined);
  });
});
