'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('localChat', {
  getState: () => ipcRenderer.invoke('state:get'),
  startHosting: () => ipcRenderer.invoke('host:start'),
  stopHosting: () => ipcRenderer.invoke('host:stop'),
  openOwnChat: () => ipcRenderer.invoke('host:open'),
  getQr: (address) => ipcRenderer.invoke('host:qr', address),
  connect: (target) => ipcRenderer.invoke('client:connect', target),
  onState: (callback) => {
    const listener = (event, state) => callback(state);
    ipcRenderer.on('state:update', listener);
    return () => ipcRenderer.removeListener('state:update', listener);
  }
});
