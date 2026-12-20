// 剪辑的场景测试：用一行能看懂的字写时间轴，做几步操作，跟期望的时间轴比。纯函数，测试和以后的界面自查都用它。
//
// 场景文件（core/scenarios/*.txt）的写法，一段一个场景：
//   ## 删掉主轨中间一段，后面前移 ★        ← 标题，后面写来源：★ 多处教程印证，? 推断，对过真剪映
//   磁吸 关                                ← 开关，可以不写（默认磁吸、吸附、联动开，预览轴关）
//   文字 [t 1-2 跟A]                       ← 轨道从上到下一行一条：文字、字幕、贴纸、特效、视频、主轨、音频
//   主轨 [A 0-3][B 3-5][C 5-9]             ← 片段 [名字 起-止 ...]，时间是秒
//   > 删 B                                 ← 操作，一行一步，词见下面 VERBS
//   = 主轨 [A 0-3][C 3-7]                  ← 期望：写到的轨道逐条比
// 轨道的名字按位置算：主轨就叫主轨，别的是类型加从上往下第几条（视频1、视频2），只写“视频”就是视频1。
//   名字后面可以跟 锁、藏、静（锁定、隐藏、静音）。期望里写“= 视频2”后面什么都不跟，表示这条轨道没有了或者空了。
// 片段名字后面可以跟：从2（从素材第 2 秒用起）、×2（变速）、定格、停用、无声（音频分离出去了）、标1（片段里第 1 秒有标记）、跟A（联动到主轨的 A）、
//   素10（这个素材 10 秒长，默认 60 秒；同名片段用同一个素材）、视频/音频/文字/贴纸/特效/图片（片段的种类，默认跟轨道一样）。
// 时间轴上的标记写一行“标记 4 7”。
// 操作里提到片段用名字；同名的（比如切开以后两半都叫 B）写 B 是最左边那段，B@2 是从左数第二段。
// 期望写“= 出错 锁定”表示这一步应该做不成，报的错里有“锁定”两个字。
import { createProject, makeItem, newId, allItems, EditError } from './model.mjs';
import { createHistory, perform, undo, redo } from './history.mjs';

const WORDS = [['文字', 'text'], ['字幕', 'text'], ['贴纸', 'sticker'], ['特效', 'effect'], ['视频', 'video'], ['主轨', 'video'], ['音频', 'audio']];
const KIND_OF = { video: 'video', audio: 'audio', text: 'text', sticker: 'sticker', effect: 'effect' };
const SWITCHES = { 磁吸: 'magnet', 吸附: 'snap', 联动: 'link', 预览轴: 'preview' };
const FLAGS = { 锁: 'locked', 藏: 'hidden', 静: 'muted' };
const KIND_WORDS = { 视频: 'video', 音频: 'audio', 文字: 'text', 贴纸: 'sticker', 特效: 'effect', 图片: 'image' };
export const FPS = 30;
const f = s => Math.round(Number(s) * FPS);
const fmt = n => String(Math.round(n / FPS * 1000) / 1000);
const wordOf = t => t.role === 'main' ? '主轨' : t.role === 'captions' ? '字幕' : WORDS.find(([w, type]) => type === t.type && w !== '主轨' && w !== '字幕')[0];

// 轨道在现在这个工程里叫什么（按位置）
export function labels(p) {
  const count = {};
  return new Map(p.tracks.map(t => { const w = wordOf(t); return [t.id, w === '主轨' ? w : `${w}${count[w] = (count[w] || 0) + 1}`]; }));
}
const norm = label => /^\D+$/.test(label) && label !== '主轨' && label !== '标记' ? `${label}1` : label;

