// 直播数据永久存进自媒体数据库（templates/media/crawl/scripts/interaction_store.py 管的那一个 SQLite）：边播边一条条写，库里只增不删。
// - 每场一条 content：source cupcat、kind live、external_id 场次编号（进 lives 表）。
// - 观众评论 interaction kind live_chat、礼物 live_gift（source 是平台），主播说的话 live_host（source cupcat）；parent_external_id 是场次编号，不在播时收到的没有场次编号（进 live_events 表，kind 是 chat、gift、host）。
// - 各平台在线人数 metric live_viewers：subject_kind live、subject_external_id 场次编号（进 metrics 表）。
// 库是直播记录唯一的原本：直播记录页、日历、提取口播都从这里读。
import { existsSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { DEFAULT_ACCOUNT, SOURCE, ingest } from '../common/db.mjs';

const HOME = 'cupcat';
const PLATFORM = Object.fromEntries(Object.entries(SOURCE).map(([p, s]) => [s, p]));
const iso = at => new Date(at).toISOString();
const parse = text => (text ? Date.parse(text.replace(/(\.\d{3})\d+/, '$1')) : NaN);

export function liveRecords(rec, field, items, account = DEFAULT_ACCOUNT) {
  const base = { account_key: account, parent_external_id: rec.id || null, root_external_id: rec.id || null };
  if (field === 'live') return [{ record_type: 'content', source: HOME, account_key: account, kind: 'live', external_id: rec.id, title: `直播 ${iso(rec.start)}`, published_at: iso(rec.start), metadata: { start: rec.start, end: rec.end || null, lastAt: rec.lastAt || rec.end || rec.start } }];
  if (field === 'comments') return items.map(c => ({ record_type: 'interaction', ...base, source: SOURCE[c.platform] || c.platform || HOME, kind: 'live_chat', body: c.text, occurred_at: iso(c.at), author: { external_id: c.uid || null, display_name: c.author || null } }));
  if (field === 'gifts') return items.map(g => ({ record_type: 'interaction', ...base, source: SOURCE[g.platform] || g.platform || HOME, kind: 'live_gift', body: g.gift, occurred_at: iso(g.at), author: { display_name: g.author || null }, metrics: { count: g.count || 1, value: g.value || 0 } }));
  if (field === 'host') return items.map(h => ({ record_type: 'interaction', ...base, source: HOME, kind: 'live_host', body: h.text, occurred_at: iso(h.at) }));
  if (field === 'viewers') return items.flatMap(v => Object.entries(v.counts || {}).filter(([p]) => SOURCE[p]).map(([p, n]) => ({ record_type: 'metric', source: SOURCE[p], account_key: account, subject_kind: 'live', subject_external_id: rec.id, metric_name: 'live_viewers', value: Number(n) || 0, observed_at: iso(v.at) })));
  return [];
}

export function createLiveStore({ db, account = DEFAULT_ACCOUNT, put = records => ingest(records, { db }), every = 5000, step = 60000 } = {}) {
  let queue = [], flushedAt = 0, busy = null;
  const add = (rec, field, items = []) => { queue.push(...liveRecords(rec, field, items, account)); };
  // 写不进去（库被锁、python 出错）就留在队列里，隔 every 再写。
  // 写库的脚本说得出是哪一条不收（「line N:」，一条一行）就只丢那一条、记进日志，剩下的马上再写：一条坏的不能把后面整场直播的数据都堵在内存里。
  async function flush(force = false) {
    // 要求现在就写：正在写的那批不含刚排进来的，等它写完再写一批
    if (busy) return force ? busy.then(() => flush(true)) : busy;
    if (!queue.length || (!force && Date.now() - flushedAt < every)) return;
    let batch = queue; queue = [];
    busy = (async () => {
      for (let dropped = 0; batch.length;) {
        try { await put(batch); batch = []; } catch (error) {
          const bad = Number(/\bline (\d+):/.exec(error.message)?.[1]);
          if (!(bad >= 1 && bad <= batch.length) || ++dropped > 20) { console.error('直播数据没写进数据库，稍后重试：', error.message); break; }
          console.error('直播数据里有一条数据库不收，丢掉这一条：', error.message, JSON.stringify(batch.splice(bad - 1, 1)[0]).slice(0, 300));
        }
      }
      queue = [...batch, ...queue];
    })().finally(() => { flushedAt = Date.now(); busy = null; });
    return busy;
  }

  // 读出库里这一场的全部数据；库还没有就是 null
  function read(id) {
    if (!db || !existsSync(db)) return null;
    let d;
    try {
      d = new DatabaseSync(db, { readOnly: true }); d.exec('PRAGMA busy_timeout = 5000');   // 写库的正锁着时等它放开（见 common/db.mjs open）
      const rows = d.prepare('SELECT e.platform AS source, e.kind, e.body, e.occurred_at, e.count, e.value, u.external_id AS uid, u.name AS author FROM live_events e JOIN lives l ON l.id = e.live_id LEFT JOIN people u ON u.id = e.author_id WHERE l.external_id = ? ORDER BY e.occurred_at, e.id').all(id);
      const out = { comments: [], gifts: [], host: [], viewers: [] };
      for (const r of rows) {
        const at = parse(r.occurred_at); if (!Number.isFinite(at)) continue;
        if (r.kind === 'host') out.host.push({ at, text: r.body || '' });
        else if (r.kind === 'chat') out.comments.push({ at, author: r.author || '', text: r.body || '', platform: PLATFORM[r.source] || r.source, uid: r.uid || '' });
        else out.gifts.push({ at, author: r.author || '', gift: r.body || '', count: r.count || 1, value: r.value || 0, platform: PLATFORM[r.source] || r.source });
      }
      // 人数：库里连续相同的值并成一段（first..last），按分钟铺回成点
      const spans = d.prepare('SELECT a.platform AS source, m.value, m.first_observed_at, m.last_observed_at FROM metrics m JOIN accounts a ON a.id = m.account_id WHERE m.subject_kind = \'live\' AND m.subject_id = ? AND m.name = \'live_viewers\' ORDER BY m.first_observed_at').all(id)
        .map(s => ({ p: PLATFORM[s.source] || s.source, v: s.value, a: parse(s.first_observed_at), b: parse(s.last_observed_at) })).filter(s => Number.isFinite(s.a));
      if (spans.length) {
        const times = new Set(spans.flatMap(s => [s.a, s.b]));
        const lo = Math.min(...times), hi = Math.max(...times);
        for (let t = lo; t < hi; t += step) times.add(t);
        const ps = [...new Set(spans.map(s => s.p))];
        for (const t of [...times].sort((a, b) => a - b)) {
          const counts = {};
          // 这个平台不再上报了（断开）就不再算它的人数
          for (const p of ps) { const s = spans.filter(x => x.p === p && x.a <= t).at(-1); if (s && t - s.b <= 2 * step) counts[p] = s.v; }
          out.viewers.push({ at: t, counts });
        }
      }
      return out;
    } catch (error) { console.error('读直播数据库出错：', error.message); return null; } finally { d?.close(); }
  }

  // 库里所有场次：编号、开始、结束（没结束的是 null）、最后一次记到的时间
  function lives() {
    if (!db || !existsSync(db)) return [];
    let d;
    try {
      d = new DatabaseSync(db, { readOnly: true }); d.exec('PRAGMA busy_timeout = 5000');
      return d.prepare('SELECT external_id, metadata_json FROM lives').all()
        .map(r => { const m = JSON.parse(r.metadata_json || '{}'); return { id: r.external_id, start: m.start, end: m.end || null, lastAt: m.lastAt || m.end || m.start }; })
        .filter(x => Number.isFinite(x.start));
    } catch (error) { console.error('读直播数据库出错：', error.message); return []; } finally { d?.close(); }
  }

  return { add, flush, read, lives, pending: () => queue.length };
}
