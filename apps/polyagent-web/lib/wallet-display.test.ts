import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  capSummary,
  formatEthBalance,
  formatUsd,
  isAddressLike,
  parseMoney,
  topUpHref,
  truncateAddress,
} from "./wallet-display.ts";

const PILOT = "0x655E6F7B3392e20F77FFFA40Db2D755F0294065F";

describe("wallet display", () => {
  it("truncates addresses so no full address is shown in the card", () => {
    assert.equal(truncateAddress(PILOT), "0x655E…065F");
    assert.equal(truncateAddress(PILOT).includes("3392e20F"), false);
    assert.equal(truncateAddress("short"), "short");
    assert.equal(isAddressLike(PILOT), true);
    assert.equal(isAddressLike("0x1234"), false);
  });

  it("works out spent and left from the daily cap, floored at zero", () => {
    assert.deepEqual(capSummary("100", "9.75"), { cap: 100, spent: 9.75, left: 90.25 });
    assert.deepEqual(capSummary("10", "12"), { cap: 10, spent: 12, left: 0 });
    assert.deepEqual(capSummary(null, "9.75"), { cap: null, spent: 9.75, left: null });
    assert.equal(capSummary("not a number", "9.75").cap, null);
  });

  it("never invents a money value from a bad string", () => {
    assert.equal(parseMoney(null), null);
    assert.equal(parseMoney("abc"), null);
    assert.equal(parseMoney("-1"), null);
    assert.equal(parseMoney("12.50"), 12.5);
    assert.equal(formatUsd(90.25), "$90.25");
  });

  it("formats ETH balances without inventing a dollar price", () => {
    assert.equal(formatEthBalance("0.0123456"), "0.0123 ETH");
    assert.equal(formatEthBalance("0"), "0 ETH");
    assert.equal(formatEthBalance("nope"), "—");
  });

  it("carries the session to the top-up page so sign-in is not dropped", () => {
    assert.equal(topUpHref("tok-123"), "/credits/pay?session=tok-123");
    assert.equal(topUpHref("tok with spaces"), "/credits/pay?session=tok%20with%20spaces");
    assert.equal(topUpHref(""), "/credits/pay");
    assert.equal(topUpHref(null), "/credits/pay");
    assert.equal(topUpHref("tok-123", 25), "/credits/pay?session=tok-123&amount=25");
    assert.equal(topUpHref(null, 50), "/credits/pay?amount=50");
    assert.equal(topUpHref(null, 0), "/credits/pay");
  });
});
