// Fund tools, chain-aware (Arbitrum Phase 4, Nov 30, 2026).
// Run from the repo root:  npx tsx lib/agents-api/v2/funds.test.ts
// No network, no DB: the chain clients are mocks. The Arbitrum mock throws
// on ANY call, proving the not-deployed paths never touch an RPC —
// Arbitrum reads return an honest empty state and prepares refuse before
// any chain read.
import test from 'node:test';
import assert from 'node:assert/strict';
import { type PublicClient } from 'viem';
import { makeCtx, type Ctx } from './core';
import { TOOLS, runTool } from './tools';
import { getFund, listFunds, listTemplates, prepareFundCreate, prepareFundMint, prepareFundRedeem } from './funds';

const META = { ip: 'test', client: 'test', tier: 'free' as const, keyId: null, ref: 'test' };
const WALLET = '0x1111111111111111111111111111111111111111';
const TEMPLATES = '0xb2a958a9779E02764dE006C8aeEbc36174E2E3Ba';
const PHASE6_FACTORY = '0xe50Da719947E83f316977d9c425DF95672E7B27e';

function codeOf(e: unknown): string | undefined {
  return (e as { code?: string })?.code;
}

/** Hood mock: one quote-only template, no funds in any factory. */
function hoodMockClient(): PublicClient {
  const readContract = async (args: { address: string; functionName: string; args?: unknown[] }) => {
    const addr = args.address.toLowerCase();
    const fn = args.functionName;
    if (addr === TEMPLATES.toLowerCase()) {
      if (fn === 'templateCount') return 1n;
      if (fn === 'getTemplate') {
        return [
          `0x${'11'.repeat(32)}`,
          'ipfs://mandate',
          3000n, 1000n, 500n, 1000n, 0n, 1209600n,
        ];
      }
      if (fn === 'assetsOf') return [];
    }
    if (fn === 'allFundsLength') return 0n;
    if (fn === 'MIN_MINT_PRICE') return 10n ** 13n;
    if (fn === 'MAX_MINT_PRICE') return 100n * 10n ** 18n;
    if (fn === 'MAX_SUPPLY') return 10000n;
    if (fn === 'MAX_ENTRY_FEE_BPS') return 500n;
    if (fn === 'MIN_RAISE_DURATION') return 3600n;
    if (fn === 'MAX_RAISE_DURATION') return 2592000n;
    throw new Error(`mock: unexpected readContract ${fn} on ${addr}`);
  };
  return {
    readContract,
    multicall: async () => [],
    call: async () => ({ data: '0x' }),
    estimateGas: async () => 500000n,
    getBalance: async () => 10n * 10n ** 18n,
  } as unknown as PublicClient;
}

/** Arbitrum mock: any RPC call is a test failure. */
function arbThrowingClient(): PublicClient {
  const boom = async (): Promise<never> => { throw new Error('mock: Arbitrum RPC must not be called (not deployed)'); };
  return { readContract: boom, multicall: boom, call: boom, estimateGas: boom, getBalance: boom } as unknown as PublicClient;
}

function ctx(): Ctx {
  return makeCtx(hoodMockClient(), { chainClients: new Map([[42161, arbThrowingClient()]]) });
}

function rejectsWithCode(p: Promise<unknown>, code: string) {
  return assert.rejects(p, (e: unknown) => {
    assert.equal(codeOf(e), code);
    return true;
  });
}

// --- Arbitrum (not deployed): honest empty state, no RPC --------------------

test('listTemplates on arbitrum: empty, deployed false, no RPC call', async () => {
  const out = await listTemplates(ctx(), { chain: 'arbitrum' }) as Record<string, unknown>;
  assert.equal(out.count, 0);
  assert.equal(out.deployed, false);
  assert.equal(out.chain, 'arbitrum');
  assert.equal(out.chainId, 42161);
  assert.match(String(out.note), /no fund factory is deployed/i);
});

test('listFunds on arbitrum: total 0, deployed false, no RPC call', async () => {
  const out = await listFunds(ctx(), { chain: 'arbitrum' }) as Record<string, unknown>;
  assert.equal(out.total, 0);
  assert.deepEqual(out.funds, []);
  assert.equal(out.deployed, false);
  assert.equal(out.chain, 'arbitrum');
});

test('getFund on arbitrum: 404, says no funds exist there yet', async () => {
  await rejectsWithCode(getFund(ctx(), '0x1111111111111111111111111111111111111111', { chain: 'arbitrum' }), 'not_found');
});

