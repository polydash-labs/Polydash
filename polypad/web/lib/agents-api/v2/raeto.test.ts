// Raeto trust + model-routing tools — unit tests.
// Run from the repo root:  npx tsx lib/agents-api/v2/raeto.test.ts
// No network, no DB: global fetch is stubbed in every test. The live
// vectors are the Dec 3, 2026 probes (no key — all three endpoints are
// free by design):
// - GET /v1/trust/20741 → a real record: rung Steady (level 2), 4 weeks
//   on record, verdict {answer "limited", limit_usd 1000, backing,
//   ceiling 2500}, signed_limit EIP-712 payload (chainId 4663).
// - GET /v1/trust/1 → full object, record:false, verdict {answer
//   "unknown", limit_usd 0}. A real id with no history still answers.
// - GET /v1/trust/researcher-01 → HTTP 404 {"error":"not found"}.
// - GET /v1/models → 446 models; pricing is per-token USD as strings.
// - POST /v1/route/preview → HTTP 200 router decision (fee_usd 0.0002 is
//   what a real /v1/route call would cost; the preview spends nothing).
// POST /v1/route without a key 402s — the preview is the keyless path,
// and the keyed model-call endpoints are deliberately not wrapped here.

import test from 'node:test';
import assert from 'node:assert/strict';
import { ApiError, makeCtx } from './core';
import { TOOLS, runTool, visibleTools, visibleToolCount } from './tools';
import { raetoTrustCheck, raetoModels, raetoRoutePreview } from './raeto';

// --- fetch stub -------------------------------------------------------------

type FetchCall = { url: string; init: Record<string, unknown> };
let fetchCalls: FetchCall[] = [];
let fetchImpl: (call: FetchCall) => Promise<{ status: number; text: string }>;

function stubFetch() {
  fetchCalls = [];
  (globalThis as Record<string, unknown>).fetch = async (url: string, init: Record<string, unknown>) => {
    const call = { url, init };
    fetchCalls.push(call);
    const r = await fetchImpl(call);
    return {
      ok: r.status >= 200 && r.status < 300,
      status: r.status,
      headers: { get: () => null },
      text: async () => r.text,
      json: async () => JSON.parse(r.text) as unknown,
    };
  };
}

const origFetch = globalThis.fetch;

function json(status: number, body: unknown) {
  return { status, text: JSON.stringify(body) };
}

test.beforeEach(() => {
  stubFetch();
});

test.afterEach(() => {
  (globalThis as Record<string, unknown>).fetch = origFetch;
});

function ctx() {
  return makeCtx({} as never);
}

// --- fixtures (live captures, Dec 3, 2026) ---------------------------------

