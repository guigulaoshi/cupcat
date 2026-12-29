// 由 platform/lib/cards.mjs 同步来的拷贝，别在这里改：改源头后跑 node platform/bin/portable-sync.mjs
// 可选卡片的服务端一半：读出一个目录里有哪些卡片，存取用户的开关和排序。页面一半是 web/cards.js，约定见 docs/cards.md。
// 模板用同步过去的拷贝，放在自己那份 portable.mjs 旁边。
import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { renameRetry, withFileLock } from './portable.mjs';

const ID = /^[a-z0-9][a-z0-9-]{0,40}$/;
const text = v => String(v ?? '').trim();

// 一个目录里的卡片：<目录>/<编号>/{ card.json, card.js, 预览图 }。写得不对的不列、写进 problems，别的照常
export async function readCards(dir) {
  const cards = [], problems = [];
  const names = (await readdir(dir, { withFileTypes: true }).catch(() => [])).filter(e => e.isDirectory() && !e.name.startsWith('.')).map(e => e.name).sort();
  for (const id of names) {
    let c = null;
    try { c = JSON.parse(await readFile(path.join(dir, id, 'card.json'), 'utf8')); } catch { problems.push(`${id}：card.json 读不了`); continue; }
    const card = {
      id, name: text(c?.name), description: text(c?.description), en: { name: text(c?.en?.name), description: text(c?.en?.description) },
      preview: text(c?.preview), data: Array.isArray(c?.data) ? c.data.map(text).filter(Boolean) : [],
      on: c?.on === true, order: Number.isFinite(c?.order) ? c.order : 100, title: c?.title !== false,
    };
    const lack = [
      !ID.test(id) && '编号只能用小写字母、数字和短横线', !card.name && '缺 name', !card.description && '缺 description', !card.en.name && '缺 en.name', !card.en.description && '缺 en.description',
      !/^[\w-]+\.(?:svg|png|webp)$/.test(card.preview) ? '缺 preview（同目录的 svg、png、webp）' : !existsSync(path.join(dir, id, card.preview)) && '预览图不在', !existsSync(path.join(dir, id, 'card.js')) && '缺 card.js',
    ].filter(Boolean);
    if (lack.length) problems.push(`${id}：${lack.join('，')}`); else cards.push(card);
  }
  return { cards: cards.sort((a, b) => a.order - b.order || (a.id < b.id ? -1 : 1)), problems };
}

// file：存用户选择的文件（对话里是 .catbox/cards.json），几页共用一份，各记各的：{ <页>: { on: { 编号: 开关 }, order: [编号…], seen: [编号…] } }
export function createCards({ dir, file, page }) {
  if (!ID.test(page)) throw new Error('页编号不对');
  const load = async () => {
    const raw = await readFile(file, 'utf8').catch(e => { if (e.code === 'ENOENT') return ''; throw e; });
    if (!raw.trim()) return {};
    const book = JSON.parse(raw);
    if (!book || typeof book !== 'object' || Array.isArray(book)) throw new Error('卡片设置文件坏了');
    return book;
  };
  const mine = book => { const s = book[page] || {}; return { on: s.on && typeof s.on === 'object' ? s.on : {}, order: Array.isArray(s.order) ? s.order : [], seen: Array.isArray(s.seen) ? s.seen : [] }; };
  // 用户排过的在前，没排过的（新卡片）按 card.json 的 order 接在后面；没选过的用卡片自己的默认
  async function list() {
    // 设置文件坏了照默认画出来，不动那个文件
    const { cards } = await readCards(dir), set = mine(await load().catch(() => ({}))), at = id => { const i = set.order.indexOf(id); return i < 0 ? Infinity : i; };
    const out = cards.map(({ on, order: _o, ...c }) => ({ ...c, on: typeof set.on[c.id] === 'boolean' ? set.on[c.id] : on, fresh: !on && typeof set.on[c.id] !== 'boolean' && !set.seen.includes(c.id) }));
    return { cards: out.map((c, i) => [c, i]).sort((a, b) => (at(a[0].id) === at(b[0].id) ? a[1] - b[1] : at(a[0].id) - at(b[0].id))).map(x => x[0]) };
  }
  // change：{ on: { 编号: true|false } }、{ order: [编号…] }、{ seen: true }，可以一起给。这一版没有的卡片原来的选择留着，以后回来了还照旧
  async function save(change) {
    const { cards } = await readCards(dir), ids = new Set(cards.map(c => c.id));
    const bad = () => { throw Object.assign(new Error('卡片设置写得不对'), { status: 400 }); };
    if (!change || typeof change !== 'object') bad();
    const on = change.on ?? {}, order = change.order ?? null;
    if (typeof on !== 'object' || Object.entries(on).some(([id, v]) => !ids.has(id) || typeof v !== 'boolean')) bad();
    if (order && (!Array.isArray(order) || new Set(order).size !== order.length || order.some(id => !ids.has(id)))) bad();
    await withFileLock(file, async () => {
      const book = await load(), set = mine(book);
      book[page] = {
        on: { ...set.on, ...on },
        order: order ? [...order, ...set.order.filter(id => !order.includes(id))] : set.order,
        seen: change.seen === true ? [...new Set([...set.seen, ...ids])] : set.seen,
      };
      await mkdir(path.dirname(file), { recursive: true });
      const tmp = `${file}.${process.pid}.tmp`;
      await writeFile(tmp, `${JSON.stringify(book, null, 2)}\n`);
      await renameRetry(tmp, file);
    });
    return list();
  }
  // 给模板服务直接用：GET 取清单，POST 改；回 { status, body }
  async function handle(method, body) {
    try {
      if (method === 'GET') return { status: 200, body: await list() };
      if (method === 'POST') return { status: 200, body: await save(body) };
      return { status: 405, body: { error: '不支持这种请求' } };
    } catch (e) {
      if (e.status !== 400) console.error(`卡片设置：${e?.message || e}`);
      return { status: e.status || 500, body: { error: e.status === 400 ? e.message : '没存上，稍后再试' } };
    }
  }
  return { list, save, handle };
}
