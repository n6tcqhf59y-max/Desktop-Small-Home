const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('vol', {
  wheel: dir => ipcRenderer.invoke('vol:wheel', dir),
  on: (ch, fn) => ipcRenderer.on(ch, (_e, ...a) => fn(...a)),
});