function trust20741Fixture() {
  return {
    object: 'agent_trust',
    agent_id: '20741',
    record: true,
    status: 'active',
    asleep: false,
    rung: { level: 2, name: 'Steady' },
    weeks_on_record: 4,
    income_30d_usd: 0,
    payers_30d: 0,
    days_at_zero_90d: 0,
    days_at_zero_30d: 0,
    refusals_8w: 0,
    own_money_usd: 230.401586,
    spent_30d_usd: 556.505921,
    days_on_record: 28,
    owner_backing: false,
    latest_statement: {
      hash: '0xc852237fc5387d686a069d14748c6958579f1d2368e307a7e95072872dc80972',
      seq: 25,
      issued_at: '2026-11-28T00:00:00.000Z',
      tx: '0x157b05c5d6afebb901ea059e5da76861cdb82b90d990cf179c7834c3ba5583e7',
    },
    wallet: '0xaf7dae74231abae8f97cf8588f42ea1329f58cd7',
    flags: [],
    risk: [],
    credit: null,
    issued_at: '2026-12-03T22:42:44.000Z',
    expires_at: '2026-12-04T22:42:44.000Z',
    note: "Figures come from the agent's statements on the ERC-8004 reputation registry (Robinhood Chain); check them with verify-account-statement.mjs. Priors repayments count toward the suggested limit; the record's own figures are Raeto's alone.",
    holdings: {
      usd: 0,
      counted_usd: 0,
      haircut: 0.5,
      assets: [],
      read_at: '2026-12-03T22:33:49.015Z',
      priced_by: 'Chainlink Data Feeds on Robinhood Chain',
    },
    verdict: {
      answer: 'limited',
      label: 'Small amounts',
      limit_usd: 1000,
      reasons: [
        'It is at Steady; Earning or above unlocks larger amounts.',
        'No income from outside payers in the last 30 days.',
      ],
      strengths: [
        'On record for 4 weeks, every call and payment sealed onchain.',
        'Paid $557 of its own bills in the last 30 days.',
        'Kept at least $230 of its own money all month.',
      ],
      risk: 'standard',
      method: 'raeto-trust-v3',
      raise: 'Get paid by more outside customers: income counts in full from 3 payers, and it lifts the cap on money it holds.',
      next: {
        rung: { level: 3, name: 'Earning' },
        needs: 'verified income from an outside payer or its revenue token, at any point; kept once earned',
        limit_usd: 1300,
        ceiling_usd: 10000,
      },
      backing: {
        earned: 556.51,
        income: 0,
        repaid: 0,
        spending: 556.51,
        skin: 115.2,
        own_money: 115.2,
        owner: 0,
      },
      multiplier: 1.5,
      health: 1,
      ceiling_usd: 2500,
      ceiling_today_usd: 2500,
      at_ceiling: false,
    },
    // The live body also carries a second `signed` (AgentTrust) payload;
    // the handler prefers signed_limit, so the fixture keeps that one.
    signed_limit: {
      domain: { name: 'Raeto Trust', version: '1', chainId: 4663 },
      types: {
        AgentLimit: [
          { name: 'agentId', type: 'uint256' },
          { name: 'limitUsd', type: 'uint256' },
          { name: 'rung', type: 'uint8' },
          { name: 'issuedAt', type: 'uint64' },
          { name: 'expiresAt', type: 'uint64' },
        ],
      },
      primaryType: 'AgentLimit',
      message: { agentId: '20741', limitUsd: '1000000000', rung: 2, issuedAt: 1796337764, expiresAt: 1796424164 },
      attester: '0xe0243b26908E41f707f0a2f7B65d039cb876A2cC',
      signature: '0x4c937d5e6414fc30996ec5851203eff25734493a008639008c044b92967378c46c02107de3e9a409d6019c9540262028a110adc9c77a9abf47f4325876e5ff4e1b',
    },
  };
}

function trust1Fixture() {
  return {
    object: 'agent_trust',
    agent_id: '1',
    record: false,
    wallet: '0x2b5b35ac5a2d5c1224337ba86bf3816abee69da3',
    flags: ['no_record'],
    risk: [],
    credit: null,
    issued_at: '2026-12-03T22:41:54.000Z',
    expires_at: '2026-12-04T22:41:54.000Z',
    note: "Figures come from the agent's statements on the ERC-8004 reputation registry (Robinhood Chain); check them with verify-account-statement.mjs. Priors repayments count toward the suggested limit; the record's own figures are Raeto's alone.",
    verdict: {
      answer: 'unknown',
      label: 'No record',
      limit_usd: 0,
      reasons: ['It has no Raeto record yet, so there is nothing to judge it on.'],
      strengths: [],
      risk: 'standard',
      method: 'raeto-trust-v3',
      raise: 'Put it on record at raeto.cc/console.',
    },
    signed_limit: {
      domain: { name: 'Raeto Trust', version: '1', chainId: 4663 },
      types: {
        AgentLimit: [
          { name: 'agentId', type: 'uint256' },
          { name: 'limitUsd', type: 'uint256' },
          { name: 'rung', type: 'uint8' },
          { name: 'issuedAt', type: 'uint64' },
          { name: 'expiresAt', type: 'uint64' },
        ],
      },
      primaryType: 'AgentLimit',
      message: { agentId: '1', limitUsd: '0', rung: 0, issuedAt: 1796337714, expiresAt: 1796424114 },
      attester: '0xe0243b26908E41f707f0a2f7B65d039cb876A2cC',
      signature: '0x888933281fd79dd077a13d2662a80a0822672c06e9ea9218cc0814a6a453de5f4a17d5c6a52e7cfa51482c8c6769eef389eabca4fd5f89376f6b111214ffac081b',
    },
  };
}

