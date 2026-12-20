'use strict';
// Claude 用量：只读本机 ~/.claude/.credentials.json，token 只发往 Anthropic 官方域名。
const fs = require('fs');
const os = require('os');
const path = require('path');

const USAGE_URL = 'https://api.anthropic.com/api/oauth/usage';
const PROFILE_URL = 'https://api.anthropic.com/api/oauth/profile';
const BETA = 'oauth-2025-04-20';
const KNOWN = [
  ['five_hour', '5 小时'],
  ['seven_day', '每周 · 全部'],
  ['seven_day_opus', '每周 · Opus'],
  ['seven_day_sonnet', '每周 · Sonnet']
];

function toUnixSec(v) {
  if (typeof v === 'number') return v > 1e11 ? Math.floor(v / 1000) : v;
  if (typeof v === 'string') { const t = Date.parse(v); return Number.isNaN(t) ? null : Math.floor(t / 1000); }
  return null;
}
function readWindow(w) {
  if (!w || typeof w !== 'object') return null;
  const u = typeof w.utilization === 'number' ? w.utilization : w.percent;
  if (typeof u !== 'number') return null;
  return { usedPercent: Math.max(0, Math.min(100, Math.round(u))), resetsAt: toUnixSec(w.resets_at ?? w.resetsAt) };
}
function parseClaudeUsage(root) {
  const windows = [];
  if (!root || typeof root !== 'object') return windows;
  for (const [key, label] of KNOWN) {
    const w = readWindow(root[key]);
    if (w) windows.push({ key, label, ...w });
  }
  for (const list of [root.limits, root.model_scoped]) {
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      const name = item?.display_name ?? item?.displayName ?? item?.name ?? item?.scope?.model?.display_name;
      const w = readWindow(item?.limit && typeof item.limit === 'object' ? item.limit : item);
      if (!name || !w) continue;
      const label = `每周 · ${String(name).trim()}`;
      if (!windows.some(x => x.label === label)) windows.push({ key: `model:${name}`, label, ...w });
    }
  }
  return windows;
}
function parseCredentials(json) {
  let o; try { o = JSON.parse(json)?.claudeAiOauth; } catch { return null; }
  if (!o?.accessToken) return null;
  return { accessToken: o.accessToken, refreshToken: o.refreshToken || null,
    expiresAt: typeof o.expiresAt === 'number' ? o.expiresAt : null,
    scopes: Array.isArray(o.scopes) ? o.scopes : [], plan: o.subscriptionType || null };
}
function mergeCredentials(json, accessToken, refreshToken, expiresAtMs) {
  const root = JSON.parse(json);
  if (!root.claudeAiOauth) throw new Error('no claudeAiOauth');
  root.claudeAiOauth.accessToken = accessToken;
  if (refreshToken) root.claudeAiOauth.refreshToken = refreshToken;
  root.claudeAiOauth.expiresAt = expiresAtMs;
  return JSON.stringify(root);
}

// 用量接口限频很严：两次真实请求至少隔 MIN_GAP；结果存盘，重启或被限流时先显示上次的数
const MIN_GAP_MS = 4 * 60 * 1000;
const CACHE_FILE = path.join(process.env.APPDATA || os.homedir(), 'Agent Quota Widget', 'claude_usage_cache.json');
function loadCache() { try { return JSON.parse(fs.readFileSync(CACHE_FILE, 'utf8')); } catch { return null; } }
function saveCache(c) { try { fs.mkdirSync(path.dirname(CACHE_FILE), { recursive: true }); fs.writeFileSync(CACHE_FILE, JSON.stringify(c)); } catch { /* ignore */ } }
function fromCache(base, c, note) {
  const mins = Math.round((Date.now() - c.at) / 60000);
  return { ...base, email: c.email || null, state: 'ok', windows: c.windows, note: `${note}（${mins} 分钟前的数据）` };
}

