'use strict';
const settingsEl = document.getElementById('settings');
const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function countdown(resetsAt) {
  if (!resetsAt) return '';
  const ms = resetsAt * 1000 - Date.now();
  if (ms <= 0) return '已重置';
  const m = Math.floor(ms / 60000), d = Math.floor(m / 1440), h = Math.floor(m % 1440 / 60), mm = m % 60;
  const when = new Date(resetsAt * 1000);
  const clock = `${when.getMonth() + 1}/${when.getDate()} ${String(when.getHours()).padStart(2, '0')}:${String(when.getMinutes()).padStart(2, '0')}`;
  return `${d ? d + '天' : ''}${h}时${mm}分 · ${clock}`;
}
// 每个来源一个小球：颜色用它的 logo 色，球心显示剩余 %（取最紧的那个窗口），详情放悬停提示
const STYLE = {
  'claude': ['#F2B33D', 'Claude'],
  'codex': ['#F5F5F5', 'Codex'],
  'grok': ['#9FA8DA', 'Grok'],
  'antigravity-agy1': ['#4285F4', 'AG1'],
  'antigravity-agy2': ['#34A853', 'AG2'],
  'antigravity-agy3': ['#EA4335', 'AG3'],
  'antigravity': ['#4285F4', 'AG'],
  'muse': ['#B388FF', 'Muse'],
  'openai-credits': ['#10A37F', 'OAI $'],
  'claude-credits': ['#D97757', 'Claude $']
};
const CONSOLE_TIP = { 'claude-credits': '打开 Claude Console 账单页', 'openai-credits': '打开 OpenAI 账单页' };
function ball(r) {
  const [color, label] = STYLE[r.provider] || ['#9E9E9E', r.name];
  const wins = r.windows || [];
  const used = wins.length ? Math.max(...wins.map(w => w.usedPercent)) : null;
  const left = used == null ? null : 100 - used;
  const C = 2 * Math.PI * 19, dash = left == null ? 0 : C * left / 100;
  const ring = left == null ? '#555' : left <= 10 ? '#ef5350' : color;
  const tip = [r.name + (r.plan ? ' · ' + r.plan : '')]
    .concat(wins.map(w => `${w.label}：剩 ${100 - w.usedPercent}%` +
      (w.perHour != null ? ` · 每小时用 ${w.perHour}%` : ' · 每小时用量统计中') +
      (w.resetsAt ? `\n    重置：${countdown(w.resetsAt).replace(' · ', ' 后，')}` : '')))
    .concat(r.note ? [r.note] : []).concat(r.error ? ['⚠ ' + r.error] : []).join('\n');
  return `<div class="ball" data-p="${esc(r.provider)}" data-c="${esc(color)}" data-tip="${esc(tip)}">
    <svg width="46" height="46" viewBox="0 0 46 46">
      <circle cx="23" cy="23" r="19" fill="${color}1a" stroke="rgba(255,255,255,.10)" stroke-width="4"/>
      <circle cx="23" cy="23" r="19" fill="none" stroke="${ring}" stroke-width="4" stroke-linecap="round"
        stroke-dasharray="${dash} ${C}" transform="rotate(-90 23 23)"/>
    </svg>
    <span class="num" style="color:${left == null ? '#888' : '#eee'}">${left == null ? (r.unknown ? '?' : '!') : left}</span>
    <span class="lab" style="color:${color}">${esc(label)}</span>${CONSOLE_TIP[r.provider] ? `<button class="go" data-p="${r.provider}" title="${CONSOLE_TIP[r.provider]}">↗</button>` : ''}</div>`;
}
function fit() {
  const bar = document.getElementById('bar').getBoundingClientRect();
  const st = settingsEl.hidden ? null : settingsEl.getBoundingClientRect();
  const w = Math.ceil(Math.max(bar.width, st ? st.width : 0)) + 4;
  const h = Math.ceil(st ? st.bottom : bar.height) + 4;
  window.widget.resize(w, h);
}
function render({ rows, updatedAt }) {
  document.getElementById('balls').innerHTML = rows.map(ball).join('');
  updatedText = new Date(updatedAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' }) + ' 更新';
  fit();
}
let last = null, updatedText = '';
window.widget.onRows(d => { last = d; render(d); });
setInterval(() => { if (last) render(last); }, 30000); // 倒计时自动走
document.getElementById('balls').addEventListener('click', e => { const b = e.target.closest('.go'); if (b) window.widget.openConsole(b.dataset.p); });
// 悬停：交给主进程弹出自绘提示窗
const ballsEl = document.getElementById('balls');
ballsEl.addEventListener('mouseover', e => {
  const b = e.target.closest('.ball'); if (!b || e.target.closest('.go')) return;
  if (b === ballsEl._hover) return; ballsEl._hover = b;
  const r = b.getBoundingClientRect();
  window.widget.showTip({ provider: b.dataset.p, color: b.dataset.c, quota: b.dataset.tip, updated: updatedText, rect: { x: r.left, y: r.top, w: r.width, h: r.height } });
});
ballsEl.addEventListener('mouseout', e => {
  const b = e.target.closest('.ball'); if (!b || (e.relatedTarget && b.contains(e.relatedTarget))) return;
  ballsEl._hover = null; window.widget.hideTip();
});
$('btn-refresh').onclick = () => window.widget.refresh();
$('btn-report').onclick = () => window.widget.openReport();
$('btn-hide').onclick = () => window.widget.hide();
$('btn-settings').onclick = async () => {
  if (!settingsEl.hidden) { settingsEl.hidden = true; return; }
  const s = await window.widget.getSettings();
  $('m-used').value = s.muse.usedPercent;
  $('m-reset').value = s.muse.resetAt || '';
  $('m-extra-used').value = s.muse.extraUsedPercent;
  $('m-extra-note').value = s.muse.extraNote || '';
  $('k-alive').checked = !!s.claudeKeepAlive;
  $('api-logs').value = s.apiLogDirs || '';
  $('o-grant').value = s.credits.openai.grant;
  $('o-balance').value = s.credits.openai.manualBalance;
  $('o-expiry').value = s.credits.openai.expiry;
  $('o-key').value = s.credits.openai.adminKey || '';
  $('c-grant').value = s.credits.claude.grant;
  $('c-balance').value = s.credits.claude.manualBalance;
  $('c-expiry').value = s.credits.claude.expiry;
  $('c-key').value = s.credits.claude.adminKey || '';
  settingsEl.hidden = false;
  fit();
};
$('btn-cancel').onclick = () => { settingsEl.hidden = true; fit(); };
$('btn-save').onclick = async () => {
  await window.widget.saveSettings({
    claudeKeepAlive: $('k-alive').checked,
    apiLogDirs: $('api-logs').value.trim(),
    muse: { usedPercent: Number($('m-used').value), resetAt: $('m-reset').value,
      extraUsedPercent: Number($('m-extra-used').value), extraNote: $('m-extra-note').value },
    credits: {
      openai: { grant: Number($('o-grant').value), manualBalance: Number($('o-balance').value),
        expiry: $('o-expiry').value, adminKey: $('o-key').value.trim() },
      claude: { grant: Number($('c-grant').value), manualBalance: Number($('c-balance').value),
        expiry: $('c-expiry').value, adminKey: $('c-key').value.trim() }
    }
  });
  settingsEl.hidden = true;
  fit();
};
