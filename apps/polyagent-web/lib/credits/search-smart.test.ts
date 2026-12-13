import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { needsWebSearch } from "./search-smart.ts";

describe("needsWebSearch (search-smart default)", () => {
  it("attaches search for current-facts questions", () => {
    assert.equal(needsWebSearch("What is the latest news on Robinhood Chain?"), true);
    assert.equal(needsWebSearch("weather in Laguna Niguel today"), true);
    assert.equal(needsWebSearch("who won the game last night, final score?"), true);
    assert.equal(needsWebSearch("price of ETH right now"), true);
  });
  it("answers directly for everything else", () => {
    assert.equal(needsWebSearch("Write a haiku about baseball"), false);
    assert.equal(needsWebSearch("Explain how tokenized funds work"), false);
    assert.equal(needsWebSearch("Help me draft an email to my coach"), false);
    assert.equal(needsWebSearch("What can you do?"), false);
  });
});
