// 发布记录是事实，交付清单是明确要求。左栏、剪辑清单和日历从同一套规则取状态。
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { latestByTarget } from './db.mjs';
import { nameOk, nestedVideoDirs, projectKeyFromDir } from './paths.mjs';
import { cleanPlan } from '../../../vibecut/engine/serve.mjs';

export async function publicationManifest(dir) {
  const text = await readFile(path.join(dir, 'project', 'deliverables.json'), 'utf8').catch(() => '');
  try { return JSON.parse(text) || {}; } catch { return {}; }
}

// videos/ 下的全部视频目录（含下级），带认领发布记录要用的编号、对话和交付清单
export async function videoProjects(videos) {
  const top = (await readdir(videos, { withFileTypes: true }).catch(() => []))
    .filter(e => e.isDirectory() && nameOk(e.name)).map(e => ({ name: e.name, dir: path.join(videos, e.name) }));
  const readChat = dir => readFile(path.join(dir, '.catbox', 'chat.json'), 'utf8').then(JSON.parse).catch(() => null);
  return Promise.all([...top, ...await nestedVideoDirs(videos)].map(async p => {
    const chat = await readChat(p.dir);
    return { ...p, key: projectKeyFromDir(videos, p.dir), chatId: String(chat?.id || ''), chatName: String(chat?.name || '').trim(), template: String(chat?.template || ''), manifest: await publicationManifest(p.dir) };
  }));
}

const titleKey = title => String(title || '').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
const manifestTitles = manifest => (Array.isArray(manifest.copy) ? manifest.copy : [])
  .filter(c => c?.name === '标题' || c?.name === '英文标题').map(c => c.text).filter(Boolean);

// 新记录按完整路径认，目录改名或挪动后按记下的对话编号认。
// 旧库只用目录末级名：同名时用交付清单的确切标题认领；只剩一条下级视频叫这个名字时，两边都有标题就要对得上。歧义保留在原处。
export function publicationIndex(projects, records) {
  const byKey = new Map(projects.map(p => [p.key, p]));
  const byName = new Map();
  for (const p of projects) {
    const same = byName.get(p.name) || [];
    same.push(p);
    byName.set(p.name, same);
  }
  const rows = new Map(), unmatched = new Map();
  for (const row of records) {
    let project = byKey.get(row.project);
    if (!row.project.includes('/') && row.data?.project_path !== row.project) {
      const candidates = byName.get(row.project) || [];
      const wanted = titleKey(row.title), titled = p => manifestTitles(p.manifest).some(t => titleKey(t) === wanted);
      if (candidates.length === 1) {
        const [only] = candidates;
        project = only.key === row.project || !wanted || !manifestTitles(only.manifest).length || titled(only) ? only : undefined;
      } else if (candidates.length > 1) {
        const matches = candidates.filter(p => wanted && titled(p));
        project = matches.length === 1 ? matches[0] : undefined;
      }
    }
    if (!project && row.data?.chat_id && row.data.project_path === row.project) {
      const moved = projects.filter(p => p.chatId === row.data.chat_id);
      if (moved.length === 1) [project] = moved;
    }
    const index = project ? rows : unmatched, key = project?.key || row.project;
    const group = index.get(key) || [];
    group.push(row);
    index.set(key, group);
  }
  return { rows, unmatched };
}

const OPEN = /block|form_ready|awaiting|needs_user|waiting_for_user|user_submit|unverified/;
const DROPPED = /not_requested|cancel|delet|discard/;
export const SCHEDULED = /^(?:re)?scheduled(?:_|$)/;
// 按下划线分词认：「already」不算「ready」，「unpublished」「publishing」「publish_failed」不算已发布
const PUBLISHED = /(?:^|_)(?:published|public_verified|live_verified)(?:_|$)|^done$/;
const UNSETTLED = /(?:^|_)(?:draft|\w*scheduled?|under_review|ready|not|fail|failed|error)(?:_|$)/;
const SUBMITTED = /submitted/;
const LEGACY_TIME = /^\d{4}-\d\d-\d\dT[\d:.]+(Z|[+-]\d\d:?\d\d)$/;

export function recordedSchedule(row) {
  const known = Date.parse(row.scheduled_at || '');
  if (Number.isFinite(known)) return known;
  let when = 0;
  const scan = (obj, under = false, depth = 0) => {
    if (!obj || typeof obj !== 'object' || depth > 3) return;
    for (const [key, value] of Object.entries(obj)) {
      const inside = under || /schedul/i.test(key);
      if (inside && typeof value === 'string' && LEGACY_TIME.test(value.trim())) when = Math.max(when, Date.parse(value.trim()) || 0);
      else scan(value, inside, depth + 1);
    }
  };
  scan(row.data);
  return when;
}

function platformStatus(row, now) {
  const status = row.status || '';
  if (DROPPED.test(status) && !OPEN.test(status)) return { kind: 'dropped', when: 0 };
  if (OPEN.test(status)) return { kind: 'pending', when: 0 };
  if (SCHEDULED.test(status)) {
    const when = recordedSchedule(row);
    return { kind: when && when <= now ? 'published' : 'scheduled', when };
  }
  if (PUBLISHED.test(status) && !UNSETTLED.test(status)) return { kind: 'published', when: Date.parse(row.recorded_at) || 0 };
  return { kind: SUBMITTED.test(status) ? 'submitted' : 'pending', when: 0 };
}

export function publicationPlatforms(rows = [], manifest = {}, now = Date.now()) {
  const latest = latestByTarget(rows), byPlatform = latest.filter(r => r.target);
  const tracked = new Map((byPlatform.length ? byPlatform : latest).map(r => [r.target, platformStatus(r, now)]));
  const plan = Array.isArray(manifest.plan?.platforms) ? cleanPlan(manifest.plan).platforms : [];
  const names = [...new Set([...plan, ...tracked.keys()].filter(Boolean))];
  const out = [];
  for (const id of names) {
    const st = tracked.get(id);
    if (st?.kind === 'dropped') continue;
    out.push({ id, status: st?.kind || 'planned', ...(st?.when ? { at: st.when } : {}) });
  }
  return out;
}

export function publicationState(rows = [], manifest = {}, now = Date.now()) {
  const latest = latestByTarget(rows), byPlatform = latest.filter(r => r.target);
  const tracked = new Map((byPlatform.length ? byPlatform : latest).map(r => [r.target, platformStatus(r, now)]));
  const statuses = [...tracked.values()];
  const scheduled = statuses.filter(x => x.kind === 'scheduled');
  const published = statuses.filter(x => x.kind === 'published');
  const submitted = statuses.some(x => x.kind === 'submitted');
  const plan = Array.isArray(manifest.plan?.platforms) ? cleanPlan(manifest.plan).platforms : [];
  const completed = statuses.every(x => x.kind === 'published' || x.kind === 'dropped') &&
    plan.every(p => ['published', 'dropped'].includes(tracked.get(p)?.kind));
  let status = 'draft';
  if (scheduled.length) status = 'scheduled';
  else if (published.length && completed) status = 'published';
  else if (published.length || submitted) status = 'publishing';
  const when = Math.max(0, ...(scheduled.length ? scheduled : published).map(x => x.when));
  const titles = [...new Set([...manifestTitles(manifest), ...rows.map(r => r.title)].filter(Boolean))];
  const settled = new Set([...tracked].filter(([, x]) => x.kind !== 'pending').map(([p]) => p));
  return { status, when, titles, settled };
}
