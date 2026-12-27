// 审片项目（只审已有成片）的保护检查：画面不能动，声音只许走一条路。
// 支持当前 OTIO 工程（剪辑.otio）以及旧版时间线 JSON。
import { readFileSync, realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { fromOtio } from '../engine/core/otio.mjs';

function fromProject(project) {
  const fps = project.fps || 30;
  const media = Object.entries(project.media || {}).map(([id, m]) => ({ id, src: m.url || m.path || id }));
  const disabledTracks = [];
  const clips = [];
  for (const t of project.tracks || []) {
    if (t.muted || t.hidden) disabledTracks.push(t.id);
    for (const c of t.items || []) {
      const kind = c.kind === 'audio' ? 'audio' : c.kind === 'video' ? 'video' : c.kind;
      clips.push({
        id: c.id,
        track: t.id,
        kind,
        mediaId: c.media || '',
        disabled: c.enabled === false,
        start: (c.start || 0) / fps,
        duration: (c.duration || 0) / fps,
        in: (c.in || 0) / fps,
        props: {
          volume: c.props?.volume ?? 1,
          speed: c.speed ?? c.props?.speed ?? 1,
        },
        keyframes: c.props?.keyframes || {},
      });
    }
  }
  return { disabledTracks, media, clips };
}

export function normalizeReviewDoc(saved) {
  const raw = saved?.document || saved;
  if (raw?.OTIO_SCHEMA && String(raw.OTIO_SCHEMA).startsWith('Timeline.')) {
    return fromProject(fromOtio(raw));
  }
  if (Array.isArray(raw?.tracks) && !Array.isArray(raw?.clips)) {
    return fromProject(raw);
  }
  return raw || {};
}

export function duplicateReviewAudio(saved) {
  const document = normalizeReviewDoc(saved);
  const disabled = new Set(document.disabledTracks || []);
  const media = new Map((document.media || []).map(m => [m.id, m]));
  const source = c => media.get(c.mediaId)?.src || c.mediaId;
  const audible = c => {
    if (c.disabled || disabled.has(c.track) || !['video', 'audio'].includes(c.kind)) return false;
    const values = [c.props?.volume ?? 1, ...(c.keyframes?.volume || []).map(k => k.v)];
    return values.some(v => Number(v) > 1e-4);
  };
  const clips = (document.clips || []).filter(audible), issues = [];
  for (let i = 0; i < clips.length; i++) for (let j = i + 1; j < clips.length; j++) {
    const a = clips[i], b = clips[j], start = Math.max(a.start, b.start), end = Math.min(a.start + a.duration, b.start + b.duration);
    if (!source(a) || source(a) !== source(b) || end <= start) continue;
    const ar = a.props?.speed ?? 1, br = b.props?.speed ?? 1;
    const at = (a.in ?? 0) + (start - a.start) * ar, bt = (b.in ?? 0) + (start - b.start) * br;
    if (ar === br && Math.abs(at - bt) < 1e-3) issues.push({ clips: [a.id, b.id], source: source(a), start, end, reason: 'same source time is audible through overlapping clips' });
  }
  return issues;
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  if (!process.argv[2]) {
    console.error('Usage: node check-review-audio.mjs <剪辑.otio|revision.json>');
    process.exitCode = 2;
  } else {
    try {
      const duplicates = duplicateReviewAudio(JSON.parse(readFileSync(process.argv[2], 'utf8')));
      console.log(JSON.stringify({ passed: duplicates.length === 0, duplicates, note: 'Configuration check only; does not replace listening or detect different files containing the same recording.' }, null, 2));
      process.exitCode = duplicates.length ? 1 : 0;
    } catch (error) {
      // 读不了跟「发现重复」分开
      console.error(`读不了 ${process.argv[2]}：${error.message}`);
      process.exitCode = 2;
    }
  }
}