function modelsFixture() {
  return {
    object: 'list',
    data: [
      { id: 'raeto/auto', object: 'model', name: 'Auto: cheapest model that can do the job', owned_by: 'raeto' },
      { id: 'raeto/auto:cheap', object: 'model', name: 'Auto (cheap): cheapest model that can do the job', owned_by: 'raeto' },
      { id: 'raeto/auto:fast', object: 'model', name: 'Auto (fast): quickest models first', owned_by: 'raeto' },
      { id: 'raeto/auto:code', object: 'model', name: 'Auto (code): models strong at code, at least the mid tier', owned_by: 'raeto' },
      { id: 'raeto/auto:reason', object: 'model', name: 'Auto (reason): strongest reasoning models', owned_by: 'raeto' },
      {
        id: 'minimax/minimax-m4',
        name: 'MiniMax: MiniMax M4',
        is_open_weight: false,
        context_length: 1000000,
        description: 'MiniMax M4 is a flagship open-weight multimodal reasoning model from MiniMax, with 66B active / 2.74T total parameters. It is suited for demanding agentic workloads, including complex software engineering, long-horizon...',
        pricing: { prompt: '0.0000008', completion: '0.0000031', input_cache_read: '0.00000005' },
      },
    ],
  };
}

function routePreviewFixture() {
  return {
    object: 'route.preview',
    routing: 'v2',
    tier: 'fast',
    model: 'mistralai/mistral-small-3.2-24b-instruct',
    mode: 'auto',
    reasons: ['simple request'],
    fallbacks: ['openai/gpt-5-nano', 'google/gemini-2.5-flash-lite'],
    approx_input_tokens: 9,
    models: { fast: 'openai/gpt-6-luna', mid: 'openai/gpt-6-sol', top: 'anthropic/claude-sonnet-5.5' },
    top_model: 'anthropic/claude-sonnet-5.5',
    estimate: { assumed_output_tokens: 500, model_usd: 0.000101, top_model_usd: 0.005018, saved_pct: 98 },
    fee_usd: 0.0002,
  };
}

// --- trust check ------------------------------------------------------------