async function fetchClaude(opts = {}) {
  const cache = opts.fetchImpl ? null : loadCache(); // 测试注入 fetch 时不走缓存
  const now = Date.now();
  const base = { provider: 'claude', name: 'Claude', plan: null, email: null, windows: [] };
  if (cache && cache.windows?.length && (now - cache.at < MIN_GAP_MS || now < (cache.retryAt || 0))) {
    return fromCache({ ...base, plan: cache.plan || null }, cache, now < (cache.retryAt || 0) ? '用量接口限流中' : '上次查询');
  }
  if (cache && now < (cache.retryAt || 0)) {
    return { ...base, state: 'error', error: `用量接口限流，${Math.ceil((cache.retryAt - now) / 60000)} 分钟后再试` };
  }
  const r = await fetchClaudeLive(opts);
  if (!opts.fetchImpl) {
    if (r.state === 'ok') saveCache({ at: now, windows: r.windows, email: r.email, plan: r.plan });
    else if (r.rateLimited) {
      const retryAt = now + (r.retryAfterSec ? r.retryAfterSec * 1000 : 5 * 60 * 1000);
      if (cache?.windows?.length) { saveCache({ ...cache, retryAt }); return fromCache({ ...base, plan: r.plan }, cache, '用量接口限流，显示上次数据'); }
      saveCache({ at: 0, windows: [], retryAt });
    }
    // 读不到（凭据过期、网络错误等）时，24 小时内的旧数据照样显示，悬停注明原因，不变成“!”
    if (r.state !== 'ok' && !r.rateLimited && cache?.windows?.length && now - cache.at < 24 * 3600e3) {
      return { ...fromCache({ ...base, plan: cache.plan || r.plan }, cache, '暂时读不到新数据'), error: r.error };
    }
  }
  return r;
}
// 可选“保活”：Claude Code 只在被使用时才刷新自己的登录，平时只用桌面版/网页时，本机凭据约 7 小时后过期。
// 打开后，凭据过期时让官方 claude 命令自己跑一句最小的请求（Haiku），由它刷新并保存登录；悬浮窗本身仍不碰令牌。
// 每小时最多一次。
let lastKeepAlive = 0;
function claudeKeepAlive(now = Date.now()) {
  if (now - lastKeepAlive < 3600e3) return false;
  lastKeepAlive = now;
  const { execFile } = require('child_process');
  execFile('claude', ['-p', 'ok', '--model', 'claude-haiku-5-5'],
    { windowsHide: true, timeout: 120000, shell: process.platform === 'win32', cwd: os.homedir() }, () => {});
  return true;
}
async function fetchClaudeLive({ home = path.join(os.homedir(), '.claude'), fetchImpl = fetch, now = Date.now } = {}) {
  const base = { provider: 'claude', name: 'Claude', plan: null, email: null, windows: [] };
  const file = path.join(home, '.credentials.json');
  let raw;
  try { raw = fs.readFileSync(file, 'utf8'); } catch {
    return { ...base, state: 'needsLogin', error: '未找到 Claude 登录，请先在 Claude Code 登录' };
  }
  let cred = parseCredentials(raw);
  if (!cred) return { ...base, state: 'needsLogin', error: '读不到 Claude 登录：本机 Claude 把登录存在系统凭据里，文件里是空的' };
  base.plan = cred.plan === 'max' ? 'Ultra' : cred.plan; // yu 12-19：订阅显示为 Ultra
  try {
    // 只读：不替 Claude Code 刷新 token、不写回凭据（换 token 会让旧的作废，和 Claude Code 撞车会掉登录）
    if (cred.expiresAt && cred.expiresAt - now() < 0) {
      return { ...base, state: 'stale', error: 'Claude 登录凭据刚过期，等 Claude Code 下次自动刷新后会恢复' };
    }
    const headers = { authorization: `Bearer ${cred.accessToken}`, 'anthropic-beta': BETA, accept: 'application/json' };
    const r = await fetchImpl(USAGE_URL, { headers });
    if (r.status === 401 || r.status === 403) return { ...base, state: 'needsLogin', error: 'Claude 登录失效或无用量权限' };
    if (r.status === 429) return { ...base, state: 'error', rateLimited: true, retryAfterSec: Number(r.headers?.get?.('retry-after')) || null, error: '用量接口限流，稍后重试' };
    if (!r.ok) return { ...base, state: 'error', error: `用量接口返回 ${r.status}` };
    const windows = parseClaudeUsage(await r.json());
    try {
      const p = await fetchImpl(PROFILE_URL, { headers });
      if (p.ok) base.email = (await p.json())?.account?.email || null;
    } catch { /* 邮箱只是锦上添花 */ }
    return { ...base, state: windows.length ? 'ok' : 'error', windows, error: windows.length ? null : 'Claude 未返回用量窗口' };
  } catch (e) {
    return { ...base, state: 'error', error: `读取失败：${e.message}` };
  }
}
module.exports = { claudeKeepAlive, fetchClaude, parseClaudeUsage, parseCredentials, mergeCredentials };
