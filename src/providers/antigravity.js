'use strict';
// Antigravity/Gemini 用量：优先 `agy usage --json`；没有 agy 时问本机 IDE 的
// language server（只连 127.0.0.1 的 GetUserStatus）。
const http = require('http');
const https = require('https');
const { execFile } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const LS_PATH = '/exa.language_server_pb.LanguageServerService/GetUserStatus';
const BODY = JSON.stringify({ metadata: { ideName: 'antigravity', extensionName: 'antigravity', locale: 'en' } });
const PROCESS_PATTERN = /language_server|antigravity|(^|[\\/\s])agy(\.exe)?(\s|$)/i;

function pctFromRemaining(frac) {
  return Math.round((1 - Math.max(0, Math.min(1, frac))) * 100);
}
// agy usage --json -> windows[]
function parseAgyUsage(output) {
  let root; try { root = typeof output === 'string' ? JSON.parse(output) : output; } catch { return null; }
  const groups = root?.command?.data?.groups;
  if (!Array.isArray(groups)) return null;
  const windows = [];
  for (const group of groups) {
    const pool = /gemini/i.test(String(group.name || '')) ? 'Gemini' : 'Claude/GPT';
    for (const bucket of group.buckets || []) {
      if (!Number.isFinite(bucket.remaining_fraction)) continue;
      const weekly = bucket.window === 'weekly' || /weekly/i.test(bucket.name || '');
      const reset = Date.parse(bucket.reset_time);
      windows.push({
        key: `${pool}:${weekly ? 'weekly' : '5h'}`,
        label: `${pool} · ${weekly ? '每周' : '5 小时'}`,
        usedPercent: pctFromRemaining(bucket.remaining_fraction),
        resetsAt: Number.isFinite(reset) ? Math.floor(reset / 1000) : null
      });
    }
  }
  return windows.length ? windows : null;
}
// GetUserStatus -> { email, plan, windows }
function parseUserStatus(status) {
  const user = status?.userStatus;
  if (!user) return null;
  const configs = user.cascadeModelConfigData?.clientModelConfigs || [];
  const windows = [];
  for (const [pool, matches] of [
    ['Gemini', label => !/claude|gpt|openai/i.test(label)],
    ['Claude/GPT', label => /claude|gpt|openai/i.test(label)]
  ]) {
    const quotas = configs.filter(c => matches(String(c.label || '')) && c.quotaInfo)
      .map(c => ({ frac: Number.isFinite(c.quotaInfo.remainingFraction) ? c.quotaInfo.remainingFraction : 1,
                   reset: Date.parse(c.quotaInfo.resetTime) }));
    if (!quotas.length) continue;
    const tight = quotas.reduce((a, b) => (b.frac < a.frac ? b : a)); // 最紧的模型先卡住
    windows.push({ key: `${pool}:quota`, label: `${pool} · 模型额度`,
      usedPercent: pctFromRemaining(tight.frac),
      resetsAt: Number.isFinite(tight.reset) ? Math.floor(tight.reset / 1000) : null });
  }
  return { email: user.email || null, plan: user.planStatus?.planInfo?.planName || null, windows };
}
function run(file, args) {
  return new Promise(resolve => execFile(file, args,
    { timeout: 15000, maxBuffer: 16 * 1024 * 1024, windowsHide: true },
    (err, stdout) => resolve(err ? '' : String(stdout))));
}
function mergeCandidates(processes, listeners) {
  const out = [];
  for (const p of processes) {
    if (!PROCESS_PATTERN.test(p.command)) continue;
    const ports = listeners.filter(l => l.pid === p.pid).map(l => l.port);
    if (ports.length) out.push({ pid: p.pid, ports, csrf: /--csrf_token[= ]+([\w-]+)/.exec(p.command)?.[1] || null });
  }
  return out;
}
async function findCandidates() {
  if (process.platform === 'win32') {
    const script = '$p = Get-CimInstance Win32_Process | Select-Object ProcessId,Name,CommandLine; ' +
      '$l = Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue | Select-Object OwningProcess,LocalPort; ' +
      '@{ p = @($p); l = @($l) } | ConvertTo-Json -Compress -Depth 4';
    let data;
    try { data = JSON.parse(await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script])); }
    catch { return []; }
    return mergeCandidates(
      (data.p || []).map(x => ({ pid: x.ProcessId, command: `${x.Name} ${x.CommandLine || ''}` })),
      (data.l || []).map(x => ({ pid: x.OwningProcess, port: x.LocalPort })));
  }
  const ps = await run('ps', ['-axo', 'pid=,command=']);
  const lsof = await run('lsof', ['-nP', '-iTCP', '-sTCP:LISTEN', '-F', 'pn']);
  const processes = ps.split('\n').map(l => /^\s*(\d+)\s+(.*)$/.exec(l)).filter(Boolean)
    .map(m => ({ pid: Number(m[1]), command: m[2] }));
  const listeners = []; let pid = null;
  for (const line of lsof.split('\n')) {
    if (line.startsWith('p')) pid = Number(line.slice(1));
    else if (line.startsWith('n') && pid !== null) {
      const port = /:(\d+)$/.exec(line);
      if (port) listeners.push({ pid, port: Number(port[1]) });
    }
  }
  return mergeCandidates(processes, listeners);
}
function post(scheme, port, csrf, timeoutMs = 2500) {
  return new Promise(resolve => {
    const client = scheme === 'https' ? https : http;
    const headers = { 'content-type': 'application/json', 'content-length': Buffer.byteLength(BODY), 'connect-protocol-version': '1' };
    if (csrf) headers['x-codeium-csrf-token'] = csrf;
    const req = client.request({ host: '127.0.0.1', port, path: LS_PATH, method: 'POST', headers, rejectUnauthorized: false, timeout: timeoutMs }, res => {
      let text = '';
      res.on('data', c => { text += c; });
      res.on('end', () => { try { resolve(res.statusCode === 200 ? JSON.parse(text) : null); } catch { resolve(null); } });
    });
    req.on('error', () => resolve(null));
    req.on('timeout', () => { req.destroy(); resolve(null); });
    req.end(BODY);
  });
}
let lastEndpoint = null;
async function readUserStatus() {
  if (lastEndpoint) {
    const again = await post(lastEndpoint.scheme, lastEndpoint.port, lastEndpoint.csrf);
    if (again?.userStatus) return again;
    lastEndpoint = null;
  }
  for (const cand of await findCandidates()) {
    for (const port of cand.ports) {
      for (const scheme of ['https', 'http']) {
        const status = await post(scheme, port, cand.csrf);
        if (status?.userStatus) { lastEndpoint = { scheme, port, csrf: cand.csrf }; return status; }
      }
    }
  }
  return null;
}
function agyCandidates() {
  const exe = process.platform === 'win32' ? 'agy.exe' : 'agy';
  return [path.join(os.homedir(), '.gemini', 'bin', exe), path.join(os.homedir(), '.local', 'bin', exe), exe]
    .filter((f, i) => i === 2 || fs.existsSync(f));
}
async function readAgyUsage(runImpl = run, candidates = agyCandidates()) {
  for (const file of candidates) {
    const windows = parseAgyUsage(await runImpl(file, ['usage', '--json']));
    if (windows) return windows;
  }
  return null;
}
async function fetchAntigravity({ readAgy = readAgyUsage, readStatus = readUserStatus } = {}) {
  const base = { provider: 'antigravity', name: 'Antigravity', plan: null, email: null, windows: [] };
  let windows = null;
  try { windows = await readAgy(); } catch { windows = null; }
  // language server 能给出账号邮箱/套餐，也是没有 agy 时的兜底
  try {
    const parsed = parseUserStatus(await readStatus());
    if (parsed) {
      base.email = parsed.email; base.plan = parsed.plan;
      if (!windows && parsed.windows.length) windows = parsed.windows;
    }
  } catch { /* IDE 没开就算了 */ }
  if (!windows) return { ...base, state: 'offline', error: '未检测到 agy 或运行中的 Antigravity' };
  return { ...base, state: 'ok', windows, error: null };
}
// 多账号：<AGENT_PROFILES_DIR 或 ~/.agent_profiles>/agyN，每个配置各自一份登录（文件存储）
const PROFILE_ROOT = process.env.AGENT_PROFILES_DIR || path.join(os.homedir(), '.agent_profiles');
function agyExe() {
  const winget = path.join(process.env.LOCALAPPDATA || '', 'Microsoft', 'WinGet', 'Packages');
  try {
    for (const d of fs.readdirSync(winget)) if (/^Google\.AntigravityCLI/i.test(d)) {
      const f = path.join(winget, d, 'agy.exe'); if (fs.existsSync(f)) return f;
    }
  } catch { /* ignore */ }
  return agyCandidates()[0];
}
function listProfiles(root = PROFILE_ROOT) {
  try {
    return fs.readdirSync(root).filter(n => /^agy\d+$/.test(n)).sort()
      .map(n => ({ name: n, dir: path.join(root, n) }))
      .filter(p => fs.existsSync(path.join(p.dir, '.gemini', 'antigravity-cli', 'antigravity-oauth-token-unified')));
  } catch { return []; }
}
function runProfile(exe, dir) {
  const env = { ...process.env, USERPROFILE: dir, HOME: dir, AGY_CLI_FORCE_FILE_TOKEN_STORAGE: '1' };
  return new Promise(resolve => execFile(exe, ['usage', '--json'],
    { cwd: dir, env, timeout: 30000, maxBuffer: 16 * 1024 * 1024, windowsHide: true },
    (err, stdout) => resolve(err ? '' : String(stdout))));
}
async function fetchAntigravityProfiles() {
  const profiles = listProfiles();
  if (!profiles.length) return [await fetchAntigravity()];
  const exe = agyExe();
  const rows = [];
  for (const p of profiles) { // 依次跑，避免同时起多个 agy
    const n = p.name.replace('agy', '');
    const windows = parseAgyUsage(await runProfile(exe, p.dir));
    rows.push(windows
      ? { provider: `antigravity-${p.name}`, name: `Antigravity 账号${n}`, plan: null, email: null, state: 'ok', windows, error: null }
      : { provider: `antigravity-${p.name}`, name: `Antigravity 账号${n}`, plan: null, email: null, state: 'error', windows: [], error: '读取失败（登录过期？运行 scripts\\login_agy.ps1 ' + n + '）' });
  }
  return rows;
}
module.exports = { fetchAntigravityProfiles, listProfiles, fetchAntigravity, parseAgyUsage, parseUserStatus, mergeCandidates };