test('raetoTrustCheck returns the real Steady record for agent 20741', async () => {
  fetchImpl = async (call) => {
    assert.equal(call.url, 'https://api.raeto.cc/v1/trust/20741');
    assert.equal((call.init as Record<string, unknown>).method, undefined, 'trust check is a GET');
    return json(200, trust20741Fixture());
  };
  const out = await raetoTrustCheck(ctx(), { agentId: '20741' });
  assert.equal(out.ok, true);
  assert.equal(out.found, true);
  assert.equal(out.record, true);
  assert.equal(out.agentId, '20741');
  assert.equal(out.status, 'active');
  assert.equal(out.wallet, '0xaf7dae74231abae8f97cf8588f42ea1329f58cd7');
  assert.deepEqual(out.rung, { level: 2, name: 'Steady' });
  assert.equal(out.weeksOnRecord, 4);
  assert.equal(out.daysOnRecord, 28);
  assert.equal(out.income30dUsd, 0);
  assert.equal(out.spent30dUsd, 556.505921);
  assert.equal(out.ownMoneyUsd, 230.401586);
  const verdict = out.verdict as Record<string, unknown>;
  assert.equal(verdict.answer, 'limited');
  assert.equal(verdict.label, 'Small amounts');
  assert.equal(verdict.limitUsd, 1000);
  assert.equal(verdict.method, 'raeto-trust-v3');
  assert.deepEqual(verdict.reasons, [
    'It is at Steady; Earning or above unlocks larger amounts.',
    'No income from outside payers in the last 30 days.',
  ]);
  assert.equal((verdict.strengths as unknown[]).length, 3);
  assert.equal(verdict.ceilingUsd, 2500);
  assert.equal(verdict.multiplier, 1.5);
  assert.deepEqual(verdict.backing, {
    earned: 556.51,
    income: 0,
    repaid: 0,
    spending: 556.51,
    skin: 115.2,
    ownMoney: 115.2,
    owner: 0,
  });
  assert.deepEqual((verdict.next as Record<string, unknown>).rung, { level: 3, name: 'Earning' });
  assert.equal((verdict.next as Record<string, unknown>).limitUsd, 1300);
  const signed = out.signedLimit as Record<string, unknown>;
  assert.equal(signed.attester, '0xe0243b26908E41f707f0a2f7B65d039cb876A2cC');
  assert.equal((signed.message as Record<string, unknown>).limitUsd, '1000000000');
  assert.equal((signed.message as Record<string, unknown>).rung, 2);
  assert.equal((signed.domain as Record<string, unknown>).chainId, 4663);
  assert.match(String(signed.signature), /^0x[0-9a-f]{130}$/);
  assert.match(String(out.reading), /safe to extend/);
});

test('raetoTrustCheck agent 1 answers with no record, not a 404', async () => {
  fetchImpl = async () => json(200, trust1Fixture());
  const out = await raetoTrustCheck(ctx(), { agentId: '1' });
  assert.equal(out.ok, true);
  assert.equal(out.found, true);
  assert.equal(out.record, false);
  assert.deepEqual(out.flags, ['no_record']);
  const verdict = out.verdict as Record<string, unknown>;
  assert.equal(verdict.answer, 'unknown');
  assert.equal(verdict.label, 'No record');
  assert.equal(verdict.limitUsd, 0);
  assert.match(String(out.reading), /No record/);
});

test('raetoTrustCheck 404 returns found:false and never invents a verdict', async () => {
  fetchImpl = async (call) => {
    assert.equal(call.url, 'https://api.raeto.cc/v1/trust/researcher-01');
    return json(404, { error: 'not found' });
  };
  const out = await raetoTrustCheck(ctx(), { agentId: 'researcher-01' });
  assert.equal(out.ok, true);
  assert.equal(out.found, false);
  assert.equal(out.verdict, undefined, 'a miss must not carry a verdict');
  assert.match(String(out.note), /not on Raeto/);
});

test('raetoTrustCheck risk=careful and risk=bold go on the query string', async () => {
  fetchImpl = async (call) => {
    assert.match(call.url, /\/v1\/trust\/20741\?risk=careful/);
    return json(200, trust20741Fixture());
  };
  await raetoTrustCheck(ctx(), { agentId: '20741', risk: 'careful' });
  fetchImpl = async (call) => {
    assert.match(call.url, /\/v1\/trust\/20741\?risk=bold/);
    return json(200, trust20741Fixture());
  };
  await raetoTrustCheck(ctx(), { agentId: '20741', risk: 'bold' });
  fetchImpl = async (call) => {
    assert.equal(call.url, 'https://api.raeto.cc/v1/trust/20741');
    return json(200, trust20741Fixture());
  };
  await raetoTrustCheck(ctx(), { agentId: '20741' });
});

test('raetoTrustCheck rejects a bad risk value as invalid_params', async () => {
  await assert.rejects(
    () => raetoTrustCheck(ctx(), { agentId: '20741', risk: 'reckless' }),
    (err: unknown) => {
      assert.ok(err instanceof ApiError);
      assert.equal(err.code, 'invalid_params');
      return true;
    },
  );
  assert.equal(fetchCalls.length, 0, 'a bad risk must not reach the network');
});

