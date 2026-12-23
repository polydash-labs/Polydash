import assert from "node:assert/strict";
import test from "node:test";
import { generateKeyPairSync } from "node:crypto";
import { muxConfigured, createMuxDirectUpload, getMuxAsset, signMuxPlaybackToken, muxPlayback } from "./mux.ts";

const env = { MUX_TOKEN_ID: "id1", MUX_TOKEN_SECRET: "secret1" };

test("mux config + not-configured honesty", async () => {
  assert.equal(muxConfigured({}), false);
  assert.equal(muxConfigured(env), true);
  const r = await createMuxDirectUpload({ env: {} });
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.reason, "processing_not_configured");
});

test("direct upload signed policy only, secret not in body", async () => {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const r = await createMuxDirectUpload({ passthrough: "u1", env, fetchImpl: (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return { ok: true, status: 201, json: async () => ({ data: { id: "up1", url: "https://storage.googleapis.com/x", status: "waiting" } }) };
  }) as typeof fetch });
  assert.equal(r.ok, true);
  assert.equal(calls[0].url, "https://api.mux.com/video/v1/uploads");
  assert.ok(!String(calls[0].init.body).includes("secret1"));
  assert.deepEqual(JSON.parse(String(calls[0].init.body)).new_asset_settings.playback_policy, ["signed"]);
});

test("asset signed playback id; token null without signing key, JWT with", async () => {
  const asset = await getMuxAsset("a1", env, (async () => ({ ok: true, status: 200,
    json: async () => ({ data: { status: "ready", duration: 60, playback_ids: [{ id: "pub", policy: "public" }, { id: "sig", policy: "signed" }] } }) })) as unknown as typeof fetch);
  assert.equal(asset.ok, true);
  if (asset.ok) assert.equal(asset.playbackId, "sig");
  assert.equal(signMuxPlaybackToken("sig", env), null);
  assert.equal(muxPlayback("sig", env).reason, "signing_key_missing");
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const pem = privateKey.export({ type: "pkcs8", format: "pem" }) as string;
  const signingEnv = { ...env, MUX_SIGNING_KEY_ID: "k1", MUX_SIGNING_PRIVATE_KEY: Buffer.from(pem).toString("base64") };
  const token = signMuxPlaybackToken("sig", signingEnv, 3600, 1000);
  assert.ok(token);
  const payload = JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString());
  assert.equal(payload.sub, "sig"); assert.equal(payload.aud, "v"); assert.equal(payload.exp, 4600);
});