test('prepareFundCreate on arbitrum: 409 arbitrum_funds_not_deployed', async () => {
  await rejectsWithCode(
    prepareFundCreate(ctx(), { from: WALLET, chain: 'arbitrum', templateId: 1, name: 'Test', symbol: 'TEST', mintPriceWei: '10000000000000000', raiseCapWei: '2000000000000000000' }, META),
    'arbitrum_funds_not_deployed',
  );
});

test('prepareFundMint on arbitrum: 409 arbitrum_funds_not_deployed', async () => {
  await rejectsWithCode(
    prepareFundMint(ctx(), { from: WALLET, fund: WALLET, chain: 'arbitrum' }, META),
    'arbitrum_funds_not_deployed',
  );
});

test('prepareFundRedeem on arbitrum: 409 arbitrum_funds_not_deployed', async () => {
  await rejectsWithCode(
    prepareFundRedeem(ctx(), { from: WALLET, fund: WALLET, chain: 'arbitrum' }, META),
    'arbitrum_funds_not_deployed',
  );
});

test('unknown chain refuses on fund reads', async () => {
  await rejectsWithCode(listFunds(ctx(), { chain: 'solana' }), 'invalid_params');
});

// --- Hood (default): unchanged behavior -------------------------------------

test('listTemplates on hood (default): one quote-only template', async () => {
  const out = await listTemplates(ctx()) as Record<string, unknown>;
  assert.equal(out.count, 1);
  assert.equal(out.deployed, true);
  assert.equal(out.chain, 'hood');
  assert.equal(out.chainId, 4663);
  const tpl = (out.templates as { templateId: number; assets: string[] }[])[0];
  assert.equal(tpl.templateId, 1);
  assert.deepEqual(tpl.assets, ['ETH and WETH only']);
});

test('listFunds on hood (default): empty when the factories hold no funds', async () => {
  const out = await listFunds(ctx(), {}) as Record<string, unknown>;
  assert.equal(out.total, 0);
  assert.equal(out.deployed, true);
  assert.equal(out.chain, 'hood');
});

test('prepareFundCreate on hood: step to the phase6 factory, chainId 4663, link carries ch=hood', async () => {
  const out = await prepareFundCreate(ctx(), {
    from: WALLET, templateId: 1, name: 'Arb Test Fund', symbol: 'ATF',
    mintPriceWei: '10000000000000000', raiseCapWei: '2000000000000000000', raiseDurationDays: 7,
  }, META) as Record<string, unknown>;
  assert.equal(out.ok, true);
  assert.equal(out.chainId, 4663);
  const txs = out.transactions as { to: string; chainId: number }[];
  assert.equal(txs.length, 1);
  assert.equal(txs[0].to.toLowerCase(), PHASE6_FACTORY.toLowerCase());
  assert.equal(txs[0].chainId, 4663);
  const url = (out.signing as { url: string }).url;
  assert.match(url, /ch=hood/);
  assert.match(url, /a=fund-create/);
  // finishPrepared spreads `extra` at the top level.
  const tpl = (out as { template: { templateId: number } }).template;
  assert.equal(tpl.templateId, 1);
});

// --- tools.ts wiring: chain is in the schemas and reaches the handlers ------

test('runTool: polypad_list_funds with chain arbitrum returns the empty state', async () => {
  const tool = TOOLS.find((t) => t.name === 'polypad_list_funds') as never;
  const out = await runTool(ctx(), tool, { chain: 'arbitrum' }, { client: 'test', tier: 'free', keyId: null, ref: 'test' } as never) as Record<string, unknown>;
  assert.equal(out.total, 0);
  assert.equal(out.chain, 'arbitrum');
});

test('runTool: polypad_list_fund_templates with chain arbitrum returns count 0', async () => {
  const tool = TOOLS.find((t) => t.name === 'polypad_list_fund_templates') as never;
  const out = await runTool(ctx(), tool, { chain: 'arbitrum' }, { client: 'test', tier: 'free', keyId: null, ref: 'test' } as never) as Record<string, unknown>;
  assert.equal(out.count, 0);
});

test('fund tool schemas all carry chain', () => {
  for (const name of ['polypad_list_fund_templates', 'polypad_list_funds', 'polypad_get_fund', 'polypad_prepare_fund_create', 'polypad_prepare_fund_mint', 'polypad_prepare_fund_redeem']) {
    const tool = TOOLS.find((t) => t.name === name);
    assert.ok(tool, `${name} exists`);
    const props = (tool as unknown as { inputSchema: { properties: Record<string, unknown> } }).inputSchema.properties;
    assert.ok(props.chain, `${name} schema has chain`);
  }
});
