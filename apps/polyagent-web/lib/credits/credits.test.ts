import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { privateKeyToAccount } from "viem/accounts";
import { MemoryAccountStore } from "../account-store.ts";
import { createSession } from "../account.ts";
import { TREASURY_DEFAULT, USDG_HOOD_ADDRESS } from "./constants.ts";
import {
  centsFromEth,
  centsFromPolydash,
  centsFromUsdc,
  centsFromUsdg,
  checkPriceGuard,
  cryptoAmountFor,
  formatUsd,
  polydashUsdFromSqrtPrice,
} from "./pricing.ts";
import { cronAuthorized } from "./http.ts";
import { claimTrial } from "./trial.ts";
import { walletSignIn, walletSignInNonce } from "./wallet-signin.ts";
import { processNativeTransfer, processTransferLog } from "./watcher.ts";
import { costCents, runHostedChat } from "./hosted.ts";
import { walletLink, walletNonce } from "./wallets.ts";

const NOW = 1_700_000_000_000;
const WALLET = "0x1111111111111111111111111111111111111111";
const TX = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

function usdgLog(overrides: Record<string, unknown> = {}) {
  return {
    chainId: 4663,
    txHash: TX,
    logIndex: 0,
    tokenAddress: USDG_HOOD_ADDRESS,
    from: WALLET,
    to: TREASURY_DEFAULT,
    amountRaw: 1_000_000n,
    blockNumber: 100n,
    blockTimestampMs: NOW,
    ...overrides,
  };
}

function ethTx(overrides: Record<string, unknown> = {}) {
  return {
    chainId: 4663,
    txHash: TX,
    from: WALLET,
    to: TREASURY_DEFAULT,
    amountRaw: 10n ** 16n, // 0.01 ETH
    blockNumber: 100n,
    blockTimestampMs: NOW,
    ...overrides,
  };
}

async function linkedStore(): Promise<MemoryAccountStore> {
  const store = new MemoryAccountStore();
  await store.putUser({ id: "user-1", email: "ada@example.com", syncSalt: "salt", createdAt: NOW });
  await store.linkWallet("user-1", WALLET, NOW);
  return store;
}

describe("credits pricing (pure)", () => {
  it("prices USDG at face value: 1,000,000 base units = 100 cents", () => {
    assert.equal(centsFromUsdg(1_000_000n), 100);
    assert.equal(centsFromUsdg(15_000n), 1);
    assert.equal(centsFromUsdg(9_999n), 0);
    assert.equal(centsFromUsdc(1_000_000n), 100);
  });

  it("prices ETH from the Coinbase spot price", () => {
    assert.equal(centsFromEth(10n ** 18n, 3000), 300_000); // 1 ETH at $3000
    assert.equal(centsFromEth(10n ** 16n, 3000), 3000); // 0.01 ETH at $3000
    assert.equal(centsFromEth(10n ** 18n, 0), 0);
    assert.equal(centsFromEth(1n, 3000), 0); // 1 wei is below a cent
  });

  it("prices $Polydash from slot0 and ETH/USD", () => {
    const sqrt = 2n ** 96n;
    // sqrt = 2^96 means 1 POLYDASH = 1 WETH at that price point.
    assert.equal(polydashUsdFromSqrtPrice(sqrt, 3000), 3000);
    assert.equal(centsFromPolydash(10n ** 18n, 0.0002), 0); // $0.0002 < 1 cent
    assert.equal(centsFromPolydash(10n ** 18n, 0.02), 2);
  });

  it("rejects a price outside the 200 bps band, accepts one inside it", () => {
    const sqrt = 2n ** 96n;
    const readings = [{ recordedAt: NOW - 700_000, sqrtPriceX96: sqrt.toString(), ethUsd: 3000 }];
    // Current price 4x the delayed reading: sqrt halved -> outside the band.
    const outside = checkPriceGuard(readings, NOW, sqrt / 2n, 3000, 600, 200);
    assert.equal(outside.ok, false);
    assert.equal(outside.reason, "price_unavailable");
    // Current price ~0.2% off: sqrt * 1.001 -> inside the band.
    const inside = checkPriceGuard(readings, NOW, (sqrt * 1001n) / 1000n, 3000, 600, 200);
    assert.equal(inside.ok, true);
    // No reading old enough -> no price, not a guess.
    const none = checkPriceGuard([{ recordedAt: NOW - 60_000, sqrtPriceX96: sqrt.toString(), ethUsd: 3000 }], NOW, sqrt, 3000, 600, 200);
    assert.equal(none.ok, false);
  });

  it("marks up hosted cost in whole cents", () => {
    assert.equal(costCents(1_000_000, 0, 2, 10, 0), 200);
    assert.equal(costCents(0, 1_000_000, 2, 10, 1000), 1100); // 10% markup
    assert.equal(costCents(1, 0, 2, 10, 0), 1); // ceiled, never undercharged
  });
});

