// The screen panel's only bridge (stage 14): its Stop button.
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('sullamPanel', { stop: () => ipcRenderer.send('panel:stop') });
