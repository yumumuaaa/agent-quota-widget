'use strict';
// 只读扫本机会话日志，抽出每次模型调用的 token：Claude Code（~/.claude/projects）和 Codex（CODEX_HOME/sessions）。
// 增量：每个文件记住读到的字节位置，下次只读新增部分。结果按天追加到 events/YYYY-MM-DD.jsonl。
// 可单独作为低优先级子进程跑：node usage-scan.js <dataDir>
const fs = require('fs');
const os = require('os');
const path = require('path');
const readline = require('readline');
const zlib = require('zlib');
const KEEP_RAW_DAYS = 2, KEEP_DAYS = 40; // 两天前的按天 gzip 归档，40 天前删除

const KEEP_DAYS_FOR_LOOKBACK = 40;
const LOOKBACK_MS = KEEP_DAYS_FOR_LOOKBACK * 86400e3; // 第一次回溯 40 天（和保留期一致）

function listJsonl(dir, sinceMs, out = [], only = null) {
  let ents; try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of ents) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) listJsonl(p, sinceMs, out, only);
    else if (e.name.endsWith('.jsonl') && (!only || e.name === only)) { try { const st = fs.statSync(p); if (st.mtimeMs >= sinceMs) out.push({ p, size: st.size }); } catch { /* ignore */ } }
  }
  return out;
}
function sources(home = os.homedir()) {
  const list = [{ kind: 'claude', label: 'Claude Code', dir: path.join(home, '.claude', 'projects') }];
  const codexHome = process.env.CODEX_HOME || path.join(home, '.codex');
  list.push({ kind: 'codex', label: 'Codex', dir: path.join(codexHome, 'sessions') });
  list.push({ kind: 'codex', label: 'Codex', dir: path.join(codexHome, 'archived_sessions') });
  const profiles = process.env.AGENT_PROFILES_DIR || path.join(home, '.agent_profiles');
  try {
    for (const n of fs.readdirSync(profiles)) if (/^codex/i.test(n)) list.push({ kind: 'codex', label: `Codex (${n})`, dir: path.join(profiles, n, 'sessions') });
  } catch { /* 没有多配置 */ }
  // Antigravity：每个会话 brain/<会话id>/.system_generated/logs/transcript.jsonl；子 Agent 是独立会话，各算各的，不会重复
  const ag = (label, d) => list.push({ kind: 'antigravity', label, dir: d, only: 'transcript.jsonl' });
  ag('Antigravity IDE', path.join(home, '.gemini', 'antigravity', 'brain'));
  ag('Antigravity CLI', path.join(home, '.gemini', 'antigravity-cli', 'brain'));
  try {
    for (const n of fs.readdirSync(profiles)) if (/^agy\d+$/.test(n)) {
      const tag = 'AG' + n.slice(3);
      ag(`Antigravity CLI · ${tag}`, path.join(profiles, n, '.gemini', 'antigravity-cli', 'brain'));
      ag(`Antigravity IDE · ${tag}`, path.join(profiles, n, '.gemini', 'antigravity', 'brain'));
    }
  } catch { /* 没有多账号 */ }
  if (process.env.AQW_ONLY) return list.filter(s => s.kind === process.env.AQW_ONLY);
  return list;
}

