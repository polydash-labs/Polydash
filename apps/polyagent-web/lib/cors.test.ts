import { test } from "node:test";
import assert from "node:assert/strict";
import { corsAllowOrigin, isAllowedOrigin } from "./cors.ts";

test("allowlist: Polyagent web, desktop, mobile, and localhost origins pass", () => {
  for (const origin of [
    "https://polyagent.cloud",
    "https://www.polyagent.cloud",
    "tauri://localhost",
    "http://tauri.localhost",
    "https://tauri.localhost",
    "exp://192.168.1.10:8081",
    "polyagent://chat",
    "http://localhost:3000",
    "http://127.0.0.1:8081",
    "https://localhost:3000",
  ]) {
    assert.equal(isAllowedOrigin(origin), true, origin);
  }
});

test("allowlist: foreign and lookalike origins are refused", () => {
  for (const origin of [
    "https://evil.example",
    "https://polyagent.cloud.evil.example",
    "https://evilpolyagent.cloud",
    "http://polyagent.cloud",
    "null",
    "",
    "not a url",
  ]) {
    assert.equal(isAllowedOrigin(origin), false, origin);
  }
  assert.equal(isAllowedOrigin(null), false);
});

test("corsAllowOrigin echoes allowed origins and grants nothing otherwise", () => {
  assert.equal(
    corsAllowOrigin("/api/credits/chat", "https://polyagent.cloud"),
    "https://polyagent.cloud",
  );
  assert.equal(corsAllowOrigin("/api/credits/chat", "https://evil.example"), null);
  assert.equal(corsAllowOrigin("/api/credits/chat", null), null);
});

test("the public models route stays readable from anywhere", () => {
  assert.equal(corsAllowOrigin("/api/credits/models", "https://evil.example"), "*");
  assert.equal(corsAllowOrigin("/api/credits/models", null), "*");
});