describe("pay page price math (Dec 8, 2026: dollars vs cents)", () => {
  // The pay page keeps its amount in DOLLARS and prices in DOLLARS, so
  // amount / price is the crypto amount. An earlier draft passed the
  // dollar price to dollars() (cents) and showed "~$14.49 per ETH" for a
  // $1,448.46 spot price; these tests pin the correct math and display.
  it("prices $0.05 at $1,448.46/ETH as 0.0000345 ETH", () => {
    assert.equal(cryptoAmountFor(0.05, 1448.46).toFixed(7), "0.0000345");
  });

  it("prices the Dec 7 screenshot case: $5 at $1,448.46/ETH is 0.0035 ETH", () => {
    assert.equal(cryptoAmountFor(5, 1448.46).toFixed(4), "0.0035");
  });

  it("formats the ETH spot price as $1,448.46, not $14.49", () => {
    assert.equal(formatUsd(1448.46), "$1,448.46");
  });

  it("formats a $5 top-up as $5.00", () => {
    assert.equal(formatUsd(5), "$5.00");
  });

  it("returns 0 for a missing or non-positive price", () => {
    assert.equal(cryptoAmountFor(5, 0), 0);
    assert.equal(cryptoAmountFor(5, -1), 0);
    assert.equal(cryptoAmountFor(0, 1448.46), 0);
  });
});

describe("watcher cron auth", () => {
  const req = (auth?: string) =>
    new Request(
      "https://polyagent.cloud/api/credits/watch",
      auth ? { headers: { authorization: auth } } : {},
    );

  it("accepts the routines cron secret as a fallback", () => {
    assert.equal(cronAuthorized({ POLYAGENT_ROUTINES_CRON_SECRET: "s3cr3t" }, req("Bearer s3cr3t")), true);
  });

  it("accepts a dedicated watch secret first", () => {
    assert.equal(
      cronAuthorized(
        { POLYAGENT_CREDITS_WATCH_SECRET: "w4tch", POLYAGENT_ROUTINES_CRON_SECRET: "s3cr3t" },
        req("Bearer w4tch"),
      ),
      true,
    );
  });

  it("rejects a wrong bearer, a missing header, and a missing secret", () => {
    assert.equal(cronAuthorized({ POLYAGENT_ROUTINES_CRON_SECRET: "s3cr3t" }, req("Bearer nope")), false);
    assert.equal(cronAuthorized({ POLYAGENT_ROUTINES_CRON_SECRET: "s3cr3t" }, req()), false);
    assert.equal(cronAuthorized({}, req("Bearer s3cr3t")), false);
  });
});

