// 剪辑工程的格式检查：字段齐不齐、类型对不对、编号有没有重、引用的东西在不在。回一串问题，空的就是没问题。
// 存进 OTIO 的 metadata.vibecut 也照这一份：版本号是 model.mjs 的 SCHEMA_VERSION，比它新的不认（不知道里面的键是什么意思，不敢改）。
import { SCHEMA_VERSION, TRACK_TYPES, ITEM_KINDS, fits } from './model.mjs';
import { checkDecor } from './decor.mjs';

const isInt = (v, min = 0) => Number.isInteger(v) && v >= min;
const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v);
// extra 得是对象，里面那几样（别的软件的转场、效果）得是数组
const extraOk = (extra, lists) => isObj(extra) && lists.every(k => extra[k] == null || Array.isArray(extra[k]));

export function validate(p) {
  const out = [], say = text => out.push(text);
  if (!isObj(p)) return ['工程不是一个对象'];
  if (p.version !== SCHEMA_VERSION) say(`工程版本是 ${p.version}，这里只认 ${SCHEMA_VERSION}`);
  if (!(Number.isFinite(p.fps) && p.fps > 0)) say('帧率不对');
  if (!isInt(p.width, 1) || !isInt(p.height, 1)) say('画幅不对');
  if (!isInt(p.seq)) say('流水号不对');
  if (!isObj(p.settings) || ['magnet', 'snap', 'link', 'preview'].some(k => typeof p.settings[k] !== 'boolean')) say('四个开关不全');
  else if (!Array.isArray(p.settings.linkTypes) || p.settings.linkTypes.some(t => !TRACK_TYPES.includes(t))) say('联动的片段类型不对');
  if (!isObj(p.media)) say('素材表不对');
  else for (const [id, m] of Object.entries(p.media)) if (!isObj(m) || !isInt(m.duration) || (m.start != null && !isInt(m.start))) say(`素材 ${id} 不对`);
  if (isObj(p.media)) out.push(...checkDecor(p));
  if (!isObj(p.extra)) say('工程的 extra 不是对象');
  if (!Array.isArray(p.markers)) say('时间轴标记不对');
  if (!Array.isArray(p.groups)) say('组合表不对');
  if (p.plugins != null && !isObj(p.plugins)) say('插件数据不对');
  if (!Array.isArray(p.tracks) || p.tracks.some(t => !isObj(t))) return [...out, '轨道表不对'];
  const ids = new Set(), seen = id => { if (typeof id !== 'string' || !id) { say('有东西没编号'); return; } if (ids.has(id)) say(`编号重了：${id}`); ids.add(id); };
  const mains = p.tracks.filter(t => t.role === 'main');
  if (mains.length !== 1) say(`主轨应该有一条，现在 ${mains.length} 条`);
  if (mains[0] && mains[0].type !== 'video') say('主轨不是视频轨');
  for (const t of p.tracks) {
    seen(t.id);
    if (!TRACK_TYPES.includes(t.type)) say(`轨道 ${t.id} 的类型不认识：${t.type}`);
    if (t.role != null && t.role !== 'main' && !(t.role === 'captions' && t.type === 'text')) say(`轨道 ${t.id} 的 role 不对：${t.role}`);
    if (['locked', 'hidden', 'muted'].some(k => typeof t[k] !== 'boolean')) say(`轨道 ${t.id} 的锁定、隐藏、静音不全`);
    if (!extraOk(t.extra, ['transitions'])) say(`轨道 ${t.id} 的 extra 不对`);
    if (!Array.isArray(t.items) || t.items.some(c => !isObj(c))) { say(`轨道 ${t.id} 的片段表不对`); continue; }
    for (const c of t.items) {
      seen(c.id);
      const where = `片段 ${c.id}`;
      if (!ITEM_KINDS.includes(c.kind)) say(`${where} 的种类不认识：${c.kind}`);
      else if (!fits(c.kind, t)) say(`${where}（${c.kind}）放在了 ${t.type} 轨上`);
      if (!isInt(c.start)) say(`${where} 的起点不对`);
      if (!isInt(c.duration, 1)) say(`${where} 的长度不对`);
      if (p.media?.[c.media]?.graphic ? !(Number.isFinite(c.in) && c.in >= 0) : !isInt(c.in)) say(`${where} 的入点不对`);
      if (!(Number.isFinite(c.speed) && c.speed > 0)) say(`${where} 的变速不对`);
      if (typeof c.enabled !== 'boolean') say(`${where} 的启用不对`);
      if (!isObj(c.props)) say(`${where} 的属性不对`);
      if (!extraOk(c.extra, ['effects'])) say(`${where} 的 extra 不对`);
      if (c.link && t.role === 'main') say(`${where} 在主轨上，不该有联动`);
      if (c.media != null && !p.media?.[c.media]) say(`${where} 用的素材 ${c.media} 不在素材表里`);
      if (isObj(c.props) && c.props.sound != null && !p.media?.[c.props.sound]) say(`${where} 换上的声音 ${c.props.sound} 不在素材表里`);
      if (!Array.isArray(c.markers)) say(`${where} 的标记不对`);
      else for (const m of c.markers) { if (!isObj(m)) { say(`${where} 的标记不对`); continue; } seen(m.id); if (!isInt(m.at) || m.at > c.duration) say(`${where} 的标记 ${m.id} 不在片段里`); }
    }
  }
  for (const m of Array.isArray(p.markers) ? p.markers : []) { if (!isObj(m)) { say('标记不对'); continue; } seen(m.id); if (!isInt(m.at)) say(`标记 ${m.id} 的位置不对`); }
  // 流水号得不小于已有的编号里的数（编号是“前缀加数”的），不然新编号会撞上
  const top = Math.max(0, ...[...ids, ...(isObj(p.media) ? Object.keys(p.media) : [])].map(x => Number(/^[a-z]+(\d+)$/.exec(x)?.[1] || 0)));
  if (isInt(p.seq) && p.seq < top) say(`流水号 ${p.seq} 比已有的编号 ${top} 小`);
  const items = new Map(p.tracks.flatMap(t => (Array.isArray(t.items) ? t.items : []).map(c => [c.id, { c, t }])));
  for (const { c } of items.values()) {
    if (!c.link) continue;
    const to = items.get(c.link.to);
    if (!to) say(`片段 ${c.id} 联动的 ${c.link.to} 不在了`);
    else if (to.t.role !== 'main') say(`片段 ${c.id} 联动的 ${c.link.to} 不在主轨上`);
    if (!Number.isInteger(c.link.offset)) say(`片段 ${c.id} 的联动偏移不对`);
  }
  const grouped = new Set();
  for (const g of Array.isArray(p.groups) ? p.groups : []) {
    if (!isObj(g)) { say('组合不对'); continue; }
    seen(g.id);
    if (!Array.isArray(g.items) || g.items.length < 2) { say(`组合 ${g.id} 不到两段`); continue; }
    for (const id of g.items) {
      if (!items.has(id)) say(`组合 ${g.id} 里的 ${id} 不在了`);
      if (grouped.has(id)) say(`${id} 在两个组合里`);
      grouped.add(id);
    }
  }
  return out;
}
