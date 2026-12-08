import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { CONNECTORS } from "./connectors.ts";

describe("connectors page catalog", () => {
  it("lists the same presets the desktop app can add", () => {
    assert.deepEqual(CONNECTORS.map((item) => item.id), [
      "polypad",
      "github",
      "gmail",
      "gdrive",
      "gcal",
      "slack",
      "notion",
      "x",
      "vercel",
      "telegram",
      "discord",
      "linear",
      "spotify",
    ]);
    assert.equal(new Set(CONNECTORS.map((item) => item.name)).size, 13);
  });

  it("says plainly that GitHub asks for full repository access", () => {
    const github = CONNECTORS.find((item) => item.id === "github");
    assert.match(github?.detail ?? "", /repo scope/);
    assert.match(github?.detail ?? "", /private repos/);
  });

  it("says plainly what the new connectors ask for", () => {
    const calendar = CONNECTORS.find((item) => item.id === "gcal");
    assert.match(calendar?.detail ?? "", /read-only Calendar/);
    const telegram = CONNECTORS.find((item) => item.id === "telegram");
    assert.match(telegram?.detail ?? "", /bot token/);
    assert.match(telegram?.detail ?? "", /always asks you first/);
    const linear = CONNECTORS.find((item) => item.id === "linear");
    assert.match(linear?.detail ?? "", /Read scope only/);
    const spotify = CONNECTORS.find((item) => item.id === "spotify");
    assert.match(spotify?.detail ?? "", /always ask you first/);
  });
});