// Claude：assistant 行带 message.usage；同一条消息流式会写多行，报告里按 id 去重取最后一条
function claudeEvent(line) {
  if (!line.includes('"usage"') || !line.includes('"assistant"')) return null;
  let j; try { j = JSON.parse(line); } catch { return null; }
  const m = j.message, u = m?.usage;
  if (j.type !== 'assistant' || !u || !m.model || m.model === '<synthetic>') return null;
  return { t: Date.parse(j.timestamp), id: m.id || j.uuid, model: m.model, billing: '订阅',
    in: u.input_tokens || 0, cacheRead: u.cache_read_input_tokens || 0, cacheWrite: u.cache_creation_input_tokens || 0, out: u.output_tokens || 0 };
}
// Codex：token_count 事件的 last_token_usage 是一次响应；模型取同文件最近的 turn_context
function codexEvent(line, st) {
  if (line.includes('"session_meta"')) {
    try { const p = JSON.parse(line).payload; if (p?.creator_account_id) st.account = String(p.creator_account_id).slice(-6); } catch { /* ignore */ }
    return null;
  }
  if (line.includes('"turn_context"')) {
    try { const j = JSON.parse(line); if (j.payload?.model) st.model = j.payload.model; } catch { /* ignore */ }
    return null;
  }
  if (!line.includes('"token_count"')) return null;
  let j; try { j = JSON.parse(line); } catch { return null; }
  const info = j.payload?.info; if (!info?.last_token_usage) return null;
  const total = info.total_token_usage?.total_tokens;
  if (total != null && total === st.total) return null; // 重复上报
  st.total = total;
  const u = info.last_token_usage;
  // 有 rate_limits.plan_type = 订阅额度；没有 = API key 计费
  const plan = j.payload?.rate_limits?.plan_type || null;
  const t = Date.parse(j.timestamp);
  return { t, id: `cx${t}|${total}`, model: st.model || 'codex', billing: plan ? `订阅 ${plan}` : 'API key', account: st.account || null, in: Math.max(0, (u.input_tokens || 0) - (u.cached_input_tokens || 0)),
    cacheRead: u.cached_input_tokens || 0, cacheWrite: u.cache_write_input_tokens || 0, out: u.output_tokens || 0 };
}

// Antigravity：PLANNER_RESPONSE 步骤自带 input_tokens（不含缓存）/ cache_read_tokens / output_tokens
function agyEvent(line, conv) {
  if (!line.includes('PLANNER_RESPONSE')) return null;
  let j; try { j = JSON.parse(line); } catch { return null; }
  if (j.type !== 'PLANNER_RESPONSE' || j.input_tokens == null) return null;
  return { t: Date.parse(j.created_at), id: `${conv}|${j.step_index}`, model: j.model || 'unknown', billing: '订阅',
    in: j.input_tokens || 0, cacheRead: j.cache_read_tokens || 0, cacheWrite: 0, out: j.output_tokens || 0 };
}
async function scanFile(f, src, st, sinceMs, emit) {
  if (st.offset > f.size) Object.assign(st, { offset: 0, total: null }); // 文件被重写
  if (st.offset === f.size) return;
  const stream = fs.createReadStream(f.p, { start: st.offset, end: f.size - 1, encoding: 'utf8', highWaterMark: 1 << 20 });
  const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });
  let consumed = st.offset;
  for await (const line of rl) {
    consumed += Buffer.byteLength(line, 'utf8') + 1;
    const ev = src.kind === 'claude' ? claudeEvent(line)
      : src.kind === 'antigravity' ? agyEvent(line, path.basename(path.resolve(f.p, '..', '..', '..')))
      : codexEvent(line, st);
    if (ev && Number.isFinite(ev.t) && ev.t >= sinceMs) emit({ src: src.label, ...ev });
  }
  st.offset = Math.min(consumed, f.size); // 末尾半行下次重读
}

