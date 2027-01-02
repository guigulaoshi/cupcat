// 采集一条视频项目的定稿文案、带时间字幕与切镜时间点，用于发布和收摊前自动留底到 work_texts。
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { workTextRecord } from './db.mjs';

export async function collectWorkTexts(projectKey, projectDir) {
  if (!projectKey || !projectDir) return [];
  const proj = path.join(projectDir, 'project');
  const out = [];
  // 1. 口播定稿文案（project/文案.txt）
  const script = await readFile(path.join(proj, '文案.txt'), 'utf8').catch(() => '');
  if (script.trim()) out.push(workTextRecord({ project: projectKey, kind: 'script', content: script }));

  // 2. OTIO 时间轴中的带时间字幕与切镜/配图点
  const files = await readdir(proj).catch(() => []);
  for (const name of files.filter(f => /^剪辑(?:\.[^.]+)?\.otio$/.test(f)).sort()) {
    const cutName = name === '剪辑.otio' ? 'default' : name.slice('剪辑.'.length, -'.otio'.length);
    const raw = await readFile(path.join(proj, name), 'utf8').catch(() => '');
    if (!raw) continue;
    let doc;
    try { doc = JSON.parse(raw); } catch { continue; }
    const tracks = doc?.tracks?.children || [];
    const subs = [], cuts = [];
    for (const track of tracks) {
      let t = 0;
      for (const item of track?.children || []) {
        const sr = item?.source_range || {};
        const dur = Number(sr?.duration?.value || 0) / Number(sr?.duration?.rate || 1);
        const schema = item?.OTIO_SCHEMA || '';
        const meta = item?.metadata || {};
        const text = meta?.text || meta?.subtitle || meta?.caption || '';
        if (text && typeof text === 'string') {
          subs.push({ at: Number(t.toFixed(2)), dur: Number(dur.toFixed(2)), text: text.trim() });
        }
        if (schema.startsWith('Clip.') && dur > 0) {
          cuts.push({ track: track?.name || track?.kind || '', at: Number(t.toFixed(2)), dur: Number(dur.toFixed(2)), name: item?.name || '' });
        }
        t += Number.isFinite(dur) ? dur : 0;
      }
    }
    if (subs.length) out.push(workTextRecord({ project: projectKey, cut_name: cutName, kind: 'subtitles', content: JSON.stringify(subs) }));
    if (cuts.length) out.push(workTextRecord({ project: projectKey, cut_name: cutName, kind: 'cuts', content: JSON.stringify(cuts) }));
  }

  // 3. 若 final/ 或 project/ 下有独立 .srt 字幕也留底
  for (const dir of [proj, path.join(projectDir, 'final')]) {
    const srts = (await readdir(dir).catch(() => [])).filter(f => f.endsWith('.srt')).sort();
    for (const f of srts) {
      const srt = await readFile(path.join(dir, f), 'utf8').catch(() => '');
      if (srt.trim()) out.push(workTextRecord({ project: projectKey, cut_name: f.replace(/\.srt$/, ''), kind: 'subtitles', content: srt }));
    }
  }
  return out;
}
