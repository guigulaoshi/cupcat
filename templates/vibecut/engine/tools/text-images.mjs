// 导出时把字幕和文字画成透明 PNG（每段一张、工程画幅）：在后台无界面 Chrome 里用跟播放器同一个 web/text.js 画，所以成片里的字跟预览一样。
// 后台 Chrome 怎么起见 chrome.mjs。
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { openPage } from './chrome.mjs';

// clips 是要画的文字片段；回 Map(片段编号 → PNG 路径)，图放在 dir 里
export async function renderTexts(p, clips, dir) {
  const out = new Map();
  if (!clips.length) return out;
  const page = await openPage();
  try {
    await page.run(`import('/vibecut/web/text.js').then(m => { window.drawText = m.drawText; })`);
    const project = JSON.stringify({ width: p.width, height: p.height, fps: p.fps });
    for (const c of clips) {
      const png = await page.run(`(async () => {
        const p = ${project}, c = ${JSON.stringify({ name: c.name, props: c.props })};
        const canvas = document.createElement('canvas'); canvas.width = p.width; canvas.height = p.height;
        await document.fonts.ready;
        window.drawText(canvas.getContext('2d'), p, c);
        return canvas.toDataURL('image/png').split(',')[1];
      })()`);
      const file = path.join(dir, `text-${c.id}.png`);
      await writeFile(file, Buffer.from(png, 'base64'));
      out.set(c.id, file);
    }
    return out;
  } finally { await page.close(); }
}
