'use strict';
// Muse 行：无公开本地 API，只能手动维护。
function museSnapshot(m) {
  const used = Math.max(0, Math.min(100, Number(m?.usedPercent) || 0));
  const extraUsed = Math.max(0, Math.min(100, Number(m?.extraUsedPercent) || 0));
  const reset = m?.resetAt ? Date.parse(m.resetAt) : NaN;
  return {
    provider: 'muse', name: 'Muse', plan: null, email: null, manual: true,
    state: 'ok', error: null,
    note: m?.extraNote || null,
    windows: [
      { key: 'weekly', label: '每周（手动）', usedPercent: used,
        resetsAt: Number.isFinite(reset) ? Math.floor(reset / 1000) : null },
      { key: 'extra', label: '额外额度（手动）', usedPercent: extraUsed, resetsAt: null }
    ]
  };
}
module.exports = { museSnapshot };