async function scanAll(dataDir, { home, now = Date.now() } = {}) {
  const stateFile = path.join(dataDir, 'scan_state.json');
  let state; try { state = JSON.parse(fs.readFileSync(stateFile, 'utf8')); } catch { state = { files: {} }; }
  const first = !state.lastScan;
  const sinceMs = first ? now - LOOKBACK_MS : (state.lastScan - 3600e3);
  const evDir = path.join(dataDir, 'events'); fs.mkdirSync(evDir, { recursive: true });
  let buckets = {}, pending = 0, total = 0;
  const flush = () => {
    for (const [day, lines] of Object.entries(buckets)) fs.appendFileSync(path.join(evDir, `${day}.jsonl`), lines.join('\n') + '\n');
    buckets = {}; pending = 0;
  };
  // 回溯时数据量大：攒到 2 万条就落盘，内存占用封顶
  const emit = ev => { const day = new Date(ev.t).toISOString().slice(0, 10); (buckets[day] ||= []).push(JSON.stringify(ev)); total++; if (++pending >= 20000) flush(); };
  let files = 0;
  for (const src of sources(home)) {
    for (const f of listJsonl(src.dir, sinceMs, [], src.only)) {
      const st = state.files[f.p] ||= { offset: 0, total: null, model: null, account: null };
      await scanFile(f, src, st, sinceMs, emit);
      files++;
    }
  }
  flush();
  // 一周没动的文件不再记位置
  for (const [p] of Object.entries(state.files)) { try { if (fs.statSync(p).mtimeMs < now - 7 * 86400e3) delete state.files[p]; } catch { delete state.files[p]; } }
  archiveDays(evDir, now);
  archiveDays(path.join(dataDir, 'quota'), now);
  state.lastScan = now;
  fs.writeFileSync(stateFile, JSON.stringify(state));
  return { files, events: total };
}

// 按天文件：YYYY-MM-DD.jsonl，归档后是 .jsonl.gz
function archiveDays(dir, now = Date.now()) {
  let names; try { names = fs.readdirSync(dir); } catch { return; }
  for (const n of names) {
    const m = /^(\d{4}-\d{2}-\d{2})\.jsonl(\.gz)?$/.exec(n); if (!m) continue;
    const age = now - Date.parse(m[1] + 'T00:00:00Z');
    const p = path.join(dir, n);
    try {
      if (age > KEEP_DAYS * 86400e3) fs.unlinkSync(p);
      else if (!m[2] && age > (KEEP_RAW_DAYS + 1) * 86400e3) {
        let old = Buffer.alloc(0); try { old = zlib.gunzipSync(fs.readFileSync(p + '.gz')); } catch { /* 还没归档过 */ }
        fs.writeFileSync(p + '.gz', zlib.gzipSync(Buffer.concat([old, fs.readFileSync(p)]))); fs.unlinkSync(p);
      }
    } catch { /* ignore */ }
  }
}
function readDayLines(dir, fromMs, toMs) {
  const out = [];
  for (let d = fromMs - 86400e3; d <= toMs + 86400e3; d += 86400e3) {
    const base = path.join(dir, `${new Date(d).toISOString().slice(0, 10)}.jsonl`);
    for (const read of [() => zlib.gunzipSync(fs.readFileSync(base + '.gz')).toString('utf8'), () => fs.readFileSync(base, 'utf8')]) {
      let txt = null; try { txt = read(); } catch { /* 没有 */ }
      if (txt) for (const l of txt.split('\n')) if (l) out.push(l);
    }
  }
  return out;
}
function readEvents(dataDir, fromMs, toMs) {
  const out = [];
  for (const l of readDayLines(path.join(dataDir, 'events'), fromMs, toMs)) { try { const e = JSON.parse(l); if (e.t >= fromMs && e.t < toMs) out.push(e); } catch { /* ignore */ } }
  // 同一条记录出现多次（Claude 流式多行、会话分叉复制历史）：按 id 去重取最后一条
  const byId = new Map(), rest = [];
  for (const e of out) if (e.id) byId.set(e.src + e.id, e); else rest.push(e);
  return rest.concat([...byId.values()]).sort((a, b) => a.t - b.t);
}

module.exports = { scanAll, readEvents, readDayLines, archiveDays, claudeEvent, codexEvent, agyEvent };

if (require.main === module) {
  try { os.setPriority(os.constants.priority.PRIORITY_LOW); } catch { /* ignore */ }
  scanAll(process.argv[2]).then(r => { process.stdout.write(JSON.stringify(r)); }, e => { process.stderr.write(e.message); process.exit(1); });
}
