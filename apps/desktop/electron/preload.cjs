'use strict';
const { contextBridge, ipcRenderer, webUtils } = require('electron');

/** Superficie mínima y tipada (ver src/core/native.ts). Nada de Node expuesto al renderer. */
contextBridge.exposeInMainWorld('neon', {
  platform: process.platform,
  win: {
    minimize: () => ipcRenderer.send('win:minimize'),
    maximize: () => ipcRenderer.send('win:maximize'),
    close: () => ipcRenderer.send('win:close'),
    fullscreen: () => ipcRenderer.send('win:fullscreen'),
    setOnTop: (v) => ipcRenderer.send('win:ontop', v),
    onState: (cb) => {
      const h = (_e, s) => cb(s);
      ipcRenderer.on('win:state', h);
      return () => ipcRenderer.off('win:state', h);
    },
  },
  dialog: {
    openMedia: () => ipcRenderer.invoke('dlg:openMedia'),
    open: (opts) => ipcRenderer.invoke('dlg:open', opts),
    save: (opts) => ipcRenderer.invoke('dlg:save', opts),
    openProject: () => ipcRenderer.invoke('dlg:openProject'),
  },
  fs: {
    pathForFile: (file) => webUtils.getPathForFile(file),
    writeText: (p, t) => ipcRenderer.invoke('fs:writeText', p, t),
    exists: (p) => ipcRenderer.invoke('fs:exists', p),
    userDir: (sub) => ipcRenderer.invoke('fs:userDir', sub),
    reveal: (p) => ipcRenderer.invoke('fs:reveal', p),
  },
  sink: {
    open: (p) => ipcRenderer.invoke('sink:open', p),
    write: (id, position, data) => ipcRenderer.invoke('sink:write', id, position, data),
    close: (id) => ipcRenderer.invoke('sink:close', id),
  },
  live: {
    probe: () => ipcRenderer.invoke('live:probe'),
    start: (opts) => ipcRenderer.invoke('live:start', opts),
    stop: () => ipcRenderer.invoke('live:stop'),
    on: (channel, cb) => {
      const allowed = ['live:frame', 'live:status', 'live:log'];
      if (!allowed.includes(channel)) throw new Error('canal no permitido');
      const h = (_e, payload) => cb(payload);
      ipcRenderer.on(channel, h);
      return () => ipcRenderer.off(channel, h);
    },
  },
});
