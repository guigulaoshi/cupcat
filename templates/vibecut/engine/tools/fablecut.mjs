// 从剪辑后台的库（.local/ai-cut/workspace.sqlite）读一个 FableCut 工程的最新版本，单向转成剪辑的工程。只读库、不改原工程。
// 素材路径换成真实路径（库里有的还走着旧名字的软链）。
// readFableCut({ project: 名字或编号, revision?（不给就是最新版）, db? }) → { project（剪辑工程）, source: { id, name, revision, clips, missing } }
// versionsOf({ project, db? }) → 剪辑后台给这个工程记的几个版本（中文版、双语版……）[{ id, label, revision, default }]，没记回 []
import { DatabaseSync } from 'node:sqlite';
import { realpathSync } from 'node:fs';
import path from 'node:path';
import { fromFableCut } from '../core/fablecut.mjs';
import { findMainRoot } from '../core/root.mjs';

export const defaultDb = () => path.join(findMainRoot(), '.local', 'ai-cut', 'workspace.sqlite');

export function versionsOf({ project, db = defaultDb() }) {
  const base = new DatabaseSync(db, { readOnly: true }); base.exec('PRAGMA busy_timeout = 5000');   // 剪辑后台正写着库时等它放开再读，不当场报锁着
  try {
    const row = base.prepare('select settings from projects where id = ? or name = ? order by latest desc limit 1').get(project, project);
    let rv = null;
    try { rv = JSON.parse(row?.settings || '{}').reviewVariants; } catch { /* 没记 */ }
    const list = Array.isArray(rv?.variants) ? rv.variants.filter(v => /^[a-z0-9-]{1,32}$/i.test(v?.id || '') && Number.isInteger(v.revision)) : [];
    return list.map(v => ({ id: v.id, label: String(v.label || v.id), revision: v.revision, default: v.id === rv.default }));
  } finally { base.close(); }
}

export function readFableCut({ project, revision, db = defaultDb() }) {
  const base = new DatabaseSync(db, { readOnly: true }); base.exec('PRAGMA busy_timeout = 5000');   // 剪辑后台正写着库时等它放开再读，不当场报锁着
  try {
    const row = base.prepare('select id, name, latest from projects where id = ? or name = ? order by latest desc limit 1').get(project, project);
    if (!row) throw new Error(`剪辑后台里没有这个工程：${project}`);
    const number = revision ?? row.latest;
    const rev = base.prepare('select document from revisions where project = ? and number = ?').get(row.id, number);
    if (!rev) throw new Error(`剪辑后台里这个工程没有第 ${number} 版`);
    const doc = JSON.parse(rev.document);
    const files = new Map(base.prepare('select id, file from assets where project = ?').all(row.id).map(a => [a.id, a.file]));
    const missing = [];
    const p = fromFableCut(doc, { name: row.name, fileOf: id => { const f = files.get(id); if (!f) { missing.push(id); return null; } try { return realpathSync.native(f); } catch { return f; } } });
    return { project: p, source: { id: row.id, name: row.name, revision: number, clips: (doc.clips || []).length, missing } };
  } finally { base.close(); }
}
