'use strict';
// 悬停提示窗：额度在上，下面分「正在运行」和「过去 1 小时结束」；运行时间和消耗高亮，已结束的消耗合并成一行
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
function dur(ms) { const m = Math.max(1, Math.round(ms / 60e3)); return m < 60 ? `${m} 分钟` : `${Math.floor(m / 60)} 小时 ${m % 60} 分`; }
function ago(ms) { const m = Math.round(ms / 60e3); return m < 1 ? '刚刚' : m < 60 ? `${m} 分钟前` : `${Math.round(m / 60)} 小时前`; }
function fmtTok(n) { return n >= 1e9 ? (n / 1e9).toFixed(2) + 'B' : n >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : n >= 1e3 ? Math.round(n / 1e3) + 'K' : String(n); }
const total = t => t.in + t.cache + (t.cw || 0) + t.out;
const split = t => `输入 ${fmtTok(t.in)} · 缓存读 ${fmtTok(t.cache)}${t.cw ? ` · 缓存写 ${fmtTok(t.cw)}` : ''} · 输出 ${fmtTok(t.out)}`;
// 缓存命中率 = 缓存读 ÷ 全部输入（普通输入 + 缓存读 + 缓存写）
function hit(t) { const inAll = t.in + t.cache + (t.cw || 0); return inAll ? `<span class="chip hit">缓存命中 ${(t.cache / inAll * 100).toFixed(t.cache / inAll > 0.995 ? 1 : 0)}%</span>` : ''; }
const base = p => String(p || '').split(/[\\/]/).pop();

function render({ quota, color, tasks, updated }) {
  const now = Date.now();
  const [first, ...rest] = String(quota || '').split('\n');
  let h = `<div class="head" style="color:${esc(color)}">${esc(first)}${updated ? `<span class="upd">${esc(updated)}</span>` : ''}</div>`;
  if (rest.length) h += `<div class="q">${esc(rest.join('\n'))}</div>`;
  const t = tasks;
  if (t) {
    h += `<div class="sec">▶ 正在运行 <span class="n">${t.active} 个</span></div>`;
    if (!t.active) h += '<div class="empty">没有</div>';
    for (const i of t.items) {
      const meta = [i.how, base(i.cwd), i.model].filter(Boolean).join(' · ');
      if (!i.tok) {
        h += `<div class="item"><div class="t"><span class="dot"></span>${esc(i.title)}${i.n > 1 ? ` <span class="sub">（${i.n} 个会话）</span>` : ''}</div>` +
          `<div class="meta">${esc([i.how, base(i.cwd), i.model].filter(Boolean).join(' · '))}</div>` +
          `<div class="chips"><span class="chip time">已运行 ${dur(now - i.start)}</span><span class="sub">消耗：拿不到（桌面版不在本机记录 token）</span></div></div>`;
        continue;
      }
      const tok = total(i.tok);
      h += `<div class="item"><div class="t"><span class="dot"></span>${esc(i.title)}${i.n > 1 ? ` <span class="sub">（${i.n} 个会话）</span>` : ''}</div>` +
        (meta ? `<div class="meta">${esc(meta)}</div>` : '') +
        `<div class="chips"><span class="chip time">已运行 ${dur(now - i.start)}</span>` +
        `<span class="chip cost">消耗 ${tok ? fmtTok(tok) + ' token' : '无记录'}</span>` + hit(i.tok) +
        (tok ? `<div class="sub">${split(i.tok)}${i.tokNote ? "（" + esc(i.tokNote) + "）" : ""}</div>` : '') + '</div></div>';
    }
    if (t.ended) {
      const et = t.endedTok || { in: 0, cache: 0, out: 0 };
      h += `<div class="sec">■ 过去 1 小时结束 <span class="n">${t.ended} 个</span></div>` +
        `<div class="sum"><span class="chip time">合计运行 ${dur(t.endedMs || 0)}</span>` +
        `<span class="chip cost">合计消耗 ${fmtTok(total(et))} token</span>${hit(et)}<div class="sub">${split(et)}${t.endedNA ? `；另有 ${t.endedNA} 个桌面版会话拿不到消耗` : ''}</div></div>`;
      for (const i of t.past) h += `<div class="done">○ ${esc(i.title.length > 24 ? i.title.slice(0, 24) + "…" : i.title)} · <b>${dur(i.mtime - i.start)}</b> · ${ago(now - i.mtime)}结束</div>`;
      if (t.ended > t.past.length) h += `<div class="sub">另有 ${t.ended - t.past.length} 个未列出</div>`;
    }
  }
  const el = document.getElementById('tip');
  el.innerHTML = h;
  // 提示窗隐藏时 requestAnimationFrame 不触发，所以同步量尺寸
  const r = el.getBoundingClientRect(); window.widget.tipSize(r.width + 2, r.height + 2);
}
window.widget.onTip(render);
