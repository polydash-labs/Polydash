// Agent-wallet per-chain v2 addresses (lib/agent-wallet/chains.ts).
// Pure resolution, no wagmi — run with: npx tsx lib/agent-wallet/chains.test.ts
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  agentWalletV2ForChain, capTokenForChain, isFactoryV2LiveOnChain,
  AGENT_WALLET_V2_HOOD_DEPLOY, ARBITRUM_CAP_TOKEN,
} from './chains';

const HOOD = 4663;
const ARB = 42161;

test('hood: resolves the Nov 22 v2 set (env unset in this process, constants win)', () => {
  const d = agentWalletV2ForChain(HOOD);
  assert.equal(d.factoryV2, AGENT_WALLET_V2_HOOD_DEPLOY.factoryV2);
  assert.equal(d.moduleV2, '0xB8A927dfd18D87f5a041706b14424CBBA59Db270');
  assert.equal(d.agent4337Module, '0x49F49C72FE7B3A7EE418c5936Bd84af2dB57c8E5');
  assert.equal(d.paymaster, '0x03db6aaf03CAb9B4DA5fc27BF3C20fAC333e86EA');
  assert.equal(d.capToken, '0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168');
  assert.equal(isFactoryV2LiveOnChain(HOOD), true);
});

test('arbitrum: nothing deployed yet — all addresses null, factory not live', () => {
  const d = agentWalletV2ForChain(ARB);
  assert.equal(d.factoryV2, null);
  assert.equal(d.moduleV2, null);
  assert.equal(d.agent4337Module, null);
  assert.equal(d.paymaster, null);
  assert.equal(isFactoryV2LiveOnChain(ARB), false);
  // The cap token is known even before the deploy (USDG, Paxos native).
  assert.equal(d.capToken, ARBITRUM_CAP_TOKEN);
  assert.equal(capTokenForChain(ARB), '0x004B506865409877C9fA29bfb1ebA929984B9bbC');
});

test('arbitrum: env vars light it up (deploy-day shape)', () => {
  process.env.NEXT_PUBLIC_ARBITRUM_AGENT_WALLET_FACTORY_V2_ADDRESS = '0x1111111111111111111111111111111111111111';
  process.env.NEXT_PUBLIC_ARBITRUM_AGENT_WALLET_MODULE_V2_ADDRESS = '0x2222222222222222222222222222222222222222';
  try {
    assert.equal(isFactoryV2LiveOnChain(ARB), true);
    assert.equal(agentWalletV2ForChain(ARB).factoryV2, '0x1111111111111111111111111111111111111111');
    assert.equal(agentWalletV2ForChain(ARB).moduleV2, '0x2222222222222222222222222222222222222222');
    // 4337 module + paymaster still null until set — factory-live only
    // needs factory + module, the same gate the wizard uses.
    assert.equal(agentWalletV2ForChain(ARB).agent4337Module, null);
  } finally {
    delete process.env.NEXT_PUBLIC_ARBITRUM_AGENT_WALLET_FACTORY_V2_ADDRESS;
    delete process.env.NEXT_PUBLIC_ARBITRUM_AGENT_WALLET_MODULE_V2_ADDRESS;
  }
  assert.equal(isFactoryV2LiveOnChain(ARB), false);
});

test('unknown chain id falls back to Hood (same default as chainById)', () => {
  assert.equal(agentWalletV2ForChain(99999).factoryV2, AGENT_WALLET_V2_HOOD_DEPLOY.factoryV2);
  assert.equal(capTokenForChain(HOOD), AGENT_WALLET_V2_HOOD_DEPLOY.capToken);
});
