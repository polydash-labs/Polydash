import { describe, expect, it } from "vitest";
import {
  capSummary,
  formatEthBalance,
  formatUsd,
  isAddressLike,
  leftAfterAction,
  parseMoney,
  truncateAddress,
  walletStatusLine,
} from "./wallet-display";

const PILOT = "0x655E6F7B3392e20F77FFFA40Db2D755F0294065F";

describe("wallet display", () => {
  it("truncates addresses so no full address is shown in the strip", () => {
    expect(truncateAddress(PILOT)).toBe("0x655E…065F");
    expect(truncateAddress(PILOT)).not.toContain("3392e20F");
    expect(truncateAddress("short")).toBe("short");
    expect(isAddressLike(PILOT)).toBe(true);
    expect(isAddressLike("0x1234")).toBe(false);
    expect(isAddressLike("not an address")).toBe(false);
  });

  it("works out spent and left from the daily cap, floored at zero", () => {
    expect(capSummary("100", "9.75")).toEqual({ cap: 100, spent: 9.75, left: 90.25 });
    expect(capSummary("10", "12")).toEqual({ cap: 10, spent: 12, left: 0 });
    expect(capSummary(null, "9.75")).toEqual({ cap: null, spent: 9.75, left: null });
    expect(capSummary("100", null)).toEqual({ cap: 100, spent: null, left: null });
    expect(capSummary("not a number", "9.75").cap).toBe(null);
    expect(capSummary("100", "-5").spent).toBe(null);
  });

  it("never invents a money value from a bad string", () => {
    expect(parseMoney(null)).toBe(null);
    expect(parseMoney("")).toBe(null);
    expect(parseMoney("abc")).toBe(null);
    expect(parseMoney("-1")).toBe(null);
    expect(parseMoney("12.50")).toBe(12.5);
    expect(formatUsd(90.25)).toBe("$90.25");
    expect(formatUsd(0)).toBe("$0.00");
  });

  it("only works out what is left after a USDG action", () => {
    const cap = capSummary("100", "9.75");
    expect(leftAfterAction(cap, "10", "USDG")).toBe(80.25);
    expect(leftAfterAction(cap, "200", "USDG")).toBe(0);
    expect(leftAfterAction(cap, "10", "POLYDASH")).toBe(null);
    expect(leftAfterAction(cap, "10", null)).toBe(null);
    expect(leftAfterAction(cap, "ten", "USDG")).toBe(null);
    expect(leftAfterAction(capSummary(null, "9.75"), "10", "USDG")).toBe(null);
  });

  it("formats ETH balances without inventing a dollar price", () => {
    expect(formatEthBalance("0.0123456")).toBe("0.0123 ETH");
    expect(formatEthBalance("0")).toBe("0 ETH");
    expect(formatEthBalance("2.5")).toBe("2.5 ETH");
    expect(formatEthBalance("nope")).toBe("—");
  });

  it("says plainly when a wallet is frozen, foreign, or has no limit", () => {
    expect(walletStatusLine({ isPolypadWallet: true, frozen: true, policy: { exists: true } })).toMatch(/frozen/i);
    expect(walletStatusLine({ isPolypadWallet: false, frozen: false, policy: null })).toMatch(/not a Polypad/i);
    expect(walletStatusLine({ isPolypadWallet: true, frozen: false, policy: null })).toMatch(/No daily limit/i);
    expect(walletStatusLine({ isPolypadWallet: true, frozen: false, policy: { exists: true } })).toBe(null);
  });
});
