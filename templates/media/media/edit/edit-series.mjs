// 视频合集的「合集」总览页后端：列出合集下所有分集（封面、状态、定时/发布时间与各平台进度），点击直达对应分集对话。
// GET /edit/series/data?dir=<合集目录> 或 ?id=p:<合集键>
import { existsSync } from 'node:fs';
import { readdir, readFile, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { readVideoRecords } from '../common/db.mjs';
import { projectKeyFromDir, projectKeyOk } from '../common/paths.mjs';
import { strayNetPath } from '../lib/portable.mjs';
import { publicationIndex, publicationPlatforms, publicationState, videoProjects } from '../common/video-publication.mjs';

const IMAGE = /\.(jpe?g|png|webp)$/i;
const byName = (a, b) => a.localeCompare(b, 'zh-Hans-CN', { numeric: true });
const posix = p => p.split(path.sep).join('/');

async function findCover(dir, manifest) {
  const listed = Array.isArray(manifest?.covers) ? manifest.covers : [];
  for (const c of listed) {
    const rel = posix(String(c?.path || '')).replace(/^\/+/, '');
    if (!rel || rel.includes('..') || !IMAGE.test(rel)) continue;
    if (existsSync(path.join(dir, rel))) return rel;
  }
  for (const sub of ['final', 'drafts/封面', 'drafts']) {
    const entries = (await readdir(path.join(dir, sub)).catch(() => [])).filter(n => !n.startsWith('.') && IMAGE.test(n)).sort(byName);
    const hit = entries.find(n => /竖|3[x比:：]4/.test(n)) || entries.find(n => /封面|cover/i.test(n)) || entries[0];
    if (hit) return `${sub}/${hit}`;
  }
  return '';
}

// 合集目录（videos/ 下模板是 series 的）：编号 p:<合集键> 或目录都认，越出 videos/ 的不认。
// 合集不在剪辑清单里，按编号问清单会落到同名的那一集上，所以认目录、不问清单
export async function seriesDirOf(videosDir, { id = '', dir = '' }) {
  const key = String(id).startsWith('p:') ? String(id).slice(2) : '';
  const want = dir || (projectKeyOk(key) ? path.join(videosDir, ...key.split('/')) : '');
  if (!want || strayNetPath(want, [videosDir])) return null;
  const root = await realpath(videosDir).catch(() => ''), real = await realpath(want).catch(() => '');
  const at = root && real ? projectKeyFromDir(root, real) : '';
  if (!at) return null;
  const chat = await readFile(path.join(real, '.catbox', 'chat.json'), 'utf8').then(JSON.parse).catch(() => null);
  return chat?.template === 'series' ? { dir: real, root, key: at, chat } : null;
}

// chatsAt：这些目录各是平台上的哪段对话（common/platform-chat.mjs）
export function createEditSeries({ videosDir, db, chatsAt = async () => new Map(), now = () => Date.now() }) {
  async function handle({ req, url, send }) {
    if (req.method !== 'GET' || url.pathname !== '/edit/series/data') return false;
    const target = await seriesDirOf(videosDir, { id: url.searchParams.get('id') || '', dir: url.searchParams.get('dir') || '' });
    if (!target) { send(404, { error: '找不到这个合集' }); return true; }

    const seriesName = String(target.chat.name || '').trim() || path.basename(target.dir);
    // 发布记录拿全部视频来认（和左栏一样）：只拿这个合集的，别的合集里同名那一集的旧记录会认到这里
    const all = [];
    for (const p of await videoProjects(target.root)) if (p.key && p.template !== 'series' && await stat(path.join(p.dir, 'project')).then(i => i.isDirectory(), () => false)) all.push(p);
    const eps = all.filter(p => p.key.startsWith(`${target.key}/`)).sort((a, b) => byName(a.key, b.key));
    const records = db ? readVideoRecords({ db, kind: 'publish' }) : [];
    const { rows } = publicationIndex(all, records);
    const chats = await chatsAt(eps.map(p => p.dir)).catch(() => new Map());
    const ts = now();

    const counts = { total: eps.length, draft: 0, scheduled: 0, publishing: 0, published: 0 };
    const episodes = await Promise.all(eps.map(async ep => {
      const epRows = rows.get(ep.key) || [];
      const state = publicationState(epRows, ep.manifest, ts);
      if (state.status in counts) counts[state.status]++;
      const coverRel = await findCover(ep.dir, ep.manifest);
      const cover = coverRel ? `/edit/files/thumb?${new URLSearchParams({ id: `p:${ep.key}`, path: coverRel })}` : '';
      const displayName = ep.chatName || ep.name;
      const manifestTitle = state.titles[0] || '';
      return {
        key: ep.key,
        id: `p:${ep.key}`,
        name: displayName,
        title: manifestTitle && manifestTitle !== displayName ? manifestTitle : '',
        chatId: chats.get(ep.dir)?.id || '',
        status: state.status,
        when: state.when || 0,
        cover,
        platforms: publicationPlatforms(epRows, ep.manifest, ts),
      };
    }));

    send(200, {
      id: `p:${target.key}`,
      key: target.key,
      name: seriesName,
      counts,
      episodes,
    });
    return true;
  }

  return { handle };
}
