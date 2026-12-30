// 剪辑的缩略图：一个素材一张拼图（服务的 /vibecut/thumbs 用 ffmpeg 做，每 step 秒一张、一行 COLS 张），时间轴片段和素材格都从这张图上取格子。
// 图片素材没有拼图，直接用原图。
import { sourceSeconds } from '../core/render.mjs';
import { mediaSrc, localPath } from './preview.js';

// 拼图一行几张（跟 serve.mjs 的 THUMB_COLS 一样）、一张多高（像素）、一个素材最多几张
const COLS = 20, CELL_H = 96, MOST = 400;
const STEPS = [0.25, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300];

// 素材的拼图：{ url, step, count, w, h }；图片回 { image, w, h }；没有画面或者不在本机的回 null
export function thumbs(p, m) {
  if (!m?.video || m.graphic) return null;   // HTML 动画没有胶片条，片段上写名字
  const mw = m.width || p.width, mh = m.height || p.height, w = Math.min(512, Math.max(1, Math.round(CELL_H * mw / mh)));
  if (!(m.duration > 0)) return { image: mediaSrc(m), w, h: CELL_H };
  const file = localPath(m);
  if (!file) return null;
  const seconds = m.duration / p.fps, step = STEPS.find(s => seconds / s <= MOST) || Math.ceil(seconds / MOST);
  return { url: `/vibecut/thumbs?path=${encodeURIComponent(file)}&step=${step}&w=${w}&h=${CELL_H}`, step, count: Math.max(1, Math.ceil(seconds / step)), w, h: CELL_H };
}

// 素材第 seconds 秒在拼图上是第几张（取那一秒之前最近的一张）
export const cellAt = (t, seconds) => Math.min(t.count - 1, Math.max(0, Math.floor(seconds / t.step + 1e-6)));

// 把 el 的背景设成拼图的第 i 张，显示成 width×height
export function showCell(el, t, i, width, height) {
  if (t.image) { el.style.backgroundImage = `url("${t.image}")`; el.style.backgroundSize = `${width}px ${height}px`; return; }
  el.style.backgroundImage = `url("${t.url}")`;
  el.style.backgroundSize = `${COLS * width}px auto`;
  el.style.backgroundPosition = `${-(i % COLS) * width}px ${-Math.floor(i / COLS) * height}px`;
}

// 片段的胶片条：film 铺满片段，从片段左边起一格一格排，每格是那个位置上那一帧；只排 [from, to]（片段里的像素）这一段里的格子。
// height 是胶片条的高，ppf 一帧几像素
export function paintFilm(film, p, c, t, { height, ppf, from, to }) {
  const width = Math.max(1, Math.round(height * t.w / t.h)), last = Math.ceil(c.duration * ppf / width) - 1;
  const a = Math.max(0, Math.floor(from / width)), b = Math.min(last, Math.floor(to / width));
  const key = `${a}-${b}-${width}-${ppf}`;
  if (film.dataset.range === key) return;
  film.dataset.range = key;
  const cells = [];
  for (let k = a; k <= b; k++) {
    const cell = document.createElement('i');
    cell.style.left = `${k * width}px`; cell.style.width = `${width}px`;
    const i = t.image ? 0 : cellAt(t, sourceSeconds(p, c, c.start + k * width / ppf));
    cell.dataset.cell = String(i);
    showCell(cell, t, i, width, height);
    cells.push(cell);
  }
  film.replaceChildren(...cells);
}