describe("credits watcher", () => {
  it("credits a USDG payment at face value and a replay returns the existing credit", async () => {
    const store = await linkedStore();
    const deps = { headBlock: 200n, receiptOk: true };
    const first = await processTransferLog(store, {}, usdgLog(), deps);
    assert.equal(first.outcome, "credited");
    assert.equal(first.amountCents, 100);
    assert.equal((await store.getCreditAccount("user-1"))?.balanceCents, 100);
    const second = await processTransferLog(store, {}, usdgLog(), deps);
    assert.equal(second.outcome, "replay");
    assert.equal((await store.getCreditAccount("user-1"))?.balanceCents, 100);
    assert.equal((await store.listLedger("user-1")).filter((r) => r.kind === "topup").length, 1);
  });

  it("leaves a payment pending before confirmation depth", async () => {
    const store = await linkedStore();
    const outcome = await processTransferLog(store, {}, usdgLog(), { headBlock: 102n, receiptOk: true });
    assert.equal(outcome.outcome, "pending");
    assert.equal((await store.getCreditAccount("user-1"))?.balanceCents ?? 0, 0);
  });

  it("leaves an unlinked-wallet payment unmatched and does not credit it", async () => {
    const store = new MemoryAccountStore();
    const outcome = await processTransferLog(store, {}, usdgLog(), { headBlock: 200n, receiptOk: true });
    assert.equal(outcome.outcome, "unmatched");
    assert.equal(outcome.reason, "unlinked_wallet");
    assert.equal(outcome.payment?.status, "unmatched");
  });

  it("rejects a $Polydash payment when the price band fails", async () => {
    const store = await linkedStore();
    const sqrt = 2n ** 96n;
    await store.recordPriceReading({ recordedAt: NOW - 700_000, sqrtPriceX96: sqrt.toString(), ethUsd: 3000 });
    const log = {
      chainId: 4663,
      txHash: TX,
      logIndex: 0,
      tokenAddress: "0x319525528f42167eF7fC18b77b889958080568e4",
      from: WALLET,
      to: TREASURY_DEFAULT,
      amountRaw: 10n ** 18n,
      blockNumber: 100n,
      blockTimestampMs: NOW,
    };
    const outcome = await processTransferLog(store, {}, log, {
      headBlock: 200n, receiptOk: true, currentPrice: { sqrtPriceX96: sqrt / 2n, ethUsd: 3000 }, now: NOW,
    });
    assert.equal(outcome.outcome, "unmatched");
    assert.equal(outcome.reason, "price_unavailable");
    assert.equal((await store.getCreditAccount("user-1"))?.balanceCents ?? 0, 0);
  });

  it("credits a $Polydash payment at the delayed guarded price", async () => {
    const store = await linkedStore();
    const sqrt = 2n ** 96n;
    await store.recordPriceReading({ recordedAt: NOW - 700_000, sqrtPriceX96: sqrt.toString(), ethUsd: 3000 });
    const log = {
      chainId: 4663,
      txHash: TX,
      logIndex: 0,
      tokenAddress: "0x319525528f42167eF7fC18b77b889958080568e4",
      from: WALLET,
      to: TREASURY_DEFAULT,
      amountRaw: 10n ** 14n,
      blockNumber: 100n,
      blockTimestampMs: NOW,
    };
    const outcome = await processTransferLog(store, {}, log, {
      headBlock: 200n, receiptOk: true, currentPrice: { sqrtPriceX96: sqrt, ethUsd: 3000 }, now: NOW,
    });
    assert.equal(outcome.outcome, "credited");
    // 0.0001 POLYDASH at $3000 (sqrt = 2^96) = $0.30 = 30 cents.
    assert.equal(outcome.amountCents, 30);
    assert.equal((await store.getCreditAccount("user-1"))?.balanceCents, 30);
  });

  it("credits an ETH payment at the Coinbase spot price and a replay returns the existing credit", async () => {
    const store = await linkedStore();
    const deps = { headBlock: 200n, receiptOk: true, ethUsd: 3000, now: NOW };
    const first = await processNativeTransfer(store, {}, ethTx(), deps);
    assert.equal(first.outcome, "credited");
    // 0.01 ETH at $3000 = $30.00 = 3000 cents.
    assert.equal(first.amountCents, 3000);
    assert.equal((await store.getCreditAccount("user-1"))?.balanceCents, 3000);
    const second = await processNativeTransfer(store, {}, ethTx(), deps);
    assert.equal(second.outcome, "replay");
    assert.equal((await store.getCreditAccount("user-1"))?.balanceCents, 3000);
    assert.equal((await store.listLedger("user-1")).filter((r) => r.kind === "topup").length, 1);
  });

  it("leaves an ETH payment pending before confirmation depth", async () => {
    const store = await linkedStore();
    const outcome = await processNativeTransfer(store, {}, ethTx(), { headBlock: 102n, receiptOk: true, ethUsd: 3000 });
    assert.equal(outcome.outcome, "pending");
    assert.equal((await store.getCreditAccount("user-1"))?.balanceCents ?? 0, 0);
  });

  it("leaves an ETH payment unmatched when the price is unavailable", async () => {
    const store = await linkedStore();
    const outcome = await processNativeTransfer(store, {}, ethTx(), { headBlock: 200n, receiptOk: true, ethUsd: null });
    assert.equal(outcome.outcome, "unmatched");
    assert.equal(outcome.reason, "price_unavailable");
    assert.equal((await store.getCreditAccount("user-1"))?.balanceCents ?? 0, 0);
  });

  it("leaves an ETH payment from an unlinked wallet unmatched", async () => {
    const store = new MemoryAccountStore();
    const outcome = await processNativeTransfer(store, {}, ethTx(), { headBlock: 200n, receiptOk: true, ethUsd: 3000 });
    assert.equal(outcome.outcome, "unmatched");
    assert.equal(outcome.reason, "unlinked_wallet");
  });

  it("credits an ETH payment recorded as unlinked once the wallet is linked (Dec 8, 2026)", async () => {
    const store = new MemoryAccountStore();
    const deps = { headBlock: 200n, receiptOk: true, ethUsd: 3000, now: NOW };
    const first = await processNativeTransfer(store, {}, ethTx(), deps);
    assert.equal(first.outcome, "unmatched");
    assert.equal(first.reason, "unlinked_wallet");
    // The wallet is linked after the first sighting; a resubmit (or the
    // next watch tick) must credit it — not claim it is "still confirming".
    await store.putUser({ id: "user-1", email: "ada@example.com", syncSalt: "salt", createdAt: NOW });
    await store.linkWallet("user-1", WALLET, NOW);
    const second = await processNativeTransfer(store, {}, ethTx(), deps);
    assert.equal(second.outcome, "credited");
    assert.equal(second.amountCents, 3000);
    assert.equal(second.payment?.id, first.payment?.id);
    assert.equal((await store.getCreditAccount("user-1"))?.balanceCents, 3000);
    assert.equal((await store.listLedger("user-1")).filter((r) => r.kind === "topup").length, 1);
    const third = await processNativeTransfer(store, {}, ethTx(), deps);
    assert.equal(third.outcome, "replay");
    assert.equal((await store.getCreditAccount("user-1"))?.balanceCents, 3000);
  });

  it("credits a payment recorded as pending once confirmations pass (Dec 8, 2026)", async () => {
    const store = await linkedStore();
    const first = await processTransferLog(store, {}, usdgLog(), { headBlock: 102n, receiptOk: true });
    assert.equal(first.outcome, "pending");
    const second = await processTransferLog(store, {}, usdgLog(), { headBlock: 200n, receiptOk: true });
    assert.equal(second.outcome, "credited");
    assert.equal(second.amountCents, 100);
    assert.equal(second.payment?.id, first.payment?.id);
    assert.equal((await store.getCreditAccount("user-1"))?.balanceCents, 100);
    assert.equal((await store.listLedger("user-1")).filter((r) => r.kind === "topup").length, 1);
  });

  it("a resubmit of a below-minimum payment reports the true reason, not pending (Dec 8, 2026)", async () => {
    const store = await linkedStore();
    const tiny = ethTx({ amountRaw: 1n });
    const first = await processNativeTransfer(store, {}, tiny, { headBlock: 200n, receiptOk: true, ethUsd: 3000 });
    assert.equal(first.outcome, "unmatched");
    assert.equal(first.reason, "below_minimum");
    const second = await processNativeTransfer(store, {}, tiny, { headBlock: 200n, receiptOk: true, ethUsd: 3000 });
    assert.equal(second.outcome, "unmatched");
    assert.equal(second.reason, "below_minimum");
    assert.equal((await store.getCreditAccount("user-1"))?.balanceCents ?? 0, 0);
  });

  it("ignores a transfer of a non-allowlisted token", async () => {
    const store = await linkedStore();
    const outcome = await processTransferLog(store, {}, usdgLog({ tokenAddress: "0x80e0e24718dbFcad49ECAA6F1e6C89A190586cA8" }), { headBlock: 200n, receiptOk: true });
    assert.equal(outcome.outcome, "ignored");
  });

  it("admin attach credits once and cannot double-credit", async () => {
    const store = new MemoryAccountStore();
    await store.putUser({ id: "user-1", email: "ada@example.com", syncSalt: "salt", createdAt: NOW });
    const outcome = await processTransferLog(store, {}, usdgLog(), { headBlock: 200n, receiptOk: true });
    assert.equal(outcome.outcome, "unmatched");
    const payment = outcome.payment!;
    const first = await store.attachPayment(payment.id, "user-1", "admin-1", 100, NOW);
    assert.equal(first.credited, true);
    assert.equal((await store.getCreditAccount("user-1"))?.balanceCents, 100);
    const second = await store.attachPayment(payment.id, "user-1", "admin-1", 100, NOW);
    assert.equal(second.credited, false);
    assert.equal((await store.getCreditAccount("user-1"))?.balanceCents, 100);
    // The audit row records the admin action.
    assert.equal((await store.listLedger("user-1")).some((r) => r.kind === "adjust" && r.requestId === "admin:admin-1"), true);
  });

  it("grants the trial once per user", async () => {
    const store = await linkedStore();
    assert.equal(await store.grantTrial("user-1", 500, NOW), true);
    assert.equal(await store.grantTrial("user-1", 500, NOW), false);
    assert.equal((await store.getCreditAccount("user-1"))?.balanceCents, 500);
  });
});

