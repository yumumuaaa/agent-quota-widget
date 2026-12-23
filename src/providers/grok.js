'use strict';
// Grok Build 用量：只读。优先让官方 grok 命令行自己查（它负责登录和续期），
// 其次读 ~/.grok/auth.json 里现成的令牌发给 xAI 自己的计费地址。不刷新、不写回、不打印令牌。
// 参考 CodexBar docs/grok.md。没有百分比时显示「未知」，不当成 0%。
const { execFile, spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const grokHome = () => process.env.GROK_HOME || path.join(os.homedir(), '.grok');
const base = () => ({ provider: 'grok', name: 'Grok Build', state: 'ok', windows: [] });

// 找 grok 命令行：PATH 里的，或官方安装脚本的默认位置
function findGrok() {
  const cands = [];
  for (const d of (process.env.PATH || '').split(path.delimiter)) {
    for (const n of ['grok.exe', 'grok.cmd', 'grok']) cands.push(path.join(d, n));
  }
  const h = os.homedir();
  cands.push(path.join(h, '.grok', 'bin', 'grok.exe'), path.join(h, '.local', 'bin', 'grok.exe'),
    path.join(process.env.LOCALAPPDATA || '', 'Programs', 'grok', 'grok.exe'), path.join(process.env.LOCALAPPDATA || '', 'grok', 'bin', 'grok.exe'));
  return cands.find(p => { try { return fs.statSync(p).isFile(); } catch { return false; } }) || null;
}

const num = v => (typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : (v && typeof v === 'object' && 'val' in v ? Number(v.val) : NaN));
function toEpochSec(v) {
  if (v == null) return null;
  if (typeof v === 'number') return v > 1e12 ? Math.round(v / 1000) : v;
  const t = Date.parse(v); return Number.isFinite(t) ? Math.round(t / 1000) : null;
}
function windowLabel(start, end, period) {
  if (period === 'weekly') return '每周';
  if (period === 'monthly') return '每月';
  if (start && end) { const d = (end - start) / 86400; if (Math.abs(d - 7) < 0.6) return '每周'; if (d > 26 && d < 32) return '每月'; }
  return '额度';
}
function win(used, resetsAt, label) {
  if (!Number.isFinite(used)) return null;
  return { key: 'grok', label, usedPercent: Math.max(0, Math.min(100, Math.round(used))), resetsAt: resetsAt || null };
}

// `grok usage --json`
function parseUsageJson(j) {
  if (!j || j.status !== 'ok' || j.partialFailure) return null;
  const used = num(j.usedPercent);
  const reset = toEpochSec(j.resetsAt ?? j.resetAt ?? j.periodEnd ?? j.currentPeriodEnd ?? j.reset);
  const w = win(used, reset, windowLabel(null, null, j.period));
  return w ? { windows: [w], plan: j.plan || j.subscriptionTier || null } : null;
}
// /v1/billing?format=credits 或 ACP _x.ai/billing 的结果
function parseCredits(j) {
  const c = j?.config || j || {};
  let used = num(c.creditUsagePercent);
  if (!Number.isFinite(used)) { const u = num(c.onDemandUsed), cap = num(c.onDemandCap); if (cap > 0) used = u / cap * 100; }
  if (!Number.isFinite(used)) { const u = num(j?.usage?.totalUsed), cap = num(j?.monthlyLimit); if (cap > 0) used = u / cap * 100; }
  const start = toEpochSec(c.currentPeriod?.start ?? c.billingPeriodStart);
  const end = toEpochSec(c.currentPeriod?.end ?? c.billingPeriodEnd ?? j?.billingCycle?.billingPeriodEnd);
  const label = c.currentPeriod?.type === 'USAGE_PERIOD_TYPE_WEEKLY' ? '每周' : c.currentPeriod?.type === 'USAGE_PERIOD_TYPE_MONTHLY' ? '每月' : windowLabel(start, end);
  const w = win(used, end, label);
  const plan = j?.subscription_tier || c.subscriptionTier || j?.subscriptionTier || null;
  const bal = num(c.prepaidBalance);
  const balNote = Number.isFinite(bal) && bal > 0 ? `预付余额 $${(bal / 100).toFixed(2)}` : null;
  if (w) return { windows: [w], plan, note: balNote };
  // 有周期、没有百分比：官方在没用过时可能省略这一项，但不能确定，所以写「未知」，不当成 0%
  if (end) {
    const fmt = s => { const d = new Date(s * 1000); return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
    return { windows: [], plan, unknown: true, note: [`${label}已用：未知（接口没返回百分比，本周期可能还没用过）`, `周期 ${start ? fmt(start) + ' – ' : ''}${fmt(end)} 重置`, balNote].filter(Boolean).join('\n') };
  }
  return null;
}

function viaUsageCommand(bin) {
  return new Promise(resolve => {
    execFile(bin, ['usage', '--json'], { timeout: 15e3, windowsHide: true, maxBuffer: 128 << 10, shell: /\.cmd$/i.test(bin) }, (err, out) => {
      if (err) return resolve(null);
      try { resolve(parseUsageJson(JSON.parse(out))); } catch { resolve(null); }
    });
  });
}
// ACP：grok agent stdio，按行 JSON-RPC
function viaAcp(bin) {
  return new Promise(resolve => {
    let done = false, buf = '';
    const p = spawn(bin, ['agent', 'stdio'], { windowsHide: true, shell: /\.cmd$/i.test(bin) });
    const finish = v => { if (done) return; done = true; clearTimeout(t); try { p.kill(); } catch { /* ignore */ } resolve(v); };
    const t = setTimeout(() => finish(null), 8e3);
    p.on('error', () => finish(null));
    p.stdout.on('data', d => {
      buf += d; let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
        let m; try { m = JSON.parse(line); } catch { continue; }
        if (m.id === 1) p.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: '_x.ai/billing', params: {} }) + '\n');
        if (m.id === 2) {
          if (m.error) return finish({ error: /Authentication required|grok login/i.test(m.error.message || '') ? 'login' : m.error.message });
          return finish(parseCredits(m.result));
        }
      }
    });
    p.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize',
      params: { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false } } }) + '\n');
  });
}
// 读现成令牌（只读），过期的不发
function readToken() {
  let a; try { a = JSON.parse(fs.readFileSync(path.join(grokHome(), 'auth.json'), 'utf8')); } catch { return null; }
  const keys = Object.keys(a || {});
  const pick = keys.find(k => k.startsWith('https://auth.x.ai')) || keys.find(k => k.startsWith('https://accounts.x.ai'));
  const e = pick && a[pick];
  if (!e || !e.key) return null;
  const exp = toEpochSec(e.expires_at);
  if (exp && exp * 1000 < Date.now()) return { expired: true, email: e.email || null };
  return { key: e.key, email: e.email || null };
}
async function viaHttp(tok, fetchImpl = fetch) {
  const headers = { Authorization: `Bearer ${tok.key}`, 'x-xai-token-auth': 'xai-grok-cli', Accept: 'application/json' };
  const r = await fetchImpl('https://cli-chat-proxy.grok.com/v1/billing?format=credits', { headers, signal: AbortSignal.timeout(15e3) });
  if (r.status === 401 || r.status === 403) return { error: 'login' };
  if (!r.ok) return { error: `HTTP ${r.status}` };
  const res = parseCredits(await r.json());
  if (res) {
    try {
      const s = await fetchImpl('https://cli-chat-proxy.grok.com/v1/settings', { headers, signal: AbortSignal.timeout(3e3) });
      if (s.ok) { const j = await s.json(); res.plan = j.subscription_tier_display || res.plan; }
    } catch { /* 套餐名可选 */ }
  }
  return res;
}

