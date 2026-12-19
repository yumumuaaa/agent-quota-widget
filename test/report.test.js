'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path');
const { quotaSeries, quotaStats, appendQuotaLog, modelStats } = require('../src/report');
const { readEvents, claudeEvent, codexEvent, agyEvent } = require('../src/usage-scan');

const H = 3600e3, T0 = Date.UTC(2026, 11, 19, 0, 0);
const s = (t, u, r, e = 'a@x') => ({ t, s: { p: 'codex', n: 'Codex', e, k: 'w', l: '每周', u, r } });

test('90% → 官方重置 → 60% = 150%', () => {
  const samples = [];
  for (let i = 0; i <= 9; i++) samples.push(s(T0 + i * 0.5 * H, i * 10, 1000)); // 上午 0→90
  samples.push(s(T0 + 6 * H, 0, 2000));                                             // 中午重置
  for (let i = 1; i <= 6; i++) samples.push(s(T0 + 6 * H + i * 0.5 * H, i * 10, 2000)); // 下午 0→60
  const [q] = quotaSeries(samples);
  assert.equal(q.used, 150);
  assert.equal(q.resets, 1);
  assert.deepEqual(q.segments, [90, 60]);
});
test('重置后已经用得比重置前还多（中间没记录），靠重置时间后跳识别', () => {
  const [q] = quotaSeries([s(T0, 0, 1000), s(T0 + H, 50, 1000), s(T0 + 5 * H, 70, 1000 + 7 * 86400)]);
  assert.equal(q.used, 120); // 50 + 新段 70
  assert.equal(q.resets, 1);
});
test('切换账号分开记，不串数', () => {
  const qs = quotaSeries([s(T0, 10, 1, 'a'), s(T0 + 60e3, 80, 1, 'b'), s(T0 + 120e3, 12, 1, 'a'), s(T0 + 180e3, 85, 1, 'b')]);
  assert.deepEqual(qs.map(q => q.used).sort(), [2, 5]);
});
test('额度记录跨天、重启后从文件读回', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aqw-'));
  const row = u => [{ provider: 'claude', name: 'Claude', state: 'ok', email: 'm', windows: [{ key: 'seven_day', label: '每周', usedPercent: u, resetsAt: 99 }] }];
  appendQuotaLog(dir, row(20), T0 - 2 * H);       // 前一天
  appendQuotaLog(dir, row(35), T0 + H);           // 后一天
  const [q] = quotaStats(dir, T0 - 3 * H, T0 + 2 * H);
  assert.equal(q.used, 15);
});
test('token：Claude 同一消息多行只算一次，Codex 普通输入不含缓存', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aqw-'));
  const line = JSON.stringify({ type: 'assistant', timestamp: new Date(T0).toISOString(), message: { id: 'm1', model: 'claude-x', usage: { input_tokens: 5, cache_read_input_tokens: 100, cache_creation_input_tokens: 10, output_tokens: 7 } } });
  const a = claudeEvent(line), b = claudeEvent(line);
  const st = {};
  const cx = codexEvent(JSON.stringify({ timestamp: new Date(T0).toISOString(), type: 'event_msg', payload: { type: 'token_count', rate_limits: { plan_type: 'pro' }, info: { total_token_usage: { total_tokens: 130 }, last_token_usage: { input_tokens: 120, cached_input_tokens: 100, output_tokens: 10 } } } }), st);
  const dup = codexEvent(JSON.stringify({ timestamp: new Date(T0 + 1).toISOString(), type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: { total_tokens: 130 }, last_token_usage: { input_tokens: 120, cached_input_tokens: 100, output_tokens: 10 } } } }), st);
  assert.equal(dup, null);
  fs.mkdirSync(path.join(dir, 'events'));
  fs.writeFileSync(path.join(dir, 'events', new Date(T0).toISOString().slice(0, 10) + '.jsonl'), [a, b, cx].map(e => JSON.stringify({ src: e.billing === '订阅' && !e.account && e.id === 'm1' ? 'Claude Code' : 'Codex', ...e })).join('\n') + '\n');
  const ms = modelStats(readEvents(dir, T0 - H, T0 + H));
  const c = ms.find(m => m.model === 'claude-x'), x = ms.find(m => m.model === 'codex');
  assert.equal(c.calls, 1); assert.equal(c.total, 122);
  assert.equal(x.in, 20); assert.equal(x.cacheRead, 100); assert.equal(x.billing, '订阅 pro');
});
test('Antigravity PLANNER_RESPONSE 取原生 token，其他步骤忽略', () => {
  const pr = JSON.stringify({ step_index: 3, type: 'PLANNER_RESPONSE', created_at: '2026-12-19T01:00:00Z', model: 'gemini-4-neon-high', input_tokens: 100, cache_read_tokens: 900, output_tokens: 20 });
  const e = agyEvent(pr, 'conv1');
  assert.deepEqual([e.id, e.model, e.in, e.cacheRead, e.out], ['conv1|3', 'gemini-4-neon-high', 100, 900, 20]);
  assert.equal(agyEvent(JSON.stringify({ type: 'USER_INPUT', created_at: '2026-12-19T01:00:00Z' }), 'c'), null);
});