describe("wallet linking", () => {
  it("links a wallet only with a valid one-time signature", async () => {
    const account = privateKeyToAccount("0x0000000000000000000000000000000000000000000000000000000000000001");
    const store = new MemoryAccountStore();
    await store.putUser({ id: "user-1", email: "ada@example.com", syncSalt: "salt", createdAt: NOW });
    const { sessionToken } = await createSession(store, { id: "user-1", email: "ada@example.com", syncSalt: "salt" }, NOW);
    const auth = { authorization: `Bearer ${sessionToken}` };
    const nonceRes = await walletNonce(store, new Request("https://polyagent.cloud/api/credits/wallets/nonce", {
      method: "POST", headers: { ...auth, "content-type": "application/json" },
      body: JSON.stringify({ address: account.address }),
    }), NOW);
    assert.equal(nonceRes.status, 200);
    const { nonce, message } = await nonceRes.json() as { nonce: string; message: string };
    const signature = await account.signMessage({ message });
    const linkRes = await walletLink(store, new Request("https://polyagent.cloud/api/credits/wallets/link", {
      method: "POST", headers: { ...auth, "content-type": "application/json" },
      body: JSON.stringify({ address: account.address, signature }),
    }), NOW);
    assert.equal(linkRes.status, 200);
    assert.equal(await store.getWalletOwner(account.address), "user-1");
    // The nonce is one-time: a second link with the same signature fails.
    const again = await walletLink(store, new Request("https://polyagent.cloud/api/credits/wallets/link", {
      method: "POST", headers: { ...auth, "content-type": "application/json" },
      body: JSON.stringify({ address: account.address, signature }),
    }), NOW);
    assert.equal(again.status, 400);
    void nonce;
  });
});

