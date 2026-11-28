const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('electronAPI', {
  analyzeTaxPlan: (payload) => ipcRenderer.invoke('gemini:analyze', payload),
});
