import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { CONNECTOR_GROUPS, CONNECTORS, connectCta } from "./connectors.ts";
import { BROKER_PROVIDERS } from "./oauth-broker.ts";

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
    assert.match(linear?.detail ?? "", /hosted MCP login/);
    assert.match(linear?.detail ?? "", /read-only/);
    const spotify = CONNECTORS.find((item) => item.id === "spotify");
    assert.match(spotify?.detail ?? "", /always ask you first/);
  });

  it("marks Notion, Vercel, and Linear as native-first login, nothing else", () => {
    // Notion and Vercel sign in through the service's own MCP login
    // first; the broker is only their fallback, so a missing broker
    // client must never make their card read "Not set up yet".
    assert.deepEqual(
      CONNECTORS.filter((item) => item.nativeFirst).map((item) => item.id),
      ["notion", "vercel", "linear"],
    );
    for (const item of CONNECTORS) {
      if (item.nativeFirst) assert.equal(item.connect.kind, "broker");
    }
  });

  it("gives every card a real tap action", () => {
    // Every connector card must do something on tap: the card shows the
    // live status and the exact connect step. A broker provider must exist
    // in the broker (otherwise the status check 404s); exactly one card is
    // built in; the token cards are the two bot-token ones.
    for (const item of CONNECTORS) {
      assert.ok(item.connect, `${item.id} has no connect action`);
      if (item.connect.kind === "broker") {
        assert.ok(
          (BROKER_PROVIDERS as readonly string[]).includes(item.connect.provider),
          `${item.id} names unknown broker provider ${item.connect.provider}`,
        );
      }
    }
    assert.deepEqual(
      CONNECTORS.filter((item) => item.connect.kind === "builtin").map((item) => item.id),
      ["polypad"],
    );
    assert.deepEqual(
      CONNECTORS.filter((item) => item.connect.kind === "token")
        .map((item) => item.id)
        .sort(),
      ["discord", "telegram"],
    );
    // gmail, drive, and calendar share one Google broker sign-in.
    assert.deepEqual(
      CONNECTORS.filter((item) => item.connect.kind === "broker" && item.connect.provider === "google").map(
        (item) => item.id,
      ),
      ["gmail", "gdrive", "gcal"],
    );
  });

  it("gives every panel a working action from the phone", () => {
    // On a phone there is no desktop app, so a panel that only names
    // the desktop step is a dead end. Every panel must offer one tap
    // that does something real: the built-in card links to hosted chat,
    // everything else links to the desktop download (connecting happens
    // in the desktop app).
    for (const item of CONNECTORS) {
      const cta = connectCta(item);
      assert.ok(cta.label.length > 0, `${item.id} has no action label`);
      assert.ok(cta.href.startsWith("/"), `${item.id} action href is not a site link: ${cta.href}`);
    }
    assert.deepEqual(connectCta(CONNECTORS.find((item) => item.id === "polypad")!), {
      label: "Use Polypad tools in hosted chat",
      href: "/chat",
    });
    assert.deepEqual(connectCta(CONNECTORS.find((item) => item.id === "github")!), {
      label: "Get the desktop app",
      href: "/#download",
    });
    assert.deepEqual(connectCta(CONNECTORS.find((item) => item.id === "telegram")!), {
      label: "Get the desktop app",
      href: "/#download",
    });
  });

  it("gives every card a tagline, group, and plain access list", () => {
    const groupIds = new Set(CONNECTOR_GROUPS.map((g) => g.id));
    for (const item of CONNECTORS) {
      assert.ok(item.tagline.length > 0 && item.tagline.length <= 80, `${item.id} tagline`);
      assert.ok(groupIds.has(item.group), `${item.id} group ${item.group}`);
      assert.ok(item.access.length >= 2, `${item.id} access list`);
    }
    // Polypad first, alone in its group; the three Google cards together.
    assert.deepEqual(CONNECTORS.filter((i) => i.group === "featured").map((i) => i.id), ["polypad"]);
    assert.deepEqual(
      CONNECTORS.filter((i) => i.group === "google").map((i) => i.id),
      ["gmail", "gdrive", "gcal"],
    );
    // Access copy stays honest about the sharp edges.
    assert.match(CONNECTORS.find((i) => i.id === "github")!.access.join(" "), /private repos/);
    assert.match(CONNECTORS.find((i) => i.id === "notion")!.access.join(" "), /Not tested end to end/);
    assert.match(CONNECTORS.find((i) => i.id === "telegram")!.access.join(" "), /create your own free bot/);
  });
});
