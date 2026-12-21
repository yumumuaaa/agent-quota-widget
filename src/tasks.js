'use strict';
// 悬停时看“后台在跑什么”：只读扫最近有动静的本机会话日志，取出工作目录、任务第一句、模型。
// 进行中 = 最近 5 分钟还在写；最近 = 1 小时内。每家最多列 6 条，只读文件头尾，开销很小。
const fs = require('fs');
const os = require('os');
const path = require('path');

const ACTIVE_MS = 5 * 60e3, RECENT_MS = 60 * 60e3, MAX_ITEMS = 6;
const HEAD_BYTES = 512 * 1024, TAIL_BYTES = 128 * 1024;

function recentFiles(dir, match, sinceMs, out = []) {
  let ents; try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of ents) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      recentFiles(p, match, sinceMs, out);
    } else if (match(e.name, p)) {
      try { const st = fs.statSync(p); if (st.mtimeMs >= sinceMs) out.push({ p, mtime: st.mtimeMs, size: st.size }); } catch { /* ignore */ }
    }
  }
  return out;
}
function readSlice(p, start, len) {
  const fd = fs.openSync(p, 'r');
  try { const buf = Buffer.alloc(len); const n = fs.readSync(fd, buf, 0, len, start); return buf.subarray(0, n).toString('utf8'); } finally { fs.closeSync(fd); }
}
function headLines(f) { return readSlice(f.p, 0, Math.min(f.size, HEAD_BYTES)).split('\n').slice(0, -1); }
function tailLines(f) { const s = Math.max(0, f.size - TAIL_BYTES); return readSlice(f.p, s, f.size - s).split('\n').slice(s ? 1 : 0); }
const parse = l => { try { return JSON.parse(l); } catch { return null; } };
// 任务标题：取第一句真正的请求，去掉系统注入，压成一行
function oneLine(s, max = 36) {
  let t = String(s || '');
  // 项目线程转来的消息：取协调者写的 <note> 摘要，其次取用户原话
  const note = /<note>([\s\S]*?)<\/note>/.exec(t) || /<cited[^>]*author="user"[^>]*>([\s\S]*?)<\/cited>/.exec(t);
  if (note) t = note[1];
  t = t.replace(/<[^>]{0,400}>/g, ' ').replace(/\s+/g, ' ').trim();
  return t.length > max ? t.slice(0, max) + '…' : t;
}
const SKIP = /^(# AGENTS\.md|<environment_context|<INSTRUCTIONS|<user_instructions|<system-reminder|<command-|<local-command|Caveat:|\[Request interrupted)/;

function codexTask(f) {
  let cwd = '', kind = '', title = '', model = '', sub = false;
  for (const l of headLines(f)) {
    if (title && cwd && model) break;
    if (l.includes('"session_meta"')) {
      const p = parse(l)?.payload; if (p) { cwd ||= p.cwd || ''; kind ||= p.originator || ''; sub = sub || p.thread_source === 'subagent'; }
    } else if (!model && l.includes('"turn_context"')) model = parse(l)?.payload?.model || '';
    else if (!title && l.includes('"role":"user"')) {
      const c = parse(l)?.payload?.content;
      const txt = Array.isArray(c) ? c.map(x => x.text || '').join(' ') : '';
      if (txt && !SKIP.test(txt.trim())) title = oneLine(txt);
    }
  }
  for (const l of tailLines(f).reverse()) if (l.includes('"turn_context"')) { model = parse(l)?.payload?.model || model; break; }
  const how = /exec/.test(kind) ? '命令行' : /desktop|gui|vscode/i.test(kind) ? '桌面' : kind ? '终端' : '';
  return { title: title || '（还没读到任务内容）', cwd, model, how: sub ? `${how}·子任务` : how };
}
function claudeTask(f) {
  let cwd = '', title = '', how = '';
  for (const l of headLines(f)) {
    if (!l.includes('"type":"user"')) continue;
    const j = parse(l); if (!j) continue;
    cwd ||= j.cwd || ''; how ||= j.entrypoint || '';
    const c = j.message?.content;
    const txt = typeof c === 'string' ? c : Array.isArray(c) ? c.filter(x => x.type === 'text').map(x => x.text).join(' ') : '';
    if (txt && !SKIP.test(txt.trim())) { title = oneLine(txt); break; }
  }
  let model = '';
  for (const l of tailLines(f).reverse()) if (l.includes('"model"') && l.includes('"assistant"')) { model = parse(l)?.message?.model || ''; if (model) break; }
  const sub = f.p.includes(`${path.sep}subagents${path.sep}`);
  const kind = /desktop/.test(how) ? '桌面' : /sdk/.test(how) ? 'SDK' : how === 'cli' ? '命令行' : how;
  return { title: title || '（还没读到任务内容）', cwd, model, how: sub ? `${kind}·子 Agent` : kind };
}
function agyTask(f) {
  let title = '', model = '';
  for (const l of headLines(f)) {
    if (!title && l.includes('USER_INPUT')) {
      const j = parse(l); const m = /<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/.exec(j?.content || '');
      title = oneLine(m ? m[1] : j?.content);
    }
    if (!model && l.includes('PLANNER_RESPONSE')) model = parse(l)?.model || '';
    if (title && model) break;
  }
  for (const l of tailLines(f).reverse()) if (l.includes('PLANNER_RESPONSE')) { model = parse(l)?.model || model; break; }
  return { title: title || '（还没读到任务内容）', cwd: '', model, how: '' };
}
// 自定义 API 任务日志（例如自己写的 Agent SDK 小工具每次会话写一份 .md）：标题取「## 任务」下面第一行
function mdTask(f) {
  const lines = readSlice(f.p, 0, Math.min(f.size, 64 * 1024)).split('\n');
  let title = '', model = '';
  const i = lines.findIndex(l => /^#+\s*任务/.test(l));
  for (let k = i >= 0 ? i + 1 : 0; k < lines.length; k++) { const t = lines[k].trim(); if (t && !t.startsWith('#')) { title = oneLine(t); break; } }
  const m = /模型\s+([\w.-]+)/.exec(lines.slice(0, 10).join('\n')); if (m) model = m[1];
  return { title: title || path.basename(f.p), cwd: '', model, how: '脚本' };
}

// 正在运行的 codex 进程的启动时间（毫秒）。codex exec 跑长命令时会十几分钟不写日志，
// 所以日志文件名里的启动时间能对上一个活着的进程，也算正在跑。
function liveCodexStarts() {
  if (process.platform !== 'win32') return [];
  try {
    const out = require('child_process').execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      "Get-CimInstance Win32_Process -Filter \"Name='codex.exe'\" | ForEach-Object { [DateTimeOffset]::new($_.CreationDate).ToUnixTimeMilliseconds() }"],
      { encoding: 'utf8', windowsHide: true, timeout: 20e3 });
    return out.split(/\s+/).map(Number).filter(Boolean);
  } catch { return []; }
}
function rolloutStart(p) {
  const m = /rollout-(\d{4})-(\d{2})-(\d{2})T(\d{2})-(\d{2})-(\d{2})/.exec(path.basename(p));
  return m ? new Date(+m[1], m[2] - 1, +m[3], +m[4], +m[5], +m[6]).getTime() : 0;
}
let LIVE = [];
const isLive = f => { const t = rolloutStart(f.p); return !!t && LIVE.some(s => Math.abs(s - t) <= 15e3); };

