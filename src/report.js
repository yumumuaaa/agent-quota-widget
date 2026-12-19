'use strict';
// 用量报告（24 小时 / 7 天 / 30 天）。数据源和悬浮球的实时“每小时用量”（main.js addRates，只留 3 小时）完全分开：
//   · token：usage-scan 从本机会话日志抽出的事件，按天存 events/，两天前 gzip，40 天删除
//   · 额度：每轮刷新记一笔已用 %，按天存 quota/，同样归档；按账号分开，重置前的消耗分段保留
//   · API 花费：官方花费报表（需要管理员 key）
const fs = require('fs');
const path = require('path');
const { readEvents, readDayLines } = require('./usage-scan');

const IDLE_MS = 5 * 60e3;        // 两次调用隔超过 5 分钟算断开
const SAMPLE_GAP_MS = 10 * 60e3; // 两笔额度记录隔超过 10 分钟，中间算“没记录”
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtN = n => n >= 1e9 ? (n / 1e9).toFixed(2) + 'B' : n >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : n >= 1e3 ? (n / 1e3).toFixed(1) + 'K' : String(n);
const fmtDur = ms => { const m = Math.round(ms / 60e3); return m >= 60 ? `${Math.floor(m / 60)} 小时 ${m % 60} 分` : `${m} 分`; };
const fmtTime = t => { const d = new Date(t); return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
const SPANS = { 1: '最近 24 小时', 7: '最近 7 天', 30: '最近 30 天' };

// 活跃时长：同一模型的调用按时间排，间隔 ≤5 分钟的算连续使用；每段开头另记 1 分钟（估算）
function activeMs(times) {
  let ms = 0;
  for (let i = 0; i < times.length; i++) ms += i && times[i] - times[i - 1] <= IDLE_MS ? times[i] - times[i - 1] : 60e3;
  return ms;
}
function modelStats(events) {
  const groups = new Map();
  for (const e of events) {
    const billing = e.billing || '订阅', account = e.account || '';
    const k = `${e.src}|${billing}|${account}|${e.model}`;
    const g = groups.get(k) || { src: e.src, billing, account, model: e.model, calls: 0, in: 0, cacheRead: 0, cacheWrite: 0, out: 0, times: [] };
    g.calls++; g.in += e.in; g.cacheRead += e.cacheRead; g.cacheWrite += e.cacheWrite; g.out += e.out; g.times.push(e.t);
    groups.set(k, g);
  }
  return [...groups.values()].map(g => {
    const { times, ...rest } = g;
    return { ...rest, total: g.in + g.cacheRead + g.cacheWrite + g.out, activeMs: activeMs(times.sort((a, b) => a - b)) };
  }).sort((a, b) => b.total - a.total);
}

// ---- 额度记录 ----
function dayFile(dir, t) { return path.join(dir, `${new Date(t).toISOString().slice(0, 10)}.jsonl`); }
function appendQuotaLog(dataDir, rows, t = Date.now()) {
  const snap = [];
  for (const r of rows) {
    if (r.manual || r.state !== 'ok') continue; // 手动填的、读取失败的不记
    for (const w of r.windows || []) snap.push({ p: r.provider, n: r.name, e: r.email || '', pl: r.plan || '', k: w.key, l: w.label, u: w.usedPercent, r: w.resetsAt || null });
  }
  if (!snap.length) return;
  const dir = path.join(dataDir, 'quota'); fs.mkdirSync(dir, { recursive: true });
  fs.appendFileSync(dayFile(dir, t), JSON.stringify({ t, s: snap }) + '\n');
}
// 一个窗口一条序列（平台 + 账号 + 窗口）。消耗 = 每段内上涨的部分相加。
// 判定“新的一段”：已用 % 下降，或重置时间往后跳了（官方重置、重置卡、换套餐都会这样）；新段从 0 起算。
function quotaSeries(samples) {
  const out = new Map();
  for (const { t, s } of samples) {
    const k = `${s.p}|${s.e}|${s.k}`;
    let x = out.get(k);
    if (!x) { x = { name: s.n, email: s.e, plan: s.pl, label: s.l, first: t, last: t, prev: null, prevR: null, prevT: null, used: 0, segments: [], covered: 0, now: s.u }; out.set(k, x); }
    if (x.prev != null) {
      const resetByTime = s.r && x.prevR && s.r > x.prevR + 30 * 60; // 重置时间往后跳超过 30 分钟
      if (s.u < x.prev || resetByTime) {
        x.segments.push({ end: x.prevT, used: x.cur });
        x.cur = s.u; x.used += s.u; // 新段：从 0 到现在的值都算本段消耗
      } else { x.cur += s.u - x.prev; x.used += s.u - x.prev; }
      if (t - x.prevT <= SAMPLE_GAP_MS) x.covered += t - x.prevT;
    } else x.cur = 0;
    x.prev = s.u; x.prevR = s.r; x.prevT = t; x.last = t; x.now = s.u; x.plan = s.pl || x.plan;
  }
  return [...out.values()].map(x => ({ name: x.name, email: x.email, plan: x.plan, label: x.label, used: x.used, now: x.now,
    resets: x.segments.length, segments: x.segments.map(g => g.used).concat([x.cur]), first: x.first, last: x.last, covered: x.covered }))
    .sort((a, b) => b.used - a.used);
}
function quotaStats(dataDir, fromMs, toMs) {
  const samples = [];
  for (const l of readDayLines(path.join(dataDir, 'quota'), fromMs, toMs)) {
    let j; try { j = JSON.parse(l); } catch { continue; }
    if (j.t >= fromMs && j.t < toMs) for (const s of j.s) samples.push({ t: j.t, s });
  }
  samples.sort((a, b) => a.t - b.t);
  return quotaSeries(samples);
}

function renderHtml({ days, fromMs, toMs, models, quotas, spend, missing }) {
  const span = toMs - fromMs;
  const tot = models.reduce((a, m) => ({ calls: a.calls + m.calls, total: a.total + m.total, out: a.out + m.out }), { calls: 0, total: 0, out: 0 });
  const mRows = models.map(m => `<tr><td>${esc(m.src)}</td><td>${esc(m.billing)}${m.account ? ' · …' + esc(m.account) : ''}</td><td>${esc(m.model)}</td><td>${fmtDur(m.activeMs)}</td><td>${m.calls}</td>
    <td>${fmtN(m.in)}</td><td>${fmtN(m.cacheRead)}</td><td>${fmtN(m.cacheWrite)}</td><td>${fmtN(m.out)}</td><td><b>${fmtN(m.total)}</b></td></tr>`).join('');
  const qRows = quotas.map(q => `<tr><td>${esc(q.name)}${q.email ? ' · ' + esc(q.email) : ''}${q.plan ? ' · ' + esc(q.plan) : ''}</td><td>${esc(q.label)}</td>
    <td><b>${q.used}%</b>${q.resets ? `<div class="sub">分段 ${q.segments.map(v => v + '%').join(' + ')}</div>` : ''}</td><td>${q.now}%</td><td>${q.resets ? q.resets + ' 次' : '-'}</td>
    <td>${Math.round(q.covered / span * 100)}%${q.covered < span * 0.9 ? '<div class="sub">有空档，实际可能更多</div>' : ''}</td></tr>`).join('');
  const sRows = spend.map(s => `<tr><td>${esc(s.name)}</td><td>${s.amount == null ? '不可用' : '$' + s.amount.toFixed(2)}</td><td>${esc(s.note || '')}</td></tr>`).join('');
  const nav = Object.entries(SPANS).map(([d, n]) => d == days ? `<b>${n}</b>` : n).join(' · ');
  return `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><title>AI 用量报告 · ${SPANS[days]} · ${fmtTime(toMs)}</title><style>
body{font-family:"Segoe UI","Microsoft YaHei",sans-serif;background:#16171c;color:#ddd;margin:24px auto;max-width:1150px;padding:0 16px}
h1{font-size:20px}h2{font-size:16px;margin-top:28px;color:#F2B33D}table{border-collapse:collapse;width:100%;font-size:13px}
th,td{border-bottom:1px solid #2c2d35;padding:6px 8px;text-align:right;vertical-align:top}th{color:#999;font-weight:500}
td:nth-child(-n+3),th:nth-child(-n+3){text-align:left}.q td:nth-child(3),.q th:nth-child(3){text-align:right}
.sum{display:flex;gap:28px;margin:12px 0}.sum div{background:#1f2027;border-radius:10px;padding:10px 16px}.sum b{display:block;font-size:20px;color:#fff}
.sub{color:#888;font-size:11px}.note{color:#888;font-size:12px;line-height:1.7}</style></head><body>
<h1>AI 用量报告 · ${SPANS[days]}</h1><div class="note">统计区间：${fmtTime(fromMs)} – ${fmtTime(toMs)}　|　${nav}（托盘菜单可生成其他时段）</div>
<div class="sum"><div>调用<b>${tot.calls}</b></div><div>总 token<b>${fmtN(tot.total)}</b></div><div>输出 token<b>${fmtN(tot.out)}</b></div></div>
<h2>按模型（token）</h2><table><tr><th>来源</th><th>计费 · 账号</th><th>模型</th><th>活跃时长（估算）</th><th>调用</th><th>普通输入</th><th>缓存读</th><th>缓存写</th><th>输出</th><th>合计</th></tr>${mRows || '<tr><td colspan="10">无记录</td></tr>'}</table>
<h2>订阅额度消耗</h2><table class="q"><tr><th>平台 · 账号 · 套餐</th><th>窗口</th><th>区间内用掉</th><th>现在已用</th><th>中途重置</th><th>记录覆盖率</th></tr>${qRows || '<tr><td colspan="6">还没有记录（悬浮窗开着才会记）</td></tr>'}</table>
<h2>API 花费</h2><table><tr><th>账户</th><th>${SPANS[days]}</th><th>说明</th></tr>${sRows}</table>
<h2>说明</h2><div class="note">· 活跃时长是估算：同一模型两次调用间隔 ≤5 分钟算连续使用，每段开头记 1 分钟；多个会话并行时只算一次。<br>
· token 来自本机 Claude Code / Codex / Antigravity 会话日志（只读），同一条记录出现多次只算一次。普通输入不含缓存；缓存读很便宜，合计里包含它，所以数字会很大。<br>
· 额度消耗：按账号、窗口分开，每次重置（已用 % 下降或重置时间后跳，包括官方重置、重置卡、换套餐）后另起一段，各段相加，重置前的消耗不会丢。例：上午 0→90%，重置，下午 0→60%，计 150%。<br>
· 记录覆盖率 = 悬浮窗开着并在记录的时间占比；不到 100% 时，没记录那段的消耗算不进来。<br>${missing.map(m => '· ' + esc(m)).join('<br>')}</div>
</body></html>`;
}

async function buildReport(dataDir, { days = 1, toMs = Date.now(), spend = [] } = {}) {
  const fromMs = toMs - days * 86400e3;
  const models = modelStats(readEvents(dataDir, fromMs, toMs));
  const quotas = quotaStats(dataDir, fromMs, toMs);
  const missing = [
    'Antigravity 的 token 来自各会话 transcript.jsonl 的 PLANNER_RESPONSE（IDE、CLI、AG1–AG3 配置都扫）；IDE 的会话分不出是哪个 Google 账号，标为“IDE”。子 Agent 是独立会话，各算一次。',
    'Muse 没有本地 token 日志，额度又是手动填的，不统计。',
    'Claude 桌面/网页聊天不写本机日志，只统计 Claude Code（含桌面版 Code 标签页）。',
    'token 和额度最多保留 40 天；更早的数据已删除。'
  ];
  const html = renderHtml({ days, fromMs, toMs, models, quotas, spend, missing });
  const dir = path.join(dataDir, 'reports'); fs.mkdirSync(dir, { recursive: true });
  const d = new Date(toMs);
  const stamp = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}_${String(d.getHours()).padStart(2, '0')}${String(d.getMinutes()).padStart(2, '0')}`;
  const tag = { 1: '24小时', 7: '7天', 30: '30天' }[days] || `${days}天`;
  const file = path.join(dir, `AI用量_${tag}_${stamp}.html`);
  fs.writeFileSync(file, html);
  fs.writeFileSync(file.replace(/\.html$/, '.json'), JSON.stringify({ days, fromMs, toMs, models, quotas, spend }, null, 1));
  pruneReports(dir);
  return file;
}
// 报告只留最近 60 份
function pruneReports(dir, keep = 60) {
  try {
    const all = fs.readdirSync(dir).filter(n => n.endsWith('.html')).sort((a, b) => fs.statSync(path.join(dir, a)).mtimeMs - fs.statSync(path.join(dir, b)).mtimeMs);
    for (const n of all.slice(0, Math.max(0, all.length - keep))) for (const f of [n, n.replace(/\.html$/, '.json')]) { try { fs.unlinkSync(path.join(dir, f)); } catch { /* ignore */ } }
  } catch { /* ignore */ }
}
function latestReport(dataDir) {
  try {
    const dir = path.join(dataDir, 'reports');
    const f = fs.readdirSync(dir).filter(n => n.endsWith('.html'))
      .map(n => ({ n, t: fs.statSync(path.join(dir, n)).mtimeMs })).sort((a, b) => b.t - a.t)[0];
    return f ? path.join(dir, f.n) : null;
  } catch { return null; }
}
module.exports = { buildReport, latestReport, appendQuotaLog, modelStats, quotaStats, quotaSeries, activeMs, SPANS };
