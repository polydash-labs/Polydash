/**
 * Keyed-service tools (Nov 30, 2026; SocialScan added Dec 3, 2026; Satoshi
 * watch added Dec 5, 2026): the twelve tools that refuse any caller
 * without a valid Polypad API key (Pro tier). Ten read internal service
 * data — Stripe reads, Meta Ads, model ask, Slack search, Notion search,
 * plus the five SocialScan tools — and return an honest *_not_configured
 * until the service key exists. The two Satoshi watch tools
 * (subscribe/unsubscribe) need only the Polypad key itself: there is no
 * service key behind them, so a Pro caller reaches the handler directly.
 * The gate lives in runTool (the single choke point: MCP, REST, and nested
 * intent calls all pass through it) and again in the MCP dispatcher, so a
 * free-tier caller cannot even create a task or an elicitation for one of
 * them. A valid caller with the service key still absent gets the honest
 * *_not_configured answer from the handler. Public read/prepare tools stay
 * open: no key, no change.
 *
 * Run from the repo root: npx tsx lib/agents-api/v2/keyed-tools.test.ts
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { makeCtx } from './core';
import { handleRpc } from './mcp';
import { __setSatoshiStore, memoryStore } from './satoshi';
import { TOOLS, indexBody, runTool } from './tools';

const origEnv = { ...process.env };

const KEYED = [
  { name: 'polypad_stripe_reads', args: { what: 'balance' }, notConfigured: 'stripe_not_configured' },
  { name: 'polypad_meta_ads', args: { adAccountId: '123', action: 'insights' }, notConfigured: 'meta_ads_not_configured' },
  { name: 'polypad_model_ask', args: { prompt: 'Hello' }, notConfigured: 'model_not_configured' },
  { name: 'polypad_slack_search', args: { q: 'test' }, notConfigured: 'slack_not_configured' },
  { name: 'polypad_notion_search', args: { q: 'test' }, notConfigured: 'notion_not_configured' },
  { name: 'polypad_social_calls', args: {}, notConfigured: 'socialscan_not_configured' },
  { name: 'polypad_social_token_traders', args: { token: '0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168' }, notConfigured: 'socialscan_not_configured' },
  { name: 'polypad_social_trader_pnl', args: { handle: 'test' }, notConfigured: 'socialscan_not_configured' },
  { name: 'polypad_social_wallet_owner', args: { address: '0x1111111111111111111111111111111111111111' }, notConfigured: 'socialscan_not_configured' },
  { name: 'polypad_social_trades', args: {}, notConfigured: 'socialscan_not_configured' },
] as const;

test.beforeEach(() => {
  delete process.env.STRIPE_AGENT_KEY;
  delete process.env.META_ADS_SYSTEM_USER_TOKEN;
  delete process.env.GEMINI_API_KEY;
  delete process.env.OPENAI_API_KEY;
  delete process.env.ANTHROPIC_API_KEY;
  delete process.env.SLACK_API_KEY;
  delete process.env.NOTION_API_KEY;
  delete process.env.SOCIALSCAN_API_KEY;
});

test.afterEach(() => {
  for (const k of Object.keys(process.env)) {
    if (!(k in origEnv)) delete process.env[k];
  }
  for (const [k, v] of Object.entries(origEnv)) process.env[k] = v;
});

function ctx() {
  return makeCtx({} as never);
}

function meta(tier: 'free' | 'pro') {
  return { client: 'test', ip: 'test', tier, keyId: tier === 'pro' ? 'test-key' : null, ref: 'test' } as never;
}

function tool(name: string) {
  const t = TOOLS.find((x) => x.name === name);
  assert.ok(t, `tool ${name} must exist`);
  return t;
}

function rpcReq() {
  return new Request('https://polypad.family/api/mcp', { method: 'POST' });
}

// --- The registry: exactly these twelve tools are keyed -------------------------

test('exactly the twelve keyed tools require an API key', () => {
  const keyed = TOOLS.filter((t) => t.requiresApiKey).map((t) => t.name).sort();
  assert.deepEqual(keyed, [
    'polypad_meta_ads',
    'polypad_model_ask',
    'polypad_notion_search',
    'polypad_satoshi_watch_subscribe',
    'polypad_satoshi_watch_unsubscribe',
    'polypad_slack_search',
    'polypad_social_calls',
    'polypad_social_token_traders',
    'polypad_social_trader_pnl',
    'polypad_social_trades',
    'polypad_social_wallet_owner',
    'polypad_stripe_reads',
  ]);
  const body = indexBody() as Record<string, unknown>;
  const mcp = body.mcp as Record<string, unknown>;
  assert.deepEqual([...(mcp.keyedTools as string[])].sort(), keyed);
});

// --- Satoshi watch tools: the Polypad key IS the gate (no service key) -----

test('runTool refuses the Satoshi watch tools for a free-tier caller with 401 api_key_required', async () => {
  for (const [name, args] of [
    ['polypad_satoshi_watch_subscribe', { webhookUrl: 'https://example.com/hook' }],
    ['polypad_satoshi_watch_unsubscribe', { subscriptionId: 'sub_x' }],
  ] as const) {
    const tool = TOOLS.find((t) => t.name === name);
    assert.ok(tool);
    await assert.rejects(runTool(ctx(), tool, args as never, meta('free')), (e: unknown) => {
      assert.ok(e instanceof Error && 'code' in e && (e as { code: string }).code === 'api_key_required');
      assert.ok(e instanceof Error && 'status' in e && (e as { status: number }).status === 401);
      return true;
    });
  }
});

test('runTool lets a Pro caller reach the Satoshi watch tools (memory store, no service key)', async () => {
  __setSatoshiStore(memoryStore());
  try {
    const subTool = TOOLS.find((t) => t.name === 'polypad_satoshi_watch_subscribe');
    assert.ok(subTool);
    const out = (await runTool(ctx(), subTool, { webhookUrl: 'https://example.com/hook' } as never, meta('pro'))) as Record<string, unknown>;
    assert.equal(out.ok, true);
    assert.equal(out.created, true);
    const subId = ((out.subscription as Record<string, unknown>).id as string);
    const unsubTool = TOOLS.find((t) => t.name === 'polypad_satoshi_watch_unsubscribe');
    assert.ok(unsubTool);
    const gone = (await runTool(ctx(), unsubTool, { subscriptionId: subId } as never, meta('pro'))) as Record<string, unknown>;
    assert.equal(gone.unsubscribed, true);
  } finally {
    __setSatoshiStore(null);
  }
});

test('MCP tools/call refuses the Satoshi watch tools for a free-tier caller with JSON-RPC -32001', async () => {
  for (const [name, args] of [
    ['polypad_satoshi_watch_subscribe', { webhookUrl: 'https://example.com/hook' }],
    ['polypad_satoshi_watch_unsubscribe', { subscriptionId: 'sub_x' }],
  ] as const) {
    const reply = await handleRpc(
      { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } },
      rpcReq(), ctx(), { tier: 'free', degraded: false } as never,
    );
    assert.ok(reply && 'error' in reply, `expected a JSON-RPC error reply for ${name}`);
    const err = (reply as { error: { code: number; message: string } }).error;
    assert.equal(err.code, -32001);
  }
});

// --- runTool: the choke point --------------------------------------------------

for (const k of KEYED) {
  test(`runTool refuses ${k.name} for a free-tier caller with 401 api_key_required`, async () => {
    await assert.rejects(runTool(ctx(), tool(k.name), k.args as never, meta('free')), (e: unknown) => {
      assert.ok(e instanceof Error && 'code' in e && (e as { code: string }).code === 'api_key_required');
      assert.ok(e instanceof Error && 'status' in e && (e as { status: number }).status === 401);
      assert.match((e as Error).message, /polypad\.family\/agents\/accounts/);
      return true;
    });
  });

  test(`runTool lets a Pro caller reach ${k.name} (honest ${k.notConfigured} while the service key is absent)`, async () => {
    await assert.rejects(runTool(ctx(), tool(k.name), k.args as never, meta('pro')), (e: unknown) => {
      assert.ok(e instanceof Error && 'code' in e && (e as { code: string }).code === k.notConfigured);
      return true;
    });
  });
}

test('runTool still lets a free-tier caller use a public tool', async () => {
  const out = await runTool(ctx(), tool('polypad_what_can_i_do'), {}, meta('free')) as Record<string, unknown>;
  assert.equal(out.ok, true);
});

// --- MCP dispatcher: tools/call -----------------------------------------------

for (const k of KEYED) {
  test(`MCP tools/call refuses ${k.name} for a free-tier caller with JSON-RPC -32001`, async () => {
    const reply = await handleRpc(
      { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: k.name, arguments: k.args } },
      rpcReq(), ctx(), { tier: 'free', degraded: false } as never,
    );
    assert.ok(reply && 'error' in reply, 'expected a JSON-RPC error reply');
    const err = (reply as { error: { code: number; message: string } }).error;
    assert.equal(err.code, -32001);
    assert.match(err.message, /api_key_required|valid Polypad API key/);
  });

  test(`MCP tools/call lets a Pro caller reach ${k.name} (honest ${k.notConfigured})`, async () => {
    const reply = await handleRpc(
      { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: k.name, arguments: k.args } },
      rpcReq(), ctx(), { tier: 'pro', keyId: 'test-key', prefix: 'pp_live_test', degraded: false } as never,
    );
    assert.ok(reply && 'result' in reply, 'expected a JSON-RPC result reply');
    const result = (reply as { result: Record<string, unknown> }).result;
    assert.equal(result.isError, true);
    const body = result.structuredContent as Record<string, unknown>;
    assert.equal((body.error as Record<string, unknown>).code, k.notConfigured);
  });
}

test('MCP tools/call still lets a free-tier caller use a public tool', async () => {
  const reply = await handleRpc(
    { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'polypad_what_can_i_do', arguments: {} } },
    rpcReq(), ctx(), { tier: 'free', degraded: false } as never,
  );
  assert.ok(reply && 'result' in reply, 'expected a JSON-RPC result reply');
  const result = (reply as { result: Record<string, unknown> }).result;
  assert.equal(result.isError, false);
});