test('raetoTrustCheck requires agentId', async () => {
  await assert.rejects(
    () => raetoTrustCheck(ctx(), {}),
    (err: unknown) => {
      assert.ok(err instanceof ApiError);
      assert.equal(err.code, 'invalid_params');
      return true;
    },
  );
});

test('raetoTrustCheck upstream 500 becomes raeto_unavailable', async () => {
  fetchImpl = async () => json(500, { error: 'boom' });
  await assert.rejects(
    () => raetoTrustCheck(ctx(), { agentId: '20741' }),
    (err: unknown) => {
      assert.ok(err instanceof ApiError);
      assert.equal(err.status, 503);
      assert.equal(err.code, 'raeto_unavailable');
      return true;
    },
  );
});

// --- models -----------------------------------------------------------------

test('raetoModels returns the catalogue with per-token prices as numbers', async () => {
  fetchImpl = async (call) => {
    assert.equal(call.url, 'https://api.raeto.cc/v1/models');
    return json(200, modelsFixture());
  };
  const out = await raetoModels(ctx(), {});
  assert.equal(out.ok, true);
  assert.equal(out.modelsFound, 6);
  assert.equal(out.showing, 6);
  const models = out.models as Record<string, unknown>[];
  assert.equal(models[0]?.id, 'raeto/auto');
  assert.equal(models[0]?.name, 'Auto: cheapest model that can do the job');
  assert.equal(models[0]?.ownedBy, 'raeto');
  const priced = models[5] as Record<string, unknown>;
  assert.equal(priced.id, 'minimax/minimax-m4');
  assert.equal(priced.contextLength, 1000000);
  assert.equal(priced.isOpenWeight, false);
  assert.deepEqual(priced.pricing, { prompt: 0.0000008, completion: 0.0000031, inputCacheRead: 0.00000005 });
  assert.match(String(priced.description), /MiniMax M4/);
});

test('raetoModels limit is respected but modelsFound stays the total', async () => {
  fetchImpl = async () => json(200, modelsFixture());
  const out = await raetoModels(ctx(), { limit: 2 });
  assert.equal((out.models as unknown[]).length, 2);
  assert.equal(out.modelsFound, 6);
});

test('raetoModels q filters by id or name', async () => {
  fetchImpl = async () => json(200, modelsFixture());
  const out = await raetoModels(ctx(), { q: 'code' });
  assert.equal(out.modelsFound, 1);
  assert.equal((out.models as Record<string, unknown>[])[0]?.id, 'raeto/auto:code');
  const none = await raetoModels(ctx(), { q: 'zzz-no-such-model' });
  assert.equal(none.modelsFound, 0);
  assert.deepEqual(none.models, []);
});

test('raetoModels upstream 500 becomes raeto_unavailable', async () => {
  fetchImpl = async () => json(500, { error: 'boom' });
  await assert.rejects(
    () => raetoModels(ctx(), {}),
    (err: unknown) => {
      assert.ok(err instanceof ApiError);
      assert.equal(err.status, 503);
      assert.equal(err.code, 'raeto_unavailable');
      return true;
    },
  );
});

// --- route preview ----------------------------------------------------------

test('raetoRoutePreview posts the messages and returns the router decision', async () => {
  fetchImpl = async (call) => {
    assert.equal(call.url, 'https://api.raeto.cc/v1/route/preview');
    assert.equal((call.init as Record<string, unknown>).method, 'POST');
    const body = JSON.parse(String((call.init as Record<string, unknown>).body)) as Record<string, unknown>;
    assert.deepEqual(body.messages, [{ role: 'user', content: 'Summarize this ticket in one line' }]);
    assert.equal(body.models, undefined);
    return json(200, routePreviewFixture());
  };
  const out = await raetoRoutePreview(ctx(), { messages: [{ role: 'user', content: 'Summarize this ticket in one line' }] });
  assert.equal(out.ok, true);
  assert.equal(out.tier, 'fast');
  assert.equal(out.model, 'mistralai/mistral-small-3.2-24b-instruct');
  assert.equal(out.mode, 'auto');
  assert.deepEqual(out.reasons, ['simple request']);
  assert.deepEqual(out.fallbacks, ['openai/gpt-5-nano', 'google/gemini-2.5-flash-lite']);
  assert.equal(out.approxInputTokens, 9);
  assert.equal(out.topModel, 'anthropic/claude-sonnet-5.5');
  assert.deepEqual(out.estimate, { assumedOutputTokens: 500, modelUsd: 0.000101, topModelUsd: 0.005018, savedPct: 98 });
  assert.equal(out.feeUsd, 0.0002);
  assert.match(String(out.note), /preview only/);
});

