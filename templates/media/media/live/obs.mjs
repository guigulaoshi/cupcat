// 本机 OBS 的遥控。OBS 在后台当发动机（合成画面、抠人像、推流、虚拟摄像头），直播台页面不直接碰它，都经这里。
// 走 OBS 自带的控制端口（obs-websocket）。密码直接读 OBS 自己的配置文件，这里不另存、不打印。
import { fileURLToPath } from 'node:url';
import { readFile, readdir, stat } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { inflateSync } from 'node:zlib';
import { homedir } from 'node:os';
import { execFile } from 'node:child_process';
import path from 'node:path';

const CONFIG = path.join(homedir(), 'Library/Application Support/obs-studio/plugin_config/obs-websocket/config.json');
// 抠像边缘变成数字：把抠像算法边上的瑕疵变成特色，边缘画成绿色的乱码数字。
// 摄像头上挂两层 obs-shaderfilter 着色器（obs/ 目录下），一次只开一层，默认开乱码数字；OBS 里没装这个插件就什么都不挂。着色器的字每次连上 OBS 都从文件重新写一遍（改了文件就生效）。
export const EDGES = { code: { name: '数字边缘（乱码）', file: 'matrix-code-edge.shader' }, pixel: { name: '数字边缘（像素）', file: 'matrix-pixel-edge.shader' } };
// 黑客帝国调色（人物也带上黑客帝国电影的质感）：只在“黑客帝国”那套特效里开（服务按特效开关）。
export const GRADE = { name: '黑客帝国调色', file: 'matrix-grade.shader' };
// RVM 抠像（苹果抠像质量不够，比过几个模型后选了 RVM，自己跑）：
// 遮罩由自媒体抠像器（matte/matte.py，服务起它，见 matte.mjs）读同一个摄像头、在 Mac 的 GPU 上跑 RVM 算出来，经 Syphon 送进 OBS 的「抠像遮罩」画面（建在场景里但不显示）；
// 摄像头上加一层着色器（obs/matte-mask.shader）按它抠，排在苹果抠像那一层后面。RVM 和苹果一次只开一层（matte 切换）；抠像器没在送遮罩时服务自动退回苹果。
export const MATTE = { name: 'RVM 抠像', file: 'matte-mask.shader', input: '抠像遮罩', server: '自媒体抠像' };
const APPLE = /mac_vision_filter/;
// 场景补光（人脸上的光跟着背景变色，一会紫一会蓝）：魔镜、星空里开；颜色由背景那一页从视频里量出来、经服务写进来（light）。
export const LIGHT = { name: '场景补光', file: 'scene-light.shader' };
// 黑白钢笔：只在“黑白”那套里开，人画成排线、墨线，和背景那张钢笔画一样，人和背景才搭。
export const NOIR = { name: '黑白钢笔', file: 'noir-print.shader' };
// 旧报纸网点（人像报纸里印的人物）：只在“旧报纸”那套里开。
export const PAPER = { name: '旧报纸网点', file: 'paper-print.shader' };
// 90年代胶片（90 年代的怀旧打光）：只在“90年代”那套里开。
export const RETRO = { name: '90年代胶片', file: 'retro-film.shader' };
// 上电视（人物也带显像管的弯曲、错位和扫描线）：开了“上电视”时开，排在各套特效的人物滤镜后面（显像管的线和错位压在最上面）。
export const CRT = { name: '上电视显像管', file: 'crt-tv.shader' };
// 框外透明：特效给了人一块地方（报纸的照片框）时开，取景框外面透明。
export const SLOTMASK = { name: '框外透明', file: 'slot-mask.shader' };
// 抠像边缘的风格（只为遮住抠像不完美的边，不能喧宾夺主）：每套特效一种画法，服务按特效写 style、颜色（edgeStyle）。
export const EDGESTYLE = { name: '边缘风格', file: 'edge-style.shader' };
// 不用了的旧层：连上 OBS 时删掉
const GONE = ['黑白报纸', '像素画', '水晶球折射', '小白马美颜', '小白马闪闪边缘'];
const LOOKS = { code: EDGES.code, pixel: EDGES.pixel, grade: GRADE, light: LIGHT, noir: NOIR, paper: PAPER, retro: RETRO, crt: CRT, slotmask: SLOTMASK, edgestyle: EDGESTYLE };   // OBS 里挂的顺序（新加的一层插到排在它后面、已经有了的那层前面）
// 着色器里能微调的数（每套特效的效果都能在设置里微调）：着色器开头写成滑块的那些 uniform（名字、中文说明、最小、最大、一格多少、默认）。
// 直播台照这个画滑块，加一个能调的数只要在着色器里加，不用改别处。
// 一张 PNG 小图是不是全黑全透明（抠像遮罩收不到画面时 OBS 给的就是这样）：解出像素看有没有不是 0 的
export function blankPng(base64) {
  try {
    const buf = Buffer.from(base64, 'base64'); let at = 8; const idat = [];
    while (at < buf.length) { const len = buf.readUInt32BE(at), type = buf.toString('ascii', at + 4, at + 8); if (type === 'IDAT') idat.push(buf.subarray(at + 8, at + 8 + len)); at += 12 + len; }
    const raw = inflateSync(Buffer.concat(idat)), width = buf.readUInt32BE(16), bpp = { 6: 4, 2: 3, 4: 2, 0: 1 }[buf[25]] || 4, stride = 1 + width * bpp;
    for (let i = 0; i < raw.length; i++) if (i % stride && raw[i] !== 0) return false;   // 跳过每行开头的过滤字节；像素有一个不是 0 就算有画面（全 0 的图怎么过滤都还是 0）
    return true;
  } catch { return false; }
}
// PNG 小图解出每个像素的透明度（0–255），给自动取景量人在哪（只管 8 位的 RGBA / RGB，按 PNG 的五种行过滤还原）
export function pngAlpha(base64) {
  const buf = Buffer.from(base64, 'base64'); let at = 8; const idat = [];
  while (at < buf.length) { const len = buf.readUInt32BE(at), type = buf.toString('ascii', at + 4, at + 8); if (type === 'IDAT') idat.push(buf.subarray(at + 8, at + 8 + len)); at += 12 + len; }
  const width = buf.readUInt32BE(16), height = buf.readUInt32BE(20), bpp = { 6: 4, 2: 3 }[buf[25]];
  if (!bpp || buf[24] !== 8) return null;
  const raw = inflateSync(Buffer.concat(idat)), row = width * bpp, out = new Uint8Array(width * height), prev = new Uint8Array(row), cur = new Uint8Array(row);
  for (let y = 0; y < height; y++) {
    const f = raw[y * (row + 1)], src = raw.subarray(y * (row + 1) + 1, (y + 1) * (row + 1));
    for (let i = 0; i < row; i++) {
      const a = i >= bpp ? cur[i - bpp] : 0, b = prev[i], c = i >= bpp ? prev[i - bpp] : 0, x = src[i];
      let v = x;
      if (f === 1) v = x + a; else if (f === 2) v = x + b; else if (f === 3) v = x + ((a + b) >> 1);
      else if (f === 4) { const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); v = x + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c); }
      cur[i] = v & 255;
    }
    for (let i = 0; i < width; i++) out[y * width + i] = bpp === 4 ? cur[i * 4 + 3] : 255;
    prev.set(cur);
  }
  return { width, height, alpha: out };
}
// 人在画面里的范围（0–1）：透明度过一半的像素，左右、上下各去掉一点零星的点
export function personBox({ width, height, alpha }, flip = false) {
  const cols = new Array(width).fill(0), rows = new Array(height).fill(0); let n = 0;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) if (alpha[y * width + x] > 128) { cols[x]++; rows[y]++; n++; }
  if (n < width * height * .02) return null;   // 人太少（不在镜头前）：不动
  const edge = (list, min) => { const i = list.findIndex(v => v >= min), j = list.length - 1 - [...list].reverse().findIndex(v => v >= min); return [i, j]; };
  const [x0, x1] = edge(cols, 2), [y0, y1] = edge(rows, 2);
  let top = y0 / height, bottom = (y1 + 1) / height;
  if (flip) [top, bottom] = [1 - bottom, 1 - top];
  return { left: x0 / width, right: (x1 + 1) / width, top, bottom };
}
export function knobsOf(text) {
  const out = [];
  for (const m of String(text).matchAll(/uniform\s+float\s+(\w+)\s*<([^>]*)>\s*=\s*([-\d.]+)\s*;/g)) {
    const body = m[2]; if (!/widget_type\s*=\s*"slider"/.test(body)) continue;
    const num = k => Number((new RegExp(`float\\s+${k}\\s*=\\s*([-\\d.]+)`).exec(body) || [])[1]);
    out.push({ key: m[1], label: (/string\s+label\s*=\s*"([^"]*)"/.exec(body) || [])[1] || m[1], min: num('minimum'), max: num('maximum'), step: num('step'), value: Number(m[3]) });
  }
  return out;
}
// 不能用 URL.pathname：安装路径里有空格、中文时是百分号编码的
const SHADERS = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'obs');
const LOGS = path.join(homedir(), 'Library/Application Support/obs-studio/logs');
// OBS 这次启动时，虚拟摄像头的系统扩展有没有加载失败：看它最新那份日志里有没有 OSSystemExtensionErrorCode。
// （OBS 每次启动都向 macOS 重新确认一遍这个扩展，偶尔 macOS 回“没在应用里找到扩展”（错误 4），OBS 就弹“在尝试安装系统扩展时发生错误”的窗；
// 扩展本身明明装着、启用着，十次启动里大约有两次这样，跟谁把 OBS 打开的无关。这一次启动里虚拟摄像头就再也开不起来，点多少次「启动虚拟摄像机」都没用，重开一次 OBS 就好。）
async function extensionFailed(dir = LOGS) {
  try {
    const names = (await readdir(dir)).filter(n => n.endsWith('.txt'));
    const newest = (await Promise.all(names.map(async n => ({ n, t: (await stat(path.join(dir, n))).mtimeMs })))).sort((a, b) => b.t - a.t)[0];
    return !!newest && /OSSystemExtensionErrorCode/.test(await readFile(path.join(dir, newest.n), 'utf8'));
  } catch { return false; }
}
const OFF = { connected: false, streaming: false, virtualcam: false, scene: '', problem: '', camera: 'none' };
const CAMERA_KINDS = /avcapture|av_capture|dshow_input|v4l2_input/;   // 各系统上“摄像头”这种来源的类型名
const VIRTUAL = /OBS Virtual Camera|OBS 虚拟/i;   // OBS 自己的虚拟摄像头：选它当摄像头就是自己拍自己，不列出来
const LIST_EVERY = 30000;
// 摄像头上会因为“画面尺寸一下子变成 0”而把 OBS 弄崩的抠像滤镜（实测：苹果抠像插件 obs-mac-backgroundremoval 0.3.0，在 OBS 里换摄像头当场崩，
// 不管是直播台换还是在 OBS 自己的窗口里换）。原因：换设备的一瞬间新摄像头还没出画面、尺寸是 0，插件手里还留着上一台的旧画面，照旧去复制，
// 复制失败了它不检查，把一块无效的内存交给苹果的抠像，崩在 CVPixelBufferRetain（作者仓库里还没合并的 PR #9 修的就是这个）。
// 所以换摄像头时这类滤镜先关着，等新摄像头出了稳定的画面再打开（见 pick）。
const FRAGILE = /mac_vision_filter|background_removal/;   // 摄像头列表多久重新看一次（插拔了新摄像头，半分钟内出现在直播台上）
// 人物边缘的乱码看不看得见：着色器的随机数坏了、字表贴图没读进来，都会让字消失；OBS 重开以后也会出现乱码那一层开着、人周围那圈绿线还在，字却没了，删掉重建这一层就回来。
// 所以开着乱码边缘时，每隔 INK.every 截一张摄像头那一层的小图（带透明，PNG），数人周围亮绿的点；连着 INK.misses 次都少于 INK.min，就把乱码那一层删掉重建（最多 INK.retry 一次）。
// 人不在画面里时也数不到，重建一次没坏处（没有人就没有边缘，画面上看不出来）。
export const INK = { every: 20000, misses: 2, min: 3, retry: 5 * 60000, width: 480 };
// 数一张 PNG（8 位 RGBA、不隔行，OBS 截图就是这种）里亮绿、不透明的点：字是亮绿的，人身上、背景（透明）都不算。读不了就回 null。
export function greenInk(png) {
  try {
    if (!png || png.length < 33 || png.readUInt32BE(0) !== 0x89504e47) return null;
    let at = 8, w = 0, h = 0, depth = 0, kind = 0, lace = 0; const idat = [];
    while (at + 8 <= png.length) {
      const len = png.readUInt32BE(at), type = png.toString('latin1', at + 4, at + 8), body = png.subarray(at + 8, at + 8 + len);
      if (type === 'IHDR') { w = body.readUInt32BE(0); h = body.readUInt32BE(4); depth = body[8]; kind = body[9]; lace = body[12]; }
      else if (type === 'IDAT') idat.push(body);
      else if (type === 'IEND') break;
      at += 12 + len;
    }
    const step = kind === 6 ? 4 : kind === 2 ? 3 : 0;
    if (!w || !h || depth !== 8 || !step || lace) return null;
    const raw = inflateSync(Buffer.concat(idat)), row = w * step, cur = Buffer.alloc(row), prev = Buffer.alloc(row); let count = 0;
    for (let y = 0; y < h; y++) {
      const f = raw[y * (row + 1)], line = raw.subarray(y * (row + 1) + 1, (y + 1) * (row + 1));
      for (let i = 0; i < row; i++) {
        const a = i >= step ? cur[i - step] : 0, b = prev[i], c = i >= step ? prev[i - step] : 0;
        const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
        cur[i] = (line[i] + (f === 1 ? a : f === 2 ? b : f === 3 ? (a + b) >> 1 : f === 4 ? (pa <= pb && pa <= pc ? a : pb <= pc ? b : c) : 0)) & 255;
      }
      for (let x = 0; x < row; x += step) { const r = cur[x], g = cur[x + 1], bl = cur[x + 2], al = step === 4 ? cur[x + 3] : 255; if (al > 40 && g > 110 && g > r + 50 && g > bl + 30) count++; }
      cur.copy(prev);
    }
    return count;
  } catch { return null; }
}
const AWAY = 10000;   // “关摄像头”就是把它往下挪出画布这么多像素，开的时候挪回来
// 摄像头画面加一层暖黄（背景保持白色，只给摄像头打黄色滤镜）：OBS 自带的“颜色校正”，只把颜色乘上背景图里那盏灯的暖黄，
// 不改透明度、不碰抠像（加全透明滤镜会让苹果抠像插件把 OBS 弄崩；这一层实测加上去 OBS 照常）。颜色按 OBS 的写法是 0xAABBGGRR。
// 默认 #ffe3a8，偏黄一点；直播台上可以自己选（见 tint）。
const multiply = hex => { const n = parseInt(hex.slice(1), 16); return 0xFF000000 + (n & 255) * 65536 + (n >> 8 & 255) * 256 + (n >> 16 & 255); };
const fromMultiply = v => '#' + [v & 255, v >> 8 & 255, v >> 16 & 255].map(x => x.toString(16).padStart(2, '0')).join('');
export const WARM = { name: '暖黄补光', kind: 'color_filter_v2', settings: { color_multiply: multiply('#ffe3a8') } };
// 这个名字的设备现在在不在 USB 上（只查系统的设备表，不碰摄像头）。只有苹果电脑上查得了，别处一律当不在。
const onUsb = name => new Promise(resolve => { if (process.platform !== 'darwin' || !name) return resolve(false); execFile('ioreg', ['-p', 'IOUSB', '-w0'], { timeout: 3000 }, (error, out) => resolve(!error && out.includes(name))); });
const sha = text => createHash('sha256').update(text).digest('base64');

