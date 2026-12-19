'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const { parseClaudeUsage, parseCredentials, mergeCredentials } = require('../src/providers/claude');
const { parseRateLimits } = require('../src/providers/codex');
const { parseAgyUsage, parseUserStatus } = require('../src/providers/antigravity');
const { parseOpenAiCosts, parseAnthropicCosts } = require('../src/providers/credits');
const { museSnapshot } = require('../src/manual');

test('claude usage windows', () => {
  const w = parseClaudeUsage({
    five_hour: { utilization: 42.4, resets_at: '2026-12-19T22:00:00Z' },
    seven_day: { utilization: 80, resets_at: 1798000000 },
    seven_day_opus: null
  });
  assert.equal(w.length, 2);
  assert.equal(w[0].usedPercent, 42);
  assert.equal(w[1].label, '每周 · 全部');
});
test('claude credentials roundtrip', () => {
  const json = JSON.stringify({ claudeAiOauth: { accessToken: 'a', refreshToken: 'r', expiresAt: 1, scopes: [], subscriptionType: 'max' } });
  assert.equal(parseCredentials(json).plan, 'max');
  const merged = JSON.parse(mergeCredentials(json, 'a2', 'r2', 99));
  assert.equal(merged.claudeAiOauth.accessToken, 'a2');
  assert.equal(merged.claudeAiOauth.refreshToken, 'r2');
});
test('codex rate limits', () => {
  const { plan, windows } = parseRateLimits({ rateLimits: { planType: 'pro',
    primary: { usedPercent: 30, windowDurationMins: 300, resetsAt: 1798000000 },
    secondary: { usedPercent: 55, windowDurationMins: 10080, resetsAt: 1798600000 } } });
  assert.equal(plan, 'pro');
  assert.deepEqual(windows.map(w => w.label), ['5 小时', '每周']);
});
test('agy usage', () => {
  const w = parseAgyUsage({ command: { data: { groups: [
    { name: 'Gemini', buckets: [
      { window: 'weekly', remaining_fraction: 0.25, reset_time: '2026-12-26T00:00:00Z' },
      { window: '5h', remaining_fraction: 0.9, reset_time: '2026-12-19T23:00:00Z' }] }
  ] } } });
  assert.equal(w[0].usedPercent, 75);
  assert.equal(w[1].label, 'Gemini · 5 小时');
});
test('antigravity user status tightest model', () => {
  const s = parseUserStatus({ userStatus: { email: 'a@b.c',
    planStatus: { planInfo: { planName: 'Pro' } },
    cascadeModelConfigData: { clientModelConfigs: [
      { label: 'Gemini 3', quotaInfo: { remainingFraction: 0.5, resetTime: '2026-12-26T00:00:00Z' } },
      { label: 'Gemini Flash', quotaInfo: { remainingFraction: 0.2, resetTime: '2026-12-26T00:00:00Z' } }
    ] } } });
  assert.equal(s.email, 'a@b.c');
  assert.equal(s.windows[0].usedPercent, 80);
});
test('cost parsers', () => {
  assert.equal(parseOpenAiCosts({ data: [{ results: [{ amount: { value: 1.5 } }, { amount: { value: 2 } }] }] }), 3.5);
  assert.equal(parseAnthropicCosts({ data: [{ results: [{ amount: '123.45' }] }] }), 1.2345);
});
test('muse manual snapshot', () => {
  const s = museSnapshot({ usedPercent: 18, resetAt: '2026-12-22T13:40', extraUsedPercent: 0, extraNote: '额外额度 30B' });
  assert.equal(s.manual, true);
  assert.equal(s.windows[0].usedPercent, 18);
  assert.ok(s.windows[0].resetsAt > 0);
});
