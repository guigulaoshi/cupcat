// 直播画面上屏的那一块：不分提问和回答，每次上屏都接在上一条后面叠上去，可以多选，撤下也是一条条单独撤。
// 一条是 { key（这一条在屏上的编号）, id（信息流里那条发言 / 礼物的编号，主播自己写的是 null）, kind: chat | gift | host, platform, author, text, anonText?, tts?, making? }。
// 观众发言、礼物不存盘（不点名留底）；主播自己写的由服务存盘（hostTexts），重启服务时还在画面上。
// 屏上最多留这么多条，再多从最早的那条挤掉（字会越叠越小，太多了谁也看不清）
const MAX = 12;

// clean：截短、去掉怪字符（room.mjs 的 clean）；hostTexts：上次存盘的主播自己写的几条
export function createStack({ clean, hostTexts = [] }) {
  let seq = 0;
  const newKey = () => `s${Date.now().toString(36)}${(seq++).toString(36)}`;
  let items = hostTexts.filter(t => typeof t === 'string' && t.trim()).map(text => ({ key: newKey(), id: null, kind: 'host', platform: 'host', text: String(text).slice(0, 200) }));
  // 写话题的那一层报来的：屏上每一条在画面上的上下边、还剩多少地方、字怎么排（见 wall.js reportBoxes）
  let boxes = [], room = { free: 1, need: 0 }, type = null;

  function add(item) {
    // 同一条发言 / 礼物已经在屏上：挪到最后，不重复放
    if (item.id != null) items = items.filter(x => !(x.kind === item.kind && x.id === item.id));
    items.push({ key: newKey(), ...item });
    if (items.length > MAX) items.splice(0, items.length - MAX);
  }
  // 屏幕写满了：那一层报的就是现在屏上这几条（报完以后没再变过），而且最后一条下面放不下再一条
  const full = () => items.length > 0 && boxes.length === items.length && items.every((x, i) => boxes[i]?.key === x.key) && room.free < room.need;
  const roomCheck = () => { if (full()) throw new Error('屏幕写满了，先撤下一条'); };
  // 最后放上去的那条：推荐上屏、上电视这些按“现在的话题”看的地方用它
  const pin = () => items.at(-1) || null;

  return {
    has: item => items.includes(item),
    texts: () => items.map(x => x.text),
    ids: () => items.map(x => x.id).filter(x => x != null),
    hostTexts: () => items.filter(x => x.kind === 'host').map(x => x.text),
    clear() { items = []; },
    // 主播自己写一句：也是往后叠一条（不带出处）
    write(text) {
      const t = clean(text, 200);
      if (!t) throw new Error('先写点什么');
      roomCheck();
      add({ id: null, kind: 'host', platform: 'host', text: t });
    },
    // 直播台上屏的操作：add 往后叠一条（信息流里的发言 id，或者礼物 gift），replace 拖到屏上已有的那一条上、顶替它（key 加上 id 或 gift），
    // drop 撤下一条（key，或者发言 id、礼物 gift），edit 改一条的字（key、text），clear 全撤。
    // 只认信息流里真有的那条，内容由服务端自己取，页面传不进别的字。
    // live：{ gifts, audience } 信息流；aired(x)：记下这个人上过屏；speak(item)：念这一条
    apply(value, { live, aired, speak }) {
      if (value.op === 'add' || value.op === 'replace') {
        let item, person;
        if (value.gift != null) {
          const gift = (live.gifts || []).find(g => g.id === value.gift);
          if (!gift) throw new Error('这条礼物已经不在了');
          // 礼物是点名感谢，带昵称；直播台勾了「上屏不写用户名」时画面用 anonText
          person = gift;
          const what = `送的 ${gift.gift}${gift.count > 1 ? ` ×${gift.count}` : ''}`;
          item = { id: gift.id, kind: 'gift', platform: gift.platform || 'douyin', text: clean(`感谢 ${gift.author || '这位朋友'} ${what}`, 200), anonText: clean(`感谢 这位朋友 ${what}`, 200) };
        } else {
          const said = live.audience.find(x => x.ref === value.id);
          if (!said) throw new Error('这条发言已经不在了');
          person = said;
          item = { id: said.ref, kind: 'chat', platform: said.platform || 'douyin', author: clean(said.author || '', 30), text: String(said.text || '').slice(0, 200) };
        }
        const at = value.op === 'replace' ? items.findIndex(x => x.key === value.key) : -1;
        if (at < 0) {
          if (!items.some(x => x.kind === item.kind && x.id === item.id)) roomCheck();
          add(item);
          aired(person);
        } else {
          const old = items[at];
          items = items.filter(x => x === old || !(x.kind === item.kind && x.id === item.id));
          items.splice(items.indexOf(old), 1, { key: newKey(), ...item });
          aired(person);
        }
        // read: true 是拖到了「朗读」那一半：放上去就念这一条，别的停掉
        if (value.read === true) {
          const it = items.find(x => x.kind === item.kind && x.id === item.id);
          if (it?.text) {
            for (const x of items) { x.making = false; delete x.tts; }
            it.making = true;
            speak(it);
          }
        }
      } else if (value.op === 'drop') {
        const hit = items.find(x => x.key === value.key || (value.id != null && x.kind === 'chat' && x.id === value.id) || (value.gift != null && x.kind === 'gift' && x.id === value.gift));
        if (hit) items = items.filter(x => x.key !== hit.key);
      } else if (value.op === 'edit') {
        // 字换掉、谁说的不变；改过的不再用匿名那份字，在念的停掉
        const hit = items.find(x => x.key === value.key);
        if (!hit) throw new Error('屏幕上没有这一条');
        const text = clean(value.text, 200);
        if (!text) throw new Error('先写点什么');
        hit.text = text; delete hit.anonText; hit.making = false; delete hit.tts;
      } else if (value.op === 'clear') items = [];
      else throw new Error('不支持的操作');
    },
    // 写话题的那一层报来屏上每一条的上下边（占画面高的比例）、还剩多少地方、字怎么排（位置、宽、字号、行高、字体，都是占画面的比例）。
    // 直播台拖发言、画所见即所得的虚线框时用；只在内存里。变了返回 true。
    report(value) {
      const next = (Array.isArray(value.boxes) ? value.boxes : []).slice(0, MAX).filter(b => b && typeof b.key === 'string' && Number.isFinite(b.top) && Number.isFinite(b.bottom)).map(b => ({ key: b.key.slice(0, 40), top: Math.max(0, Math.min(1, b.top)), bottom: Math.max(0, Math.min(1, b.bottom)) }));
      const nextRoom = { free: Number.isFinite(value.free) ? Math.max(0, Math.min(1, value.free)) : 1, need: Number.isFinite(value.need) ? Math.max(0, Math.min(1, value.need)) : 0 };
      const t = value.type && typeof value.type === 'object' ? value.type : null;
      const num = (x, most = 1) => Number.isFinite(x) ? Math.max(0, Math.min(most, x)) : 0;
      const word = x => String(x || '').replace(/[^\w\s",.\-一-鿿]/g, '').slice(0, 200);
      const nextType = t ? { left: num(t.left), width: num(t.width), top: num(t.top), font: num(t.font), line: num(t.line, 3), spacing: num(t.spacing), family: word(t.family), weight: word(t.weight).slice(0, 10), gap: num(t.gap), from: num(t.from), fromGap: num(t.fromGap), fromFamily: word(t.fromFamily), fromWeight: word(t.fromWeight).slice(0, 10) } : null;
      if (JSON.stringify([next, nextRoom, nextType]) === JSON.stringify([boxes, room, type])) return false;
      boxes = next; room = nextRoom; type = nextType;
      return true;
    },
    // 给页面的那几样
    view() {
      const p = pin();
      return {
        stack: items.map(({ key, id, kind, platform, author, text, anonText, tts, making }) => ({ key, id, kind, platform, ...(author ? { author } : {}), text, ...(anonText ? { anonText } : {}), ...(tts ? { tts } : {}), ...(making ? { making } : {}) })),
        stackBoxes: boxes.filter(b => items.some(x => x.key === b.key)), stackFull: full(), stackRoom: room, stackType: type,
        pin: p && { id: p.id, platform: p.platform, ...(p.author ? { author: p.author } : {}), text: p.text, ...(p.kind === 'gift' ? { kind: 'gift' } : {}) },
      };
    },
  };
}
