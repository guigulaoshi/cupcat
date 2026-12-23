// 自媒体挂在 CatBox 外壳里的程序（模板 template.json 的 app 指到这里，CatBox 的 Mac 应用启动时装上，导出 setup(ctx)，ctx 见 CatBox 的 app/main.mjs）。
// 管页面做不了的几样：电脑直播的直播间网页（rooms.mjs），「数据」页的平台后台和 Agent 操作它们的接口（accounts.mjs、control.mjs），
// 平台网页点链接开新窗口（popups.mjs），直播时听麦克风（mic.mjs），键盘焦点不被藏着的网页抢走（focus.mjs）。网页摆在哪由 host.mjs 管。
// 菜单栏多一个「哈基杯」：手机剪辑地址。
import { app, clipboard, dialog } from 'electron';
import { BASE, logError, flushPrefs, setProjectDir, setUserData, setWebPartition } from './paths.mjs';
import { start } from './host.mjs';

export async function setup(ctx) {
  setUserData(ctx.dataDir);
  setProjectDir(ctx.dir);
  setWebPartition(ctx.webPartition);
  // 一个模块坏了（语法错、少文件）别的照常：错误写进数据目录的 app.log
  for (const file of ['./popups.mjs', './accounts.mjs', './rooms.mjs', './mic.mjs']) {
    try { (await import(file)).setup?.(); } catch (e) { logError(`模块 ${file} 装不上`, e); }
  }
  start(ctx);
  // 「手机剪辑地址…」：局域网入口（服务的 https 4322）上的地址，带钥匙，只在这里给；能拷贝下来发到手机上。入口默认关着，点这一项先把它打开（设置「通用」里能再关）
  async function lanAddress(kind, who, what) {
    let links = [];
    try { await fetch(`${BASE}/api/lan`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Cupcat': '1' }, body: '{"on":true}', signal: AbortSignal.timeout(5000) }); } catch { /* 服务没开 */ }
    try { links = (await (await fetch(`${BASE}/api/phone/links`, { signal: AbortSignal.timeout(3000) })).json())[kind] || []; } catch { /* 服务没开 */ }
    if (!links.length) { dialog.showMessageBox(ctx.win, { message: `${what}还没开起来`, detail: '服务没在跑，或者局域网入口没开起来（CUPCAT_TABLET=0 时没有这个入口）。' }); return; }
    const { response } = await dialog.showMessageBox(ctx.win, { message: `${who}打开这个地址`, detail: `${links.join('\n')}\n\n第一次打开时会说连接不安全（这台电脑自己签的证书），点「高级」→「继续前往」。`, buttons: ['拷贝第一个', '好'], defaultId: 0, cancelId: 1 });
    if (response === 0) clipboard.writeText(links[0]);
  }
  ctx.menu({ label: '哈基杯', submenu: [
    { label: '手机剪辑地址…', accelerator: 'Shift+Cmd+I', click: () => lanAddress('links', '手机', '手机剪辑') },
  ] });
  app.on('before-quit', flushPrefs);
}
