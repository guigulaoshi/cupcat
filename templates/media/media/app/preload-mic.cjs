// 听麦克风那一页（mic.html）的预加载脚本：主进程说 start / stop，页面把“有没有人在说话”、切好的一句、出的问题交回主进程（mic.mjs）。
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('cupcatMic', {
  on: fn => ipcRenderer.on('mic', (_e, what) => fn(what)),
  voice: speaking => ipcRenderer.send('mic-voice', speaking),
  speech: audio => ipcRenderer.send('mic-speech', audio),
  problem: text => ipcRenderer.send('mic-problem', text),
});
