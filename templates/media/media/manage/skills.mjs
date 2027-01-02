// 后台的「规范」：只读。最上面是总纲（仓库根目录的 AGENTS.md），然后一件事一篇（skills/<名字>/SKILL.md），最后是项目 .catbox/docs/ 下的资料；点开一篇把原文给页面去排版。
// 技能拆进 docs/ 的细则一份一行列在那个技能下面，照 SKILL.md 里点名的先后排；
// 每个技能的说明下面一张脚本表：技能目录里 scripts/、bin/ 下的，加上 SKILL.md 和细则里写到的别处脚本（skills/<目录>/…）；
// 「干什么的」取脚本开头那句注释（Python 的文档字符串也算），点脚本名看源码。
// 单支视频的约定（videos/<项目>/.catbox/）、研究记录（research）、直播记录、数据导出不列：那些是本机的具体记录，不是规范。
import { readdir, readFile, realpath, stat } from 'node:fs/promises';
import path from 'node:path';

// 一件事一个技能，照干活的先后排。新加一个自媒体技能要在这里登记，不登记就不出现。
export const TASKS = [
  ['写稿', 'video-writing'],
  ['剪辑', 'vibecut'],
  ['封面和配图', 'cover'],
  ['发布', 'publish'],
  ['备份和清理', 'backup'],
  ['收摊', 'wrap-up'],
  ['抓取数据', 'crawl'],
  ['直播提取口播', 'live-clips'],
  ['自媒体开发', 'media-dev'],
  ['代码和游戏发布', 'code-publish'],
];
const SKILL_TASK = new Map(TASKS.map(([name, id]) => [id, name]));
const MAX_DOC = 2 * 1024 * 1024;
const SCRIPT_EXT = /\.(py|mjs|cjs|js|sh|swift|sql|ts|command)$/;
const SCRIPT_REF = /skills\/[A-Za-z0-9._-]+\/[A-Za-z0-9._/-]+\.(?:py|mjs|cjs|js|sh|swift|sql|ts|command)(?![\w.])/g;
// 测试文件不算脚本
const TEST_FILE = /^test_.*\.py$|\.test\.[cm]?[jt]s$/;
const SCRIPT_SKIP = new Set(['node_modules', 'vendor', 'test', 'tests', '__pycache__', 'mobile', 'android']);

