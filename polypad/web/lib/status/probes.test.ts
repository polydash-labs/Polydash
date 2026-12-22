import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluateHealth,
  evaluateToolsList,
  evaluateCatalog,
  evaluateModels,
  evaluateBlock,
  evaluateKeeperBalance,
} from './probes';

test('health ok / down / slow', () => {
  assert.equal(evaluateHealth({ status: 'ok', tools: 97 }, 120).state, 'ok');
  assert.match(evaluateHealth({ status: 'ok', tools: 97 }, 120).detail, /97 public tools/);
  assert.equal(evaluateHealth({ status: 'ok' }, 6000).state, 'slow');
  assert.equal(evaluateHealth(null, 120).state, 'down');
  assert.equal(evaluateHealth({ status: 'degraded' }, 120).state, 'down');
});

test('tools/list count', () => {
  const r = evaluateToolsList({ result: { tools: [{}, {}, {}] } }, 200);
  assert.equal(r.state, 'ok');
  assert.match(r.detail, /3 tools listed/);
  assert.equal(evaluateToolsList({ result: { tools: [] } }, 200).state, 'down');
  assert.equal(evaluateToolsList(null, 200).state, 'down');
});

test('x402 catalog', () => {
  assert.equal(evaluateCatalog({ resources: [{}, {}] }, 100).state, 'ok');
  assert.equal(evaluateCatalog({ resources: [] }, 100).state, 'down');
  assert.equal(evaluateCatalog(null, 100).state, 'down');
});

test('polyagent models', () => {
  const r = evaluateModels({ models: ['a', 'b'], default: 'a' }, 100);
  assert.equal(r.state, 'ok');
  assert.match(r.detail, /default a/);
  assert.equal(evaluateModels({ models: [] }, 100).state, 'down');
});

test('chain block', () => {
  assert.match(evaluateBlock({ result: '0xff' }, 100).detail, /block 255/);
  assert.equal(evaluateBlock({ error: { message: 'boom' } }, 100).state, 'down');
  assert.equal(evaluateBlock(null, 100).state, 'down');
});

test('keeper balance thresholds are honest', () => {
  assert.equal(evaluateKeeperBalance({ result: '0x' + (10n ** 16n).toString(16) }).state, 'ok'); // 0.01 ETH
  assert.equal(evaluateKeeperBalance({ result: '0x' + (2n * 10n ** 15n).toString(16) }).state, 'slow'); // 0.002
  const dry = evaluateKeeperBalance({ result: '0xda60ea966d' }); // ~0.00000094 ETH, live Dec 21 2026
  assert.equal(dry.state, 'down');
  assert.match(dry.detail, /out of gas/);
  assert.equal(evaluateKeeperBalance(null).state, 'unknown');
  assert.equal(evaluateKeeperBalance({ result: 'nope' }).state, 'unknown');
});
