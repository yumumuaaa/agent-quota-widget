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
  saveSettings: s => ipcRenderer.invoke('save-settings', s)
});
