// 剪辑的临时看片服务：在另一个端口（默认 4399）送剪辑页面和一个工程文件，不碰自媒体服务。
// 不给 --doc 就用示例工程：每次启动在系统临时目录重新生成示例.otio，素材画面上写着素材名和时间（做过的素材直接用）。界面上改的、命令行（tools/cli.mjs）改的都是这同一个文件。
// 用法：node engine/tools/dev.mjs [--port 4399] [--doc 某个.otio]；打开它打印出来的地址（给了 --doc 改的就是那个文件）
import http from 'node:http';
import { readFile, writeFile, mkdir, stat } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { fromHere, handle, handleFile, handleThumbs, handleWave, handleDoc, handleDeliver, handleGraphic, mediaPaths } from '../serve.mjs';
import { solid } from './media.mjs';
import { openPage } from './chrome.mjs';
import { createProject, makeItem } from '../core/model.mjs';
import { toOtioString, fromOtio } from '../core/otio.mjs';
import { renameRetry } from './portable.mjs';

const here = path.dirname(fileURLToPath(import.meta.url)), web = path.join(here, '..', '..', 'web');
const arg = name => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : null; };
const port = Number(arg('--port') || 4399), docFile = arg('--doc');

// 示例素材：底色上居中写素材名、这一帧在素材里是第几秒（到毫秒）和第几帧，剪掉了哪段、用的是素材哪里一眼看得出来。
// ffmpeg 没带写字的滤镜，所以在后台 Chrome 里一帧帧画，再交给 ffmpeg 编成 mp4；做过的直接用
const W = 540, H = 720, FPS = 30;
async function counted(page, dir, { name, bg, hz, seconds }) {
  const file = path.join(dir, `计时-${name}-${bg.slice(1)}-${hz}hz-${seconds}s.mp4`), part = `${file}.part.mp4`;
  if (await stat(file).then(s => s.size > 0, () => false)) return file;
  const audio = hz ? ['-f', 'lavfi', '-i', `sine=frequency=${hz}:sample_rate=48000:duration=${seconds}`] : [];
  const ff = spawn(process.env.VIBECUT_FFMPEG || 'ffmpeg', ['-y', '-v', 'error', '-f', 'image2pipe', '-framerate', String(FPS), '-c:v', 'mjpeg', '-i', '-', ...audio,
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-g', '30', '-preset', 'veryfast', ...(hz ? ['-c:a', 'aac', '-shortest'] : []), '-movflags', '+faststart', part], { stdio: ['pipe', 'ignore', 'inherit'] });
  const done = new Promise((ok, no) => { ff.on('error', () => no(new Error('示例素材编不出来：没找到 ffmpeg'))); ff.on('close', code => (code === 0 ? ok() : no(new Error('示例素材编不出来')))); });
  done.catch(() => {});
  ff.stdin.on('error', () => {});
  await page.run(`window.c = Object.assign(document.createElement('canvas'), { width: ${W}, height: ${H} }); window.g = c.getContext('2d');`);
  const total = seconds * FPS;
  for (let i = 0; i < total; i += FPS) {
    const frames = await page.run(`(() => {
      const out = [];
      for (let i = ${i}; i < ${Math.min(total, i + FPS)}; i++) {
        g.fillStyle = '${bg}'; g.fillRect(0, 0, ${W}, ${H});
        g.fillStyle = '#fff'; g.textAlign = 'center'; g.textBaseline = 'middle';
        g.font = '600 60px "PingFang SC", sans-serif'; g.fillText(${JSON.stringify(name)}, ${W / 2}, ${H / 2 - 110});
        g.font = '700 112px Menlo, monospace'; g.fillText((i / ${FPS}).toFixed(3), ${W / 2}, ${H / 2 + 10});
        g.font = '500 34px "PingFang SC", sans-serif'; g.fillText('秒　第 ' + i + ' 帧', ${W / 2}, ${H / 2 + 110});
        out.push(c.toDataURL('image/jpeg', .9).split(',')[1]);
      }
      return out;
    })()`);
    for (const f of frames) if (!ff.stdin.write(Buffer.from(f, 'base64'))) await once(ff.stdin, 'drain');
  }
  ff.stdin.end();
  await done;
  await renameRetry(part, file);
  return file;
}

// 示例工程：文字一条、字幕一条轨、主轨三段（素材一、二、三，画面上写着时间）、背景音乐一条；还有三版封面和文案（交付清单）
async function demo() {
  const dir = path.join(os.tmpdir(), 'vibecut-demo');
  await mkdir(dir, { recursive: true });
  const p = createProject({ name: '示例' });
  const page = await openPage();
  try {
    for (const [id, name, bg, hz] of [['m1', '素材一', '#b8433a', 440], ['m2', '素材二', '#3f8a4f', 0], ['m3', '素材三', '#3a63a8', 550]]) {
      const file = await counted(page, dir, { name, bg, hz, seconds: 12 });
      p.media[id] = { name, url: pathToFileURL(file).href, duration: 12 * FPS, video: true, audio: !!hz, width: W, height: H };
    }
    // 封面三版和文案：放进示例的交付清单（侧栏「发布」读它）
    await mkdir(path.join(dir, 'final'), { recursive: true });
    await mkdir(path.join(dir, 'project'), { recursive: true });
    const covers = [['竖版 3:4', '封面-3x4.png', 600, 800], ['横版 4:3', '封面-4x3.png', 800, 600], ['横版 16:9', '封面-16x9.png', 960, 540]];
    for (const [name, file, w, h] of covers) {
      const png = await page.run(`(() => {
        const c = Object.assign(document.createElement('canvas'), { width: ${w}, height: ${h} }), g = c.getContext('2d');
        g.fillStyle = '#f5b92e'; g.fillRect(0, 0, ${w}, ${h});
        g.fillStyle = '#2b1f00'; g.textAlign = 'center'; g.textBaseline = 'middle';
        g.font = '700 ${Math.round(h / 9)}px "PingFang SC", sans-serif'; g.fillText('示例封面', ${w / 2}, ${h / 2 - h / 14});
        g.font = '500 ${Math.round(h / 18)}px "PingFang SC", sans-serif'; g.fillText(${JSON.stringify(name)}, ${w / 2}, ${h / 2 + h / 10});
        return c.toDataURL('image/png').split(',')[1];
      })()`);
      await writeFile(path.join(dir, 'final', file), Buffer.from(png, 'base64'));
    }
    await writeFile(path.join(dir, 'project', 'deliverables.json'), JSON.stringify({
      covers: covers.map(([name, file]) => ({ name, path: `final/${file}` })),
      copy: [{ name: '标题', text: '示例：三段素材剪成一条' }],
      tags: ['示例', '剪辑'],
    }, null, 2));
  } finally { await page.close(); }
  const music = await solid({ dir, color: 'black', hz: 330, seconds: 12, width: W, height: H });
  p.media.m4 = { name: '背景音乐', url: pathToFileURL(music).href, duration: 12 * FPS, video: false, audio: true, width: 0, height: 0 };
  p.seq = 4;
  for (const [name, a, b, media] of [['开场', 0, 90, 'm1'], ['正文', 90, 240, 'm2'], ['结尾', 240, 330, 'm3']]) p.tracks[0].items.push(makeItem(p, { name, start: a, duration: b - a, media, in: 0 }));
  // 文字一条（画面上方，能在播放器里拖着挪），字幕一条轨（四句，钉在画面下方）
  const subs = [['第一句字幕', 0, 60], ['第二句字幕', 60, 150], ['第三句字幕', 150, 240], ['最后一句', 240, 330]].map(([text, a, b]) => makeItem(p, { kind: 'text', start: a, duration: b - a, props: { text } }));
  p.tracks.unshift({ id: 't7', type: 'text', role: 'captions', name: '', locked: false, hidden: false, muted: false, items: subs, extra: {} });
  p.tracks.unshift({ id: 't9', type: 'text', name: '', locked: false, hidden: false, muted: false, items: [makeItem(p, { kind: 'text', start: 15, duration: 135, props: { text: '大家好', style: { size: .07 }, transform: { x: 0, y: -900, scale: 1 } } })], extra: {} });
  p.tracks.push({ id: 't8', type: 'audio', name: '', locked: false, hidden: false, muted: false, items: [makeItem(p, { kind: 'audio', name: '背景音乐', start: 0, duration: 330, media: 'm4', props: { volume: .3 } })], extra: {} });
  // 手写的轨道编号比流水号大，补上
  p.seq = Math.max(p.seq, 9);
  return p;
}
let file = docFile ? path.resolve(docFile) : null;
if (!file) {
  file = path.join(os.tmpdir(), 'vibecut-demo', '示例.otio');
  await writeFile(file, toOtioString(await demo()));
}
// 工程现在引用的素材（文件改了就重新读）
let seen = '', allowed = new Set();
async function media() {
  const text = await readFile(file, 'utf8').catch(() => '');
  if (text !== seen) { seen = text; try { allowed = mediaPaths(fromOtio(JSON.parse(text))); } catch { /* 写到一半的不管 */ } }
  return allowed;
}
const open = `/vibecut/?file=${encodeURIComponent(file)}`;

const server = http.createServer((req, res) => serve(req, res).catch(error => {
  console.error(error);
  if (!res.headersSent) res.writeHead(500);
  res.end();
}));
async function serve(req, res) {
  if (!fromHere(req)) { res.writeHead(403); return res.end(); }
  const url = new URL(req.url, 'http://127.0.0.1');
  if (await handleDoc(req, res, url, f => f === file)) return;
  if (await handleDeliver(req, res, url, f => f === file)) return;
  if (await handleGraphic(req, res, url, f => f === file)) return;
  if (await handleFile(req, res, url, async f => (await media()).has(f))) return;
  if (await handleThumbs(req, res, url, async f => (await media()).has(f))) return;
  if (await handleWave(req, res, url, async f => (await media()).has(f))) return;
  if (await handle(req, res, url)) return;
  if (['/lang.js', '/lang-en.js'].includes(url.pathname)) { res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8' }); return res.end(await readFile(path.join(web, url.pathname))); }
  if (url.pathname === '/') { res.writeHead(302, { Location: open }); return res.end(); }
  res.writeHead(404); res.end();
}
server.listen(port, '127.0.0.1', () => console.log(`http://127.0.0.1:${port}${open}\n工程文件：${file}`));
