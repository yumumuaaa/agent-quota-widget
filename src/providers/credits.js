'use strict';
// API 额度行：手动 grant/到期 + 可选 admin key 自动查本月花费。
// admin key 只存本机 settings 文件，只发往对应官方域名，绝不打日志。
function monthStartUnix(now = new Date()) {
  return Math.floor(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1) / 1000);
}
function parseOpenAiCosts(root) {
  let total = 0;
  for (const bucket of root?.data || []) {
    for (const r of bucket?.results || []) {
      const v = r?.amount?.value;
      if (typeof v === 'number') total += v;
    }
  }
  return total;
}
function parseAnthropicCosts(root) {
  // amount 是以美分计的十进制字符串
  let cents = 0;
  for (const bucket of root?.data || []) {
    for (const r of bucket?.results || []) {
      const v = Number(r?.amount);
      if (Number.isFinite(v)) cents += v;
    }
  }
  return cents / 100;
}
async function fetchOpenAiSpend(adminKey, fetchImpl = fetch, now = new Date()) {
  const start = monthStartUnix(now);
  const url = `https://api.openai.com/v1/organization/costs?start_time=${start}&limit=31`;
  const r = await fetchImpl(url, { headers: { authorization: `Bearer ${adminKey}` } });
  if (!r.ok) throw new Error(`OpenAI costs ${r.status}`);
  return parseOpenAiCosts(await r.json());
}
async function fetchAnthropicSpend(adminKey, fetchImpl = fetch, now = new Date()) {
  const startIso = new Date(monthStartUnix(now) * 1000).toISOString().replace(/\.\d+Z$/, 'Z');
  const url = `https://api.anthropic.com/v1/organizations/cost_report?starting_at=${encodeURIComponent(startIso)}&bucket_width=1d&limit=31`;
  for (const version of ['2023-06-01', '2026-10-21']) {
    const r = await fetchImpl(url, { headers: { 'x-api-key': adminKey, 'anthropic-version': version } });
    if (r.ok) return parseAnthropicCosts(await r.json());
    if (r.status !== 400) throw new Error(`Anthropic cost_report ${r.status}`);
  }
  throw new Error('Anthropic cost_report 400');
}
// cfg: { grant, expiry, manualBalance, adminKey }
async function creditSnapshot(provider, name, cfg, fetchSpend) {
  const grant = Number(cfg?.grant) || 0;
  const base = { provider, name, plan: null, email: null, manual: true, windows: [] };
  if (cfg?.adminKey) {
    try {
      const spent = await fetchSpend(cfg.adminKey);
      const remaining = Math.max(0, grant - spent);
      return { ...base, state: 'ok', manual: false, note: `本月已花 $${spent.toFixed(2)} · 剩 $${remaining.toFixed(2)} / $${grant} · 到期 ${cfg.expiry || '-'}`,
        windows: [{ key: 'credits', label: 'API 额度', usedPercent: grant > 0 ? Math.min(100, Math.round(spent / grant * 100)) : 0, resetsAt: null }] };
    } catch (e) {
      // 落回手动余额，只显示状态码不带 key
      return { ...base, state: 'ok', note: `自动查询失败（${e.message}），显示手动余额 $${Number(cfg.manualBalance ?? grant).toFixed(2)} · 到期 ${cfg.expiry || '-'}`,
        windows: [{ key: 'credits', label: 'API 额度（手动）', usedPercent: grant > 0 ? Math.min(100, Math.round((1 - (Number(cfg.manualBalance ?? grant)) / grant) * 100)) : 0, resetsAt: null }] };
    }
  }
  const balance = Number(cfg?.manualBalance ?? grant);
  return { ...base, state: 'ok', error: cfg?.wrongKey || null, note: `手动余额 $${balance.toFixed(2)} / $${grant} · 到期 ${cfg?.expiry || '-'}`,
    windows: [{ key: 'credits', label: 'API 额度（手动）', usedPercent: grant > 0 ? Math.max(0, Math.min(100, Math.round((1 - balance / grant) * 100))) : 0, resetsAt: null }] };
}
async function fetchCredits(settings, fetchImpl = fetch) {
  const c = settings?.credits || {};
  // key 填错格子时按前缀自动归位：sk-admin- 是 OpenAI，sk-ant-admin 是 Anthropic
  const oai = { ...(c.openai || {}) }, ant = { ...(c.claude || {}) };
  const isOai = k => /^sk-admin-/.test(k || ''), isAnt = k => /^sk-ant-admin/.test(k || '');
  if (isOai(ant.adminKey)) { if (!oai.adminKey) oai.adminKey = ant.adminKey; ant.adminKey = ''; ant.wrongKey = 'Claude 格子里填的是 OpenAI 的管理员 key（已拿去查 OpenAI）；Claude 要填 sk-ant-admin01- 开头的'; }
  if (isAnt(oai.adminKey)) { if (!ant.adminKey) ant.adminKey = oai.adminKey; oai.adminKey = ''; oai.wrongKey = 'OpenAI 格子里填的是 Anthropic 的管理员 key（已拿去查 Claude）'; }
  return Promise.all([
    creditSnapshot('openai-credits', 'OpenAI API 额度', oai, k => fetchOpenAiSpend(k, fetchImpl)),
    creditSnapshot('claude-credits', 'Claude API 额度', ant, k => fetchAnthropicSpend(k, fetchImpl))
  ]);
}
// 报告用：最近 N 天的 API 花费（需要管理员 key；官方按天汇总，所以是近似值）
async function apiSpend(settings, days = 1, fetchImpl = fetch, now = Date.now()) {
  const c = settings?.credits || {};
  const keys = [c.openai?.adminKey, c.claude?.adminKey].filter(Boolean);
  const oaiKey = keys.find(k => /^sk-admin-/.test(k)), antKey = keys.find(k => /^sk-ant-admin/.test(k));
  const out = [];
  const start = Math.floor((now - days * 86400e3) / 1000), limit = days + 1;
  if (oaiKey) {
    try {
      const r = await fetchImpl(`https://api.openai.com/v1/organization/costs?start_time=${start}&bucket_width=1d&limit=${limit}`, { headers: { authorization: `Bearer ${oaiKey}` } });
      if (!r.ok) throw new Error(String(r.status));
      out.push({ name: 'OpenAI API', amount: parseOpenAiCosts(await r.json()), note: '官方花费报表，按天汇总（估算，边界按自然日）' });
    } catch (e) { out.push({ name: 'OpenAI API', amount: null, note: `查询失败（${e.message}）` }); }
  } else out.push({ name: 'OpenAI API', amount: null, note: '没填 OpenAI 管理员 key，查不到' });
  if (antKey) {
    try {
      const iso = new Date(start * 1000).toISOString().replace(/\.\d+Z$/, 'Z');
      const r = await fetchImpl(`https://api.anthropic.com/v1/organizations/cost_report?starting_at=${encodeURIComponent(iso)}&bucket_width=1d&limit=${limit}`, { headers: { 'x-api-key': antKey, 'anthropic-version': '2023-06-01' } });
      if (!r.ok) throw new Error(String(r.status));
      out.push({ name: 'Claude API', amount: parseAnthropicCosts(await r.json()), note: '官方花费报表，按天汇总' });
    } catch (e) { out.push({ name: 'Claude API', amount: null, note: `查询失败（${e.message}）` }); }
  } else out.push({ name: 'Claude API', amount: null, note: '没有 Anthropic 管理员 key（个人账号开不了），查不到；去 Console 看' });
  return out;
}
module.exports = { apiSpend, fetchCredits, parseOpenAiCosts, parseAnthropicCosts, monthStartUnix };
