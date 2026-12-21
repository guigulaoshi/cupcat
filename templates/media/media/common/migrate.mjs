// 改名前的本机数据换成新名字：旧的在、新的不在才挪（数据目录、库文件、直播记录、库里作品的旧键名），挪过以后什么都不做。
// 服务起来前跑：scripts/start.sh 调 `node common/migrate.mjs <项目目录>`，server.mjs 启动时也调一次（直接跑 server.mjs 的时候）。
// 这里是全仓唯一还写着旧名字的地方：不认旧名字就找不到以前的数据。
import { existsSync, renameSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const OLD = 'beekeeper', OLD_SHELL = 'hive';
const move = (from, to) => { if (existsSync(from) && !existsSync(to)) { renameSync(from, to); return true; } return false; };

export function migrateLocal(mainRoot) {
  const local = path.join(mainRoot, '.local'), done = [];
  for (const [from, to] of [[OLD, 'media'], [`${OLD}-mobile`, 'media-mobile'], [`${OLD}-clips`, 'live-clips']]) if (move(path.join(local, from), path.join(local, to))) done.push(`.local/${to}`);
  const dir = path.join(local, 'media');
  if (!existsSync(dir)) return done;
  // 库：先挪 -wal、-shm 再挪主文件（主文件一到位，开库的人就会去找同名的 -wal）
  if (!existsSync(path.join(dir, 'media.sqlite3'))) {
    for (const tail of ['-wal', '-shm']) move(path.join(dir, `${OLD}.sqlite3${tail}`), path.join(dir, `media.sqlite3${tail}`));
    if (move(path.join(dir, `${OLD}.sqlite3`), path.join(dir, 'media.sqlite3'))) done.push('media.sqlite3');
  }
  move(path.join(dir, `${OLD}.db`), path.join(dir, 'media.db'));
  // 直播记录：文件换名，里面听不听的那一格（旧名 hive）换成 cupcat
  const session = path.join(dir, 'studio-session.json');
  if (move(path.join(dir, `${OLD_SHELL}-session.json`), session)) {
    try {
      const s = JSON.parse(readFileSync(session, 'utf8'));
      if (s && OLD_SHELL in s && !('cupcat' in s)) { s.cupcat = s[OLD_SHELL]; delete s[OLD_SHELL]; writeFileSync(session, JSON.stringify(s)); }
    } catch { /* 读不了就原样留着，听不听那一格重新开始 */ }
    done.push('studio-session.json');
  }
  // 库里作品的 metadata：旧键名 hive_id 换成 cupcat_id
  const db = path.join(dir, 'media.sqlite3');
  if (existsSync(db)) {
    const d = new DatabaseSync(db); d.exec('PRAGMA busy_timeout = 5000');   // 写库的正锁着时等它放开（见 common/db.mjs open）
    try {
      const has = d.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'posts'").get();
      const key = `${OLD_SHELL}_id`;
      if (has) {
        const n = d.prepare(`UPDATE posts SET metadata_json = json_remove(json_set(metadata_json, '$.cupcat_id', json_extract(metadata_json, '$.${key}')), '$.${key}')
          WHERE json_valid(metadata_json) AND json_type(metadata_json, '$.${key}') IS NOT NULL AND json_type(metadata_json, '$.cupcat_id') IS NULL`).run().changes;
        if (n) done.push(`posts ${n} 条`);
      }
    } finally { d.close(); }
  }
  return done;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = process.argv[2];
  if (!root) { console.error('用法：node migrate.mjs <项目目录>'); process.exit(2); }
  const done = migrateLocal(path.resolve(root));
  if (done.length) console.log(`改名迁移：${done.join('、')}`);
}