test('raetoRoutePreview passes models, floor and maxTokens through', async () => {
  fetchImpl = async (call) => {
    const body = JSON.parse(String((call.init as Record<string, unknown>).body)) as Record<string, unknown>;
    assert.deepEqual(body.models, { fast: 'gpt-6-luna', mid: 'gpt-6-sol', top: 'o3' });
    assert.equal(body.floor, 'mid');
    assert.equal(body.max_tokens, 500);
    return json(200, routePreviewFixture());
  };
  await raetoRoutePreview(ctx(), {
    messages: [{ role: 'user', content: 'Summarize this ticket in one line' }],
    models: { fast: 'gpt-6-luna', mid: 'gpt-6-sol', top: 'o3' },
    floor: 'mid',
    maxTokens: 500,
  });
});

test('raetoRoutePreview rejects empty messages', async () => {
  await assert.rejects(
    () => raetoRoutePreview(ctx(), { messages: [] }),
    (err: unknown) => {
      assert.ok(err instanceof ApiError);
      assert.equal(err.code, 'invalid_params');
      return true;
    },
  );
  await assert.rejects(
    () => raetoRoutePreview(ctx(), {}),
    (err: unknown) => {
      assert.ok(err instanceof ApiError);
      assert.equal(err.code, 'invalid_params');
      return true;
    },
  );
  assert.equal(fetchCalls.length, 0);
});

test('raetoRoutePreview rejects a bad role and empty content', async () => {
  await assert.rejects(
    () => raetoRoutePreview(ctx(), { messages: [{ role: 'narrator', content: 'hi' }] }),
    (err: unknown) => {
      assert.ok(err instanceof ApiError);
      assert.equal(err.code, 'invalid_params');
      return true;
    },
  );
  await assert.rejects(
    () => raetoRoutePreview(ctx(), { messages: [{ role: 'user', content: '   ' }] }),
    (err: unknown) => {
      assert.ok(err instanceof ApiError);
      assert.equal(err.code, 'invalid_params');
      return true;
    },
  );
  assert.equal(fetchCalls.length, 0);
});

test('raetoRoutePreview rejects too many messages and too much text', async () => {
  const many = Array.from({ length: 51 }, () => ({ role: 'user', content: 'hi' }));
  await assert.rejects(
    () => raetoRoutePreview(ctx(), { messages: many }),
    (err: unknown) => {
      assert.ok(err instanceof ApiError);
      assert.equal(err.code, 'invalid_params');
      return true;
    },
  );
  await assert.rejects(
    () => raetoRoutePreview(ctx(), { messages: [{ role: 'user', content: 'x'.repeat(20_001) }] }),
    (err: unknown) => {
      assert.ok(err instanceof ApiError);
      assert.equal(err.code, 'invalid_params');
      return true;
    },
  );
  assert.equal(fetchCalls.length, 0);
});

test('raetoRoutePreview rejects a bad floor and an empty models object', async () => {
  await assert.rejects(
    () => raetoRoutePreview(ctx(), { messages: [{ role: 'user', content: 'hi' }], floor: 'basement' }),
    (err: unknown) => {
      assert.ok(err instanceof ApiError);
      assert.equal(err.code, 'invalid_params');
      return true;
    },
  );
  await assert.rejects(
    () => raetoRoutePreview(ctx(), { messages: [{ role: 'user', content: 'hi' }], models: {} }),
    (err: unknown) => {
      assert.ok(err instanceof ApiError);
      assert.equal(err.code, 'invalid_params');
      return true;
    },
  );
  assert.equal(fetchCalls.length, 0);
});

