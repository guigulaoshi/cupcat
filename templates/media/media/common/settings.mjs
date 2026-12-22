// 本机设置存在自媒体数据库的 app_state 表里：namespace 是 settings，一样设置一个 key，值是 JSON。
// 读用只读查询，写经 interaction_store.py 的 ingest；同一样设置的写按先后排队，后写的不会被先写的盖掉。
// 库在但某一样设置读不出来时，read 给默认值，之后对这一样的 write 会被拒掉（见 accounts-store.mjs 的 readState）：不拿默认值盖掉库里原来的。
// 密钥、口令、缓存不放这里，照旧是数据目录里的文件。
import { ingest, readState, stateRecord, storeDb } from './db.mjs';

// update(改法, 默认值)：读、改、写在同一个排队里做完，几处同时改各改各的不会丢；改法回 undefined 就不写。
export function setting(key, { db = storeDb() } = {}) {
  let queue = Promise.resolve();
  return {
    read: async fallback => readState({ db, namespace: 'settings', key, fallback }),
    write: value => (queue = queue.catch(() => {}).then(() => ingest([stateRecord('settings', key, value)], { db }))),
    update: (change, fallback) => (queue = queue.catch(() => {}).then(async () => {
      const next = await change(readState({ db, namespace: 'settings', key, fallback }));
      if (next !== undefined) await ingest([stateRecord('settings', key, next)], { db });
      return next;
    })),
  };
}

// 测试用：放在内存里
export function memorySetting(initial) {
  let value = initial === undefined ? undefined : structuredClone(initial), queue = Promise.resolve();
  return {
    read: async fallback => (value === undefined ? fallback : structuredClone(value)),
    write: next => (queue = queue.catch(() => {}).then(() => { value = structuredClone(next); })),
    update: (change, fallback) => (queue = queue.catch(() => {}).then(async () => {
      const next = await change(value === undefined ? structuredClone(fallback) : structuredClone(value));
      if (next !== undefined) value = structuredClone(next);
      return next;
    })),
    get value() { return value; },
  };
}