// 操作的词：args 是这一行空格分开的其余部分；ctx.item(名字) 找片段编号，ctx.track(名字) 找轨道编号
export const VERBS = {
  删: (a, c) => ({ type: 'delete', ids: a.map(c.item) }),
  加: (a, c) => {
    const m = /^\[([^\]]+)\]\s+(\S+)\s+(\S+)$/.exec(a.join(' '));
    if (!m) throw new Error('加 的写法：加 [名字 长度 ...] 轨道 时间');
    const [name, len, ...attrs] = m[1].trim().split(/\s+/);
    const to = m[2].startsWith('新') ? { newTrack: { type: WORDS.find(([w]) => w === m[2].slice(1))?.[1] } } : { track: c.track(m[2]) };
    return { type: 'add', ...to, at: f(m[3]), item: c.spec(name, len, attrs, to.newTrack?.type || c.typeOf(to.track)) };
  },
  // 挪 x 视频 4 上：最后的「上」「下」是松手时鼠标在那条轨道的上半还是下半（撞上别的片段时新轨道开在哪边）
  挪: (a, c) => a[1].startsWith('新')
    ? { type: 'move', ids: a[0].split(',').map(c.item), newTrack: { type: WORDS.find(([w]) => w === a[1].slice(1))?.[1] }, at: f(a[2]) }
    : { type: 'move', ids: a[0].split(',').map(c.item), track: c.track(a[1]), at: f(a[2]), ...(a[3] ? { side: { 上: 'up', 下: 'down' }[a[3]] } : {}) },
  // 重选 B 4：B 改用素材里从第 4 秒起的那一段
  重选: (a, c) => ({ type: 'slip', id: c.item(a[0]), in: f(a[1]) }),
  // 换 B D 素5 从1：B 换成素材 D（素材 5 秒长，从第 1 秒用起）
  换: (a, c) => {
    const rest = a.slice(2), from = rest.find(x => x.startsWith('从'));
    return { type: 'replace', id: c.item(a[0]), media: c.spec(a[1], '1', rest.filter(x => x !== from), 'video').media, ...(from ? { in: f(from.slice(1)) } : {}) };
  },
  联动类型: a => ({ type: 'linkTypes', value: a.map(w => ({ 文字: 'text', 贴纸: 'sticker', 特效: 'effect', 音频: 'audio', 视频: 'video' })[w]) }),
  // 复制几段、贴到某个时间（一步做完，撤销一次就撤掉）
  贴: (a, c) => ({ type: 'paste', at: f(a[1]), items: a[0].split(',').map(c.item).map(id => c.copy(id)) }),
  切: (a, c) => ({ type: 'split', ids: a[0].split(',').map(c.item), at: f(a[1]) }),
  全切: a => ({ type: 'splitAll', at: f(a[0]) }),
  删左: (a, c) => a.length > 1 ? { type: 'cut', side: 'left', ids: a[0].split(',').map(c.item), at: f(a[1]) } : { type: 'cut', side: 'left', at: f(a[0]) },
  删右: (a, c) => a.length > 1 ? { type: 'cut', side: 'right', ids: a[0].split(',').map(c.item), at: f(a[1]) } : { type: 'cut', side: 'right', at: f(a[0]) },
  裁头: (a, c) => ({ type: 'trim', id: c.item(a[0]), edge: 'start', delta: f(a[1]) }),
  裁尾: (a, c) => ({ type: 'trim', id: c.item(a[0]), edge: 'end', delta: f(a[1]) }),
  定格: (a, c) => ({ type: 'freeze', id: c.item(a[0]), at: f(a[1]) }),
  变速: (a, c) => ({ type: 'speed', id: c.item(a[0]), value: Number(a[1]) }),
  停用: (a, c) => ({ type: 'toggleEnabled', ids: a.map(c.item) }),
  锁定: (a, c) => ({ type: 'trackFlag', id: c.track(a[0]), key: 'locked' }),
  隐藏: (a, c) => ({ type: 'trackFlag', id: c.track(a[0]), key: 'hidden' }),
  静音: (a, c) => ({ type: 'trackFlag', id: c.track(a[0]), key: 'muted' }),
  标: (a, c) => a.length > 1 ? { type: 'marker', id: c.item(a[0]), at: f(a[1]) } : { type: 'marker', at: f(a[0]) },
  组合: (a, c) => ({ type: 'group', ids: a.map(c.item) }),
  解组: (a, c) => ({ type: 'ungroup', id: c.item(a[0]) }),
  分离: (a, c) => ({ type: 'detachAudio', id: c.item(a[0]) }),
  还原: (a, c) => ({ type: 'restoreAudio', id: c.item(a[0]) }),
  ...Object.fromEntries(Object.entries(SWITCHES).map(([word, key]) => [word, a => ({ type: 'setting', key, value: a[0] === '开' })])),
};