describe("hosted proxy reserve-then-settle", () => {
  const env = {
    POLYAGENT_OPENAI_API_KEY: "openai-test-key",
    POLYAGENT_CREDITS_INPUT_USD_PER_MILLION: "2",
    POLYAGENT_CREDITS_OUTPUT_USD_PER_MILLION: "10",
    POLYAGENT_CREDITS_MARKUP_BPS: "0",
  };

  it("blocks the proxy when the balance cannot cover the reserve and never calls OpenAI", async () => {
    const store = await linkedStore();
    let calls = 0;
    const result = await runHostedChat(store, env, "user-1", { input: "hello", requestId: "req-block-1" }, (async () => {
      calls += 1;
      return new Response("{}", { status: 200 });
    }) as typeof fetch, NOW);
    assert.equal(result.status, 402);
    assert.equal(calls, 0);
  });

  it("reserves, meters from the response usage, and releases the rest", async () => {
    const store = await linkedStore();
    await store.grantTrial("user-1", 10_000, NOW);
    const fetchImpl = (async () => new Response(JSON.stringify({
      model: "gpt-5.2",
      output: [{ type: "message", content: [{ type: "output_text", text: "hi" }] }],
      usage: { input_tokens: 100, output_tokens: 50 },
    }), { status: 200 })) as typeof fetch;
    const result = await runHostedChat(store, env, "user-1", { input: "hello", requestId: "req-ok-1" }, fetchImpl, NOW);
    assert.equal(result.status, 200);
    assert.equal(result.body.text, "hi");
    // Actual cost: 100*$2/M + 50*$10/M = $0.0007 -> 1 cent (ceiled).
    assert.equal(result.body.costCents, 1);
    assert.equal(result.body.balanceCents, 10_000 - 1);
    // A retry with the same request id does not double-charge: the reserve
    // is recognised as already settled and the balance does not move again.
    const retry = await runHostedChat(store, env, "user-1", { input: "hello", requestId: "req-ok-1" }, fetchImpl, NOW + 1000);
    assert.equal(retry.status, 200);
    assert.equal(retry.body.balanceCents, 10_000 - 1);
  });

  it("passes a Responses item array through to OpenAI instead of stringifying it", async () => {
    const store = await linkedStore();
    await store.grantTrial("user-1", 10_000, NOW);
    let sent: unknown;
    const fetchImpl = (async (_url: string | URL, init?: RequestInit) => {
      sent = JSON.parse(String(init?.body ?? "{}"));
      return new Response(JSON.stringify({
        model: "gpt-5.2",
        output: [{ type: "message", content: [{ type: "output_text", text: "hi" }] }],
        usage: { input_tokens: 100, output_tokens: 50 },
      }), { status: 200 });
    }) as typeof fetch;
    const items = [{ role: "user", content: "hello" }, { role: "assistant", content: "hi there" }];
    const result = await runHostedChat(store, env, "user-1", { input: items, requestId: "req-arr-1" }, fetchImpl, NOW);
    assert.equal(result.status, 200);
    assert.deepEqual((sent as { input: unknown }).input, items);
  });

  it("releases the reserve when OpenAI fails before usage is known", async () => {
    const store = await linkedStore();
    await store.grantTrial("user-1", 10_000, NOW);
    const fetchImpl = (async () => new Response(JSON.stringify({ error: { message: "no usage left" } }), { status: 402 })) as typeof fetch;
    const result = await runHostedChat(store, env, "user-1", { input: "hello", requestId: "req-fail-1" }, fetchImpl, NOW);
    assert.equal(result.ok, false);
    assert.equal((await store.getCreditAccount("user-1"))?.balanceCents, 10_000);
  });

  it("503s when the OpenAI key is not configured", async () => {
    const store = await linkedStore();
    const result = await runHostedChat(store, {}, "user-1", { input: "hello" }, fetch, NOW);
    assert.equal(result.status, 503);
  });
});