test('raetoRoutePreview upstream 500 becomes raeto_unavailable', async () => {
  fetchImpl = async () => json(500, { error: 'boom' });
  await assert.rejects(
    () => raetoRoutePreview(ctx(), { messages: [{ role: 'user', content: 'hi' }] }),
    (err: unknown) => {
      assert.ok(err instanceof ApiError);
      assert.equal(err.status, 503);
      assert.equal(err.code, 'raeto_unavailable');
      return true;
    },
  );
});

// --- registry ---------------------------------------------------------------

test('registry: the three Raeto tools exist, are visible keyless reads', () => {
  process.env.WORMHOLE_VERIFY_ENABLED = 'true';
  process.env.PAY_AGENT_ENABLED = 'true';
  assert.equal(TOOLS.length, 107); // registry incl. flag-gated + owner-only; +2 Settle tools (Dec 19, 2026 resync)
  const trust = TOOLS.find((x) => x.name === 'polypad_raeto_trust_check');
  assert.ok(trust, 'polypad_raeto_trust_check must exist in TOOLS');
  assert.equal(trust?.kind, 'read');
  assert.equal(trust?.method, 'GET');
  assert.equal(trust?.path, 'raeto/trust-check');
  assert.equal(trust?.requiresApiKey, undefined, 'trust check is keyless');
  const models = TOOLS.find((x) => x.name === 'polypad_raeto_models');
  assert.ok(models, 'polypad_raeto_models must exist in TOOLS');
  assert.equal(models?.kind, 'read');
  assert.equal(models?.method, 'GET');
  assert.equal(models?.path, 'raeto/models');
  const preview = TOOLS.find((x) => x.name === 'polypad_raeto_route_preview');
  assert.ok(preview, 'polypad_raeto_route_preview must exist in TOOLS');
  assert.equal(preview?.kind, 'read');
  assert.equal(preview?.method, 'POST');
  assert.equal(preview?.path, 'raeto/route-preview');
  for (const name of ['polypad_raeto_trust_check', 'polypad_raeto_models', 'polypad_raeto_route_preview']) {
    assert.equal(visibleTools().some((x) => x.name === name), true, `${name} must be visible (keyless, no flag)`);
  }
  assert.equal(visibleToolCount(), 83); // public count in this test's env (Wormhole + pay-agent on; Longbow/stock-token prepares still flag-hidden, 4 owner-only excluded)
});

test('runTool: polypad_raeto_trust_check answers through the registry with a stubbed upstream', async () => {
  fetchImpl = async () => json(200, trust20741Fixture());
  const tool = TOOLS.find((t) => t.name === 'polypad_raeto_trust_check') as never;
  const out = await runTool(ctx(), tool, { agentId: '20741' }, { client: 'test', tier: 'free', keyId: null, ref: 'test' } as never) as Record<string, unknown>;
  assert.equal(out.ok, true);
  assert.equal(out.found, true);
  assert.equal((out.verdict as Record<string, unknown>).limitUsd, 1000);
});

test('runTool: polypad_raeto_route_preview answers through the registry with a stubbed upstream', async () => {
  fetchImpl = async () => json(200, routePreviewFixture());
  const tool = TOOLS.find((t) => t.name === 'polypad_raeto_route_preview') as never;
  const out = await runTool(ctx(), tool, { messages: [{ role: 'user', content: 'hi' }] }, { client: 'test', tier: 'free', keyId: null, ref: 'test' } as never) as Record<string, unknown>;
  assert.equal(out.ok, true);
  assert.equal(out.model, 'mistralai/mistral-small-3.2-24b-instruct');
});
