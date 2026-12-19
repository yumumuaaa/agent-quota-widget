'use strict';
// Codex 用量：只调本机 `codex app-server` 的 account/rateLimits/read，不读 token 外发。
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

function windowOf(key, raw, fallbackLabel) {
  if (!raw || typeof raw.usedPercent !== 'number') return null;
  const mins = Number.isFinite(raw.windowDurationMins) ? raw.windowDurationMins : null;
  const label = mins === 300 ? '5 小时' : mins === 10080 ? '每周' : fallbackLabel;
  return { key, label, usedPercent: Math.max(0, Math.min(100, Math.round(raw.usedPercent))),
    resetsAt: Number.isFinite(raw.resetsAt) ? raw.resetsAt : null };
}
function parseRateLimits(result) {
  const byId = result?.rateLimitsByLimitId;
  const entries = byId && typeof byId === 'object' && Object.keys(byId).length
    ? Object.entries(byId)
    : result?.rateLimits ? [['codex', result.rateLimits]] : [];
  const windows = [];
  let plan = null;
  for (const [id, limit] of entries) {
    plan = plan || limit.planType || null;
    for (const name of ['primary', 'secondary']) {
      const w = windowOf(`${id}:${name}`, limit[name], name === 'primary' ? '短周期' : '长周期');
      if (w) windows.push(id === 'codex' ? w : { ...w, label: `${id} · ${w.label}` });
    }
  }
  return { plan, windows };
}
function readEmail(home) {
  try {
    const auth = JSON.parse(fs.readFileSync(path.join(home, 'auth.json'), 'utf8'));
    const payload = auth?.tokens?.id_token?.split('.')[1];
    return payload ? JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')).email || null : null;
  } catch { return null; }
}
function hasLogin(home) {
  try {
    const auth = JSON.parse(fs.readFileSync(path.join(home, 'auth.json'), 'utf8'));
    return Boolean(auth?.tokens?.access_token || auth?.OPENAI_API_KEY);
  } catch { return false; }
}
function rateLimitsViaAppServer(home, timeoutMs = 20000) {
  return new Promise((resolve, reject) => {
    const win = process.platform === 'win32';
    // Windows 上 codex 是 .cmd shim，必须经 shell（固定命令字符串，无注入面）
    const child = spawn(win ? 'codex app-server' : 'codex', win ? [] : ['app-server'], {
      env: { ...process.env, CODEX_HOME: home }, shell: win, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true
    });
    let done = false, buffer = '';
    const timer = setTimeout(() => finish(new Error('codex app-server 超时')), timeoutMs);
    function finish(err, value) {
      if (done) return; done = true; clearTimeout(timer);
      try { child.kill(); } catch { /* ignore */ }
      if (err) reject(err); else resolve(value);
    }
    const send = m => child.stdin.write(`${JSON.stringify(m)}\n`);
    child.on('error', e => finish(e.code === 'ENOENT' ? Object.assign(new Error('未找到 codex 命令'), { code: 'ENOENT' }) : e));
    child.on('exit', () => finish(Object.assign(new Error('codex 未能启动'), { code: 'ENOENT' })));
    child.stdout.on('data', chunk => {
      buffer += chunk;
      let i;
      while ((i = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, i); buffer = buffer.slice(i + 1);
        let msg; try { msg = JSON.parse(line); } catch { continue; }
        if (msg.id === 1) { send({ method: 'initialized' }); send({ id: 2, method: 'account/rateLimits/read', params: {} }); }
        if (msg.id === 2) finish(msg.error ? new Error(msg.error.message || 'rateLimits 失败') : null, msg.result);
      }
    });
    send({ id: 1, method: 'initialize', params: { clientInfo: { name: 'agent-quota-widget', title: 'Agent Quota Widget', version: '0.1.0' } } });
  });
}
async function fetchCodex({ home = process.env.CODEX_HOME || path.join(os.homedir(), '.codex'), read = rateLimitsViaAppServer } = {}) {
  const base = { provider: 'codex', name: 'Codex', plan: null, email: readEmail(home), windows: [] };
  if (!hasLogin(home)) return { ...base, state: 'needsLogin', error: '未登录 Codex，请先运行 codex login' };
  // 球只显示订阅额度：~/.codex 被 API key 登录覆盖时，额度接口拿不到，直接提示重登订阅
  let mode = null; try { mode = JSON.parse(fs.readFileSync(path.join(home, 'auth.json'), 'utf8'))?.auth_mode || null; } catch { /* ignore */ }
  if (mode === 'apikey') return { ...base, state: 'needsLogin', error: 'Codex 现在是 API key 登录，看不到订阅额度：在终端运行 codex login，选 ChatGPT 账号登录' };
  try {
    const { plan, windows } = parseRateLimits(await read(home));
    return { ...base, plan, state: windows.length ? 'ok' : 'error', windows, error: windows.length ? null : 'Codex 未返回用量窗口' };
  } catch (e) {
    if (e.code === 'ENOENT') return { ...base, state: 'error', error: '未找到 Codex CLI，请先 npm i -g @openai/codex' };
    if (/unauthorized|auth|login|token/i.test(e.message)) return { ...base, state: 'needsLogin', error: 'Codex 登录已失效，请重新 codex login' };
    return { ...base, state: 'error', error: `读取失败：${e.message}` };
  }
}
module.exports = { fetchCodex, parseRateLimits, readEmail, hasLogin };
