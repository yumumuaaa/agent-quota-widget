'use strict';
const path = require('path');
const fs = require('fs');
const { app, BrowserWindow, Menu, Tray, ipcMain, nativeImage, screen, safeStorage, shell } = require('electron');
// 球右上角 ↗：只认这两个固定地址，渲染层只传名字
const CONSOLES = {
  'claude-credits': 'https://platform.claude.com/settings/billing',
  'openai-credits': 'https://platform.openai.com/settings/organization/billing/overview'
};
const { fetchClaude, claudeKeepAlive } = require('./src/providers/claude');
const { fetchCodex } = require('./src/providers/codex');
const { fetchAntigravityProfiles } = require('./src/providers/antigravity');
const { fetchCredits } = require('./src/providers/credits');
const { fetchGrok } = require('./src/providers/grok');
const { museSnapshot } = require('./src/manual');
const { apiSpend } = require('./src/providers/credits');
const { buildReport, latestReport, appendQuotaLog } = require('./src/report');
const { execFile } = require('child_process');
const REPORT_EVERY_MS = 24 * 3600e3;
const TASKS_MS = 60e3;

const SIZE = { width: 520, height: 70 }; // 初始尺寸，渲染后按内容自动缩放
const REFRESH_MS = 2 * 60 * 1000; // 数据 2 分钟刷新一次；界面倒计时每 30 秒自己走

const DEFAULTS = {
  position: null,
  apiLogDirs: '',
  claudeKeepAlive: false,
  muse: { usedPercent: 0, resetAt: '', extraUsedPercent: 0, extraNote: '' },
  credits: {
    openai: { grant: 0, manualBalance: 0, expiry: '', adminKey: '' },
    claude: { grant: 0, manualBalance: 0, expiry: '', adminKey: '' }
  }
};

let win = null, tray = null, settings = structuredClone(DEFAULTS), settingsFile = null, timer = null;

