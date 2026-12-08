import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  addSearchCitation,
  citationsFromResponsesPayload,
  countSearchCallsFromOutput,
  hostedSearchPricing,
  parseSearch,
  parseSearchUsageDetails,
  searchConfigError,
  searchCostCents,
  searchReserveCents,
  searchServerTools,
  searchUsageFromPayload,
  type SearchPricing,
} from "./hosted.ts";

const PRICING: SearchPricing = { webUsdPerCall: 0.005, xUsdPerPost: 0.005, xUsdPerProfile: 0.01, maxCalls: 10 };
const PRICING_WITH_CAP_4: SearchPricing = { webUsdPerCall: 0.005, xUsdPerPost: 0.005, xUsdPerProfile: 0.01, maxCalls: 4 };

describe("parseSearch", () => {
  it("accepts web, x, and both, and rejects everything else", () => {
    assert.equal(parseSearch("web"), "web");
    assert.equal(parseSearch("x"), "x");
    assert.equal(parseSearch("both"), "both");
    assert.equal(parseSearch("off"), null);
    assert.equal(parseSearch("web_search"), null);
    assert.equal(parseSearch(""), null);
    assert.equal(parseSearch(undefined), null);
    assert.equal(parseSearch({ type: "web_search" }), null);
  });
});

describe("hostedSearchPricing", () => {
  it("defaults to 0 — search off until the prices are set", () => {
    assert.deepEqual(hostedSearchPricing({}), {
      webUsdPerCall: 0,
      xUsdPerPost: 0,
      xUsdPerProfile: 0,
      maxCalls: 10,
    });
  });

  it("reads the per-unit prices and the per-reply cap from env", () => {
    assert.deepEqual(
      hostedSearchPricing({
        POLYAGENT_CREDITS_SEARCH_USD_PER_CALL: "0.005",
        POLYAGENT_CREDITS_X_SEARCH_USD_PER_POST: "0.005",
        POLYAGENT_CREDITS_X_SEARCH_USD_PER_PROFILE: "0.01",
        POLYAGENT_CREDITS_SEARCH_MAX_CALLS: "4",
      }),
      PRICING_WITH_CAP_4,
    );
  });
});

