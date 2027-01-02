#!/usr/bin/env node
// 发布、备份、清理记录写进自媒体数据库作品的 work_log，发版、迁移记录写进 app_records：一件事一行，只加不改。做法见 templates/media/skills/publish/docs/records.md、templates/media/skills/backup/SKILL.md「记录」。
//   node bin/video-record.mjs add <项目> <publish|backup|cleanup|release|migration> <平台或目的地> <状态> [--title 标题] [--url 链接] [--at 定时ISO] [--note 一句话] [--data JSON 或 @文件] [--no-dir 本地已经没有目录]
//   node bin/video-record.mjs show <项目>          各平台 / 目的地现在的状态，下面是全部记录
//   node bin/video-record.mjs list                 有记录的项目
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { ingest, latestByTarget, readVideoRecords } from '../common/db.mjs';
import { collectWorkTexts } from '../common/work-texts.mjs';
import { findMainRoot, projectKeyOk } from '../common/paths.mjs';
import { publicationIndex, recordedSchedule, SCHEDULED, videoProjects } from '../common/video-publication.mjs';

const KINDS = ['publish', 'backup', 'cleanup', 'release', 'migration'];
const [cmd, ...rest] = process.argv.slice(2);
const opts = {}, pos = [], FLAGS = new Set(['no-dir']);
for (let i = 0; i < rest.length; i++) { const flag = rest[i].startsWith('--') && rest[i].slice(2); if (flag) opts[flag] = FLAGS.has(flag) ? true : rest[++i] ?? ''; else pos.push(rest[i]); }
const die = m => { console.error(m); process.exit(1); };
const local = t => new Date(t).toLocaleString('sv-SE').slice(0, 16);
const line = r => [local(r.recorded_at), r.kind, r.target || '-', r.status || '-', r.title || '', r.scheduled_at ? `定时 ${r.scheduled_at}` : '', r.url || '', r.message || ''].filter(Boolean).join('  ');

const projectsNow = () => videoProjects(path.join(findMainRoot(), 'videos'));

// 认出是哪条视频：完整路径，或不重名的目录名、对话显示名。认不出就停，免得记到不存在的项目上
function resolveProject(name, projects, { missing = false } = {}) {
  if (!projectKeyOk(name)) die('请填 videos/ 下的项目相对路径');
  const exact = projects.find(p => p.key === name);
  if (name.includes('/')) return exact?.key || (missing ? name : die(NO_DIR(name)));
  let candidates = projects.filter(p => p.name === name);
  if (!candidates.length) candidates = projects.filter(p => p.chatName === name);
  if (!candidates.length) return missing ? name : die(NO_DIR(name));
  if (candidates.length === 1) return candidates[0].key;
  const cwd = process.cwd();
  const active = candidates.find(p => cwd === p.dir || cwd.startsWith(p.dir + path.sep));
  if (!active) die(`有多个同名项目，请填写完整路径：${candidates.map(p => p.key).join('、')}`);
  return active.key;
}
const NO_DIR = name => `videos/ 下没有这个项目：${name}。补记本地已经没有目录的，加 --no-dir`;

if (cmd === 'add') {
  const [project, kind, target, status] = pos;
  if (!project || !KINDS.includes(kind) || !target || !status) die(`用法：add <项目> <${KINDS.join('|')}> <平台或目的地> <状态> [--title] [--url] [--at] [--note] [--data]`);
  let data = null;
  if (opts.data) { try { data = JSON.parse(opts.data.startsWith('@') ? await readFile(opts.data.slice(1), 'utf8') : opts.data); } catch (e) { die(`--data 不是 JSON：${e.message}`); } }
  // 发版、搬家记的是应用，不是 videos/ 下的视频
  let key = project;
  let projectDir = '';
  if (['publish', 'backup', 'cleanup'].includes(kind)) {
    const projects = await projectsNow();
    key = resolveProject(project, projects, { missing: opts['no-dir'] });
    const proj = projects.find(p => p.key === key);
    const chatId = proj?.chatId;
    projectDir = proj?.dir || '';
    if (kind === 'publish') data = { ...data, project_path: key, ...(chatId ? { chat_id: chatId } : {}) };
  }
  if (kind === 'publish' && SCHEDULED.test(status) && !recordedSchedule({ scheduled_at: opts.at, data })) die('定时的要用 --at 写明时间，例如 2030-01-02T03:04:00Z');
  const texts = kind === 'publish' && projectDir ? await collectWorkTexts(key, projectDir).catch(() => []) : [];
  const r = await ingest([{ record_type: 'video_record', project: key, kind, target, status, title: opts.title, url: opts.url, scheduled_at: opts.at, message: opts.note, data }, ...texts]);
  console.log(r.new ? '记下了' : '一样的已经记过');
} else if (cmd === 'show') {
  const [project] = pos; if (!project) die('用法：show <项目>');
  const projects = await projectsNow(), key = resolveProject(project, projects, { missing: true });
  const { rows: publish, unmatched } = publicationIndex(projects, readVideoRecords({ kind: 'publish' }));
  const rows = [...(publish.get(key) || unmatched.get(key) || []), ...readVideoRecords({ project: key }).filter(r => r.kind !== 'publish')]
    .sort((a, b) => a.recorded_at.localeCompare(b.recorded_at) || a.id - b.id);
  if (!rows.length) die(`「${project}」没有记录`);
  console.log('现在：'); for (const r of latestByTarget(rows)) console.log(`  ${line(r)}`);
  console.log('全部：'); for (const r of rows) console.log(`  ${line(r)}`);
} else if (cmd === 'list') {
  const by = new Map(); for (const r of readVideoRecords()) by.set(r.project, r.recorded_at);
  for (const [p, at] of [...by].sort((a, b) => b[1].localeCompare(a[1]))) console.log(`${local(at).slice(0, 10)}  ${p}`);
} else die('用法：add | show <项目> | list');
