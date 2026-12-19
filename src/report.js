'use strict';
// 每日报告：最近 24 小时每个模型的活跃时长、调用次数、token，以及每个额度球消耗了多少 %、API 花费。
const fs = require('fs');
const path = require('path');
const { readEvents } = require('./usage-scan');

const IDLE_MS = 5 * 60e3; // 两次调用隔超过 5 分钟算断开
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtN = n => n >= 1e9 ? (n / 1e9).toFixed(2) + 'B' : n >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : n >= 1e3 ? (n / 1e3).toFixed(1) + 'K' : String(n);
const fmtDur = ms => { const m = Math.round(ms / 60e3); return m >= 60 ? `${Math.floor(m / 60)} 小时 ${m % 60} 分` : `${m} 分`; };
const fmtTime = t => { const d = new Date(t); return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };

// 活跃时长：同一模型的调用按时间排，间隔 ≤5 分钟的算连续使用；每段开头另记 1 分钟
function activeMs(times) {
  let ms = 0;
  for (let i = 0; i < times.length; i++) ms += i && times[i] - times[i - 1] <= IDLE_MS ? times[i] - times[i - 1] : 60e3;
  return ms;
}
function modelStats(events) {
  const groups = new Map();
  for (const e of events) {
    const k = `${e.src}|${e.model}`;
    const g = groups.get(k) || { src: e.src, model: e.model, calls: 0, in: 0, cacheRead: 0, cacheWrite: 0, out: 0, times: [] };
    g.calls++; g.in += e.in; g.cacheRead += e.cacheRead; g.cacheWrite += e.cacheWrite; g.out += e.out; g.times.push(e.t);
    groups.set(k, g);
  }
  return [...groups.values()].map(g => ({ ...g, total: g.in + g.cacheRead + g.cacheWrite + g.out, activeMs: activeMs(g.times.sort((a, b) => a - b)), times: undefined }))
    .sort((a, b) => b.total - a.total);
}

// 额度消耗：悬浮窗每轮记下的已用 %，累加上涨部分；中途重置（下降）就从新值继续算
function appendQuotaLog(dataDir, rows, t = Date.now()) {
  const snap = [];
  for (const r of rows) for (const w of r.windows || []) {
    if (r.manual) continue; // 手动填的不算
    snap.push({ p: r.provider, n: r.name, e: r.email || '', k: w.key, l: w.label, u: w.usedPercent });
  }
  if (snap.length) fs.appendFileSync(path.join(dataDir, 'quota_log.jsonl'), JSON.stringify({ t, s: snap }) + '\n');
}
function quotaStats(dataDir, fromMs, toMs) {
  let lines = [];
  try { lines = fs.readFileSync(path.join(dataDir, 'quota_log.jsonl'), 'utf8').split('\n'); } catch { /* 还没记录 */ }
  const series = new Map();
  for (const l of lines) {
    if (!l) continue; let j; try { j = JSON.parse(l); } catch { continue; }
    if (j.t < fromMs || j.t >= toMs) continue;
    for (const s of j.s) {
      const k = `${s.p}|${s.e}|${s.k}`;
      const x = series.get(k) || { name: s.n, email: s.e, label: s.l, first: j.t, last: j.t, prev: null, used: 0, resets: 0, now: s.u };
      if (x.prev != null) { if (s.u >= x.prev) x.used += s.u - x.prev; else { x.resets++; x.used += s.u; } }
      x.prev = s.u; x.last = j.t; x.now = s.u;
      series.set(k, x);
    }
  }
  return [...series.values()].sort((a, b) => b.used - a.used);
}
function pruneQuotaLog(dataDir, keepMs = 8 * 86400e3) {
  const f = path.join(dataDir, 'quota_log.jsonl');
  try {
    const cut = Date.now() - keepMs;
    const keep = fs.readFileSync(f, 'utf8').split('\n').filter(l => { try { return JSON.parse(l).t >= cut; } catch { return false; } });
    fs.writeFileSync(f, keep.join('\n') + (keep.length ? '\n' : ''));
  } catch { /* ignore */ }
}