export function parse(text) {
  const out = [];
  let cur = null;
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (!line || (line.startsWith('#') && !line.startsWith('## '))) continue;
    if (line.startsWith('## ')) { cur = { title: line.slice(3).trim(), setup: [], ops: [], want: [] }; out.push(cur); continue; }
    if (!cur) throw new Error(`场景标题之前有字：${line}`);
    if (line.startsWith('> ')) cur.ops.push(line.slice(2).trim());
    else if (line.startsWith('= ')) cur.want.push(line.slice(2).trim());
    else cur.setup.push(line);
  }
  return out;
}

// 片段的写法：名字、长度（秒）和后面那几样，回 makeItem 要的参数（start 另给）
function itemOpts(p, media, name, attrs, type) {
  const o = { kind: KIND_OF[type], name, props: {} };
  let mediaLen = 60;
  for (const at of attrs) {
    if (KIND_WORDS[at]) o.kind = KIND_WORDS[at];
    else if (at.startsWith('从')) o.in = f(at.slice(1));
    else if (at.startsWith('×')) o.speed = Number(at.slice(1));
    else if (at === '定格') o.freeze = true;
    else if (at === '停用') o.enabled = false;
    else if (at === '无声') o.props.audioOff = true;
    else if (at.startsWith('标')) o.markers = at.slice(1).split(',').map(s => ({ id: newId(p, 'k'), at: f(s), name: '', color: 'RED' }));
    else if (at.startsWith('素')) mediaLen = Number(at.slice(1));
    else if (at.startsWith('跟')) o.follow = at.slice(1);
    else throw new Error(`看不懂片段的这一项：${at}`);
  }
  if (['video', 'audio', 'image'].includes(o.kind)) {
    if (!media.has(name)) {
      const id = newId(p, 'm');
      p.media[id] = { name, url: `file:///test/${encodeURIComponent(name)}.mp4`, duration: f(mediaLen), video: true, audio: true, width: 1080, height: 1440 };
      media.set(name, id);
    }
    o.media = media.get(name);
  }
  return o;
}

// 照场景的开头几行搭一个工程
export function build(setup) {
  const p = createProject({ fps: FPS });
  p.tracks = [];
  const media = new Map(), follows = [];
  for (const line of setup) {
    const sw = /^(\S+)\s+(开|关)$/.exec(line);
    if (sw && SWITCHES[sw[1]]) { p.settings[SWITCHES[sw[1]]] = sw[2] === '开'; continue; }
    const mk = /^标记((?:\s+[\d.]+)*)$/.exec(line);
    if (mk) { for (const s of mk[1].trim().split(/\s+/).filter(Boolean)) p.markers.push({ id: newId(p, 'k'), at: f(s), name: '', color: 'RED' }); continue; }
    const m = /^(\D+?)\d*(?:\s+([^[]*?))?\s*((?:\[[^\]]*\])*)$/.exec(line);
    const word = WORDS.find(([w]) => w === m?.[1]);
    if (!word) throw new Error(`看不懂这一行：${line}`);
    const flags = (m[2] || '').split(/\s+/).filter(Boolean);
    const track = { id: newId(p, 't'), type: word[1], ...(word[0] === '主轨' ? { role: 'main' } : word[0] === '字幕' ? { role: 'captions' } : {}), name: '', locked: flags.includes('锁'), hidden: flags.includes('藏'), muted: flags.includes('静'), items: [], extra: {} };
    for (const [, body] of (m[3] || '').matchAll(/\[([^\]]+)\]/g)) {
      const [name, range, ...attrs] = body.trim().split(/\s+/);
      if (!/^[\d.]+-[\d.]+$/.test(range || '')) throw new Error(`片段要写起止时间：[${body}]`);
      const [a, b] = range.split('-').map(f);
      const { follow, ...o } = itemOpts(p, media, name, attrs, track.type);
      const c = makeItem(p, { ...o, start: a, duration: b - a });
      if (follow) follows.push([c, follow]);
      track.items.push(c);
    }
    p.tracks.push(track);
  }
  if (!p.tracks.some(t => t.role === 'main')) throw new Error('场景里没写主轨');
  for (const [c, name] of follows) {
    const to = allItems(p).find(x => x.name === name);
    if (!to) throw new Error(`跟的 ${name} 不在`);
    c.link = { to: to.id, offset: c.start - to.start };
  }
  return { project: p, media };
}