describe("searchConfigError (the config gate)", () => {
  it("says search isn't set up yet when the price is missing — and never invents a result", () => {
    const off = hostedSearchPricing({});
    assert.match(searchConfigError("web", off) ?? "", /Web search isn't set up yet/);
    assert.match(searchConfigError("web", off) ?? "", /POLYAGENT_CREDITS_SEARCH_USD_PER_CALL/);
    // X search is never priced into existence: OpenAI has no X search
    // tool, so the gate names that instead of a missing price var.
    assert.match(searchConfigError("x", off) ?? "", /X search isn't available/);
    assert.match(searchConfigError("x", off) ?? "", /OpenAI has no X search/);
    assert.match(searchConfigError("both", off) ?? "", /X search isn't available/);
  });

  it("returns null for web when priced — and still refuses X even when priced", () => {
    assert.equal(searchConfigError("web", PRICING), null);
    assert.match(searchConfigError("x", PRICING) ?? "", /X search isn't available/);
    assert.match(searchConfigError("both", PRICING) ?? "", /X search isn't available/);
  });

  it("still gates the half that is unpriced on 'both'", () => {
    const webOnly = { ...PRICING, xUsdPerPost: 0 };
    assert.match(searchConfigError("both", webOnly) ?? "", /X search isn't available/);
    assert.equal(searchConfigError("web", webOnly), null);
  });

  it("gates a zero per-reply cap", () => {
    assert.match(searchConfigError("web", { ...PRICING, maxCalls: 0 }) ?? "", /isn't set up yet/);
  });
});

describe("searchServerTools", () => {
  it("adds only OpenAI's web_search — X maps to no tools, never a silent web-only downgrade", () => {
    assert.deepEqual(searchServerTools("web"), [{ type: "web_search" }]);
    assert.deepEqual(searchServerTools("x"), []);
    assert.deepEqual(searchServerTools("both"), []);
  });
});

describe("searchCostCents", () => {
  it("bills web calls at the per-call price, ceiled to cents", () => {
    assert.equal(searchCostCents({ webCalls: 2, xPosts: 0, xProfiles: 0 }, PRICING, 0), 1);
    assert.equal(searchCostCents({ webCalls: 1, xPosts: 0, xProfiles: 0 }, PRICING, 0), 1);
    assert.equal(searchCostCents({ webCalls: 0, xPosts: 0, xProfiles: 0 }, PRICING, 0), 0);
  });

  it("bills X per post fetched and per profile fetched", () => {
    // 10 posts x $0.005 + 1 profile x $0.01 = $0.06 -> 7 cents after
    // the ceil (binary float makes $0.06 a hair over); never undercharges.
    assert.equal(searchCostCents({ webCalls: 0, xPosts: 10, xProfiles: 1 }, PRICING, 0), 7);
  });

  it("applies the same markup as token cost", () => {
    // 2 web calls x $0.005 = $0.01, +10% markup = $0.011 -> 2 cents.
    assert.equal(searchCostCents({ webCalls: 2, xPosts: 0, xProfiles: 0 }, PRICING, 1000), 2);
  });
});

describe("searchReserveCents", () => {
  it("reserves the per-reply cap times the per-call price", () => {
    // 10 calls x $0.005 = $0.05 -> 5 cents.
    assert.equal(searchReserveCents("web", PRICING, 0), 5);
  });

  it("reserves the X allowance at 20 posts + 2 profiles per call", () => {
    // 10 calls x (20 x $0.005 + 2 x $0.01) = 10 x $0.12 = $1.20 -> 120
    // cents, ceiled to 121 by binary float (0.12 is not exact) — the
    // reserve never undercharges, and the settle is capped at it.
    assert.equal(searchReserveCents("x", PRICING, 0), 121);
    assert.equal(searchReserveCents("both", PRICING, 0), 126);
  });
});

describe("parseSearchUsageDetails", () => {
  it("reads server_side_tool_usage_details (the legacy shape OpenAI does not send)", () => {
    assert.deepEqual(
      parseSearchUsageDetails({
        server_side_tool_usage_details: { web_search_calls: 2, x_posts_fetched: 14, x_users_fetched: 1 },
      }),
      { webCalls: 2, xPosts: 14, xProfiles: 1 },
    );
  });

  it("returns null when the details object is absent, and zeros for missing fields", () => {
    assert.equal(parseSearchUsageDetails({ input_tokens: 1 }), null);
    assert.equal(parseSearchUsageDetails(undefined), null);
    assert.deepEqual(parseSearchUsageDetails({ server_side_tool_usage_details: {} }), { webCalls: 0, xPosts: 0, xProfiles: 0 });
  });
});

describe("countSearchCallsFromOutput", () => {
  it("counts web_search_call and x_search_call output items only", () => {
    assert.deepEqual(
      countSearchCallsFromOutput([
        { type: "web_search_call", id: "ws_1" },
        { type: "message", content: [] },
        { type: "x_search_call", id: "xs_1" },
        { type: "web_search_call", id: "ws_2" },
        null,
        "nope",
      ]),
      { webCalls: 2, xCalls: 1 },
    );
    assert.deepEqual(countSearchCallsFromOutput(undefined), { webCalls: 0, xCalls: 0 });
  });
});

describe("searchUsageFromPayload", () => {
  it("prefers the usage details when present", () => {
    const parsed = searchUsageFromPayload(
      {
        usage: { server_side_tool_usage_details: { web_search_calls: 3, x_posts_fetched: 0, x_users_fetched: 0 } },
        output: [{ type: "web_search_call" }],
      },
      "web",
    );
    assert.deepEqual(parsed, { usage: { webCalls: 3, xPosts: 0, xProfiles: 0 } });
  });

  it("falls back to counting web_search_call items when details are absent", () => {
    const parsed = searchUsageFromPayload(
      { usage: { input_tokens: 1 }, output: [{ type: "web_search_call" }, { type: "web_search_call" }] },
      "web",
    );
    assert.deepEqual(parsed, { usage: { webCalls: 2, xPosts: 0, xProfiles: 0 } });
  });

  it("fails closed when X posts were fetched but not reported", () => {
    const parsed = searchUsageFromPayload(
      { usage: { input_tokens: 1 }, output: [{ type: "x_search_call" }] },
      "x",
    );
    assert.ok("error" in parsed);
    if ("error" in parsed) assert.match(parsed.error, /did not report X search usage/);
  });

  it("settles at zero when the model never searched", () => {
    const parsed = searchUsageFromPayload({ usage: { input_tokens: 1 }, output: [] }, "both");
    assert.deepEqual(parsed, { usage: { webCalls: 0, xPosts: 0, xProfiles: 0 } });
  });
});

describe("citations (sources the user can verify)", () => {
  it("collects top-level citations and url_citation annotations, deduped by URL", () => {
    const found = citationsFromResponsesPayload({
      citations: ["https://example.com/a", { url: "https://example.com/b", title: "B" }],
      output: [
        {
          type: "message",
          content: [
            {
              type: "output_text",
              text: "hi",
              annotations: [
                { type: "url_citation", url: "https://example.com/a", title: "A again" },
                { type: "url_citation", url: "https://example.com/c", title: "C" },
              ],
            },
          ],
        },
      ],
    });
    assert.deepEqual(found, [
      { url: "https://example.com/a", title: "" },
      { url: "https://example.com/b", title: "B" },
      { url: "https://example.com/c", title: "C" },
    ]);
  });

  it("drops non-URLs, non-citation annotations, and javascript: links — never a fake source", () => {
    const citations: Array<{ url: string; title: string }> = [];
    addSearchCitation(citations, { type: "url_citation", url: "javascript:alert(1)", title: "evil" });
    addSearchCitation(citations, { type: "file_citation", url: "https://example.com/f", title: "F" });
    addSearchCitation(citations, { type: "url_citation", url: "not a url", title: "N" });
    addSearchCitation(citations, "https://example.com/ok");
    assert.deepEqual(citations, [{ url: "https://example.com/ok", title: "" }]);
    assert.deepEqual(citationsFromResponsesPayload({}), []);
  });
});
