/**
 * Keyed-service tools (Nov 30, 2026; SocialScan added Dec 3, 2026): the ten
 * tools that read internal service data — Stripe reads, Meta Ads, model ask,
 * Slack search, Notion search, plus the five SocialScan tools — refuse
 * any caller without a valid Polypad API key (Pro tier). The gate lives in runTool
 * (the single choke point: MCP, REST, and nested intent calls all pass through it)
 * and again in the MCP dispatcher, so a free-tier caller cannot even create a task
 * or an elicitation for one of them. A valid caller with the service key still
 * absent gets the honest *_not_configured answer from the handler. Public
 * read/prepare tools stay open: no key, no change.
 *
 * Run from the repo root: npx tsx lib/agents-api/v2/keyed-tools.test.ts
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { makeCtx } from './core';
import { handleRpc } from './mcp';
import { TOOLS, indexBody, runTool } from './tools';
import { createHash } from 'node:crypto';
import { setModelAskCounter } from './model-ask-caps';

// Lockdown (Nov 30, 2026): Slack, Notion, Stripe and Meta Ads are owner-only on
// top of the API-key gate. A free or Pro caller gets 403 owner_key_required
// (JSON-RPC -32003); an owner-key caller reaches the handler. model_ask keeps the
// Pro-key gate (plus daily caps, see lockdown.test.ts).
const OWNER = new Set(['polypad_stripe_reads', 'polypad_meta_ads', 'polypad_slack_search', 'polypad_notion_search']);
const OWNER_KEY = 'test-owner-key-0123456789abcdef0123456789abcdef';
setModelAskCounter(async () => 0);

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

function meta(tier: 'free' | 'pro', owner = false) {
  return { client: 'test', ip: 'test', tier, keyId: tier === 'pro' ? 'test-key' : null, ref: 'test', owner } as never;
}

function tool(name: string) {
  const t = TOOLS.find((x) => x.name === name);
  assert.ok(t, `tool ${name} must exist`);
  return t;
}

function rpcReq(owner = false) {
  if (owner) process.env.POLYPAD_OWNER_KEY_HASHES = createHash('sha256').update(OWNER_KEY).digest('hex');
  return new Request('https://polypad.family/api/mcp', { method: 'POST', headers: owner ? { 'x-polypad-owner-key': OWNER_KEY } : {} });
}

// --- The registry: exactly these ten tools are keyed -------------------------

test('exactly the ten keyed-service tools require an API key', () => {
  const keyed = TOOLS.filter((t) => t.requiresApiKey).map((t) => t.name).sort();
  assert.deepEqual(keyed, [
    'polypad_meta_ads',
    'polypad_model_ask',
    'polypad_notion_search',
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
  // The public index omits the owner-only tools, so only model_ask is listed as keyed there.
  assert.deepEqual([...(mcp.keyedTools as string[])].sort(), keyed.filter((n) => !OWNER.has(n)));
});

// --- runTool: the choke point --------------------------------------------------

for (const k of KEYED) {
  const owner = OWNER.has(k.name);
  test(`runTool refuses ${k.name} for a free-tier caller with ${owner ? '403 owner_key_required' : '401 api_key_required'}`, async () => {
    await assert.rejects(runTool(ctx(), tool(k.name), k.args as never, meta('free')), (e: unknown) => {
      assert.ok(e instanceof Error && 'code' in e && (e as { code: string }).code === (owner ? 'owner_key_required' : 'api_key_required'));
      assert.ok(e instanceof Error && 'status' in e && (e as { status: number }).status === (owner ? 403 : 401));
      if (!owner) assert.match((e as Error).message, /polypad\.family\/agents\/accounts/);
      return true;
    });
  });

  test(`runTool lets ${owner ? 'an owner' : 'a Pro'} caller reach ${k.name} (honest ${k.notConfigured} while the service key is absent)`, async () => {
    await assert.rejects(runTool(ctx(), tool(k.name), k.args as never, meta('pro', owner)), (e: unknown) => {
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
  const owner = OWNER.has(k.name);
  test(`MCP tools/call refuses ${k.name} for a free-tier caller with JSON-RPC ${owner ? -32003 : -32001}`, async () => {
    const reply = await handleRpc(
      { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: k.name, arguments: k.args } },
      rpcReq(), ctx(), { tier: 'free', degraded: false } as never,
    );
    assert.ok(reply && 'error' in reply, 'expected a JSON-RPC error reply');
    const err = (reply as { error: { code: number; message: string } }).error;
    assert.equal(err.code, owner ? -32003 : -32001);
    assert.match(err.message, owner ? /restricted to the Polypad owner/ : /api_key_required|valid Polypad API key/);
  });

  test(`MCP tools/call lets ${owner ? 'an owner' : 'a Pro'} caller reach ${k.name} (honest ${k.notConfigured})`, async () => {
    const reply = await handleRpc(
      { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: k.name, arguments: k.args } },
      rpcReq(owner), ctx(), { tier: 'pro', keyId: 'test-key', prefix: 'pp_live_test', degraded: false } as never,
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
