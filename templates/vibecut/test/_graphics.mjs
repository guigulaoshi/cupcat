// HTML 动画测试用的几个包：普通网页（CSS 动画加 seek）、原生 OGraf（分步、退场、换图）。都写进临时目录
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

const put = async (dir, files) => { for (const [n, body] of Object.entries(files)) { const f = path.join(dir, n); await mkdir(path.dirname(f), { recursive: true }); await writeFile(f, body); } return dir; };
// 1×1 的红、绿 PNG
export const RED = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC', 'base64');
export const GREEN = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNg+M8AAAICAQB7CYF4AAAAAElFTkSuQmCC', 'base64');

// 左上角一块红的（CSS 动画，第 1 秒起往右挪 100 像素），下面一块蓝的（seek，每秒 100 像素），到 stop 整个消失
export const page = (dir, color = '#00f') => put(dir, {
  'index.html': '<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="style.css"></head><body><div id="a"></div><canvas id="c" width="400" height="100"></canvas><script src="lib/draw.js"></script></body></html>',
  'style.css': '@keyframes go{from{transform:translateX(0)}to{transform:translateX(100px)}}body{margin:0}#a{width:50px;height:50px;background:#f00;animation:go 1s linear 1s 1 both}canvas{position:absolute;left:0;top:100px}',
  'lib/draw.js': `const g=document.getElementById('c').getContext('2d');function seek(t,{stop}){if(window.data.boom)throw new Error('坏了');document.body.style.opacity=stop!=null&&t>=stop?0:1;g.clearRect(0,0,400,100);g.fillStyle=window.data.color||'${color}';g.fillRect(t*100,0,50,50)}`,
});
export const badPage = (dir, script) => put(dir, { 'index.html': `<!doctype html><canvas id="c" width="400" height="200"></canvas><script>const g=c.getContext('2d');${script}</script>` });
// 原生 OGraf：背景一张图，三步各亮一格；用到包里的模块和拼出来的地址
export const native = (dir, more = {}) => put(dir, {
  'card.ograf.json': JSON.stringify({ $schema: 'https://ograf.ebu.io/v1/specification/json-schemas/graphics/schema.json', id: 'test-card', name: '卡片', main: 'main.mjs', supportsRealTime: false, supportsNonRealTime: true, stepCount: 3,
    actionDurations: [{ type: 'playAction', duration: 200 }, { type: 'stopAction', duration: 500 }],
    schema: { type: 'object', required: ['title'], properties: { title: { type: 'string', default: '标题' }, side: { type: 'string', enum: ['left', 'right'], default: 'left' }, photo: { type: 'string', gddType: 'file-path/image-path', default: './img/red.png' } } }, ...more }),
  'img/red.png': RED,
  'main.mjs': `import { box } from './lib/box.mjs';
const BASE = new URL('./img/', import.meta.url).toString();
export default class extends HTMLElement {
  async load({ data }) { this.data = data; this.img = new Image(); this.img.src = data.photo || BASE + 'red.png'; await this.img.decode(); this.style.cssText = 'position:absolute;inset:0'; return { statusCode: 200 }; }
  async setActionsSchedule({ schedule }) { this.list = schedule; this.pics = new Map(); for (const x of schedule) if (x.action.type === 'updateAction' && x.action.params.data.photo) { const i = new Image(); i.src = x.action.params.data.photo; await i.decode(); this.pics.set(x, i); } }
  async goToTime({ timestamp: t }) {
    const past = this.list.filter(x => x.timestamp <= t), step = past.filter(x => x.action.type === 'playAction').length, over = past.some(x => x.action.type === 'stopAction'), pic = past.filter(x => this.pics.has(x)).at(-1);
    this.replaceChildren(); if (!step || over) return;
    const i = pic ? this.pics.get(pic) : this.img; i.style.cssText = 'position:absolute;left:300px;top:0;width:50px;height:50px'; this.append(i);
    for (let k = 0; k < step; k++) this.append(box(k * 60, 200));
  }
  async playAction() {} async stopAction() {} async updateAction() {} async customAction() {} async dispose() { this.replaceChildren(); }
}`,
  'lib/box.mjs': `export const box = (x, y) => { const b = document.createElement('div'); b.style.cssText = \`position:absolute;left:\${x}px;top:\${y}px;width:50px;height:50px;background:#0f0\`; return b; };`,
});
