'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { parseUsageJson, parseCredits } = require('../src/providers/grok');

test('grok usage --json: weekly percent and reset', () => {
  const r = parseUsageJson({ status: 'ok', usedPercent: 37.4, period: 'weekly', partialFailure: null, resetsAt: '2026-12-28T00:00:00Z' });
  assert.equal(r.windows[0].usedPercent, 37); assert.equal(r.windows[0].label, '每周');
  assert.equal(r.windows[0].resetsAt, Date.parse('2026-12-28T00:00:00Z') / 1000);
});
test('grok usage --json: partial failure or missing percent is unknown, not 0%', () => {
  assert.equal(parseUsageJson({ status: 'ok', usedPercent: 10, partialFailure: { x: 1 } }), null);
  assert.equal(parseUsageJson({ status: 'ok' }), null);
});
test('grok credits payload: percent, weekly window, balance', () => {
  const r = parseCredits({ config: { creditUsagePercent: 12.6, currentPeriod: { start: '2026-12-21T00:00:00Z', end: '2026-12-28T00:00:00Z' }, prepaidBalance: { val: 500 } } });
  assert.equal(r.windows[0].usedPercent, 13); assert.equal(r.windows[0].label, '每周'); assert.equal(r.note, '预付余额 $5.00');
});
test('grok credits payload: on-demand fallback, empty is null', () => {
  assert.equal(parseCredits({ config: { onDemandUsed: { val: 25 }, onDemandCap: { val: 100 } } }).windows[0].usedPercent, 25);
  assert.equal(parseCredits({ config: {} }), null);
});

test('grok credits payload without percent: unknown, never 0%', () => {
  const r = parseCredits({ config: { currentPeriod: { type: 'USAGE_PERIOD_TYPE_WEEKLY', start: '2026-12-23T19:16:34Z', end: '2026-12-30T19:16:34Z' }, prepaidBalance: { val: 0 } }, subscription_tier: 'SuperGrok' });
  assert.equal(r.windows.length, 0); assert.equal(r.unknown, true); assert.equal(r.plan, 'SuperGrok'); assert.match(r.note, /未知/);
});
