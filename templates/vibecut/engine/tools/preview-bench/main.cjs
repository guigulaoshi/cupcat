// 剪辑预览做法的实测：在 Electron（和自媒体同一个 Chrome 内核）的离屏窗口里，量 <video> 跳到任意一帧多久出画面、三条视频叠着播会不会掉帧。窗口不显示。
// 用法：Electron main.cjs <视频文件> [结果.json]；视频用 tools/media.mjs 生成或 ffmpeg 的 testsrc2（1080p H.264）。
const { app, BrowserWindow } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const { pathToFileURL } = require('node:url');
const args = require('./args.cjs');

process.on('uncaughtException', e => { console.error(e); app.exit(1); });
app.dock?.hide();
app.whenReady().then(async () => {
  const { video, out } = args(process.argv);
  const win = new BrowserWindow({ show: false, width: 1280, height: 800, webPreferences: { offscreen: true, backgroundThrottling: false, autoplayPolicy: 'no-user-gesture-required' } });
  win.webContents.setFrameRate(60);
  await win.loadFile(path.join(__dirname, 'page.html'), { query: { video: pathToFileURL(video).href } });
  const result = await win.webContents.executeJavaScript('bench()');
  const text = JSON.stringify(result, null, 2);
  if (out) fs.writeFileSync(out, text);
  console.log(text);
  app.exit(0);
});
