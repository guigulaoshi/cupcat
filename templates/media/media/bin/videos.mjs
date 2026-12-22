// CatBox 左栏从本地视频目录和发布库读各层状态。发布记录不会替已归档的目录生成对话。
import { existsSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import path from 'node:path';
import { readVideoRecords } from '../common/db.mjs';
import { publicationIndex, publicationState, videoProjects } from '../common/video-publication.mjs';

const root = process.cwd(), videos = path.join(root, 'videos');
const db = process.env.INTERACTION_STORE_DB || path.join(root, '.local', 'media', 'media.sqlite3');
const ready = [];
for (const p of await videoProjects(videos)) {
  const project = await stat(path.join(p.dir, 'project')).catch(() => null);
  if (p.key && project?.isDirectory()) ready.push({ ...p, changedAt: project.mtimeMs });
}
const records = existsSync(db) ? readVideoRecords({ db, kind: 'publish', strict: true }) : [];
const { rows } = publicationIndex(ready, records);
const names = { draft: '草稿', scheduled: '定时', publishing: '发布中', published: '已发布' };
const order = Object.keys(names);
const now = Date.now();
const roots = [], byKey = new Map();
for (const p of ready) {
  const parent = byKey.get(path.posix.dirname(p.key));
  if (!parent && p.key.includes('/')) continue;
  const state = publicationState(rows.get(p.key), p.manifest, now);
  const row = { name: p.chatName || p.name, dir: parent ? p.name : path.join('videos', p.name), group: names[state.status] };
  if (!parent && p.chatId) row.id = p.chatId;
  if (parent) (parent.row.children ||= []).push(row); else roots.push(row);
  byKey.set(p.key, { row, rank: order.indexOf(state.status), at: state.when || p.changedAt });
}
const positions = new Map([...byKey.values()].map(p => [p.row, p]));
function sort(entries) {
  entries.sort((a, b) => {
    const first = positions.get(a), second = positions.get(b);
    return first.rank - second.rank || (a.group === '定时' ? first.at - second.at : second.at - first.at);
  });
  for (const x of entries) if (x.children) sort(x.children);
}
sort(roots);
process.stdout.write(`${JSON.stringify(roots)}\n`);