// 每个会话的开始时间和 token 消耗：按字节偏移增量读，结果存在缓存文件里，下一轮只读新增部分
let CACHE = {};
const zero = () => ({ in: 0, cache: 0, cw: 0, out: 0 }); // cache = 缓存读，cw = 缓存写
function accLine(kind, c, l) {
  if (kind === 'claude') {
    if (!l.includes('"usage"') || !l.includes('"assistant"')) return;
    const j = parse(l); const m = j?.message; const u = m?.usage; if (!u) return;
    if (m.id && m.id === c.last) return; c.last = m.id;
    c.tok.in += u.input_tokens || 0; c.tok.cache += u.cache_read_input_tokens || 0; c.tok.cw += u.cache_creation_input_tokens || 0; c.tok.out += u.output_tokens || 0;
  } else if (kind === 'codex') {
    if (!l.includes('"token_count"')) return;
    const u = parse(l)?.payload?.info?.total_token_usage; if (!u) return;
    // 累计值，取最新一条
    c.tok = { in: (u.input_tokens || 0) - (u.cached_input_tokens || 0), cache: u.cached_input_tokens || 0, cw: 0, out: u.output_tokens || 0 };
  } else if (kind === 'agy') {
    if (!l.includes('PLANNER_RESPONSE')) return;
    const j = parse(l); if (!j) return;
    const id = j.step_index; if (id != null && id === c.last) return; c.last = id;
    c.tok.in += j.input_tokens || 0; c.tok.cache += j.cache_read_tokens || 0; c.tok.out += j.output_tokens || 0;
  }
}
function usageOf(f, kind) {
  let c = CACHE[f.p];
  if (!c || f.size < c.off) c = CACHE[f.p] = { off: 0, start: 0, tok: zero(), last: null };
  c.seen = Date.now();
  if (f.size > c.off) {
    const fd = fs.openSync(f.p, 'r');
    try {
      const CH = 4 << 20; let pos = c.off, rest = '';
      while (pos < f.size) {
        const buf = Buffer.alloc(Math.min(CH, f.size - pos)); const n = fs.readSync(fd, buf, 0, buf.length, pos); if (!n) break; pos += n;
        const lines = (rest + buf.subarray(0, n).toString('utf8')).split('\n'); rest = lines.pop();
        for (const l of lines) {
          // Windows 上正在写的文件，修改时间会停在打开那一刻，所以以记录里的时间为准
          const m = /"(?:timestamp|created_at)":"([^"]+)"/.exec(l);
          if (m) { const t = Date.parse(m[1]); if (Number.isFinite(t)) { if (!c.start) c.start = t; if (t > (c.lastTs || 0)) c.lastTs = t; } }
          if (kind) accLine(kind, c, l);
        }
      }
      c.off = pos - Buffer.byteLength(rest);
    } finally { fs.closeSync(fd); }
  }
  return { start: rolloutStart(f.p) || c.start || f.mtime, last: Math.max(f.mtime, c.lastTs || 0), tok: c.tok };
}