// 写回场景的写法：每条轨道一行，加一行时间轴标记
export function describe(p) {
  const names = new Map(allItems(p).map(c => [c.id, c.name])), label = labels(p);
  const item = c => {
    const attrs = [c.in ? `从${fmt(c.in)}` : '', c.speed !== 1 ? `×${c.speed}` : '', c.freeze ? '定格' : '', c.enabled ? '' : '停用', c.props?.audioOff ? '无声' : '',
      c.markers.length ? `标${c.markers.map(m => fmt(m.at)).sort((x, y) => x - y).join(',')}` : '', c.link ? `跟${names.get(c.link.to) || c.link.to}` : ''].filter(Boolean);
    return `[${[c.name, `${fmt(c.start)}-${fmt(c.start + c.duration)}`, ...attrs].join(' ')}]`;
  };
  const rows = p.tracks.map(t => {
    const flags = Object.entries(FLAGS).filter(([, k]) => t[k]).map(([w]) => w);
    return { label: label.get(t.id), text: [label.get(t.id), ...flags, [...t.items].sort((a, b) => a.start - b.start).map(item).join('')].filter(Boolean).join(' ') };
  });
  rows.push({ label: '标记', text: ['标记', ...p.markers.map(m => m.at).sort((a, b) => a - b).map(fmt)].join(' ') });
  return rows;
}

// 跑一个场景：回 { ok, got, want, error, project }
export function run(sc) {
  try {
    const built = build(sc.setup);
    let h = createHistory(built.project);
    const ctx = p => ({
      item(ref) {
        const [name, nth] = ref.split('@');
        const list = allItems(p).filter(c => c.name === name).sort((a, b) => a.start - b.start);
        const c = list[(Number(nth) || 1) - 1];
        if (!c) throw new Error(`没有叫 ${ref} 的片段`);
        return c.id;
      },
      track(ref) {
        const want = norm(ref), hit = [...labels(p)].find(([, l]) => l === want);
        if (!hit) throw new Error(`没有 ${ref} 这条轨道`);
        return hit[0];
      },
      typeOf: id => p.tracks.find(t => t.id === id).type,
      copy(id) { const t = p.tracks.find(x => x.items.some(c => c.id === id)); return { item: structuredClone(t.items.find(c => c.id === id)), track: t.id }; },
      spec: (name, len, attrs, type) => {
        const o = itemOpts(p, built.media, name, attrs, type);
        if (o.follow) throw new Error('加的片段不能写跟谁，联动自己认');
        return { ...o, duration: f(len) };
      },
    });
    for (const line of sc.ops) {
      const [verb, ...args] = line.split(/\s+/);
      if (verb === '撤销') { h = undo(h); continue; }
      if (verb === '重做') { h = redo(h); continue; }
      if (!Object.hasOwn(VERBS, verb)) throw new Error(`不认识的操作：${verb}`);
      // 加片段时新素材要进工程：先记在 built.media 里，用 addMedia 一步放进去
      const p = h.present, before = new Set(Object.keys(p.media));
      const draft = structuredClone(p);
      const op = VERBS[verb](args, ctx(draft));
      const fresh = Object.keys(draft.media).filter(k => !before.has(k));
      for (const k of fresh) h = perform(h, { type: 'addMedia', id: k, media: draft.media[k] });
      // 写片段时造出来的编号（标记）也要算进流水号，不然后面新编号会撞上
      if (draft.seq > h.present.seq) h = { ...h, present: { ...h.present, seq: draft.seq } };
      try { h = perform(h, op); } catch (error) {
        if (error instanceof EditError && sc.want[0]?.startsWith('出错')) {
          const word = sc.want[0].slice(2).trim();
          return { ok: error.message.includes(word), got: [`出错 ${error.message}`], want: sc.want, project: h.present };
        }
        throw error;
      }
    }
    if (sc.want[0]?.startsWith('出错')) return { ok: false, got: ['没出错'], want: sc.want, project: h.present };
    const p = h.present, rows = describe(p);
    const want = sc.want.map(w => w.replace(/\s+/g, ' ').replace(/\]\s+\[/g, '][').replace(/(×|从|标)(\.\d)/g, '$10$2').trim()).map(w => { const [l, ...rest] = w.split(' '); return [norm(l), ...rest].join(' '); });
    const got = want.map(w => rows.find(r => r.label === w.split(' ')[0])?.text ?? w.split(' ')[0]);
    return { ok: got.every((g, i) => g === want[i]), got, want, project: p };
  } catch (error) { return { ok: false, error: error.message, got: [], want: sc.want }; }
}