async function walk(dir, rel = '', depth = 0, out = []) {
  let names = [];
  try { names = await readdir(path.join(dir, rel), { withFileTypes: true }); } catch { return out; }
  for (const d of names) {
    if (d.name.startsWith('.')) continue;
    const r = rel ? `${rel}/${d.name}` : d.name;
    if (d.isDirectory()) { if (depth < 4) await walk(dir, r, depth + 1, out); }
    else if (d.isFile() && d.name.endsWith('.md')) out.push(r);
  }
  return out;
}
// 技能目录里的脚本：scripts/、bin/ 下面的（不进依赖、测试、第三方代码），路径相对仓库
async function ownScripts(skillsDir, id) {
  const out = [];
  const go = async (rel, inside, depth) => {
    let names = [];
    try { names = await readdir(path.join(skillsDir, id, rel), { withFileTypes: true }); } catch { return; }
    for (const d of names) {
      if (d.name.startsWith('.') || SCRIPT_SKIP.has(d.name)) continue;
      const r = rel ? `${rel}/${d.name}` : d.name, here = inside || d.name === 'scripts' || d.name === 'bin';
      if (d.isDirectory()) { if (depth < 4) await go(r, here, depth + 1); }
      else if (inside && d.isFile() && SCRIPT_EXT.test(d.name) && !TEST_FILE.test(d.name)) out.push(`skills/${id}/${r}`);
    }
  };
  await go('', false, 0);
  return out.sort();
}
// 脚本开头那句注释：跳过 #! 和空行，取第一行注释或文档字符串；括号里的来历（搬自哪里、哪天）不要
async function about(file) {
  const ls = (await readFile(file, 'utf8').catch(() => '')).split('\n', 40);
  let i = ls[0]?.startsWith('#!') ? 1 : 0;
  while (i < ls.length && !ls[i].trim()) i++;
  const line = ls[i] || '', doc = /^\s*r?("""|''')\s*(.*?)\s*(?:\1)?\s*$/.exec(line), note = /^\s*(?:\/\/|#|--|\/\*+)\s?(.*?)\s*(?:\*\/)?\s*$/.exec(line);
  const text = doc ? doc[2] || (ls[i + 1] || '').trim() : note ? note[1] : '';
  // 只要第一句
  return text.replace(/（[^（）]*(?:原样搬自|用户|20\d\d-\d\d)[^（）]*）/g, '').split(/(?<=。)/)[0].replace(/[：:]\s*$/, '').trim();
}
// SKILL.md 和细则里写到的、确实在仓库里的脚本
async function refScripts(repo, text) {
  const out = [];
  for (const p of new Set(text.match(SCRIPT_REF) || [])) if ((await stat(path.join(repo, p)).catch(() => null))?.isFile()) out.push(p);
  return out.sort();
}
// SKILL.md 开头 --- 之间的 name、description
function front(text) {
  const m = /^---\n([\s\S]*?)\n---/.exec(text);
  const get = key => { const x = m && new RegExp(`^${key}:\\s*(.*)$`, 'm').exec(m[1]); return x ? x[1].trim().replace(/^["']|["']$/g, '') : ''; };
  return { name: get('name'), description: get('description') };
}
// 第一个 # 标题，没有就用文件名
const titleOf = (text, file) => (/^#\s+(.+)$/m.exec(text)?.[1] || path.basename(file, '.md')).trim();

export function createSkills({ repo, skillsDir = path.join(repo, 'skills'), extraRoots = [] }) {
  const skillsBase = path.dirname(skillsDir), normsDir = path.join(repo, '.catbox', 'docs');
  const searchDirs = [skillsDir, ...extraRoots].filter(Boolean);

  async function locateSkill(id) {
    for (const root of searchDirs) {
      const dir = path.join(root, id), file = path.join(dir, 'SKILL.md');
      try {
        const text = await readFile(file, 'utf8');
        return { root, dir, file, text };
      } catch { /* 继续找下一个目录 */ }
    }
    return null;
  }

  async function list() {
    const skills = [];
    for (const [task, id] of TASKS) {
      const found = await locateSkill(id);
      if (!found) continue;
      const { root, text } = found;
      const f = front(text);
      const own = await ownScripts(root, id), mine = `skills/${id}/`;
      const refBase = path.dirname(root);
      // 细则照 SKILL.md 点名的先后排，没点名的在最后
      const at = r => { const i = text.indexOf(`docs/${r}`); return i < 0 ? text.length : i; };
      const details = [];
      for (const r of (await walk(path.join(root, id, 'docs'))).sort((a, b) => at(a) - at(b) || (a < b ? -1 : 1))) details.push({ path: `${mine}docs/${r}`, name: r, text: await readFile(path.join(root, id, 'docs', r), 'utf8').catch(() => '') });
      const scripts = [...new Set([...own, ...(await refScripts(refBase, [text, ...details.map(d => d.text)].join('\n')))])]
        .map(p => ({ path: p, title: p.startsWith(mine) ? p.slice(mine.length) : p.slice('skills/'.length), _file: p.startsWith(mine) ? path.join(root, id, p.slice(mine.length)) : path.join(refBase, p) }));
      for (const x of scripts) x.about = await about(x._file);
      skills.push({
        id,
        title: titleOf(text.replace(/^---\n[\s\S]*?\n---\n/, ''), id),
        group: task,
        name: f.name || id,
        description: f.description,
        path: `skills/${id}/SKILL.md`,
        docs: details.map(d => ({ path: d.path, title: titleOf(d.text, d.name) })),
        scripts: scripts.map(({ path: p, title, about: a }) => ({ path: p, title, about: a })),
      });
    }
    const data = [];
    for (const r of (await walk(normsDir)).sort()) data.push({ path: `.catbox/docs/${r}`, title: titleOf(await readFile(path.join(normsDir, r), 'utf8').catch(() => ''), r) });
    const agents = await readFile(path.join(repo, 'AGENTS.md'), 'utf8').catch(() => null);
    const topics = [
      ...(agents == null ? [] : [{ name: '总纲', skills: [], norms: [{ path: 'AGENTS.md', title: titleOf(agents, 'AGENTS.md') }] }]),
      ...skills.map(x => ({ name: x.group, skills: [x], norms: [] })),
      ...(data.length ? [{ name: '资料', skills: [], norms: data }] : []),
    ];
    return { skills, norms: data.length ? [{ id: '', name: '资料', items: data }] : [], topics };
  }

  // 读一篇：只认上面列得出来的 .md、技能文件和列在技能下面的脚本，别的路径一律不给
  async function doc(rel) {
    rel = String(rel || '');
    if (rel.includes('\0') || rel.includes('\\') || rel.split(/[\\/]/).includes('..')) throw Object.assign(new Error('没有这一篇'), { status: 404 });
    const okSkill = /^skills\/[^/]+\/(?:SKILL|docs\/.+)\.md$/.test(rel) && SKILL_TASK.has(rel.split('/')[1]);
    const okNorm = rel.endsWith('.md') && rel.startsWith('.catbox/docs/') && !rel.split(/[\\/]/).includes('..');
    const okScript = !rel.endsWith('.md') && SCRIPT_EXT.test(rel) && (await list()).skills.some(x => x.scripts.some(d => d.path === rel));
    if (!okSkill && !okNorm && !okScript && rel !== 'AGENTS.md') throw Object.assign(new Error('没有这一篇'), { status: 404 });
    let file = '', allowBase = '';
    if (okSkill) {
      const id = rel.split('/')[1], found = await locateSkill(id);
      if (!found) throw Object.assign(new Error('没有这一篇'), { status: 404 });
      file = path.join(found.dir, rel.slice(`skills/${id}/`.length));
      allowBase = found.dir;
    } else if (okScript && rel.startsWith('skills/')) {
      const id = rel.split('/')[1], sub = rel.slice(`skills/${id}/`.length);
      const found = await locateSkill(id);
      if (found) { file = path.resolve(found.dir, sub); allowBase = found.dir; }
      if (!file || !(await stat(file).catch(() => null))?.isFile()) { file = path.resolve(skillsBase, rel); allowBase = skillsBase; }
    } else {
      const base = rel.startsWith('skills/') ? skillsBase : repo;
      file = path.resolve(base, rel);
      allowBase = base;
    }
    const baseReal = await realpath(allowBase).catch(() => '');
    const fileReal = await realpath(file).catch(() => '');
    if (!baseReal || !fileReal || (fileReal !== baseReal && !fileReal.startsWith(baseReal + path.sep))) {
      throw Object.assign(new Error('没有这一篇'), { status: 404 });
    }
    const st = await stat(fileReal).catch(() => null);
    if (!st?.isFile()) throw Object.assign(new Error('没有这一篇'), { status: 404 });
    if (st.size > MAX_DOC) throw Object.assign(new Error('这一篇太大了'), { status: 413 });
    return { path: rel, text: await readFile(fileReal, 'utf8'), at: st.mtimeMs };
  }

  async function handle({ req, url, send }) {
    if (req.method !== 'GET') return false;
    if (url.pathname === '/api/skills') {
      try { send(200, await list()); } catch (e) { send(500, { error: e.message }); }
      return true;
    }
    if (url.pathname === '/api/skills/doc') {
      try { send(200, await doc(url.searchParams.get('path'))); } catch (e) { send(e.status || 500, { error: e.message }); }
      return true;
    }
    return false;
  }
  return { list, doc, handle };
}