function collect(sources, now) {
  const items = [];
  for (const s of sources) {
    for (const f of recentFiles(s.dir, s.match, now - 6 * RECENT_MS)) {
      const live = isLive(f);
      try {
        const u = usageOf(f, s.kind);
        if (!live && u.last < now - RECENT_MS) continue;
        items.push({ ...s.read(f), label: s.label, mtime: u.last, start: u.start, tok: { ...u.tok }, active: live || now - u.last <= ACTIVE_MS });
      } catch { /* 读不了就跳过 */ }
    }
  }
  items.sort((a, b) => b.mtime - a.mtime);
  // 同一个任务的主会话和子任务合成一行：时长取最早开始到最晚动静，消耗相加
  const groups = [];
  for (const i of items) {
    // 子任务结束了、主任务还在跑，就算整组在跑
    const g = groups.find(x => x.label === i.label && x.title === i.title && x.cwd === i.cwd);
    if (g) {
      g.n++; g.active = g.active || i.active; g.start = Math.min(g.start, i.start); g.mtime = Math.max(g.mtime, i.mtime);
      for (const k of ['in', 'cache', 'cw', 'out']) g.tok[k] += i.tok[k];
    } else groups.push({ ...i, how: i.how.replace(/·子(任务| Agent)$/, ''), n: 1 });
  }
  const live = groups.filter(i => i.active), done = groups.filter(i => !i.active);
  // 已结束的消耗合并成一行
  const endedTok = zero(); let endedMs = 0;
  for (const i of done) { for (const k of ['in', 'cache', 'cw', 'out']) endedTok[k] += i.tok[k]; endedMs += Math.max(0, i.mtime - i.start); }
  return { active: live.length, ended: done.length, items: live.slice(0, MAX_ITEMS), past: done.slice(0, MAX_ITEMS), endedTok, endedMs };
}

