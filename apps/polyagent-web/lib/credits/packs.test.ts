import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { CREDIT_PACKS, DEFAULT_PACK_DOLLARS, isLowBalance, parseTopupAmount } from "./packs.ts";

describe("credit packs", () => {
  test("packs are ascending with exactly one popular tier", () => {
    const dollars = CREDIT_PACKS.map((pack) => pack.dollars);
    assert.deepEqual(dollars, [...dollars].sort((a, b) => a - b));
    assert.equal(CREDIT_PACKS.filter((pack) => pack.popular).length, 1);
    assert.equal(CREDIT_PACKS.find((pack) => pack.popular)?.dollars, DEFAULT_PACK_DOLLARS);
  });

  test("parseTopupAmount honors in-range amounts only", () => {
    assert.equal(parseTopupAmount("10", 1000), 10);
    assert.equal(parseTopupAmount("50", 1000), 50);
    assert.equal(parseTopupAmount(null, 1000), DEFAULT_PACK_DOLLARS);
    assert.equal(parseTopupAmount("0", 1000), DEFAULT_PACK_DOLLARS);
    assert.equal(parseTopupAmount("-5", 1000), DEFAULT_PACK_DOLLARS);
    assert.equal(parseTopupAmount("99999", 1000), DEFAULT_PACK_DOLLARS);
    assert.equal(parseTopupAmount("abc", 1000), DEFAULT_PACK_DOLLARS);
  });

  test("isLowBalance fires before empty, not at zero or healthy", () => {
    assert.equal(isLowBalance(199), true);
    assert.equal(isLowBalance(1), true);
    assert.equal(isLowBalance(0), false);
    assert.equal(isLowBalance(200), false);
    assert.equal(isLowBalance(2500), false);
  });
});
