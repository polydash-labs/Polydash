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