// 返回 { provider: {active, recent, items} }，provider 和悬浮球一一对应
function scanTasks({ home = os.homedir(), apiLogDirs = [], now = Date.now(), liveStarts = liveCodexStarts() } = {}) {
  LIVE = liveStarts;
  const codexHome = process.env.CODEX_HOME || path.join(home, '.codex');
  const profiles = process.env.AGENT_PROFILES_DIR || path.join(home, '.agent_profiles');
  const jsonl = n => n.endsWith('.jsonl');
  const transcript = (n, p) => n === 'transcript.jsonl' && p.includes('.system_generated');
  const out = {};
  out.claude = collect([{ label: 'Claude Code', dir: path.join(home, '.claude', 'projects'), match: jsonl, read: claudeTask, kind: 'claude' }], now);
  // Codex 按 YYYY/MM/DD 分目录，只看今天和昨天（本地日期和 UTC 都算上），不去扫几千个旧文件
  const dayDirs = root => {
    const set = new Set();
    for (const t of [now, now - 86400e3]) {
      const d = new Date(t);
      set.add(path.join(root, String(d.getFullYear()), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0')));
      set.add(path.join(root, String(d.getUTCFullYear()), String(d.getUTCMonth() + 1).padStart(2, '0'), String(d.getUTCDate()).padStart(2, '0')));
    }
    return [...set];
  };
  const codexSrc = (label, root) => dayDirs(root).map(dir => ({ label, dir, match: jsonl, read: codexTask, kind: 'codex' }));
  out.codex = collect(codexSrc('Codex', path.join(codexHome, 'sessions')), now);
  let names = []; try { names = fs.readdirSync(profiles); } catch { /* 没有多配置 */ }
  // codex_api 之类的 API key 配置算 OpenAI API 的任务
  const oaiSources = names.filter(n => /^codex/i.test(n)).flatMap(n => codexSrc(`Codex（${n}）`, path.join(profiles, n, 'sessions')));
  out['openai-credits'] = collect(oaiSources, now);
  const agySources = [
    { label: 'IDE', dir: path.join(home, '.gemini', 'antigravity', 'brain'), match: transcript, read: agyTask, kind: 'agy', provider: 'antigravity-agy1' },
    { label: 'CLI', dir: path.join(home, '.gemini', 'antigravity-cli', 'brain'), match: transcript, read: agyTask, kind: 'agy', provider: 'antigravity-agy1' }
  ];
  for (const n of names.filter(x => /^agy\d+$/.test(x))) {
    for (const sub of ['antigravity-cli', 'antigravity']) agySources.push({ label: sub.endsWith('cli') ? 'CLI' : 'IDE', dir: path.join(profiles, n, '.gemini', sub, 'brain'), match: transcript, read: agyTask, kind: 'agy', provider: `antigravity-${n}` });
  }
  // 默认目录的 IDE/CLI 会话分不出账号，放在“Antigravity”总球（没有多账号时）或第一个账号球上
  const byProv = {};
  for (const s of agySources) (byProv[s.provider] ||= []).push(s);
  for (const [p, list] of Object.entries(byProv)) out[p] = collect(list, now);
  out.antigravity = out['antigravity-agy1'];
  out['claude-credits'] = collect(apiLogDirs.filter(Boolean).map(d => ({ label: 'API 脚本', dir: d, match: n => /\.(md|jsonl)$/.test(n) && n !== 'latest.md', read: f => f.p.endsWith('.md') ? mdTask(f) : { title: path.basename(f.p), cwd: '', model: '', how: '脚本' } })), now);
  return out;
}

function ago(ms) { const m = Math.round(ms / 60e3); return m < 1 ? '刚刚' : m < 60 ? `${m} 分钟前` : `${Math.round(m / 60)} 小时前`; }
function dur(ms) { const m = Math.max(1, Math.round(ms / 60e3)); return m < 60 ? `${m} 分钟` : `${Math.floor(m / 60)} 小时 ${m % 60} 分`; }
function fmtTok(n) { return n >= 1e9 ? (n / 1e9).toFixed(2) + 'B' : n >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : n >= 1e3 ? Math.round(n / 1e3) + 'K' : String(n); }
function cost(t) {
  const total = t.in + t.cache + t.out;
  if (!total) return '消耗 无记录';
  return `消耗 ${fmtTok(total)} token（输入 ${fmtTok(t.in)} · 缓存 ${fmtTok(t.cache)} · 输出 ${fmtTok(t.out)}）`;
}
// 拼成悬停文字（中文）：正在运行 / 过去 1 小时结束的 分开列
function tasksText(t, now = Date.now()) {
  if (!t || (!t.active && !t.ended)) return '后台任务：没有正在跑的，过去 1 小时也没有';
  const row = (i, live) => {
    const where = i.cwd ? path.basename(i.cwd) : '';
    const meta = [i.how, where, i.model].filter(Boolean).join(' · ');
    const time = live ? `已运行 ${dur(now - i.start)}` : `运行 ${dur(i.mtime - i.start)} · ${ago(now - i.mtime)}结束`;
    return `  ${live ? '●' : '○'} ${i.title}${i.n > 1 ? `（${i.n} 个会话）` : ''}\n     ${meta ? meta + '\n     ' : ''}${time}\n     ${cost(i.tok)}`;
  };
  const out = [`▶ 正在运行 ${t.active} 个`];
  out.push(...(t.active ? t.items.map(i => row(i, true)) : ['  （没有）']));
  if (t.ended) out.push(`■ 过去 1 小时结束 ${t.ended} 个${t.ended > t.past.length ? `（列最近 ${t.past.length} 个）` : ''}`, ...t.past.map(i => row(i, false)));
  return out.join('\n');
}
module.exports = { scanTasks, tasksText, dur, fmtTok, codexTask, claudeTask, agyTask, oneLine };

// 低优先级子进程入口：node tasks.js <apiLogDir;apiLogDir>，结果 JSON 打到 stdout
if (require.main === module) {
  try { os.setPriority(os.constants.priority.PRIORITY_LOW); } catch { /* ignore */ }
  const cacheFile = process.argv[3] ? path.join(process.argv[3], 'task_usage_cache2.json') : '';
  try { if (cacheFile) CACHE = JSON.parse(fs.readFileSync(cacheFile, 'utf8')); } catch { CACHE = {}; }
  const res = scanTasks({ apiLogDirs: (process.argv[2] || '').split(';') });
  // 只留最近 1 天用到的条目，缓存不会无限长
  for (const [k, v] of Object.entries(CACHE)) if (!v.seen || Date.now() - v.seen > 86400e3) delete CACHE[k];
  try { if (cacheFile) fs.writeFileSync(cacheFile, JSON.stringify(CACHE)); } catch { /* ignore */ }
  process.stdout.write(JSON.stringify(res));
}
