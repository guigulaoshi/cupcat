#!/usr/bin/env node
// 发布、备份、清理记录写进自媒体数据库作品的 work_log，发版、迁移记录写进 app_records：一件事一行，只加不改。做法见 templates/media/skills/publish/SKILL.md「发布记录」、templates/media/skills/backup/SKILL.md「记录」。
//   node bin/video-record.mjs add <项目> <publish|backup|cleanup|release|migration> <平台或目的地> <状态> [--title 标题] [--url 链接] [--at 定时ISO] [--note 一句话] [--data JSON 或 @文件]
//   node bin/video-record.mjs show <项目>          各平台 / 目的地现在的状态，下面是全部记录
//   node bin/video-record.mjs list                 有记录的项目
import { readFile } from 'node:fs/promises';
import { ingest, latestByTarget, readVideoRecords } from '../common/db.mjs';

const KINDS = ['publish', 'backup', 'cleanup', 'release', 'migration'];
const [cmd, ...rest] = process.argv.slice(2);
const opts = {}, pos = [];
for (let i = 0; i < rest.length; i++) { if (rest[i].startsWith('--')) opts[rest[i].slice(2)] = rest[++i] ?? ''; else pos.push(rest[i]); }
const die = m => { console.error(m); process.exit(1); };
const local = t => new Date(t).toLocaleString('sv-SE').slice(0, 16);
const line = r => [local(r.recorded_at), r.kind, r.target || '-', r.status || '-', r.title || '', r.scheduled_at ? `定时 ${r.scheduled_at}` : '', r.url || '', r.message || ''].filter(Boolean).join('  ');

if (cmd === 'add') {
  const [project, kind, target, status] = pos;
  if (!project || !KINDS.includes(kind) || !target || !status) die(`用法：add <项目> <${KINDS.join('|')}> <平台或目的地> <状态> [--title] [--url] [--at] [--note] [--data]`);
  let data = null;
  if (opts.data) { try { data = JSON.parse(opts.data.startsWith('@') ? await readFile(opts.data.slice(1), 'utf8') : opts.data); } catch (e) { die(`--data 不是 JSON：${e.message}`); } }
  const r = await ingest([{ record_type: 'video_record', project, kind, target, status, title: opts.title, url: opts.url, scheduled_at: opts.at, message: opts.note, data }]);
  console.log(r.new ? '记下了' : '一样的已经记过');
} else if (cmd === 'show') {
  const [project] = pos; if (!project) die('用法：show <项目>');
  const rows = readVideoRecords({ project });
  if (!rows.length) die(`「${project}」没有记录`);
  console.log('现在：'); for (const r of latestByTarget(rows)) console.log(`  ${line(r)}`);
  console.log('全部：'); for (const r of rows) console.log(`  ${line(r)}`);
} else if (cmd === 'list') {
  const by = new Map(); for (const r of readVideoRecords()) by.set(r.project, r.recorded_at);
  for (const [p, at] of [...by].sort((a, b) => b[1].localeCompare(a[1]))) console.log(`${local(at).slice(0, 10)}  ${p}`);
} else die('用法：add | show <项目> | list');