describe("hosted proxy live search (JSON route)", () => {
  const searchEnv = {
    POLYAGENT_OPENAI_API_KEY: "openai-test-key",
    POLYAGENT_CREDITS_INPUT_USD_PER_MILLION: "2",
    POLYAGENT_CREDITS_OUTPUT_USD_PER_MILLION: "10",
    POLYAGENT_CREDITS_MARKUP_BPS: "0",
    POLYAGENT_CREDITS_SEARCH_USD_PER_CALL: "0.01",
    POLYAGENT_CREDITS_X_SEARCH_USD_PER_POST: "0.005",
    POLYAGENT_CREDITS_X_SEARCH_USD_PER_PROFILE: "0.01",
  };

  it("503s a search turn with a plain-language message when search prices are missing — never calls OpenAI", async () => {
    const store = await linkedStore();
    const env = {
      POLYAGENT_OPENAI_API_KEY: "openai-test-key",
      POLYAGENT_CREDITS_INPUT_USD_PER_MILLION: "2",
      POLYAGENT_CREDITS_OUTPUT_USD_PER_MILLION: "10",
      POLYAGENT_CREDITS_MARKUP_BPS: "0",
    };
    let calls = 0;
    const result = await runHostedChat(store, env, "user-1", { input: "hello", search: "web", requestId: "req-jsearch-503" }, (async () => {
      calls += 1;
      return new Response("{}", { status: 200 });
    }) as typeof fetch, NOW);
    assert.equal(result.status, 503);
    assert.match(String(result.body.error), /Web search isn't set up yet/);
    assert.equal(calls, 0);
  });

  it("adds web_search, meters it from the usage details, and returns the cited sources", async () => {
    const store = await linkedStore();
    await store.grantTrial("user-1", 10_000, NOW);
    let sent: Record<string, unknown> = {};
    const fetchImpl = (async (_url: string | URL, init?: RequestInit) => {
      sent = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      return new Response(JSON.stringify({
        model: "gpt-5.2",
        output: [{
          type: "message",
          content: [{
            type: "output_text",
            text: "hi",
            annotations: [{ type: "url_citation", url: "https://example.com/news", title: "News" }],
          }],
        }],
        usage: {
          input_tokens: 100,
          output_tokens: 50,
          server_side_tool_usage_details: { web_search_calls: 2, x_posts_fetched: 0, x_users_fetched: 0 },
        },
      }), { status: 200 });
    }) as typeof fetch;
    const result = await runHostedChat(store, searchEnv, "user-1", { input: "hello", search: "web", requestId: "req-jsearch-1" }, fetchImpl, NOW);
    assert.equal(result.status, 200);
    assert.deepEqual(sent.tools, [{ type: "web_search" }]);
    // Tokens $0.0007 -> 1 cent; 2 web searches x $0.01 = $0.02 -> 2 cents.
    assert.equal(result.body.costCents, 3);
    assert.equal(result.body.balanceCents, 10_000 - 3);
    assert.deepEqual(result.body.search, { webCalls: 2, xPosts: 0, xProfiles: 0, searchCents: 2 });
    assert.deepEqual(result.body.citations, [{ url: "https://example.com/news", title: "News" }]);
  });

  it("503s an X search turn at the gate — the provider is never called, nothing is charged", async () => {
    const store = await linkedStore();
    await store.grantTrial("user-1", 10_000, NOW);
    let calls = 0;
    const fetchImpl = (async () => {
      calls += 1;
      return new Response(JSON.stringify({
        model: "gpt-5.2",
        output: [{ type: "x_search_call", id: "xs_1" }, { type: "message", content: [{ type: "output_text", text: "hi" }] }],
        usage: { input_tokens: 100, output_tokens: 50 },
      }), { status: 200 });
    }) as typeof fetch;
    const result = await runHostedChat(store, searchEnv, "user-1", { input: "hello", search: "x", requestId: "req-jsearch-2" }, fetchImpl, NOW);
    assert.equal(result.ok, false);
    assert.equal(result.status, 503);
    assert.match(String(result.body.error), /X search isn't available/);
    assert.equal(calls, 0);
    assert.equal((await store.getCreditAccount("user-1"))?.balanceCents, 10_000);
  });

  it("400s a model that is not on the allowlist and never reserves", async () => {
    const store = await linkedStore();
    await store.grantTrial("user-1", 10_000, NOW);
    let calls = 0;
    const fetchImpl = (async () => {
      calls += 1;
      return new Response("{}", { status: 200 });
    }) as typeof fetch;
    const result = await runHostedChat(store, searchEnv, "user-1", { input: "hello", model: "gpt-4o", requestId: "req-j400-1" }, fetchImpl, NOW);
    assert.equal(result.status, 400);
    assert.match(String(result.body.error), /gpt-4o/);
    assert.equal(calls, 0);
    assert.equal((await store.getCreditAccount("user-1"))?.balanceCents, 10_000);
  });

  it("bills cached input at the model table cached rate, env var or not", async () => {
    const store = await linkedStore();
    await store.grantTrial("user-1", 10_000, NOW);
    const fetchImpl = (async () => new Response(JSON.stringify({
      model: "gpt-5.2",
      output: [{ type: "message", content: [{ type: "output_text", text: "hi" }] }],
      usage: { input_tokens: 1000, output_tokens: 500, input_tokens_details: { cached_tokens: 800 } },
    }), { status: 200 })) as typeof fetch;
    const withCache = await runHostedChat(
      store, { ...searchEnv, POLYAGENT_CREDITS_CACHED_INPUT_USD_PER_MILLION: "0.5" },
      "user-1", { input: "hello", requestId: "req-jcache-1" }, fetchImpl, NOW,
    );
    assert.equal(withCache.status, 200);
    assert.deepEqual(withCache.body.usage, { inputTokens: 1000, outputTokens: 500, cachedTokens: 800 });
    assert.equal(withCache.body.cachedInputBilledAtFullRate, undefined);
    // Uncached 200 x $2 + cached 800 x $0.50 + 500 x $10, per 1M = $0.0058 -> 1 cent.
    assert.equal(withCache.body.costCents, 1);
    const noCacheVar = await runHostedChat(
      store, searchEnv, "user-1", { input: "hello", requestId: "req-jcache-2" }, fetchImpl, NOW,
    );
    assert.equal(noCacheVar.status, 200);
    assert.equal(noCacheVar.body.cachedInputBilledAtFullRate, undefined);
    // Default model is GPT-6.2 Sol: uncached 200 x $2 + cached 800 x $0.10
    // + 500 x $10, per 1M = $0.00548 -> 1 cent.
    assert.equal(noCacheVar.body.costCents, 1);
  });
});

describe("trial claim (Dec 8, 2026: the tap did nothing)", () => {
  const trialEnv = { POLYAGENT_CREDITS_TRIAL_CENTS: "500" };

  function trialRequest(sessionToken: string) {
    return new Request("https://polyagent.cloud/api/credits/trial", {
      method: "POST",
      headers: { authorization: `Bearer ${sessionToken}` },
    });
  }

  it("grants $5 once, then 409s with a message the client can show", async () => {
    const store = new MemoryAccountStore();
    await store.putUser({ id: "user-1", email: "ada@example.com", syncSalt: "salt", createdAt: NOW });
    const { sessionToken } = await createSession(store, { id: "user-1", email: "ada@example.com", syncSalt: "salt" }, NOW);

    const first = await claimTrial(store, trialEnv, trialRequest(sessionToken), NOW);
    assert.equal(first.status, 200);
    assert.deepEqual(await first.json(), { ok: true, grantedCents: 500, balanceCents: 500 });

    const second = await claimTrial(store, trialEnv, trialRequest(sessionToken), NOW);
    assert.equal(second.status, 409);
    const body = await second.json() as { error?: string };
    assert.match(body.error ?? "", /already claimed/);
    assert.equal((await store.getCreditAccount("user-1"))?.balanceCents, 500);
  });

  it("rejects wallet-only accounts with the verified-email reason, not a generic retry", async () => {
    const store = new MemoryAccountStore();
    await store.putUser({ id: "user-1", email: null, syncSalt: "salt", createdAt: NOW });
    const { sessionToken } = await createSession(store, { id: "user-1", email: null, syncSalt: "salt" }, NOW);

    const res = await claimTrial(store, trialEnv, trialRequest(sessionToken), NOW);
    assert.equal(res.status, 403);
    const body = await res.json() as { error?: string };
    assert.match(body.error ?? "", /verified email/);
    assert.equal((await store.getCreditAccount("user-1"))?.balanceCents, undefined);
  });

  it("wallet sign-in grants the trial to a returning account that never got one, never twice", async () => {
    const account = privateKeyToAccount("0x0000000000000000000000000000000000000000000000000000000000000002");
    const store = new MemoryAccountStore();
    async function signIn(env: Record<string, string | undefined>) {
      const nonceRes = await walletSignInNonce(store, new Request("https://polyagent.cloud/api/credits/wallet-signin/nonce", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ address: account.address }),
      }), NOW);
      assert.equal(nonceRes.status, 200);
      const { message } = await nonceRes.json() as { message: string };
      const signature = await account.signMessage({ message });
      const res = await walletSignIn(store, env, new Request("https://polyagent.cloud/api/credits/wallet-signin/verify", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ address: account.address, signature }),
      }), NOW);
      assert.equal(res.status, 200);
      return await res.json() as { trialGrantedCents: number; userId: string };
    }

    // Trial off at first sign-in: new account, no grant.
    const first = await signIn({});
    assert.equal(first.trialGrantedCents, 0);
    // Trial on, same wallet signs in again: the stranded account gets its $5 now.
    const second = await signIn(trialEnv);
    assert.equal(second.trialGrantedCents, 500);
    assert.equal((await store.getCreditAccount(second.userId))?.balanceCents, 500);
    // A third sign-in grants nothing more.
    const third = await signIn(trialEnv);
    assert.equal(third.trialGrantedCents, 0);
    assert.equal((await store.getCreditAccount(second.userId))?.balanceCents, 500);
  });
});

