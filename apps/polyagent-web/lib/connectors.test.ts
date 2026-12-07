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
      "slack",
      "notion",
      "x",
      "vercel",
    ]);
    assert.equal(new Set(CONNECTORS.map((item) => item.name)).size, 8);
  });

  it("says plainly that GitHub asks for full repository access", () => {
    const github = CONNECTORS.find((item) => item.id === "github");
    assert.match(github?.detail ?? "", /repo scope/);
    assert.match(github?.detail ?? "", /private repos/);
  });
});