function renderHtml({ fromMs, toMs, models, quotas, spend, missing }) {
  const tot = models.reduce((a, m) => ({ calls: a.calls + m.calls, total: a.total + m.total, out: a.out + m.out }), { calls: 0, total: 0, out: 0 });
  const mRows = models.map(m => `<tr><td>${esc(m.src)}</td><td>${esc(m.model)}</td><td>${fmtDur(m.activeMs)}</td><td>${m.calls}</td>
    <td>${fmtN(m.in)}</td><td>${fmtN(m.cacheRead)}</td><td>${fmtN(m.cacheWrite)}</td><td>${fmtN(m.out)}</td><td><b>${fmtN(m.total)}</b></td></tr>`).join('');
  const qRows = quotas.map(q => `<tr><td>${esc(q.name)}${q.email ? ' · ' + esc(q.email) : ''}</td><td>${esc(q.label)}</td><td><b>${q.used}%</b></td><td>${q.now}%</td>
    <td>${q.resets ? q.resets + ' 次' : '-'}</td><td>${fmtTime(q.first)} – ${fmtTime(q.last)}</td></tr>`).join('');
  const sRows = spend.map(s => `<tr><td>${esc(s.name)}</td><td>${s.amount == null ? '—' : '$' + s.amount.toFixed(2)}</td><td>${esc(s.note || '')}</td></tr>`).join('');
  return `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><title>AI 用量日报 ${fmtTime(toMs)}</title><style>
body{font-family:"Segoe UI","Microsoft YaHei",sans-serif;background:#16171c;color:#ddd;margin:24px auto;max-width:1100px;padding:0 16px}
h1{font-size:20px}h2{font-size:16px;margin-top:28px;color:#F2B33D}table{border-collapse:collapse;width:100%;font-size:13px}
th,td{border-bottom:1px solid #2c2d35;padding:6px 8px;text-align:right}th{color:#999;font-weight:500}td:first-child,td:nth-child(2),th:first-child,th:nth-child(2){text-align:left}
.sum{display:flex;gap:28px;margin:12px 0}.sum div{background:#1f2027;border-radius:10px;padding:10px 16px}.sum b{display:block;font-size:20px;color:#fff}
.note{color:#888;font-size:12px;line-height:1.7}</style></head><body>
<h1>AI 用量日报</h1><div class="note">统计区间：${fmtTime(fromMs)} – ${fmtTime(toMs)}（最近 24 小时）</div>
<div class="sum"><div>调用<b>${tot.calls}</b></div><div>总 token<b>${fmtN(tot.total)}</b></div><div>输出 token<b>${fmtN(tot.out)}</b></div></div>
<h2>按模型</h2><table><tr><th>来源</th><th>模型</th><th>活跃时长（约）</th><th>调用</th><th>输入</th><th>缓存读</th><th>缓存写</th><th>输出</th><th>合计</th></tr>${mRows || '<tr><td colspan="9">无记录</td></tr>'}</table>
<h2>额度消耗</h2><table><tr><th>账号</th><th>窗口</th><th>24 小时内用掉</th><th>现在已用</th><th>中途重置</th><th>有记录的时段</th></tr>${qRows || '<tr><td colspan="6">还没有记录（悬浮窗开着才会记）</td></tr>'}</table>
<h2>API 花费</h2><table><tr><th>账户</th><th>最近 24 小时</th><th>说明</th></tr>${sRows}</table>
<h2>说明</h2><div class="note">· 活跃时长：同一模型两次调用间隔 ≤5 分钟算连续使用，每段开头记 1 分钟；多个会话并行时只算一次。<br>
· token 来自本机 Claude Code / Codex 会话日志，只读；缓存读的 token 很便宜，合计里包含它，所以数字会很大。<br>
· 额度消耗来自悬浮窗每轮记录的已用 %，悬浮窗没开的时段没有数据。<br>${missing.map(m => '· ' + esc(m)).join('<br>')}</div>
</body></html>`;
}

async function buildReport(dataDir, { toMs = Date.now(), spend = [] } = {}) {
  const fromMs = toMs - 86400e3;
  const models = modelStats(readEvents(dataDir, fromMs, toMs));
  const quotas = quotaStats(dataDir, fromMs, toMs);
  const missing = [
    'Antigravity / Muse 没有本地 token 日志，只能看额度消耗（Muse 是手动填的，不统计）。',
    'Claude 桌面/网页聊天不写本机日志，只统计 Claude Code（含桌面版 Code 标签页）。'
  ];
  const html = renderHtml({ fromMs, toMs, models, quotas, spend, missing });
  const dir = path.join(dataDir, 'reports'); fs.mkdirSync(dir, { recursive: true });
  const d = new Date(toMs);
  const name = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}_${String(d.getHours()).padStart(2, '0')}${String(d.getMinutes()).padStart(2, '0')}`;
  const file = path.join(dir, `AI用量日报_${name}.html`);
  fs.writeFileSync(file, html);
  fs.writeFileSync(path.join(dir, `AI用量日报_${name}.json`), JSON.stringify({ fromMs, toMs, models, quotas, spend }, null, 1));
  return file;
}
function latestReport(dataDir) {
  try {
    const dir = path.join(dataDir, 'reports');
    const f = fs.readdirSync(dir).filter(n => n.endsWith('.html')).sort().pop();
    return f ? path.join(dir, f) : null;
  } catch { return null; }
}
module.exports = { buildReport, latestReport, appendQuotaLog, pruneQuotaLog, modelStats, quotaStats, activeMs };
