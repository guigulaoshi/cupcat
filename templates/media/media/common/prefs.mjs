// 设置清单：各部分登记表里的 prefs（键、名字、几个选项、默认值），设置页照它画「各 Tab 自己的」那几段。
// 值存在 app_state 的 settings/<部分> 里，一个部分一份；没存过的用默认值。只收清单里有的键、选项里有的值。
// GET /api/prefs：{ list: [{ part, key, label, options, value }], values: { <部分>: { <键>: 值 } } }；POST /api/prefs { part, key, value } 改一项。
import { setting } from './settings.mjs';

export function createPrefs({ registries, store = part => setting(part) }) {
  const list = registries.flatMap(r => (r.prefs || []).map(p => ({ ...p, part: r.name })));
  const stores = new Map(), queues = new Map();
  const storeOf = part => { if (!stores.has(part)) stores.set(part, store(part)); return stores.get(part); };
  const parts = [...new Set(list.map(p => p.part))];

  async function values() {
    const out = {};
    for (const part of parts) {
      const saved = (await storeOf(part).read({})) || {};
      out[part] = Object.fromEntries(list.filter(p => p.part === part).map(p => [p.key, p.options.some(([v]) => v === saved[p.key]) ? saved[p.key] : p.default]));
    }
    return out;
  }
  const view = async () => { const v = await values(); return { list: list.map(p => ({ part: p.part, key: p.key, label: p.label, options: p.options, value: v[p.part][p.key] })), values: v }; };

  async function set({ part, key, value }) {
    const item = list.find(p => p.part === part && p.key === key);
    if (!item) return { status: 404, body: { error: '没有这一项设置' } };
    if (!item.options.some(([v]) => v === value)) return { status: 400, body: { error: '没有这个选项' } };
    // 同一个部分的几次改一个接一个来（读出整份、改一项、写回），先后两次改不同的项不会互相盖掉
    const prev = queues.get(part) || Promise.resolve();
    const done = prev.catch(() => {}).then(async () => { const saved = (await storeOf(part).read({})) || {}; await storeOf(part).write({ ...saved, [key]: value }); });
    queues.set(part, done);
    await done;
    return { status: 200, body: await view() };
  }

  async function handle({ req, url, send, body }) {
    if (url.pathname !== '/api/prefs') return false;
    if (req.method === 'GET') { send(200, await view()); return true; }
    if (req.method === 'POST') { const r = await set(await body()); send(r.status, r.body); return true; }
    return false;
  }
  return { list, values, set, handle };
}
