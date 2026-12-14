'use strict';
const { contextBridge, ipcRenderer } = require('electron');

const match = /GoliathDesktop\/([\d.]+)/.exec(navigator.userAgent);

/* Lets the dashboard show which Windows build is running. */
contextBridge.exposeInMainWorld('goliathDesktop', {
  version: match ? match[1] : '',
  platform: process.platform,
  /* Downloads the official Ollama installer and starts it. Resolves with { ok, error }. */
  installOllama: () => ipcRenderer.invoke('ollama:install'),
  onOllamaProgress: (listener) => {
    const handler = (_event, progress) => listener(progress);
    ipcRenderer.on('ollama:progress', handler);
    return () => ipcRenderer.removeListener('ollama:progress', handler);
  },
  /* Downloads one GGUF file from Hugging Face into the local Ollama. Resolves with { ok, error, stopped }. */
  importModel: (request) => ipcRenderer.invoke('ollama:import', request),
  cancelImport: () => ipcRenderer.invoke('ollama:import-cancel'),
  onImportProgress: (listener) => {
    const handler = (_event, progress) => listener(progress);
    ipcRenderer.on('ollama:import-progress', handler);
    return () => ipcRenderer.removeListener('ollama:import-progress', handler);
  }
});