describe("stale reserve sweep (orphaned holds return to the balance)", () => {
  it("releases only unsettled reserves past the threshold, once", async () => {
    const store = new MemoryAccountStore();
    await store.putUser({ id: "user-1", email: "ada@example.com", syncSalt: "salt", createdAt: NOW });
    await store.grantTrial("user-1", 500, NOW);

    // One reserve that settles normally, one orphaned an hour ago, one fresh.
    await store.reserveCredits("user-1", "req-settled", 100, NOW - 3_600_000);
    await store.settleCredits("user-1", "req-settled", 2, 100, NOW - 3_500_000);
    await store.reserveCredits("user-1", "req-orphaned", 100, NOW - 3_600_000);
    await store.reserveCredits("user-1", "req-fresh", 50, NOW - 60_000);
    assert.equal((await store.getCreditAccount("user-1"))?.balanceCents, 500 - 2 - 100 - 50);

    const swept = await store.sweepStaleReserves(30 * 60 * 1000, NOW);
    assert.deepEqual(swept, { released: 1, cents: 100 });
    assert.equal((await store.getCreditAccount("user-1"))?.balanceCents, 500 - 2 - 50);

    // Idempotent, and a late settle of the swept reserve no-ops.
    assert.deepEqual(await store.sweepStaleReserves(30 * 60 * 1000, NOW), { released: 0, cents: 0 });
    const late = await store.settleCredits("user-1", "req-orphaned", 2, 100, NOW);
    assert.equal(late.ok, false);
    assert.equal((await store.getCreditAccount("user-1"))?.balanceCents, 500 - 2 - 50);
  });
});