const sleep = ms => new Promise(r => setTimeout(r, ms));
// 摄像头这一项在画布上实际占的那一块（缩放、镜像、转过以后的外框）：水平中心和下沿。OBS 的摆法：对齐点落在 position，
// 画面从对齐点往 scale 的方向伸出去（镜像时 scale 是负的，就往反方向伸），再绕对齐点转 rotation 度（顺时针）。alignment：左 1、右 2、上 4、下 8，都不是就是居中。
// 取景框（换了摄像头人可能出画，所以取景框能拖、能画、能缩放）：
// 在摄像头原画面上框一块和画布一样比例（竖屏 9:16，按转过以后的方向）的地方，这一块正好铺满整个直播画面。zoom 1 是能框的最大那一块，越大框越小（放大）；
// x、y 是框的中心在原画面上的位置（0–1，没转、没镜像之前的原画面）。不裁剪，框外面的部分在画布外头。换了摄像头、转了方向，都照框重新摆，人不会跑到画外面去。
// 横屏：画布换成 1920×1080，摄像头和竖屏一样照取景框铺满整个画布；取景框可以拉得比摄像头原画面还大（zoom < 1，最小 ZOOM_MIN），
// 那样摄像头在画布上就缩小，框挪到哪人就在画布的哪儿（比如缩小了挪到左边，右边留给话题）。话题页面横的时候把字放到右边（wall.css 的 body.wide）。
export const WIDE = { width: 1920, height: 1080 };
export const ZOOM_MIN = .3;
export const TALL = { width: 1080, height: 1920 };
const clampNum = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const r3 = v => Math.round(v * 1000) / 1000;
function sizesOf(t, rotation, canvas) {
  const sw = t.sourceWidth || 0, sh = t.sourceHeight || 0, turned = Math.round(rotation / 90) % 2 !== 0;
  const Wd = turned ? sh : sw, Hd = turned ? sw : sh, a = canvas.width / canvas.height, bw0 = Math.min(Wd, Hd * a);
  return { sw, sh, turned, Wd, Hd, a, bw0 };
}
// 现在的框：从摄像头这一项在画布上的摆法倒推（画布中心落在原画面的哪一点、放大了多少）。
export function frameView(t, canvas) {
  const rotation = t.rotation || 0, mirror = (t.scaleX || 1) < 0, sw = t.sourceWidth || 0, sh = t.sourceHeight || 0;
  if (!(sw > 0 && sh > 0) || !canvas) return { rotation, zoom: 1, x: .5, y: .5, mirror, width: sw, height: sh, box: [1, 1] };
  const { Wd, Hd, a, bw0 } = sizesOf(t, rotation, canvas);
  const cl = t.cropLeft || 0, ct = t.cropTop || 0, cw = sw - cl - (t.cropRight || 0), ch = sh - ct - (t.cropBottom || 0);
  const w = cw * t.scaleX, h = ch * t.scaleY, al = t.alignment ?? 5;
  const ox = al & 1 ? w / 2 : al & 2 ? -w / 2 : 0, oy = al & 4 ? h / 2 : al & 8 ? -h / 2 : 0;   // 对齐点到画面中心
  const th = rotation * Math.PI / 180, c = Math.cos(th), s = Math.sin(th), y0 = t.positionY >= AWAY / 2 ? t.positionY - AWAY : t.positionY;
  const cx = t.positionX + ox * c - oy * s, cy = y0 + ox * s + oy * c;   // 画面中心在画布上的位置
  const vx = (canvas.x || 0) + canvas.width / 2 - cx, vy = (canvas.y || 0) + canvas.height / 2 - cy, rx = vx * c + vy * s, ry = -vx * s + vy * c;   // canvas 可以是画布里的一块（x、y 是它的左上角，见 slot）
  const px = cl + cw / 2 + rx / t.scaleX, py = ct + ch / 2 + ry / t.scaleY;
  return { rotation, zoom: r3(clampNum(bw0 / (canvas.width / Math.abs(t.scaleY)), ZOOM_MIN, 4)), x: r3(px / sw), y: r3(py / sh), mirror, width: sw, height: sh, box: [r3(bw0 / Wd), r3(bw0 / a / Hd)] };
}
// 照框摆：缩放到框正好和画布一样宽，框的中心对准画布中心；转角、镜像照旧（rotation 给了就转到它），裁剪清掉；关着摄像头（挪在画布外）时保留挪开的那一截。
export function framePlacement(t, canvas, { zoom = 1, x = .5, y = .5 } = {}, rotation = t.rotation || 0) {
  const { sw, sh, turned, a, bw0 } = sizesOf(t, rotation, canvas), z = clampNum(Number(zoom) || 1, ZOOM_MIN, 4), bw = bw0 / z, k = canvas.width / bw;
  const [hx, hy] = turned ? [bw / a / 2, bw / 2] : [bw / 2, bw / a / 2];   // 框在原画面上的半宽、半高
  // 框的中心：框比原画面小时框不出原画面；框比原画面大时（缩小）原画面不出框——两种都是夹在 hx 和 sw - hx 之间（谁小谁在前）
  const px = clampNum((Number(x) || 0) * sw, Math.min(hx, sw - hx), Math.max(hx, sw - hx)), py = clampNum((Number(y) || 0) * sh, Math.min(hy, sh - hy), Math.max(hy, sh - hy));
  const sx = ((t.scaleX || 1) < 0 ? -1 : 1) * k, th = rotation * Math.PI / 180, c = Math.round(Math.cos(th)), s = Math.round(Math.sin(th));
  // 锚点用原画面的左上角（alignment 5）：画布上的位置 = 框中心对着画布中心时，原画面左上角落在哪儿。
  // 不能用居中锚点：这台 Mac 上的 OBS 遇到“负缩放（镜像）+ 居中锚点”会把位置算错，整幅摄像头被甩到一边、人出画（实测踩过两次）。
  const dx = px * sx, dy = py * k, away = t.positionY >= AWAY / 2 ? AWAY : 0;
  return { alignment: 5, rotation, scaleX: sx, scaleY: k, cropLeft: 0, cropRight: 0, cropTop: 0, cropBottom: 0,
    positionX: (canvas.x || 0) + canvas.width / 2 - (dx * c - dy * s), positionY: (canvas.y || 0) + canvas.height / 2 - (dx * s + dy * c) + away };
}
// 取景框在摄像头原画面上是哪一块（0–1；和 framePlacement 同一套算法），给上电视那一层（obs/crt-tv.shader）用
export function frameBox(t, canvas, { zoom = 1, x = .5, y = .5 } = {}, rotation = t.rotation || 0) {
  const { sw, sh, turned, a, bw0 } = sizesOf(t, rotation, canvas), z = clampNum(Number(zoom) || 1, ZOOM_MIN, 4), bw = bw0 / z;
  const [hx, hy] = turned ? [bw / a / 2, bw / 2] : [bw / 2, bw / a / 2];
  const px = clampNum((Number(x) || 0) * sw, Math.min(hx, sw - hx), Math.max(hx, sw - hx)), py = clampNum((Number(y) || 0) * sh, Math.min(hy, sh - hy), Math.max(hy, sh - hy));
  return { bx0: r3((px - hx) / sw), by0: r3((py - hy) / sh), bx1: r3((px + hx) / sw), by1: r3((py + hy) / sh), turned: turned ? 1 : 0 };
}
// settle：换摄像头时的几个等待（毫秒）。drain 关掉抠像以后等它手上那一帧算完；steady 换了设备以后至少等这么久、画面尺寸连着两次一样才算稳；
// sameSize 新摄像头和旧的尺寸一样时（看不出换没换过来）等这么久；mask 打开抠像以后等第一张抠像出来再把人放回画面；wait 直播台那边最多等这么久。
const SETTLE = { drain: 400, steady: 1500, sameSize: 4000, mask: 700, wait: 12000 };
export function createObs({ ink = INK, checkExtension = extensionFailed, configFile = process.env.CUPCAT_OBS_CONFIG || CONFIG, onChange = () => {}, onMeter = null, Socket = globalThis.WebSocket, autoVirtualCam = true, present = onUsb, settle = SETTLE, prefsStore = null, shaderDir = SHADERS, pollMs = 2000 } = {}) {
  // pollMs：隔多久问一次 OBS 现在的状态（测试里给得很短）
  const BROKEN = '虚拟摄像头这次开不了：OBS 启动时 macOS 没认出它的虚拟摄像头扩展（偶尔会这样，OBS 弹的那个“安装系统扩展时发生错误”就是它），重开一次 OBS 就好';
  let broken = null;   // 这次连上的 OBS 虚拟摄像头扩展是不是坏的：null 还没看
  let inkAt = 0, inkMiss = 0, inkFixedAt = -Infinity, inkSeen = null;
  let ws = null, ready = false, n = 0, closed = false, timer = null, status = OFF, fresh = 0, problem = '', lens = null, revivedAt = 0, warmed = '', devices = null, listedAt = 0, listedFor = '', parked = null, unparking = false, prefs = null, warmColor = '', edgeMode = 'none', canvas = null, matteMode = 'none', maskOk = false, gradeOn = false, maskShots = [], lightOn = false, noirOn = false, slots = null, slotsSet = false, slotKey = '', paperOn = false, retroOn = false, crtOn = false, maskBoxOn = false, edgeStyleOn = false, lightAt = 0, lightNext = null, lightTimer = null, knobs = {}, mics = null, glyphInfo = null, feeding = null;
  const waiting = new Map();
  const retry = () => { if (!closed) { clearTimeout(timer); timer = setTimeout(connect, 3000); } };
  async function connect() {
    if (closed || ws) return;
    let config; try { config = JSON.parse(await readFile(configFile, 'utf8')); } catch { return retry(); }
    if (!config.server_enabled) return retry();   // OBS 没开控制端口：过一会儿再看
    const socket = ws = new Socket(`ws://127.0.0.1:${config.server_port || 4455}`);
    socket.onmessage = event => {
      const m = JSON.parse(event.data);
      // 订的事件只有音量表（InputVolumeMeters，1<<16）：麦克风那一行的实时波形用；没人要波形就不订。
      if (m.op === 0) socket.send(JSON.stringify({ op: 1, d: { rpcVersion: 1, eventSubscriptions: onMeter ? 1 << 16 : 0, authentication: m.d.authentication ? sha(sha(config.server_password + m.d.authentication.salt) + m.d.authentication.challenge) : undefined } }));
      else if (m.op === 2) { ready = true; broken = null; fresh = autoVirtualCam ? 5 : 0; void refresh(); }
      else if (m.op === 7) { waiting.get(m.d.requestId)?.(m.d); waiting.delete(m.d.requestId); }
      else if (m.op === 5 && m.d.eventType === 'InputVolumeMeters' && onMeter) {   // 一秒二十来次：麦克风那一项各声道的峰值（0–1），取最大的
        const name = mics?.input || '麦克风', input = (m.d.eventData?.inputs || []).find(i => i.inputName === name);
        if (input) onMeter(Math.max(0, ...(input.inputLevelsMul || []).map(c => Number(c?.[1]) || 0)));
      }
    };
    socket.onclose = socket.onerror = () => {
      if (ws !== socket) return;
      ws = null; ready = false; warmed = '';
      for (const answer of waiting.values()) answer({ requestStatus: { result: false, comment: 'OBS 断开了' } });
      waiting.clear();
      if (status.connected) { status = OFF; onChange(); }
      retry();
    };
  }
  const call = (requestType, requestData = {}) => new Promise((resolve, reject) => {
    if (!ready) return reject(new Error('OBS 没连上'));
    const requestId = String(++n);
    waiting.set(requestId, d => d.requestStatus.result ? resolve(d.responseData || {}) : reject(new Error(d.requestStatus.comment || `OBS 没照办（${requestType}）`)));
    ws.send(JSON.stringify({ op: 6, d: { requestType, requestId, requestData } }));
  });
  // 场景里的摄像头那一项：在不在、有没有画面（没画面多半是摄像头没接上）、是不是藏着。
  // “关摄像头”先把它整个挪到画布下面去，人就不在画面里了，再清空设备放开摄像头（见 set 的 camera）。两条别的路都走不通（罗技 C925e 实测）：
  // 在 OBS 里把那一项关掉，摄像头一停止取画面就从 USB 上整个掉线，再打开也回不来，只能重新插线；
  // 给它加一个全透明的滤镜，苹果抠像插件当场把 OBS 弄崩。所以这里从不关那一项、不动它原有的滤镜，只挪位置（唯一加的是最后那层暖黄，见 WARM）。
  async function lookAtCamera(sceneName) {
    try {
      const item = ((await call('GetSceneItemList', { sceneName })).sceneItems || []).find(i => CAMERA_KINDS.test(i.inputKind || ''));
      if (!item) { lens = null; return 'none'; }
      const t = item.sceneItemTransform || {};
      if (!canvas) { const v = await call('GetVideoSettings'); canvas = { width: v.baseWidth, height: v.baseHeight }; }
      lens = { scene: sceneName, id: item.sceneItemId, name: item.sourceName, enabled: !!item.sceneItemEnabled, size: [t.sourceWidth || 0, t.sourceHeight || 0], view: frameView(t, area()) };
      if (warmed !== item.sourceName) void warm(item.sourceName);
      const away = t.positionY >= AWAY / 2 || !lens.enabled;   // 关着（关摄像头时连设备也放开，没画面是应该的，不算“没接上”，也不去 revive）
      if (!(t.sourceWidth > 0) && !away) void revive();
      return away ? 'off' : !(t.sourceWidth > 0) ? 'missing' : 'on';
    } catch { lens = null; return 'none'; }
  }
  // 摄像头那一层暖黄：每次连上 OBS 看一眼，没有就加在最后；已经有了（不管主播在 OBS 里怎么调过）就不动。
  async function warm(name) {
    warmed = name;
    try {
      const { filters = [] } = await call('GetSourceFilterList', { sourceName: name }), had = filters.find(f => f.filterName === WARM.name);
      if (!had) await call('CreateSourceFilter', { sourceName: name, filterName: WARM.name, filterKind: WARM.kind, filterSettings: WARM.settings });
      warmColor = fromMultiply(had ? had.filterSettings?.color_multiply ?? 0xFFFFFFFF : WARM.settings.color_multiply);   // 现在是什么色调（直播台的色调按钮照它画）
      await edges(name, filters);
      await matteSetup(name).catch(() => {});
    } catch { warmed = ''; }   // 没加上：下一轮再试
  }
  // 数字边缘和黑客帝国调色（见 EDGES、GRADE）：没有就加在最后（暖黄后面，绿色不被染黄），新加的时候开乱码那一层、开调色；
  // 已经有了就只把摄像头的转向、镜像重新写一遍（着色器的字变了就删掉重建，见下面），开关和调过的数都不动。顺便读出每层能调的数和现在的值（knobs）。
  async function edges(name, filters = null) {
    filters ||= (await call('GetSourceFilterList', { sourceName: name })).filters || [];
    for (const f of filters.filter(f => GONE.includes(f.filterName))) await call('RemoveSourceFilter', { sourceName: name, filterName: f.filterName }).catch(() => {});
    if (filters.some(f => GONE.includes(f.filterName))) filters = (await call('GetSourceFilterList', { sourceName: name })).filters || [];
    const fresh = !Object.values(LOOKS).some(e => filters.some(f => f.filterName === e.name)), turn = await turning(), meta = {};
    for (const [mode, e] of Object.entries(LOOKS)) {
      let shader_text; try { shader_text = await readFile(path.join(shaderDir, e.file), 'utf8'); } catch { continue; }
      meta[mode] = knobsOf(shader_text);
      const settings = { from_file: false, shader_text, last_error: '', ...turn, ...(mode === 'code' && glyphInfo ? { glyphs: glyphInfo.path, has_glyphs: 1, glyph_cols: glyphInfo.cols, glyph_rows: glyphInfo.rows, glyph_base: glyphInfo.base, glyph_han: glyphInfo.han } : {}) };   // last_error：插件把编译错误记在设置里、编译好了也不清，这里每次清掉；乱码边缘带上字表（见 glyphs）
      const had = filters.find(f => f.filterName === e.name);
      // 字表换了（或者是后补上的）也要重建：插件只在建这一层时读贴图，后改路径它不读（不重建的话边缘的字会全不见）
      if (had && ((had.filterSettings?.shader_text != null && had.filterSettings.shader_text !== shader_text) || (settings.glyphs && had.filterSettings?.glyphs !== settings.glyphs))) {
        // 着色器的字变了：obs-shaderfilter 插件不会因为 shader_text 换了就重新编译（换了字、画面还是旧的，滑块的默认值也是旧的），
        // 所以删掉重建——放回原来的位置，开关照旧，调过的数照旧带上。
        if (!await rebuild(name, had, settings)) { edgeMode = 'none'; return; }
      } else if (had) await call('SetSourceFilterSettings', { sourceName: name, filterName: e.name, filterSettings: settings, overlay: true });
      else {
        try { await call('CreateSourceFilter', { sourceName: name, filterName: e.name, filterKind: 'shader_filter', filterSettings: settings }); } catch { edgeMode = 'none'; return; }   // 没装 obs-shaderfilter
        await call('SetSourceFilterEnabled', { sourceName: name, filterName: e.name, filterEnabled: fresh && (mode === 'code' || mode === 'grade') });
        // 重读一遍：前面刚插过层，旧快照里的序号已经错位
        const current = (await call('GetSourceFilterList', { sourceName: name })).filters || [];
        const later = Object.keys(LOOKS).slice(Object.keys(LOOKS).indexOf(mode) + 1).map(m => current.find(f => f.filterName === LOOKS[m].name)).find(f => Number.isInteger(f?.filterIndex));
        if (later) await call('SetSourceFilterIndex', { sourceName: name, filterName: e.name, filterIndex: later.filterIndex }).catch(() => {});   // 后加的美颜插到闪闪前面
      }
    }
    const now = (await call('GetSourceFilterList', { sourceName: name })).filters || [];
    edgeMode = Object.entries(EDGES).find(([, e]) => now.some(f => f.filterName === e.name && f.filterEnabled))?.[0] || 'off';
    gradeOn = now.some(f => f.filterName === GRADE.name && f.filterEnabled);
    lightOn = now.some(f => f.filterName === LIGHT.name && f.filterEnabled);
    noirOn = now.some(f => f.filterName === NOIR.name && f.filterEnabled);
    paperOn = now.some(f => f.filterName === PAPER.name && f.filterEnabled);
    retroOn = now.some(f => f.filterName === RETRO.name && f.filterEnabled);
    crtOn = now.some(f => f.filterName === CRT.name && f.filterEnabled);
    maskBoxOn = now.some(f => f.filterName === SLOTMASK.name && f.filterEnabled);
    edgeStyleOn = now.some(f => f.filterName === EDGESTYLE.name && f.filterEnabled);
    knobs = Object.fromEntries(Object.entries(meta).map(([mode, list]) => { const got = now.find(f => f.filterName === LOOKS[mode].name)?.filterSettings || {}; return [mode, list.map(k => ({ ...k, value: Number.isFinite(got[k.key]) ? got[k.key] : k.value }))]; }));
  }
  // RVM 抠像那一套（见 MATTE）：没有「抠像遮罩」画面就在摄像头所在的场景里建一个（不显示），没有那层着色器就建上、先关着，放在苹果抠像那一层后面；
  // 着色器的字变了就重建（同 edges）。最后看一眼现在开着的是哪一层（matteMode：rvm / apple / none）。
  async function matteSetup(name) {
    let shader_text; try { shader_text = await readFile(path.join(shaderDir, MATTE.file), 'utf8'); } catch { return; }
    const inputs = (await call('GetInputList')).inputs || [];
    // Syphon 画面要按“画面名字 + 发画面的程序名”认（实测只填名字认不出来）；抠像器是 Python 起的，程序名就是 Python
    const syphon = { name: MATTE.server, app_name: 'Python', allow_transparency: true };
    if (!inputs.some(i => i.inputName === MATTE.input)) await call('CreateInput', { sceneName: lens.scene, inputName: MATTE.input, inputKind: 'syphon-input', inputSettings: syphon, sceneItemEnabled: false });
    else await call('SetInputSettings', { inputName: MATTE.input, inputSettings: syphon, overlay: true });
    let filters = (await call('GetSourceFilterList', { sourceName: name })).filters || [];
    const had = filters.find(f => f.filterName === MATTE.name), settings = { from_file: false, shader_text, last_error: '', mask_source: MATTE.input };
    if (had && had.filterSettings?.shader_text != null && had.filterSettings.shader_text !== shader_text) await rebuild(name, had, settings);
    else if (had) await call('SetSourceFilterSettings', { sourceName: name, filterName: MATTE.name, filterSettings: settings, overlay: true });
    else {
      await call('CreateSourceFilter', { sourceName: name, filterName: MATTE.name, filterKind: 'shader_filter', filterSettings: settings });
      await call('SetSourceFilterEnabled', { sourceName: name, filterName: MATTE.name, filterEnabled: false });
      const apple = filters.find(f => APPLE.test(f.filterKind || ''));
      if (Number.isInteger(apple?.filterIndex)) await call('SetSourceFilterIndex', { sourceName: name, filterName: MATTE.name, filterIndex: apple.filterIndex + 1 }).catch(() => {});
    }
    filters = (await call('GetSourceFilterList', { sourceName: name })).filters || [];
    matteMode = filters.some(f => f.filterName === MATTE.name && f.filterEnabled) ? 'rvm' : filters.some(f => APPLE.test(f.filterKind || '') && f.filterEnabled) ? 'apple' : 'none';
  }
  // 删掉一层着色器再照原样建回来：放回原来的位置，开关照旧，调过的数照旧带上（extra 盖在上面）。建不回来（没装插件）回 false。
  async function rebuild(name, had, extra = {}) {
    await call('RemoveSourceFilter', { sourceName: name, filterName: had.filterName });
    try { await call('CreateSourceFilter', { sourceName: name, filterName: had.filterName, filterKind: 'shader_filter', filterSettings: { ...had.filterSettings, ...extra, last_error: '' } }); } catch { return false; }
    if (Number.isInteger(had.filterIndex)) await call('SetSourceFilterIndex', { sourceName: name, filterName: had.filterName, filterIndex: had.filterIndex }).catch(() => {});
    await call('SetSourceFilterEnabled', { sourceName: name, filterName: had.filterName, filterEnabled: had.filterEnabled !== false });
    return true;
  }
  // 乱码边缘的字还在不在（见 INK）：只在乱码那一层开着、摄像头开着的时候数。
  async function watchInk() {
    if (edgeMode !== 'code' || !lens?.enabled || Date.now() - inkAt < ink.every) return;
    inkAt = Date.now();
    try {
      const shot = await call('GetSourceScreenshot', { sourceName: lens.name, imageFormat: 'png', imageWidth: ink.width });
      inkSeen = greenInk(Buffer.from(shot.imageData.slice(shot.imageData.indexOf(',') + 1), 'base64'));
      if (inkSeen === null) return;
      inkMiss = inkSeen < ink.min ? inkMiss + 1 : 0;
      if (inkMiss < ink.misses || Date.now() - inkFixedAt < ink.retry) return;
      const had = ((await call('GetSourceFilterList', { sourceName: lens.name })).filters || []).find(f => f.filterName === EDGES.code.name && f.filterEnabled);
      if (!had) return;
      inkFixedAt = Date.now(); inkMiss = 0;
      await rebuild(lens.name, had);
    } catch { /* 下一轮再看 */ }
  }
  // 摄像头在 OBS 里转了几度、是不是镜像：着色器照这个把格子和字摆正
  async function turning() {
    if (!lens) return { rotation_deg: 0, mirrored: false };
    const t = (await call('GetSceneItemTransform', { sceneName: lens.scene, sceneItemId: lens.id })).sceneItemTransform;
    return { rotation_deg: ((Math.round((t.rotation || 0) / 90) * 90) % 360 + 360) % 360, mirrored: (t.scaleX || 1) < 0 };
  }
  // 摄像头没画面，可它其实已经插回来了：OBS 不一定自己接（实测 OBS 启动时摄像头不在，之后插上它收到了通知却不开始取画面），
  // 把设备原样重设一遍它就接上了。这台摄像头闲着没人取画面一分多钟又会掉线，所以要抢在前面。设备不在 USB 上就不折腾 OBS；每五秒最多试一次。
  async function revive() {
    if (!lens || Date.now() - revivedAt < 5000) return;
    revivedAt = Date.now();
    try {
      const settings = (await call('GetInputSettings', { inputName: lens.name })).inputSettings || {};
      if (settings.device && await present(settings.device_name)) await call('SetInputSettings', { inputName: lens.name, inputSettings: { device: settings.device }, overlay: true });
    } catch { /* 下一轮再看 */ }
  }
  // 这台电脑上接着的摄像头（OBS 那个摄像头来源的“设备”下拉里能选的那些），和现在用的是哪一个。
  // 选摄像头（电脑上可能接着好几个摄像头）：换的是这个来源用的设备，来源本身和它上面的滤镜（抠像、暖黄）都不动。
  // 选麦克风：场景里那个 Mac 麦克风来源（coreaudio_input_capture，一般叫“麦克风”），
  // 能选的设备和现在用的是哪个；“默认”就是跟着系统设置里的输入设备走。和摄像头列表一起隔一会儿重看一次（插拔了跟得上）。
  async function listMics() {
    try {
      const { inputs = [] } = await call('GetInputList', { inputKind: 'coreaudio_input_capture' });
      const input = (inputs.find(i => i.inputName === '麦克风') || inputs[0])?.inputName;
      if (!input) { mics = null; return; }
      const [{ propertyItems = [] }, { inputSettings = {} }] = await Promise.all([call('GetInputPropertiesListPropertyItems', { inputName: input, propertyName: 'device_id' }), call('GetInputSettings', { inputName: input })]);
      const list = propertyItems.filter(i => i.itemValue && i.itemEnabled !== false).map(i => ({ id: String(i.itemValue), name: i.itemValue === 'default' ? '系统默认' : String(i.itemName || i.itemValue) }));
      const current = String(inputSettings.device_id || 'default'), { inputMuted } = await call('GetInputMute', { inputName: input });
      mics = { input, list, current, muted: !!inputMuted, here: list.some(m => m.id === current) };   // here：选的那个设备现在接着（接收器拔了就不在 OBS 的列表里）
    } catch { mics = null; }
  }
  async function listCameras() {
    listedAt = Date.now(); listedFor = lens?.name || '';
    await listMics();
    if (!lens) { devices = null; return; }
    try {
      const [{ propertyItems = [] }, { inputSettings = {} }] = await Promise.all([call('GetInputPropertiesListPropertyItems', { inputName: lens.name, propertyName: 'device' }), call('GetInputSettings', { inputName: lens.name })]);
      const list = propertyItems.filter(i => i.itemValue && i.itemEnabled !== false && !VIRTUAL.test(i.itemName || '')).map(i => ({ id: String(i.itemValue), name: String(i.itemName || i.itemValue) }));
      devices = { list, current: String(inputSettings.device || '') };
    } catch { devices = null; }
  }
  // 每个摄像头转多少度（有的摄像头横着装、有的竖着装，所以各记各的）：按设备名字记在自媒体数据库的设置里（key 是 cameras），换回这个摄像头时照着转。
  const loadPrefs = async () => { if (!prefs) { try { prefs = (await prefsStore?.read({})) || {}; } catch { prefs = {}; } } return prefs; };
  const savePrefs = () => prefsStore ? Promise.resolve(prefsStore.write(prefs)).catch(() => {}) : Promise.resolve();
  const wide = () => !!canvas && canvas.width > canvas.height;
  // 取景框铺满整个画布（横屏也是，见 WIDE）；特效给了人一块地方（slot，比如旧报纸的照片框、上电视的下面那台电视）时，铺满那一块（人的取景照旧，只是整幅缩进那一块里）
  const area = () => { const r = canvas && slots?.[wide() ? 'wide' : 'tall']; return r ? { x: r.x * canvas.width, y: r.y * canvas.height, width: r.w * canvas.width, height: r.h * canvas.height } : canvas; };
  // 这个摄像头上次的取景框：横屏、竖屏各记各的；特效给了人一块地方（slotKey，比如旧报纸的方形照片框）时，这一块单独记（每套特效取景框的大小和宽高比都不一样）
  const saved = name => (slotKey ? prefs?.[name]?.slots?.[slotKey]?.[wide() ? 'wide' : 'tall'] : wide() ? prefs?.[name]?.wide : prefs?.[name]) || {};
  const deviceName = async () => String((await call('GetInputSettings', { inputName: lens.name })).inputSettings?.device_name || '');
  // 照取景框摆摄像头（见 framePlacement）。rotation 给了就同时转到它（转了方向，框照原来的中心和大小重新摆，放不下就挪进来）。
  // 关着摄像头（挪在画布外）时一样摆，挪开的那一截保留。摄像头还没画面（量不出大小）就不动，回 false。
  async function frame(view, rotation) {
    const item = { sceneName: lens.scene, sceneItemId: lens.id }, t = (await call('GetSceneItemTransform', item)).sceneItemTransform;
    if (!(t.sourceWidth > 0 && t.sourceHeight > 0)) return false;
    if (!canvas) { const v = await call('GetVideoSettings'); canvas = { width: v.baseWidth, height: v.baseHeight }; }
    const placed = framePlacement(t, area(), view, rotation ?? t.rotation ?? 0);
    await call('SetSceneItemTransform', { ...item, sceneItemTransform: placed });
    // 上电视那一层要知道取景框在原画面上的哪一块（框外透明、弯曲照框算）：每次摆摄像头顺手写进去
    const box = { ...frameBox(t, area(), view, rotation ?? t.rotation ?? 0), circle: slots?.[wide() ? 'wide' : 'tall']?.round ? 1 : 0 };   // circle：圆形切口（魔镜；着色器里不能叫 round，那是自带函数的名字）
    for (const f of [CRT, SLOTMASK]) await call('SetSourceFilterSettings', { sourceName: lens.name, filterName: f.name, filterSettings: box, overlay: true }).catch(() => {});
    return true;
  }
  // 转方向：框的中心和大小照旧
  async function orient(rotation) {
    const item = { sceneName: lens.scene, sceneItemId: lens.id }, t = (await call('GetSceneItemTransform', item)).sceneItemTransform;
    if (!(t.sourceWidth > 0 && t.sourceHeight > 0)) return false;
    const was = canvas ? frameView(t, area()) : {};
    await frame({ ...was, zoom: Math.max(1, was.zoom ?? 1) }, rotation);   // 转了方向：框照原来的中心，至少盖满画布（缩小过的也回到盖满，转完再自己缩）
    if (edgeMode !== 'none') await edges(lens.name).catch(() => {});   // 数字边缘跟着转
    return true;
  }
  // 换摄像头的中途（parked）：人挪在画面外、抠像关着。新摄像头出了画面、尺寸稳了，就把抠像打开、等一下再把人放回来（原来就在画面里的话）。
  async function unpark() {
    if (!parked || unparking || !lens || lens.name !== parked.source) return;
    const [w, h] = lens.size, size = `${w}x${h}`;
    if (!(w > 0 && h > 0) || size !== parked.last) { parked.last = size; parked.seen = w > 0 && h > 0 ? 1 : 0; if (size !== parked.before) parked.changed = true; return; }
    parked.seen++;
    const waited = Date.now() - parked.at;
    if (parked.seen < 2 || waited < settle.steady || (!parked.changed && waited < settle.sameSize)) return;
    unparking = true;
    try {
      const want = (await loadPrefs())[parked.name]?.rotation ?? 0, item = { sceneName: lens.scene, sceneItemId: lens.id };
      if (((await call('GetSceneItemTransform', item)).sceneItemTransform.rotation || 0) !== want) await orient(want);   // 这个摄像头上次转到几度就转到几度（没记过就是不转）
      const was = saved(parked.name); await frame({ zoom: was.zoom ?? 1, x: was.x ?? .5, y: was.y ?? .5 });   // 取景框也照它上次的（没记过就是最大的框、居中；横屏、竖屏各记各的）
      for (const filterName of parked.filters) await call('SetSourceFilterEnabled', { sourceName: parked.source, filterName, filterEnabled: true });
      if (parked.back) {
        await sleep(settle.mask);
        const item = { sceneName: lens.scene, sceneItemId: lens.id }, y = (await call('GetSceneItemTransform', item)).sceneItemTransform.positionY;
        if (y >= AWAY / 2) await call('SetSceneItemTransform', { ...item, sceneItemTransform: { positionY: y - AWAY } });
      }
      parked = null;
    } catch { /* 下一轮再试 */ } finally { unparking = false; }
  }
  async function refresh() {
    try {
      const [stream, cam, scene, video] = await Promise.all([call('GetStreamStatus'), call('GetVirtualCamStatus'), call('GetCurrentProgramScene'), call('GetVideoSettings').catch(() => null)]);
      if (video?.baseWidth > 0) canvas = { width: video.baseWidth, height: video.baseHeight };   // 横竖屏可能在 OBS 里被改过：每一轮都看
      // 每次连上 OBS，虚拟摄像头没开就顺手打开：不用主播自己点。看到它真的开了才算数——OBS 刚启动、相机扩展还没就绪时，
      // 它会答应“好”却不开（实测过），所以没开就隔一轮再试，最多五次；开成以后有人手动关了，就不再抢着开。
      // OBS 这次启动时虚拟摄像头的扩展没加载上（见 extensionFailed）：不再白点，直接告诉主播重开 OBS，直播台上出「重开 OBS」。
      if (cam.outputActive) { fresh = 0; broken = false; }
      else if (fresh > 0) {
        fresh--;
        if (broken === null) broken = await checkExtension();
        if (broken) { fresh = 0; problem = BROKEN; }
        else {
          try { await call('StartVirtualCam'); cam.outputActive = !!(await call('GetVirtualCamStatus')).outputActive; problem = cam.outputActive || fresh ? '' : '虚拟摄像头没打开：OBS 答应了却没开，到 OBS 里点一下「启动虚拟摄像机」'; }
          catch (e) { problem = `虚拟摄像头没打开：${e.message}`; }
          if (cam.outputActive) fresh = 0;
          else if (!fresh && await checkExtension()) { broken = true; problem = BROKEN; }
        }
      }
      if (cam.outputActive) problem = '';
      const sceneName = scene.sceneName || scene.currentProgramSceneName || '';
      let camera = await lookAtCamera(sceneName);
      if (lens && (listedFor !== lens.name || Date.now() - listedAt > LIST_EVERY)) await listCameras();
      else await listMics();   // 麦克风每一轮都看：拔了接收器马上知道、静音了马上知道（直播台要显示麦克风的连接和静音）
      if (parked) { await unpark(); if (!parked) camera = await lookAtCamera(sceneName); }   // 换好了、人放回来了：再看一眼
      void watchInk();
      // OBS 收没收到抠像遮罩（「抠像遮罩」那个画面有没有尺寸）：服务照它决定能不能用 RVM 那层，用着的时候收不到了马上退回苹果（见 server.mjs）
      // 光有尺寸不够（「抠像遮罩」可能有尺寸、画面却是全黑全透明，RVM 那层照它会把人整个抠没）：再截一张 32 宽的小图看真有画面——
      // 不能全是 0，也不能连着三次一模一样（抠像器停了、OBS 还留着最后一帧；摄像头画面总有噪点，活着的时候每次都不一样）。
      if (lens) {
        try {
          const item = ((await call('GetSceneItemList', { sceneName: lens.scene })).sceneItems || []).find(i => i.sourceName === MATTE.input);
          const sized = !!item && ((await call('GetSceneItemTransform', { sceneName: lens.scene, sceneItemId: item.sceneItemId })).sceneItemTransform?.sourceWidth || 0) > 0;
          let live = false;
          if (sized) {
            const shot = String((await call('GetSourceScreenshot', { sourceName: MATTE.input, imageFormat: 'png', imageWidth: 32 })).imageData || '');
            const body = shot.split(',')[1] || '';
            maskShots = [...maskShots.slice(-2), body];
            live = body.length > 0 && !blankPng(body) && !(maskShots.length === 3 && maskShots.every(x => x === body));
          }
          maskOk = sized && live;
        } catch { maskOk = false; }
      }
      const next = { connected: true, streaming: !!stream.outputActive, virtualcam: !!cam.outputActive, scene: sceneName, wide: wide(), problem, camera, ...(broken && !cam.outputActive ? { restart: true } : {}), ...(lens && devices ? { cameras: devices.list, device: devices.current || prefs?.__released?.id || '' } : {}), ...(mics ? { mics: mics.list, mic: mics.current, micMuted: mics.muted, micHere: mics.here } : {}), ...(lens && warmColor ? { warm: warmColor } : {}), ...(lens ? { view: lens.view, matte: matteMode, maskOk, edge: edgeMode, ...(edgeMode !== 'none' ? { grade: gradeOn, light: lightOn, noir: noirOn, paper: paperOn, retro: retroOn, crt: crtOn, slotmask: maskBoxOn, edgestyle: edgeStyleOn, knobs } : {}) } : {}) };
      if (JSON.stringify(next) !== JSON.stringify(status)) { status = next; onChange(); }
    } catch { /* 断了的话 onclose 会处理 */ }
  }
  const poll = setInterval(() => { if (ready) void refresh(); }, pollMs);
  void connect();
  return {
    status: () => status,
    // 直播录像用（recorder.mjs）：开始 / 停止 / 切段 / 看录了多大，只认这几个请求
    record: (type, data) => { if (!/^(GetRecordStatus|StartRecord|StopRecord|SplitRecordFile|SetRecordDirectory|GetRecordDirectory)$/.test(type)) return Promise.reject(new Error('不支持的录像请求')); return call(type, data); },
    ink: () => ({ seen: inkSeen, fixedAt: inkFixedAt }),   // 乱码边缘最近一次数到几个绿点、最近一次自己重建是什么时候（测试和排查用）
    // 现在正在出去的那幅画面，缩小成一张 JPEG，给直播台当预览。竖屏 405 宽（405×720）；横屏 1280 宽（1280×720）——
    // 横屏要是也只取 405 宽，只剩 405×228，放大到预览框里人糊成一片。
    async frame(width = wide() ? 1280 : 405) {
      const shot = await call('GetSourceScreenshot', { sourceName: status.scene, imageFormat: 'jpg', imageWidth: width, imageCompressionQuality: 72 });
      return Buffer.from(shot.imageData.slice(shot.imageData.indexOf(',') + 1), 'base64');
    },
    // what：'stream' 是 OBS「设置 → 直播」里填的那一路推流，'virtualcam' 是虚拟摄像头，'camera' 是场景里的真摄像头（关了以后画面里没有人，话题和背景图照常；那一项不关、只挪出画面再放开设备，见 lookAtCamera）。
    async set(what, on) {
      if (what === 'camera') {
        if (!lens) throw new Error('场景里没有摄像头');
        if (parked) { parked.back = !!on; return; }   // 正在换摄像头：抠像还没开，现在挪回来就是没抠像的人。记下来，换好了照这个放
        const item = { sceneName: lens.scene, sceneItemId: lens.id };
        if (on && !lens.enabled) await call('SetSceneItemEnabled', { ...item, sceneItemEnabled: true });   // 有人在 OBS 里把那一项关了：开的时候顺手打开
        // 关摄像头连设备也放开（只把人挪出画面的话，OBS 还在取画面，相机灯一直亮）：
        // 人先挪出画面，再关掉苹果抠像（换设备时它会让 OBS 崩，见 FRAGILE），把设备清空；用的是哪台、关了哪些抠像记在本机偏好里，重启服务也记得。
        // 开的时候走换摄像头那条路（pick）把那台接回来，出了稳定画面再开抠像、把人放回来。在 OBS 里关掉那一项会让有的摄像头从 USB 上掉线（见上面），清空设备不会（实测 Link 2C Pro 断开再接上正常）。
        const released = (await loadPrefs()).__released;
        if (on && released) {
          await listCameras();
          if (!devices?.list.some(d => d.id === released.id)) throw new Error(`${released.name || '原来那台摄像头'}现在没接着`);
          delete prefs.__released; await savePrefs();
          return this.pick(released.id, { again: true, back: true, filters: released.filters });
        }
        const y = (await call('GetSceneItemTransform', item)).sceneItemTransform.positionY, away = y >= AWAY / 2;
        if (away === !!on) await call('SetSceneItemTransform', { ...item, sceneItemTransform: { positionY: y + (on ? -AWAY : AWAY) } });
        if (!on && !released) {
          await listCameras();
          if (devices?.current) {
            const { filters = [] } = await call('GetSourceFilterList', { sourceName: lens.name });
            const fragile = filters.filter(f => f.filterEnabled !== false && FRAGILE.test(f.filterKind || '')).map(f => f.filterName);
            for (const filterName of fragile) await call('SetSourceFilterEnabled', { sourceName: lens.name, filterName, filterEnabled: false });
            await sleep(settle.drain);
            prefs.__released = { id: devices.current, name: devices.list.find(d => d.id === devices.current)?.name || '', filters: fragile }; await savePrefs();
            await call('SetInputSettings', { inputName: lens.name, inputSettings: { device: '', device_name: '' }, overlay: true });
            devices.current = '';
          }
        }
        await refresh(); return;
      }
      if (what !== 'stream' && what !== 'virtualcam') throw new Error('不支持的操作');
      await call(what === 'stream' ? (on ? 'StartStream' : 'StopStream') : (on ? 'StartVirtualCam' : 'StopVirtualCam'));
      setTimeout(refresh, 700);
    },
    // 换摄像头：id 是 status().cameras 里的一个。先重新看一眼列表，不在里面（拔掉了）就不换。
    // 为了不让 OBS 崩（见 FRAGILE）：先把人挪出画面、关掉抠像，等它手上那一帧算完再换设备；新摄像头出了稳定的画面，unpark 打开抠像、把人放回来。
    // 直播台这边最多等 settle.wait；还没出画面就先回话，之后出了画面照样自己放回来。
    // 换麦克风：id 是 status().mics 里的一个（“default” 是跟着系统走）。只换这个来源用的设备，音量、静音、滤镜都不动。
    // 麦克风静音 / 打开：OBS 里那个麦克风来源的静音（推出去的声音没有麦克风；波形照样显示）
    async micMute(on) {
      await listMics();
      if (!mics) throw new Error('OBS 里没有麦克风来源');
      await call('SetInputMute', { inputName: mics.input, inputMuted: !!on });
      mics.muted = !!on; await refresh();
    },
    async pickMic(id) {
      await listMics();
      if (!mics) throw new Error('OBS 里没有麦克风来源');
      if (!mics.list.some(m => m.id === id)) throw new Error('这个麦克风现在没接着');
      if (id === mics.current) return;
      await call('SetInputSettings', { inputName: mics.input, inputSettings: { device_id: id }, overlay: true });
      mics.current = id; await refresh();
    },
    // again：同一台也真的断开再接上（「重接摄像头」用，见下面 reopen）
    // back：换好以后把人放进画面（开摄像头时用，原来是关着的）；filters：换好以后要打开的抠像（关摄像头时关掉的那些）
    async pick(id, { again = false, back = null, filters: reopenFilters = [] } = {}) {
      if (!lens) throw new Error('场景里没有摄像头');
      // 上一台一直不出画面的：等够了允许换别的，欠着的抠像和「放回画面」接着算
      const stuck = parked && Date.now() - parked.at > settle.wait * 4 ? parked : null;
      if (parked && !stuck) throw new Error('正在换摄像头，等一下');
      await listCameras();
      const found = devices?.list.find(d => d.id === id);
      if (!found) throw new Error('这个摄像头现在没接着');
      if (prefs?.__released && back === null) { prefs.__released = { ...prefs.__released, id: found.id, name: found.name }; await savePrefs(); return; }   // 摄像头关着时选别的：只记下来，开的时候接这一台（关着就不连）
      if (found.id === devices.current && !again) return;
      const source = lens.name, item = { sceneName: lens.scene, sceneItemId: lens.id };
      const { filters = [] } = await call('GetSourceFilterList', { sourceName: source });
      const y = (await call('GetSceneItemTransform', item)).sceneItemTransform.positionY;
      const live = filters.filter(f => f.filterEnabled !== false && FRAGILE.test(f.filterKind || '')).map(f => f.filterName);
      parked = { name: found.name, source, filters: [...new Set([...(stuck?.filters || []), ...live, ...reopenFilters.filter(n => filters.some(f => f.filterName === n))])], back: back ?? stuck?.back ?? y < AWAY / 2, at: Infinity, before: lens.size.join('x'), last: '', seen: 0, changed: false };
      try {
        if (y < AWAY / 2) await call('SetSceneItemTransform', { ...item, sceneItemTransform: { positionY: y + AWAY } });
        for (const filterName of live) await call('SetSourceFilterEnabled', { sourceName: source, filterName, filterEnabled: false });
        await sleep(settle.drain);
        if (again && devices.current) { await call('SetInputSettings', { inputName: source, inputSettings: { device: '', device_name: '' }, overlay: true }); await sleep(settle.drop ?? 1500); }   // 先放开这台相机，OBS 才会重新打开它
        await call('SetInputSettings', { inputName: source, inputSettings: { device: found.id, device_name: found.name }, overlay: true });
        devices.current = found.id;
      } finally { parked.at = Date.now(); }   // 中途出错也一样：画面稳了就把抠像和人放回去
      for (const end = Date.now() + settle.wait; parked && Date.now() < end;) { await refresh(); if (parked) await sleep(250); }
      if (parked) throw new Error(`${found.name}还没出画面，出了画面会自己把人放回来`);
    },
    // 重接摄像头（直播台上一个按钮，手动重启卡住的摄像头）：摄像头画面冻住时（OBS 里那一路还有尺寸、但一直是同一帧，
    // 服务的 revive 只管没画面、看不出冻住），把现在用的这台断开再接上。走和换摄像头一样的路：人先挪出画面、苹果抠像关掉，接上、画面稳了再放回来。
    async reopen() {
      if (!lens) throw new Error('场景里没有摄像头');
      await listCameras();
      if ((await loadPrefs()).__released) throw new Error('摄像头关着，打开它就会重新接上');
      if (!devices?.current) throw new Error('OBS 里的摄像头没选设备');
      return this.pick(devices.current, { again: true });
    },
    // 摄像头的色调（直播台上弹窗自己选）：改那层“暖黄补光”的颜色，#rrggbb；那一层没有就先加上。OBS 自己记着，重启还在。
    // 人物边缘：off 关掉，code 乱码数字，pixel 像素方块
    async edge(mode) {
      if (!lens) throw new Error('场景里没有摄像头');
      if (mode !== 'off' && !EDGES[mode]) throw new Error('没有这种边缘');
      if (edgeMode === 'none') throw new Error('OBS 里没装 obs-shaderfilter 插件');
      for (const [m, e] of Object.entries(EDGES)) await call('SetSourceFilterEnabled', { sourceName: lens.name, filterName: e.name, filterEnabled: m === mode }).catch(() => {});
      edgeMode = mode; await refresh();
    },
    // 黑客帝国调色开、关（服务按特效开关：黑客帝国开，黑板关）
    // 乱码边缘的字表（服务用 mac/Glyphs.swift 画好的那张，和背景数字雨同一批字）：记下来，连着 OBS 就马上写进那一层
    async glyphs(info) {
      glyphInfo = info?.path ? info : null;
      if (lens && edgeMode !== 'none') await edges(lens.name).catch(() => {});
    },
    // 人放在画面的哪一块（每套特效位置不一样，比如旧报纸在照片框里、上电视在下面那台电视里）：
    // { tall: {x,y,w,h}, wide: {...} }（画布的几分之几），null 回到铺满整个画布。换的时候人在框里的取景（放大多少、看哪儿）不变，整幅缩进新的那一块。
    async slot(next, key = '') {
      // 第一次（服务刚起来）不管一样不一样都摆一遍：OBS 里摄像头可能还停在上次那一块里，不摆的话这里以为本来就是铺满，
      // 人会一直缩在上次那一块那么大。摆的时候照这个摄像头存着的取景（放大多少、看哪儿），不从 OBS 里现在的样子倒推。
      const same = JSON.stringify(next || null) === JSON.stringify(slots || null) && slotKey === (next ? key : '');
      if (slotsSet && same) return;
      slots = next || null; slotKey = next ? key : '';
      if (!lens || !canvas) return;
      slotsSet = true;
      await loadPrefs(); const v = saved(await deviceName().catch(() => ''));
      await frame({ zoom: v.zoom || 1, x: v.x ?? .5, y: v.y ?? .5 });
      await refresh();
    },
    // 自动取景（抠像以后人铺满那一块，身体接住框底，不浮在半空）：
    // 照抠像器送来的那一帧（「抠像遮罩」，带透明度，上下是反的）量出人在哪，把这一块的取景框摆成：底边对准人的下沿（身体从照片框底边长出来）、顶上给头留一点、宽度包住人，
    // 再按这一块的比例定大小；存成这一套特效的取景。摄像头转过 90° 的先不管。返回摆好的取景，量不到人就返回 null。
    // 边缘风格：style 1 素描、2 显像管、3 网点、4 柔光、5 胶片、6 粉笔，color 是柔光的颜色（#rrggbb）；null 关掉
    async edgeStyle(spec) {
      if (!lens || edgeMode === 'none') return;
      const want = !!spec?.style;
      if (want) {
        const hex = String(spec.color || '#ffffff').replace('#', ''), ch = i => Math.round(parseInt(hex.slice(i, i + 2), 16) / 255 * 1000) / 1000;
        await call('SetSourceFilterSettings', { sourceName: lens.name, filterName: EDGESTYLE.name, filterSettings: { style: spec.style, cr: ch(0), cg: ch(2), cb: ch(4), opacity: Number.isFinite(spec.opacity) ? spec.opacity : 1 }, overlay: true }).catch(() => {});
      }
      if (want !== edgeStyleOn) { await call('SetSourceFilterEnabled', { sourceName: lens.name, filterName: EDGESTYLE.name, filterEnabled: want }).catch(() => {}); edgeStyleOn = want; await refresh(); }
    },
    async fitPerson() {
      if (!lens || !canvas || !slots) return null;
      const t = (await call('GetSceneItemTransform', { sceneName: lens.scene, sceneItemId: lens.id })).sceneItemTransform;
      if (!(t.sourceWidth > 0) || Math.round((t.rotation || 0) / 90) % 2) return null;
      let shot; try { shot = String((await call('GetSourceScreenshot', { sourceName: MATTE.input, imageFormat: 'png', imageWidth: 96 })).imageData || '').split(',')[1]; } catch { return null; }
      const img = shot && pngAlpha(shot), p = img && personBox(img, true); if (!p) return null;
      const r = area(), a = r.width / r.height, sw = t.sourceWidth, sh = t.sourceHeight;
      const bottom = p.bottom * sh, top = Math.max(0, p.top * sh - (p.bottom - p.top) * sh * .08);   // 头顶留一点
      let bh = bottom - top, bw = bh * a;
      const need = (p.right - p.left) * sw * 1.08; if (bw < need) { bw = need; bh = bw / a; }   // 宽度不够包住人：放宽，高往上加（底边不动）
      const bw0 = Math.min(sw, sh * a), zoom = Math.min(4, Math.max(1, bw0 / bw));
      const realH = (bw0 / zoom) / a, view = { zoom: Math.round(zoom * 1000) / 1000, x: Math.round(((p.left + p.right) / 2) * 1000) / 1000, y: Math.round(Math.min(1, (bottom - realH / 2) / sh) * 1000) / 1000 };
      await frame(view);
      const name = await deviceName().catch(() => ''); await refresh();
      if (name && slotKey && lens?.view) { await loadPrefs(); const mine = prefs[name]?.slots || {}; prefs[name] = { ...prefs[name], slots: { ...mine, [slotKey]: { ...mine[slotKey], [wide() ? 'wide' : 'tall']: { zoom: lens.view.zoom, x: lens.view.x, y: lens.view.y } } } }; await savePrefs(); }
      return view;
    },
    // 场景补光、黑白报纸开、关（服务按特效开关）
    async layer(which, on) {
      const e = { light: LIGHT, noir: NOIR, paper: PAPER, retro: RETRO, crt: CRT, slotmask: SLOTMASK }[which];
      if (!e || !lens || edgeMode === 'none') return;
      await call('SetSourceFilterEnabled', { sourceName: lens.name, filterName: e.name, filterEnabled: !!on });
      if (which === 'light') lightOn = !!on; else if (which === 'noir') noirOn = !!on; else if (which === 'paper') paperOn = !!on; else if (which === 'retro') retroOn = !!on; else if (which === 'crt') crtOn = !!on; else if (which === 'slotmask') maskBoxOn = !!on;
      await refresh();
    },
    // 背景的光（背景那一页量出来的左、右两边的颜色和整体亮度，0–1）：写进场景补光那一层。最快一秒十五次，来得更快就只写最新的那次。
    light(v) {
      if (!lens || !lightOn || !ready) return;
      lightNext = v; if (lightTimer) return;
      const wait = Math.max(0, 66 - (Date.now() - lightAt));
      lightTimer = setTimeout(() => {
        lightTimer = null; lightAt = Date.now(); const x = lightNext; lightNext = null; if (!x || !lens) return;
        const f = k => Math.round(Math.min(1, Math.max(0, Number(x[k]) || 0)) * 1000) / 1000;
        void call('SetSourceFilterSettings', { sourceName: lens.name, filterName: LIGHT.name, filterSettings: { lr: f('lr'), lg: f('lg'), lb: f('lb'), rr: f('rr'), rg: f('rg'), rb: f('rb'), amb: f('amb') }, overlay: true }).catch(() => {});
      }, wait);
    },
    async grade(on) {
      if (!lens || edgeMode === 'none') return;
      await call('SetSourceFilterEnabled', { sourceName: lens.name, filterName: GRADE.name, filterEnabled: !!on });
      gradeOn = !!on; await refresh();
    },
    // 微调：which 是 code、pixel、grade 哪一层，key 是着色器里那个数的名字；超出范围的拉回范围里
    async tune(which, key, value) {
      if (!lens) throw new Error('场景里没有摄像头');
      if (edgeMode === 'none') throw new Error('OBS 里没装 obs-shaderfilter 插件');
      const knob = knobs[which]?.find(k => k.key === key);
      if (!knob) throw new Error('没有这一项');
      const v = Math.min(knob.max, Math.max(knob.min, Number(value)));
      if (!Number.isFinite(v)) throw new Error('数不对');
      await call('SetSourceFilterSettings', { sourceName: lens.name, filterName: LOOKS[which].name, filterSettings: { [key]: v }, overlay: true });
      knob.value = v; knobs = { ...knobs }; await refresh();
    },
    async tint(color) {
      if (!/^#[0-9a-f]{6}$/i.test(color)) throw new Error('颜色不对');
      if (!lens) throw new Error('场景里没有摄像头');
      if (!warmColor) await warm(lens.name);
      await call('SetSourceFilterSettings', { sourceName: lens.name, filterName: WARM.name, filterSettings: { color_multiply: multiply(color) }, overlay: true });
      warmColor = color.toLowerCase(); await refresh();
    },
    // 抠像器（重）起了：照它报的 Syphon 编号和程序名接「抠像遮罩」（实测只按名字找的话，抠像器重起以后 OBS 常常接不上）。
    async matteSource({ uuid, app }) {
      if (!uuid) return;
      await call('SetInputSettings', { inputName: MATTE.input, inputSettings: { name: MATTE.server, app_name: app || 'Python', uuid, allow_transparency: true }, overlay: true });
    },
    // 抠像用哪一层（见 MATTE）：rvm 开 RVM 那层、关苹果那层；apple 反过来。换摄像头的中途不换（苹果那层这时由换摄像头那一套管着）。
    async matte(mode) {
      if (!['rvm', 'apple', 'none'].includes(mode)) throw new Error('不认识的抠像');   // none：不抠，整幅画面（透明背景）
      if (!lens) throw new Error('场景里没有摄像头');
      if (parked) throw new Error('正在换摄像头，等一下');
      const filters = (await call('GetSourceFilterList', { sourceName: lens.name })).filters || [];
      if (mode === 'rvm' && !filters.some(f => f.filterName === MATTE.name)) throw new Error('RVM 抠像那一层还没装上');
      if (mode === 'rvm') {   // OBS 真收到遮罩了才切（抠像器在跑、OBS 却没接上它的 Syphon 画面时，遮罩全黑，人会被整个抠掉）
        const item = ((await call('GetSceneItemList', { sceneName: lens.scene })).sceneItems || []).find(i => i.sourceName === MATTE.input);
        const t = item ? (await call('GetSceneItemTransform', { sceneName: lens.scene, sceneItemId: item.sceneItemId })).sceneItemTransform : null;
        if (!(t?.sourceWidth > 0)) throw new Error('OBS 还没收到抠像遮罩');
      }
      if (mode === 'rvm') await call('SetSourceFilterEnabled', { sourceName: lens.name, filterName: MATTE.name, filterEnabled: true });   // 先开新的再关旧的，中间不露背景
      for (const f of filters.filter(f => APPLE.test(f.filterKind || ''))) await call('SetSourceFilterEnabled', { sourceName: lens.name, filterName: f.filterName, filterEnabled: mode === 'apple' });
      if (mode !== 'rvm' && filters.some(f => f.filterName === MATTE.name)) await call('SetSourceFilterEnabled', { sourceName: lens.name, filterName: MATTE.name, filterEnabled: false });
      matteMode = mode; await refresh();
    },
    // 横屏 / 竖屏（见 WIDE）：OBS 的画布换成 1920×1080 或 1080×1920，场景里本机的网页（话题、前景）和底色跟着换大小、铺满，摄像头照这个方向上次的取景框重新摆。
    // OBS 有输出开着时不让改画布：推流中不换（会断流）；虚拟摄像头开着就先关、改完再开（抖音直播伴侣那边会黑一下，所以直播中服务那头就不让换）。
    async layout(on) {
      const want = on ? WIDE : TALL, v = await call('GetVideoSettings');
      if (v.baseWidth === want.width && v.baseHeight === want.height) return;
      const [stream, cam] = await Promise.all([call('GetStreamStatus'), call('GetVirtualCamStatus')]);
      if (stream.outputActive) throw new Error('正在推流，先停掉推流再换横竖屏');
      if (parked) throw new Error('正在换摄像头，等一下');
      if (cam.outputActive) {
        await call('StopVirtualCam');
        for (let i = 0; i < 40 && (await call('GetVirtualCamStatus')).outputActive; i++) await sleep(100);
      }
      try {
        await call('SetVideoSettings', { baseWidth: want.width, baseHeight: want.height, outputWidth: want.width, outputHeight: want.height });
        canvas = { width: want.width, height: want.height };
        const sceneName = (await call('GetCurrentProgramScene')).sceneName;
        for (const item of (await call('GetSceneItemList', { sceneName })).sceneItems || []) {
          const kind = item.inputKind || '';
          let ours = kind === 'color_source_v3' || kind === 'color_source';
          if (kind === 'browser_source') { const url = (await call('GetInputSettings', { inputName: item.sourceName })).inputSettings?.url || ''; ours = /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?\/wall/.test(url); }
          if (!ours) continue;
          await call('SetInputSettings', { inputName: item.sourceName, inputSettings: { width: want.width, height: want.height }, overlay: true });
          await call('SetSceneItemTransform', { sceneName, sceneItemId: item.sceneItemId, sceneItemTransform: { positionX: 0, positionY: 0, scaleX: 1, scaleY: 1, rotation: 0, alignment: 5, boundsType: 'OBS_BOUNDS_NONE', cropLeft: 0, cropRight: 0, cropTop: 0, cropBottom: 0 } });
        }
        if (lens) { const name = await deviceName(); await loadPrefs(); const was = saved(name); await frame({ zoom: was.zoom ?? 1, x: was.x ?? .5, y: was.y ?? .5 }); }
      } finally {
        if (cam.outputActive) await call('StartVirtualCam').catch(() => {});
      }
      await refresh();
    },
    // 取景框（见 framePlacement）：zoom 1–4（1 是最大的框），x、y 是框的中心（原画面的 0–1）。按摄像头记住。
    async framing({ zoom, x, y } = {}) {
      if (!lens) throw new Error('场景里没有摄像头');
      if (parked) throw new Error('正在换摄像头，等一下');
      if (!await frame({ zoom, x, y })) throw new Error('摄像头还没画面');
      const name = await deviceName(); await refresh();
      if (name && lens?.view) {
        const { zoom: z, x: cx, y: cy } = lens.view; await loadPrefs();
        if (slotKey) { const mine = prefs[name]?.slots || {}; prefs[name] = { ...prefs[name], slots: { ...mine, [slotKey]: { ...mine[slotKey], [wide() ? 'wide' : 'tall']: { zoom: z, x: cx, y: cy } } } }; }   // 这套特效的那一块单独记
        else prefs[name] = wide() ? { ...prefs[name], wide: { zoom: z, x: cx, y: cy } } : { ...prefs[name], zoom: z, x: cx, y: cy };
        await savePrefs();
      }
    },
    // 摄像头自己的原画面（抠像、裁剪之前），给控制台里的取景小图用。
    async lensShot(width = 360) {
      if (!lens) throw new Error('场景里没有摄像头');
      const shot = await call('GetSourceScreenshot', { sourceName: lens.name, imageFormat: 'jpg', imageWidth: width, imageCompressionQuality: 70 });
      return Buffer.from(shot.imageData.slice(shot.imageData.indexOf(',') + 1), 'base64');
    },
    // 人占满全屏（见 cover）
    async fill() {
      if (!lens) throw new Error('场景里没有摄像头');
      if (parked) throw new Error('正在换摄像头，等一下');
      if (!await frame({ zoom: 1, x: .5, y: .5 })) throw new Error('摄像头还没画面');
      await refresh();
    },
    // 把摄像头画面顺时针转 90°（竖着架的摄像头出来的画面是横躺的），并记下这个摄像头转到了几度。
    async rotate() {
      if (!lens) throw new Error('场景里没有摄像头');
      if (parked) throw new Error('正在换摄像头，等一下');
      const item = { sceneName: lens.scene, sceneItemId: lens.id };
      const next = (Math.round(((await call('GetSceneItemTransform', item)).sceneItemTransform.rotation || 0) / 90) * 90 + 90) % 360;
      if (!await orient(next)) throw new Error('摄像头还没画面，转不了');
      const name = await deviceName();
      if (name) { (await loadPrefs())[name] = { ...prefs[name], rotation: next }; await savePrefs(); }
      await refresh();
    },
    // 让 OBS 那一路推流指向本机中转并开始推（各平台的转推从中转取这一路）。OBS 正往别处推着就不动它，报错。
    // 一次只办一件（实测：直播台点「开始」和转推的两秒一轮同时叫 OBS 开推，OBS 一下收到两个 StartStream，连上两次、自己停掉、卡在“在推却一个字节没发”，只有重开 OBS 才好）
    feed(server, key) { feeding ||= this.feedInner(server, key).finally(() => { feeding = null; }); return feeding; },
    async feedInner(server, key) {
      const [now, stream] = await Promise.all([call('GetStreamServiceSettings'), call('GetStreamStatus')]);
      const same = now.streamServiceType === 'rtmp_custom' && now.streamServiceSettings?.server === server && now.streamServiceSettings?.key === key;
      if (stream.outputActive && !same) throw new Error('OBS 正在往别的地方推流，先在 OBS 里停掉');
      if (!same) await call('SetStreamServiceSettings', { streamServiceType: 'rtmp_custom', streamServiceSettings: { server, key, use_auth: false } });
      if (!stream.outputActive) await call('StartStream');
      setTimeout(refresh, 700);
    },
    // DJ 台放的视频、特效的掌声要出声进直播（见 dj.mjs、wall.js）：OBS 里垫在人身后的背景页面（/wall?backdrop=1）和叠在人前面的前景页面（/wall?front=1）都要勾上“通过 OBS 控制音频”，
    // 不勾的话声音从这台电脑的喇叭直接出去，进不了推流。改这一项 OBS 会把这个页面重开一遍（背景闪一下），所以直播中（live）不改，报错让主播知道。
    // monitor：主播自己也从耳机听 DJ 台的视频（OBS 的“监听并输出”）；用喇叭的话会被麦克风再收进去一遍，所以默认不开。前景层的特效声音一直监听（见下面）。
    // 总音量（除主播自己说话以外的所有声音）：
    // 朗读、DJ 台的视频、特效的声音都从画面页（背景层、前景层）出来，把 OBS 里这两个来源的音量一起调，主播自己的麦克风是另一路，不动。监听跟着一起变。
    async wallVolume(mul) {
      const v = Math.max(0, Math.min(1, Number(mul)));
      if (!Number.isFinite(v)) return;
      for (const input of (await call('GetInputList', { inputKind: 'browser_source' })).inputs || []) {
        const url = (await call('GetInputSettings', { inputName: input.inputName })).inputSettings?.url || '';
        if (/^https?:\/\/(127\.0\.0\.1|localhost)[:/]/.test(url) && /\/wall\?(.*&)?(backdrop|front)=1/.test(url)) await call('SetInputVolume', { inputName: input.inputName, inputVolumeMul: v });
      }
    },
    async wallAudio({ live = false, monitor } = {}) {
      const walls = [];
      for (const input of (await call('GetInputList', { inputKind: 'browser_source' })).inputs || []) {
        const settings = (await call('GetInputSettings', { inputName: input.inputName })).inputSettings || {};
        if (/^https?:\/\/(127\.0\.0\.1|localhost)[:/]/.test(settings.url || '') && /\/wall\?(.*&)?(backdrop|front)=1/.test(settings.url)) walls.push({ name: input.inputName, settings });   // 背景层放 DJ 台的视频，前景层放特效的声音
      }
      if (!walls.length) throw new Error('OBS 里没有背景页面，声音进不了直播');
      for (const wall of walls) {
        if (!wall.settings.reroute_audio) {
          if (live) throw new Error('背景页面的声音还没接进 OBS：直播中接会让背景闪一下。下播后放一次就自动接上，或者在 OBS 里背景页面的属性里勾上“通过 OBS 控制音频”');
          await call('SetInputSettings', { inputName: wall.name, inputSettings: { reroute_audio: true }, overlay: true });
        }
        // 前景层（特效的掌声）一直“监听并输出”：主播自己也要听见特效响了；
        // 背景层（DJ 台的视频）听不听由直播台上那个耳机按钮管。
        const front = /front=1/.test(wall.settings.url);
        if (front) { if ((await call('GetInputAudioMonitorType', { inputName: wall.name })).monitorType === 'OBS_MONITORING_TYPE_NONE') await call('SetInputAudioMonitorType', { inputName: wall.name, monitorType: 'OBS_MONITORING_TYPE_MONITOR_AND_OUTPUT' }); }
        else if (typeof monitor === 'boolean') await call('SetInputAudioMonitorType', { inputName: wall.name, monitorType: monitor ? 'OBS_MONITORING_TYPE_MONITOR_AND_OUTPUT' : 'OBS_MONITORING_TYPE_NONE' });
      }
    },
    // 让 OBS 把地址里带 mark 的浏览器来源重新加载一遍（等于在它的属性里点「刷新」）。
    async reloadPages(mark) {
      for (const input of (await call('GetInputList', { inputKind: 'browser_source' })).inputs || []) {
        const url = (await call('GetInputSettings', { inputName: input.inputName })).inputSettings?.url || '';
        if (/^https?:\/\/(127\.0\.0\.1|localhost)[:/]/.test(url) && url.includes(mark)) await call('PressInputPropertiesButton', { inputName: input.inputName, propertyName: 'refreshnocache' });
      }
    },
    close() { closed = true; clearInterval(poll); clearTimeout(timer); try { ws?.close(); } catch { /* 已经关了 */ } },
  };
}
