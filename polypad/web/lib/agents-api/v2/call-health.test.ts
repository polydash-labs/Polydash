import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ApiError } from './core';
import {
  ENFORCE_REPEATED_FAILURE_CAP, REPEATED_FAILURE_LIMIT, callerTag, isCapped, isEmptyArgs, needsInputCard,
  noteFailure, resetFailuresForTest, resolveToolAlias, suggestTools, usageStatusFor,
} from './call-health';
import { TOOLS, publicTools, toolCounts, visibleToolCount } from './tools';
import { NO_INDEPENDENT_REVIEW_LINE, INTERIM_MAX_USDG_PER_JOB, INTERIM_MAX_USDG_PER_JOB_UNITS, interimCapMessage } from './h1-interim';
import { blockedTermFrom, learnBlockedTerm, neutralizeBlockedTerms } from '../../agents/upstream-terms';
import { COPY_RULES } from '../../agents/prompts';

test('usageStatusFor: 4xx is client_error, 5xx is error, 429 is rate_limited', () => {
  assert.equal(usageStatusFor(new ApiError(400, 'invalid_params', 'x')), 'client_error');
  assert.equal(usageStatusFor(new ApiError(404, 'not_found', 'x')), 'client_error');
  assert.equal(usageStatusFor(new ApiError(429, 'rate_limited', 'x')), 'rate_limited');
  assert.equal(usageStatusFor(new ApiError(502, 'upstream', 'x')), 'error');
  assert.equal(usageStatusFor(new ApiError(503, 'x_not_configured', 'x')), 'error');
});

test('callerTag never contains the key or IP', () => {
  const t = callerTag('pk_live_secret_value', null);
  assert.match(t, /^key:[0-9a-f]{8}$/);
  assert.ok(!t.includes('secret'));
  assert.match(callerTag(null, '1.2.3.4'), /^ip:[0-9a-f]{8}$/);
});

test('repeated-failure cap is log-only by default and never blocks', () => {
  resetFailuresForTest();
  assert.equal(ENFORCE_REPEATED_FAILURE_CAP, false);
  let r = { wouldCap: false, retryAfter: 0, count: 0 };
  for (let i = 0; i < REPEATED_FAILURE_LIMIT; i++) r = noteFailure('key:abc', 'polypad_get_token', { token: 'x' }, 1_000_000 + i);
  assert.equal(r.wouldCap, true);
  assert.ok(r.retryAfter > 0);
  assert.equal(isCapped('key:abc', 'polypad_get_token', { token: 'x' }, 1_000_100).capped, false);
  // Different arguments are counted separately.
  assert.equal(noteFailure('key:abc', 'polypad_get_token', { token: 'y' }, 1_000_200).wouldCap, false);
});

test('unknown tool names: alias and did-you-mean', () => {
  const names = publicTools().map((t) => t.name);
  assert.equal(resolveToolAlias('get_launch_terms', names), 'polypad_get_launch_terms');
  assert.equal(resolveToolAlias('POLYPAD_GET_TOKEN', names), 'polypad_get_token');
  assert.equal(resolveToolAlias('polypad-get-token', names), 'polypad_get_token');
  assert.equal(resolveToolAlias('totally_unknown_thing', names), null);
  assert.ok(suggestTools('polypad_get_tokn', names).includes('polypad_get_token'));
});

test('needs-input card lists required fields with an example', () => {
  const tool = TOOLS.find((t) => t.name === 'polypad_get_token')!;
  const card = needsInputCard(tool, 'token is required.');
  assert.equal(card.status, 'needs_input');
  assert.deepEqual(card.required, ['token']);
  assert.ok((card.example as { arguments: Record<string, unknown> }).arguments.token);
  assert.equal(isEmptyArgs({}), true);
  assert.equal(isEmptyArgs({ ref: 'x' }), true);
  assert.equal(isEmptyArgs({ token: 'x' }), false);
});

test('one tool-count source: public count matches the anonymous list, launch terms tool is listed', () => {
  const c = toolCounts();
  assert.equal(c.public, visibleToolCount());
  assert.equal(c.public, publicTools().length);
  assert.equal(c.registry, TOOLS.length);
  assert.ok(publicTools().some((t) => t.name === 'polypad_get_launch_terms'));
  for (const n of ['polypad_slack_search', 'polypad_notion_search', 'polypad_stripe_reads', 'polypad_meta_ads']) {
    assert.ok(!publicTools().some((t) => t.name === n), `${n} must not be public`);
  }
});

test('H1 interim: fixed line and 100 USDG cap', () => {
  assert.equal(NO_INDEPENDENT_REVIEW_LINE, 'This contract has not had an independent review.');
  assert.equal(INTERIM_MAX_USDG_PER_JOB, 100);
  assert.equal(INTERIM_MAX_USDG_PER_JOB_UNITS, 100_000_000n);
  assert.match(interimCapMessage('250'), /interim cap of 100 USDG per job/);
  for (const w of ['safe', 'guaranteed', 'first', 'best', 'top', 'audited']) {
    assert.ok(!new RegExp(`\\b${w}\\b`, 'i').test(interimCapMessage('250') + NO_INDEPENDENT_REVIEW_LINE), w);
  }
});

test('agent chat: upstream-blocked terms are neutralized, including in the prompt', () => {
  assert.ok(!/seed\s*phrase|recovery\s*phrase/i.test(neutralizeBlockedTerms(COPY_RULES)));
  assert.ok(!/seed phrase/i.test(COPY_RULES));
  assert.equal(neutralizeBlockedTerms('Never share your Seed Phrase or recovery phrase'), 'Never share your wallet recovery words or wallet recovery words');
  assert.ok(!/wallet drainer/i.test(neutralizeBlockedTerms('is this a wallet drainer?')));
  assert.equal(blockedTermFrom("Request blocked: it contains a term this API does not allow ('foo bar'). Remove it"), 'foo bar');
  assert.equal(learnBlockedTerm('foo bar'), true);
  assert.equal(learnBlockedTerm('foo bar'), false);
  assert.equal(neutralizeBlockedTerms('a Foo  Bar b'), 'a [removed term] b');
});
