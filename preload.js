'use strict';
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('widget', {
  onRows: cb => ipcRenderer.on('rows', (_e, data) => cb(data)),
  refresh: () => ipcRenderer.invoke('refresh'),
  openReport: () => ipcRenderer.invoke('open-report'),
  openConsole: p => ipcRenderer.invoke('open-console', p),
  hide: () => ipcRenderer.invoke('hide'),
  resize: (w, h) => ipcRenderer.invoke('resize', w, h),
  getSettings: () => ipcRenderer.invoke('get-settings'),
  saveSettings: s => ipcRenderer.invoke('save-settings', s),
  showTip: d => ipcRenderer.invoke('tip-show', d),
  hideTip: () => ipcRenderer.invoke('tip-hide'),
  onTip: cb => ipcRenderer.on('tip', (_e, d) => cb(d)),
  tipSize: (w, h) => ipcRenderer.invoke('tip-size', w, h)
});