function loadSettings() {
  settingsFile = path.join(app.getPath('userData'), 'settings.json');
  try {
    const saved = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
    settings = {
      ...structuredClone(DEFAULTS), ...saved,
      muse: { ...DEFAULTS.muse, ...(saved.muse || {}) },
      credits: {
        openai: { ...DEFAULTS.credits.openai, ...(saved.credits?.openai || {}) },
        claude: { ...DEFAULTS.credits.claude, ...(saved.credits?.claude || {}) }
      }
    };
    let migrated = false;
    for (const k of ['openai', 'claude']) {
      const c = settings.credits[k];
      if (c.adminKeyEnc) c.adminKey = dec(c.adminKeyEnc);
      else if (c.adminKey) migrated = true; // 旧版明文 key：读进来，下面立刻加密重写
      delete c.adminKeyEnc;
    }
    if (migrated) saveSettings();
  } catch { /* 首次运行用默认值 */ }
}
// 管理员 key 用 Windows DPAPI（Electron safeStorage）加密后再落盘，文件里不留明文
function enc(k) { return k && safeStorage.isEncryptionAvailable() ? safeStorage.encryptString(k).toString('base64') : ''; }
function dec(b) { try { return b ? safeStorage.decryptString(Buffer.from(b, 'base64')) : ''; } catch { return ''; } }
function saveSettings() {
  fs.mkdirSync(path.dirname(settingsFile), { recursive: true });
  const disk = structuredClone(settings);
  for (const k of ['openai', 'claude']) {
    const c = disk.credits[k];
    c.adminKeyEnc = enc(c.adminKey || ''); delete c.adminKey;
  }
  fs.writeFileSync(settingsFile, JSON.stringify(disk, null, 2));
}
// 每小时用量：记下每个额度窗口的已用 % 随时间的变化（存本机，最多保留 3 小时），算最近一小时的速度
let history = null;
function historyFile() { return path.join(app.getPath('userData'), 'usage_history.json'); }
function addRates(rows) {
  if (!history) { try { history = JSON.parse(fs.readFileSync(historyFile(), 'utf8')); } catch { history = {}; } }
  const t = Date.now();
  for (const r of rows) for (const w of r.windows || []) {
    const k = r.provider + '|' + (r.email || '') + '|' + w.key; // 按账号分开记，切换账号不串数
    const h = (history[k] || []).filter(e => t - e.t < 3 * 3600e3);
    // 窗口重置过（已用变少）就重新开始记
    if (h.length && w.usedPercent < h[h.length - 1].u) h.length = 0;
    h.push({ t, u: w.usedPercent });
    history[k] = h;
    const base = h.find(e => t - e.t <= 3600e3) || h[0];
    const span = (t - base.t) / 3600e3;
    w.perHour = span >= 10 / 60 ? +((w.usedPercent - base.u) / span).toFixed(1) : null; // 至少 10 分钟数据才算
  }
  try { fs.writeFileSync(historyFile(), JSON.stringify(history)); } catch { /* ignore */ }
}
async function refresh() {
  const [claude, codex, antigravity, credits, grok] = await Promise.all([
    fetchClaude().catch(e => ({ provider: 'claude', name: 'Claude', state: 'error', windows: [], error: e.message })),
    fetchCodex().catch(e => ({ provider: 'codex', name: 'Codex', state: 'error', windows: [], error: e.message })),
    fetchAntigravityProfiles().catch(e => [{ provider: 'antigravity', name: 'Antigravity', state: 'error', windows: [], error: e.message }]),
    fetchCredits(settings).catch(() => []),
    fetchGrok().catch(e => ({ provider: 'grok', name: 'Grok Build', state: 'error', windows: [], error: e.message }))
  ]);
  if (settings.claudeKeepAlive && /过期/.test(claude.error || '')) {
    if (claudeKeepAlive()) setTimeout(refresh, 90e3); // 官方客户端刷新完再读一次
  }
  const rows = [claude, codex, grok, ...antigravity, museSnapshot(settings.muse), ...credits];
  addRates(rows);
  try { appendQuotaLog(app.getPath('userData'), rows); } catch { /* ignore */ }
  lastRows = rows; lastUpdated = Date.now();
  sendRows();
  // 开发自测：WIDGET_SNAPSHOT=路径 时，渲染后截一张图并退出
  if (process.env.WIDGET_SNAPSHOT && win) setTimeout(async () => {
    fs.writeFileSync(process.env.WIDGET_SNAPSHOT, (await win.capturePage()).toPNG()); app.quit();
  }, 1500);
  return rows;
}
// 后台任务：低优先级子进程每分钟扫一次最近有动静的会话日志，结果挂到各球的悬停提示上
let lastRows = null, lastUpdated = 0, taskRaw = {}, tasksBusy = false;
function sendRows() {
  if (!lastRows || !win || win.isDestroyed()) return;
  for (const r of lastRows) r.tasks = taskRaw[r.provider] || null;
  win.webContents.send('rows', { rows: lastRows, updatedAt: lastUpdated });
}
function scanTasksNow() {
  if (tasksBusy) return; tasksBusy = true;
  execFile(process.execPath, [path.join(__dirname, 'src', 'tasks.js'), String(settings.apiLogDirs || ''), app.getPath('userData')],
    { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, windowsHide: true, timeout: 60e3, maxBuffer: 4 << 20 }, (err, out) => {
      tasksBusy = false;
      if (err) return;
      try { taskRaw = JSON.parse(out); sendRows(); } catch { /* ignore */ }
    });
}
// 日报：扫描本机会话日志放在低优先级子进程里跑，不卡界面
function scanLogs() {
  return new Promise(resolve => execFile(process.execPath, [path.join(__dirname, 'src', 'usage-scan.js'), app.getPath('userData')],
    { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, windowsHide: true, timeout: 10 * 60e3, maxBuffer: 1 << 20 }, () => resolve()));
}
let reporting = null;
function makeReport(days = 1) {
  if (reporting) return reporting;
  reporting = (async () => {
    await scanLogs();
    const spend = await apiSpend(settings, days).catch(() => []);
    const file = await buildReport(app.getPath('userData'), { days, spend });
    if (days === 1) { settings.lastReportAt = Date.now(); saveSettings(); }
    return file;
  })().finally(() => { reporting = null; });
  return reporting;
}
async function openReport(days) {
  const f = (!days && latestReport(app.getPath('userData'))) || await makeReport(days || 1);
  if (f) shell.openPath(f);
}
function reportTick() {
  if (!settings.lastReportAt || Date.now() - settings.lastReportAt >= REPORT_EVERY_MS) makeReport().catch(() => {});
  else scanLogs(); // 平时每小时增量扫一次，报告时就不用一次读太多
}
function createWindow() {
  const area = screen.getPrimaryDisplay().workArea;
  const pos = settings.position || { x: area.x + area.width - SIZE.width - 16, y: area.y + 16 };
  win = new BrowserWindow({
    ...SIZE, ...pos, frame: false, transparent: true, alwaysOnTop: true,
    resizable: false, skipTaskbar: true, hasShadow: false,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false }
  });
  win.setAlwaysOnTop(true, 'screen-saver');
  win.loadFile(path.join(__dirname, 'renderer', 'widget.html'));
  win.on('moved', () => { settings.position = win.getPosition() && { x: win.getPosition()[0], y: win.getPosition()[1] }; saveSettings(); });
  win.webContents.once('did-finish-load', refresh);
}
function createTray() {
  // 16x16 纯色图标（data URL），免带图片文件
  const icon = nativeImage.createFromDataURL(
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAO0lEQVR42mP8z8DwHwwYGBgY/2H6/+cGBgYGJkZGJkZGJkZGJkZGRkZGRkZGRkZGRkZGRkZGRkZGRkAAAD//wMA6t0Q2wAAAABJRU5ErkJggg==');
  tray = new Tray(icon);
  tray.setToolTip('Agent 额度');
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: '显示/隐藏', click: () => (win.isVisible() ? win.hide() : win.show()) },
    { label: '刷新', click: refresh },
    { label: '打开最新报告', click: () => openReport(0) },
    { label: '生成报告：最近 24 小时', click: () => openReport(1) },
    { label: '生成报告：最近 7 天', click: () => openReport(7) },
    { label: '生成报告：最近 30 天', click: () => openReport(30) },
    { type: 'separator' },
    { label: '退出', click: () => app.quit() }
  ]));
  tray.on('click', () => (win.isVisible() ? win.hide() : win.show()));
}
if (!app.requestSingleInstanceLock()) app.quit();
app.whenReady().then(() => {
  loadSettings();
  createWindow();
  createTray();
  timer = setInterval(refresh, REFRESH_MS);
  setTimeout(reportTick, 60e3); setInterval(reportTick, 3600e3);
  setTimeout(scanTasksNow, 3000); setInterval(scanTasksNow, TASKS_MS);
});
app.on('window-all-closed', e => e.preventDefault()); // 靠托盘退出
ipcMain.handle('refresh', refresh);
ipcMain.handle('open-report', () => openReport(0));
ipcMain.handle('open-console', (_e, provider) => { if (CONSOLES[provider]) shell.openExternal(CONSOLES[provider]); });
ipcMain.handle('hide', () => win.hide());
ipcMain.handle('resize', (_e, w, h) => {
  if (!win || win.isDestroyed()) return;
  w = Math.max(80, Math.min(900, Math.round(w))); h = Math.max(40, Math.min(700, Math.round(h)));
  win.setResizable(true); win.setSize(w, h); win.setResizable(false);
});
// 悬停提示：自绘的小窗口（系统提示不能高亮），贴在球的下方，放不下就放上方
let tip = null, tipAnchor = null, tipHideTimer = null;
function ensureTip() {
  if (tip && !tip.isDestroyed()) return tip;
  tip = new BrowserWindow({ width: 360, height: 100, show: false, frame: false, transparent: true, alwaysOnTop: true, resizable: false,
    skipTaskbar: true, hasShadow: false, focusable: false,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } });
  tip.setAlwaysOnTop(true, 'screen-saver'); tip.setIgnoreMouseEvents(true);
  tip.loadFile(path.join(__dirname, 'renderer', 'tip.html'));
  return tip;
}
ipcMain.handle('tip-show', (_e, d) => {
  clearTimeout(tipHideTimer);
  const row = (lastRows || []).find(r => r.provider === d.provider);
  const t = ensureTip();
  const b = win.getContentBounds();
  tipAnchor = { x: b.x + d.rect.x, y: b.y + d.rect.y, w: d.rect.w, h: d.rect.h, barTop: b.y, barBottom: b.y + b.height };
  const send = () => t.webContents.send('tip', { quota: d.quota, color: d.color, updated: d.updated, tasks: row ? row.tasks : null });
  if (t.webContents.isLoading()) t.webContents.once('did-finish-load', send); else send();
});
ipcMain.handle('tip-hide', () => { clearTimeout(tipHideTimer); tipHideTimer = setTimeout(() => { if (tip && !tip.isDestroyed()) tip.hide(); }, 120); });
ipcMain.handle('tip-size', (_e, w, h) => {
  if (!tip || tip.isDestroyed() || !tipAnchor) return;
  const { screen } = require('electron');
  const wa = screen.getDisplayNearestPoint({ x: tipAnchor.x, y: tipAnchor.y }).workArea;
  w = Math.min(Math.ceil(w), 560); h = Math.min(Math.ceil(h), wa.height - 8);
  let x = Math.max(wa.x + 4, Math.min(tipAnchor.x, wa.x + wa.width - w - 4));
  let y = tipAnchor.barBottom + 4;
  if (y + h > wa.y + wa.height) y = Math.max(wa.y + 4, tipAnchor.barTop - h - 4);
  tip.setBounds({ x, y, width: w, height: h });
  tip.showInactive();
});
ipcMain.handle('get-settings', () => settings);
ipcMain.handle('save-settings', (_e, next) => {
  settings = { ...settings, muse: next.muse, credits: next.credits, claudeKeepAlive: !!next.claudeKeepAlive, apiLogDirs: String(next.apiLogDirs || '') };
  saveSettings();
  return refresh();
});