const LOGIN_MSG = '没有读到 Grok Build 的登录：装好 grok 命令行后运行一次 grok login';
// 每 2 分钟一轮太勤：结果缓存 5 分钟，免得反复启动 grok 进程
let memo = null;
async function fetchGrok() {
  if (memo && Date.now() - memo.at < 5 * 60e3) return memo.r;
  const r0 = await fetchGrokNow();
  memo = { at: Date.now(), r: r0 };
  return r0;
}
async function fetchGrokNow() {
  const r = base();
  const bin = findGrok();
  const tok = readToken();
  if (tok?.email) r.email = tok.email;
  let res = null, why = null;
  if (bin) {
    const a = await viaAcp(bin);
    if (a?.error) why = a.error; else res = a;
    if (!res) res = await viaUsageCommand(bin);
  }
  if (!res && tok?.key) { const h = await viaHttp(tok).catch(e => ({ error: e.message })); if (h?.error) why = h.error; else res = h; }
  if (!res) {
    r.state = 'needsLogin';
    r.error = !bin && !tok ? '这台电脑没装 Grok Build 命令行（桌面版的登录是绑定设备的，外部读不了）：PowerShell 运行 irm https://x.ai/cli/install.ps1 | iex，再运行 grok login'
      : why === 'login' || tok?.expired || (!tok && bin) ? LOGIN_MSG : `读取失败：${why || '没有返回用量'}（额度未知）`;
    return r;
  }
  r.windows = res.windows; r.plan = res.plan || null; if (res.note) r.note = res.note; if (res.unknown) r.unknown = true;
  return r;
}
module.exports = { fetchGrok, parseUsageJson, parseCredits, findGrok };
