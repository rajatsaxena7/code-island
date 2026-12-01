const { contextBridge, ipcRenderer } = require('electron');

const on = (channel) => (cb) => ipcRenderer.on(channel, (_e, data) => cb(data));

contextBridge.exposeInMainWorld('notch', {
  onState: on('state'),
  onHover: on('hover'),
  onMedia: on('media'),
  onArt: on('art'),
  onSys: on('sys'),
  decide: (id, decision) => ipcRenderer.send('decide', id, decision),
  media: (cmd) => ipcRenderer.send('media', cmd),
  drag: (phase) => ipcRenderer.send('drag', phase),
  reportRect: (r) => ipcRenderer.send('rect', r),
  menu: () => ipcRenderer.send('menu'),
  ready: () => ipcRenderer.send('ready'),
});
