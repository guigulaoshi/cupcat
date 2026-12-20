// 本机设置存在自媒体数据库的 app_state 表里：namespace 是 settings，一样设置一个 key，值是 JSON。
// 读用只读查询，写经 interaction_store.py 的 ingest；同一样设置的写按先后排队，后写的不会被先写的盖掉。
// 库在但某一样设置读不出来时，read 给默认值，之后对这一样的 write 会被拒掉（见 accounts-store.mjs 的 readState）：不拿默认值盖掉库里原来的。
// 密钥、口令、缓存不放这里，照旧是数据目录里的文件。
import { ingest, readState, stateRecord, storeDb } from './db.mjs';

export function setting(key, { db = storeDb() } = {}) {
  let queue = Promise.resolve();
  return {
    read: async fallback => readState({ db, namespace: 'settings', key, fallback }),
    write: value => (queue = queue.catch(() => {}).then(() => ingest([stateRecord('settings', key, value)], { db }))),
  };
}

// 测试用：放在内存里
export function memorySetting(initial) {
  let value = initial === undefined ? undefined : structuredClone(initial);
  return {
    read: async fallback => (value === undefined ? fallback : structuredClone(value)),
    write: async next => { value = structuredClone(next); },
    get value() { return value; },
  };
}
