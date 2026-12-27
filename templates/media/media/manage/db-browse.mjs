// 后台的「数据库」：浏览自媒体数据库的表、跑只读 SQL。
// - 只读连接（readOnly），写不进去；查询在单独的子进程里跑，超过 TIMEOUT 就杀掉进程，不卡服务。
// - 最多回 MAX 行，多的标 truncated。
import { existsSync } from 'node:fs';
import { spawn } from 'node:child_process';

export const MAX = 1000, TIMEOUT = 10000;

const WORK = `
const { DatabaseSync } = require('node:sqlite');
const { db, sql, max, op } = JSON.parse(process.argv[1]);
const parentPort = { postMessage: m => process.stdout.write(JSON.stringify(m)) };
const d = new DatabaseSync(db, { readOnly: true }); d.exec('PRAGMA busy_timeout = 5000');   // 写库的正锁着时等它放开（见 common/db.mjs open）
try {
  if (op === 'tables') {
    const list = d.prepare("SELECT name, type FROM sqlite_schema WHERE type IN ('table', 'view') AND name NOT LIKE 'sqlite_%' ORDER BY type, name").all();
    parentPort.postMessage({ tables: list.map(t => ({ name: t.name, type: t.type, rows: d.prepare('SELECT count(*) n FROM "' + t.name.replace(/"/g, '""') + '"').get().n, columns: d.prepare('SELECT name, type, pk FROM pragma_table_info(?)').all(t.name) })) });
  } else {
    const t0 = performance.now(), st = d.prepare(sql);
    const columns = st.columns().map(c => c.name), rows = [];
    st.setReadBigInts(true);                 // 超过 2^53 的整数不报错
    st.setReturnArrays?.(true);              // 同名的两列各是各的值（老版本 Node 没有，按列名取）
    let truncated = false;
    for (const r of st.iterate()) { if (rows.length >= max) { truncated = true; break; } rows.push((Array.isArray(r) ? r : columns.map(c => r[c])).map(v => v instanceof Uint8Array ? '<' + v.length + ' 字节>' : typeof v !== 'bigint' ? v : Number.isSafeInteger(Number(v)) ? Number(v) : String(v))); }
    parentPort.postMessage({ columns, rows, truncated, ms: Math.round(performance.now() - t0) });
  }
} catch (e) { parentPort.postMessage({ error: e.message }); } finally { d.close(); }
`;

function run(db, data, timeout = TIMEOUT) {
  if (!db || !existsSync(db)) return Promise.resolve({ error: '还没有数据库' });
  return new Promise(resolve => {
    const job = spawn(process.execPath, ['--no-warnings', '-e', WORK, JSON.stringify({ db, max: MAX, ...data })], { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', done = false;
    const end = m => { if (!done) { done = true; clearTimeout(timer); resolve(m); } };
    const timer = setTimeout(() => { job.kill('SIGKILL'); end({ error: `查询超过 ${timeout / 1000} 秒，已停止` }); }, timeout);
    job.stdout.setEncoding('utf8');
    job.stdout.on('data', d => { out += d; });
    job.on('error', e => end({ error: e.message }));
    job.on('close', () => { try { end(JSON.parse(out)); } catch { end({ error: '查询没有结果' }); } });
  });
}

export const tables = db => run(db, { op: 'tables' });
// timeout：最多等多久（毫秒），默认 TIMEOUT；只认查询类语句，挡住 VACUUM INTO / ATTACH 绕过 readOnly 写盘
export const query = (db, sql, { timeout = TIMEOUT } = {}) => {
  const text = String(sql || '').trim();
  if (!text) return Promise.resolve({ error: '没有 SQL' });
  const head = text.replace(/^(?:\s+|--[^\n]*\n?|\/\*[\s\S]*?\*\/)+/, '');
  if (!/^(?:select|with|explain|values)\b/i.test(head) && !/^pragma\s+[\w.]+\s*(?:\([^)]*\))?\s*;?\s*$/i.test(head)) {
    return Promise.resolve({ error: '只能查询（SELECT），不能改' });
  }
  return run(db, { op: 'query', sql: text }, timeout);
};
