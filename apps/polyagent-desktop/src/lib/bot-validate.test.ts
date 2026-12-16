import { describe, expect, it } from "vitest";
import { validateBotToken } from "./bot-validate";

const json = (body: unknown, ok = true) => async () => ({ ok, json: async () => body }) as Response;

describe("validateBotToken", () => {
  it("accepts a Telegram token and labels the bot", async () => {
    expect(await validateBotToken("telegram", "t", json({ ok: true, result: { username: "mybot" } }))).toEqual({ ok: true, label: "@mybot" });
  });
  it("rejects a bad Telegram token plainly", async () => {
    const out = await validateBotToken("telegram", "t", json({ ok: false }, false));
    expect(out.ok).toBe(false);
  });
  it("accepts a Discord token", async () => {
    expect(await validateBotToken("discord", "t", json({ username: "polybot" }))).toEqual({ ok: true, label: "polybot" });
  });
  it("rejects a bad Discord token", async () => {
    expect((await validateBotToken("discord", "t", json({}, false))).ok).toBe(false);
  });
});
