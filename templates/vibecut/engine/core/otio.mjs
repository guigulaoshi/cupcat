// 剪辑的工程和 OTIO（OpenTimelineIO 的 .otio JSON）互转：自己读写 JSON，不用社区的 JS 库。纯函数、不碰文件。
//
// 写出来的是合法的 .otio（官方 Python opentimelineio 读得回）：剪切点、轨道、标记、常速变速、定格别的软件也认得；
// OTIO 里没有的（片段的位置缩放、不透明度、音量、文字内容和样式、联动、组合、轨道类型和锁定隐藏静音、素材表、四个开关）放在 metadata.vibecut 里，带版本号。
// 文字、HTML 动画（engine/GRAPHICS.md）用 OTIO 的生成器（GeneratorReference）写，generator_kind 是 VibecutText、OGraf；动画的地址、参数、动作安排以生成器 parameters 里的为准。
// 读进来时不认识的键（别的软件写的 metadata、OTIO 的别的效果、转场）放进各自的 extra，再写出去原样带上。
// 轨道：工程里从上到下，OTIO 的 Stack 里从下到上（后面的盖住前面的），转的时候倒一下。
import { SCHEMA_VERSION, createProject, rootOf, sortItems, rankOf } from './model.mjs';
import { KIND as GRAPHIC, isGraphic } from './graphics.mjs';
import { decorOf, hasDecor } from './decor.mjs';

const RT = (value, rate) => ({ OTIO_SCHEMA: 'RationalTime.1', rate, value });
const TR = (start, duration, rate) => ({ OTIO_SCHEMA: 'TimeRange.1', duration: RT(duration, rate), start_time: RT(start, rate) });
const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v);
const without = (obj, key) => { const out = { ...(obj || {}) }; delete out[key]; return out; };
const KNOWN_PROJECT = ['version', 'fps', 'width', 'height', 'seq', 'settings', 'media', 'groups', 'plugins', 'people'];
// 片段上留的记号：这一段有挡脸。素材表被别的软件弄丢时，靠它知道本来是要挡的，不当成不用挡
const GUARD = 'VibecutCover';
const KNOWN_TRACK = ['id', 'type', 'role', 'locked', 'hidden', 'muted'];
const KNOWN_ITEM = ['id', 'kind', 'props', 'link', 'voice', 'media'];

// 动画引用里也抄一份从清单算出来的（素材表丢了那条，照引用建回来画面不变）；连地址一起记，地址换过的就不算
const pick = (o, keys) => Object.fromEntries(keys.filter(k => o[k] !== undefined).map(k => [k, o[k]]));
const DERIVED = ['graphicId', 'requirements', 'forward'], KNOWN_REF = ['OTIO_SCHEMA', 'metadata', 'name', 'available_range', 'generator_kind', 'parameters'];
// —— 写 ——
export function toOtio(p) {
  const rate = p.fps;
  const marker = (m, start, at) => ({ OTIO_SCHEMA: 'Marker.2', metadata: { ...(m.extra?.meta || {}), vibecut: { id: m.id, ...(at != null ? { at } : {}) } }, name: m.name || '', color: m.color || 'RED', marked_range: TR(start, m.extra?.duration || 0, rate), comment: m.extra?.comment || '' });
  const ref = c => {
    // 换过素材的以素材表里的为准；原来那种引用（图片序列等）只在没换过时照写
    const m = c.media && p.media[c.media];
    if (isGraphic(m)) return { available_image_bounds: null, ...(c.extra.refRest || {}), OTIO_SCHEMA: 'GeneratorReference.1', metadata: { ...(c.extra.refMeta || {}), vibecut: { ...(c.extra.refOwn || {}), media: c.media, ...(m.graphicId ? { index: { ...(c.extra.refIndex || {}), url: m.url, ...pick(m, DERIVED) } } : c.extra.refIndex ? { index: c.extra.refIndex } : {}) } }, name: m.name || '', available_range: null, generator_kind: GRAPHIC, parameters: { ...(c.extra.parameters || {}), manifest_url: m.url, data: c.props.data ?? {}, schedule: c.props.schedule ?? [] } };
    if (m) return { OTIO_SCHEMA: 'ExternalReference.1', metadata: { ...(c.extra.refMeta || {}), vibecut: { media: c.media } }, name: m.name || '', available_range: m.duration > 0 ? TR(m.start || 0, m.duration, rate) : null, available_image_bounds: null, target_url: m.url };
    if (c.extra.ref) return c.extra.ref;
    if (c.kind === 'text') return { OTIO_SCHEMA: 'GeneratorReference.1', metadata: {}, name: '', available_range: null, available_image_bounds: null, generator_kind: 'VibecutText', parameters: {} };
    return { OTIO_SCHEMA: 'MissingReference.1', metadata: {}, name: '', available_range: null, available_image_bounds: null };
  };
  const clip = c => {
    const effects = [];
    if (c.freeze) effects.push({ OTIO_SCHEMA: 'FreezeFrame.1', metadata: {}, name: '', ...c.extra.speedFx, effect_name: 'FreezeFrame', enabled: true, time_scalar: 0 });
    else if (c.speed !== 1) effects.push({ OTIO_SCHEMA: 'LinearTimeWarp.1', metadata: {}, name: '', ...c.extra.speedFx, effect_name: 'LinearTimeWarp', enabled: true, time_scalar: c.speed });
    effects.push(...(c.extra.effects || []));
    const guard = c.media && decorOf(p, c.media);
    if (guard?.faces || guard?.decorLost || p.media[c.media]?.decorLost) effects.push({ OTIO_SCHEMA: 'Effect.1', metadata: {}, name: '挡脸', effect_name: GUARD, enabled: true });
    const bee = { ...(c.extra.vibecut || {}), id: c.id, kind: c.kind, props: isGraphic(p.media[c.media]) ? without(without(c.props, 'data'), 'schedule') : c.props, ...(c.link ? { link: c.link } : {}), ...(c.voice ? { voice: c.voice } : {}) };
    // OTIO 里片段的时间按素材算（带素材自带的时间码起点）；片段上的标记按素材时间记，片段里第几帧另记在 metadata.vibecut.at，读回来不靠换算
    const zero = (c.media && p.media[c.media]?.start) || 0;
    const at = m => zero + (c.freeze ? c.in : c.in + Math.round(m.at * c.speed));
    const key = c.extra.refKey || 'DEFAULT_MEDIA';
    return { OTIO_SCHEMA: 'Clip.2', metadata: { ...(c.extra.meta || {}), vibecut: bee }, name: c.name || '', source_range: TR(zero + c.in, c.duration, rate), effects, markers: c.markers.map(m => marker(m, at(m), m.at)), enabled: c.enabled, color: c.extra.color ?? null, media_references: { ...(c.extra.refs || {}), [key]: ref(c) }, active_media_reference_key: key };
  };
  const gap = n => ({ OTIO_SCHEMA: 'Gap.1', metadata: {}, name: '', source_range: TR(0, n, rate), effects: [], markers: [], enabled: true, color: null });
  const track = t => {
    const children = [], trs = t.extra.transitions || [];
    // 转场记着跟在哪段后面（after）、前面是不是空隙（afterGap），原样排回去
    const after = (id, gapped) => trs.filter(x => (x.after ?? null) === id && !!x.afterGap === gapped).map(x => x.raw);
    let at = 0, prev = null;
    children.push(...after(null, false));
    for (const c of [...t.items].sort((a, b) => a.start - b.start)) {
      if (c.start < at) throw new Error(`轨道 ${t.id} 上的片段 ${c.id} 跟前一段重叠，存不了`);
      if (c.start > at) children.push(gap(c.start - at));
      children.push(...after(prev, true), clip(c), ...after(c.id, false));
      at = c.start + c.duration; prev = c.id;
    }
    children.push(...after(prev, true));
    const bee = { ...(t.extra.vibecut || {}), id: t.id, type: t.type, ...(t.role ? { role: t.role } : {}), locked: t.locked, hidden: t.hidden, muted: t.muted };
    const enabled = !(t.hidden || (t.type === 'audio' && t.muted));
    return { OTIO_SCHEMA: 'Track.1', metadata: { ...(t.extra.meta || {}), vibecut: bee }, name: t.name || '', source_range: t.extra.range ?? null, effects: t.extra.effects || [], markers: t.extra.markers || [], enabled, color: null, children, kind: t.type === 'audio' ? 'Audio' : 'Video' };
  };
  const bee = { ...(p.extra.vibecut || {}), version: hasDecor(p) ? SCHEMA_VERSION : Object.values(p.media).some(isGraphic) ? 2 : 1, fps: p.fps, width: p.width, height: p.height, seq: p.seq, settings: p.settings, media: p.media, ...(p.people && Object.keys(p.people).length ? { people: p.people } : {}), groups: p.groups, ...(p.plugins && Object.keys(p.plugins).length ? { plugins: p.plugins } : {}) };
  return {
    OTIO_SCHEMA: 'Timeline.1', metadata: { ...(p.extra.meta || {}), vibecut: bee }, name: p.name || '', global_start_time: p.extra.start ?? null,
    tracks: { OTIO_SCHEMA: 'Stack.1', metadata: p.extra.stackMeta || {}, name: 'tracks', source_range: null, effects: [], markers: p.markers.map(m => marker(m, m.at)), enabled: true, color: null, children: [...p.tracks].reverse().map(track) },
  };
}
export const toOtioString = p => JSON.stringify(toOtio(p), null, 2);

// —— 读 ——
// 别的软件存的 .otio 也能读：没有 metadata.vibecut 的，帧率取视频的（不取音频的采样率），最底下那条视频轨当主轨，素材按地址编号，
// 轨道按剪辑的分组重排（文字、贴纸、特效、视频轨、主轨、音频），主轨有空隙就把磁吸关上（不替人合上空隙）
// 改名前存的工程：metadata 里的键、文字片段的 generator_kind 还是旧名，读之前换成现在的（只换这两处，别的原样）
const OLD_KEY = 'beeedit', OLD_TEXT = 'BeeEditText';
function renamed(x) {
  if (Array.isArray(x)) return x.map(renamed);
  if (!isObj(x)) return x;
  const out = {};
  for (const [k, v] of Object.entries(x)) {
    if (k === 'metadata' && isObj(v) && OLD_KEY in v && !('vibecut' in v)) { const { [OLD_KEY]: old, ...rest } = v; out.metadata = renamed({ ...rest, vibecut: old }); }
    else if (k === 'generator_kind' && v === OLD_TEXT) out[k] = 'VibecutText';
    else out[k] = renamed(v);
  }
  return out;
}

export function fromOtio(doc) {
  if (typeof doc === 'string') doc = JSON.parse(doc);
  doc = renamed(doc);
  if (doc?.OTIO_SCHEMA?.split('.')[0] !== 'Timeline') throw new Error('不是 OTIO 时间线');
  const bee = isObj(doc.metadata?.vibecut) ? doc.metadata.vibecut : null;
  if (bee && bee.version > SCHEMA_VERSION) throw new Error(`这个工程是新版剪辑存的（格式 ${bee.version}），这一版只认到 ${SCHEMA_VERSION}`);
  const fps = bee?.fps || pickRate(doc);
  const p = createProject({ name: doc.name || '', fps, width: bee?.width || 1080, height: bee?.height || 1440 });
  p.tracks = [];
  const sec = rt => rt ? rt.value / rt.rate : 0;
  const f = rt => Math.round(sec(rt) * fps);
  if (bee) {
    p.seq = bee.seq || 0;
    if (isObj(bee.settings)) p.settings = { ...p.settings, ...bee.settings };
    if (isObj(bee.media)) p.media = structuredClone(bee.media);
    if (Array.isArray(bee.groups)) p.groups = structuredClone(bee.groups);
    if (isObj(bee.plugins)) p.plugins = structuredClone(bee.plugins);
    if (isObj(bee.people)) p.people = structuredClone(bee.people);
  }
  const extraOf = (meta, beeMeta, known) => {
    const out = {}, rest = without(meta, 'vibecut');
    if (Object.keys(rest).length) out.meta = rest;
    const unknown = Object.fromEntries(Object.entries(beeMeta || {}).filter(([k]) => !known.includes(k)));
    if (Object.keys(unknown).length) out.vibecut = unknown;
    return out;
  };
  p.extra = extraOf(doc.metadata, bee, KNOWN_PROJECT);
  if (doc.global_start_time) p.extra.start = doc.global_start_time;
  const stack = doc.tracks;
  if (isObj(stack?.metadata) && Object.keys(stack.metadata).length) p.extra.stackMeta = stack.metadata;
  let made = 0;
  const id = (have, prefix) => have || `${prefix}${p.seq + ++made}`;
  const usedItems = new Set(), newMedia = new Set();   // 别的软件复制片段时会连编号一起复制
  const itemId = have => { let got = id(have, 'c'); while (usedItems.has(got)) got = id(null, 'c'); usedItems.add(got); return got; };
  const mediaByUrl = new Map(Object.entries(p.media).map(([k, m]) => [m.url, k]));
  // 标记：别的软件写的备注、区间长度、metadata 放进 extra
  const markerOf = (m, at) => {
    const extra = {}, meta = without(m.metadata, 'vibecut'), len = f(m.marked_range?.duration);
    if (m.comment) extra.comment = m.comment;
    if (len > 0) extra.duration = len;
    if (Object.keys(meta).length) extra.meta = meta;
    return { id: id(m.metadata?.vibecut?.id, 'k'), at, name: m.name || '', color: m.color || 'RED', ...(Object.keys(extra).length ? { extra } : {}) };
  };
  p.markers = (stack?.markers || []).map(m => markerOf(m, f(m.marked_range?.start_time)));
  for (const t of [...(stack?.children || [])].reverse()) {
    if (t.OTIO_SCHEMA?.split('.')[0] !== 'Track') throw new Error('不支持轨道里套轨道（嵌套的 Stack）');
    const tb = isObj(t.metadata?.vibecut) ? t.metadata.vibecut : {};
    const audio = t.kind === 'Audio';
    // 没写类型的：音轨是音频轨；视频轨里全是剪辑的文字片段的，是文字轨
    const clipsIn = (t.children || []).filter(c => c.OTIO_SCHEMA?.startsWith('Clip'));
    const allText = clipsIn.length > 0 && clipsIn.every(c => Object.values(c.media_references || {}).some(r => r.generator_kind === 'VibecutText'));
    const type = tb.type || (audio ? 'audio' : allText ? 'text' : 'video');
    const track = { id: id(tb.id, 't'), type, ...(tb.role ? { role: tb.role } : {}), name: t.name || '', locked: !!tb.locked, hidden: tb.hidden ?? (!audio && t.enabled === false), muted: tb.muted ?? (audio && t.enabled === false), items: [], extra: extraOf(t.metadata, tb, KNOWN_TRACK) };
    if (t.markers?.length) track.extra.markers = t.markers;
    if (t.effects?.length) track.extra.effects = t.effects;
    if (t.source_range) track.extra.range = t.source_range;
    // 位置按秒累加，每段的起点、终点各自取整，不让取整的误差越加越大
    let secs = 0, last = null, gapped = false, edge = 0;
    const transitions = [];
    for (const c of t.children || []) {
      const kind = c.OTIO_SCHEMA?.split('.')[0];
      if (kind === 'Gap') { secs += sec(c.source_range?.duration); gapped = true; continue; }
      if (kind === 'Transition' && c.metadata?.vibecut?.made) continue;
      if (kind === 'Transition') { transitions.push({ after: last, ...(gapped ? { afterGap: true } : {}), raw: c }); continue; }
      if (kind !== 'Clip') throw new Error(`轨道里有不认识的东西：${c.OTIO_SCHEMA}`);
      const cb = isObj(c.metadata?.vibecut) ? c.metadata.vibecut : {};
      const refs = c.media_references || {}, key = c.active_media_reference_key || 'DEFAULT_MEDIA';
      const ref = refs[key] || Object.values(refs)[0] || c.media_reference;
      const range = c.source_range || ref?.available_range;
      if (!range) throw new Error(`片段 ${c.name || ''} 没有长度`);
      const extra = extraOf(c.metadata, cb, KNOWN_ITEM);
      const others = Object.fromEntries(Object.entries(refs).filter(([k]) => k !== key));
      if (Object.keys(others).length) extra.refs = others;
      if (key !== 'DEFAULT_MEDIA') extra.refKey = key;
      if (c.color != null) extra.color = c.color;
      let media;
      const asked = isObj(ref?.parameters) && ref.generator_kind === GRAPHIC ? ref.parameters : null;
      if (asked) {
        media = ref.metadata?.vibecut?.media;
        // 引用里的地址是原本：素材表里那条对不上就照地址另找、另建
        if (!isGraphic(p.media[media]) || p.media[media].url !== asked.manifest_url) media = mediaByUrl.get(asked.manifest_url);
        if (!media || !isGraphic(p.media[media])) {
          media = id(null, 'm');
          const own = ref.metadata?.vibecut?.index;
          p.media[media] = { name: ref.name || '', url: String(asked.manifest_url ?? ''), graphic: true, duration: 0, video: true, audio: false, width: 0, height: 0, ...(own?.url === asked.manifest_url ? pick(own, DERIVED) : {}),
            fresh: { frames: Math.max(1, f(range.duration)), data: structuredClone(asked.data ?? {}), schedule: structuredClone(asked.schedule ?? []) } };
          mediaByUrl.set(asked.manifest_url, media);
        }
        const { manifest_url, data, schedule, ...rest } = asked, meta = without(ref.metadata, 'vibecut');
        const refRest = Object.fromEntries(Object.entries(ref).filter(([k, v]) => !KNOWN_REF.includes(k) && !(k === 'available_image_bounds' && v == null))), refOwn = Object.fromEntries(Object.entries(ref.metadata?.vibecut || {}).filter(([k]) => k !== 'media' && k !== 'index'));
        if (Object.keys(rest).length) extra.parameters = rest;
        if (Object.keys(meta).length) extra.refMeta = meta;
        if (Object.keys(refRest).length) extra.refRest = refRest;
        if (Object.keys(refOwn).length) extra.refOwn = refOwn;
        const more = Object.fromEntries(Object.entries(ref.metadata?.vibecut?.index || {}).filter(([k]) => k !== 'url' && !DERIVED.includes(k)));
        if (Object.keys(more).length) extra.refIndex = more;
      } else if (ref?.OTIO_SCHEMA?.startsWith('ExternalReference')) {
        media = ref.metadata?.vibecut?.media;
        // 别的软件换过素材的：引用里的地址跟素材表那条对不上，以引用为准
        if (!p.media[media] || p.media[media].url !== ref.target_url) media = mediaByUrl.get(ref.target_url);
        if (!media || !p.media[media]) {
          media ||= id(null, 'm');
          const zero = f(ref.available_range?.start_time);
          p.media[media] = { name: ref.name || fileName(ref.target_url), url: ref.target_url, duration: f(ref.available_range?.duration), ...(zero ? { start: zero } : {}), video: !audio, audio: true, width: 0, height: 0 };
          mediaByUrl.set(ref.target_url, media);
          newMedia.add(media);
        } else if (!audio && newMedia.has(media)) p.media[media].video = true;   // 先在音轨里见到、画面轨道又用了同一个文件
        const meta = without(ref.metadata, 'vibecut');
        if (Object.keys(meta).length) extra.refMeta = meta;
      } else if (ref && !(ref.generator_kind === 'VibecutText' || (ref.OTIO_SCHEMA?.startsWith('MissingReference') && !ref.name && !Object.keys(ref.metadata || {}).length))) extra.ref = ref;
      const effects = (c.effects || []).filter(e => e.effect_name !== GUARD), timing = effects.filter(e => e.enabled !== false && /^(LinearTimeWarp|FreezeFrame|TimeEffect)\./.test(e.OTIO_SCHEMA || ''));
      // 动画做不了的（叠了好几个、倒放、曲线）原样留着、不拆开（core/graphics.mjs 的 graphicProblem 拦着不让画错）
      const odd = asked && (timing.length > 1 || (timing[0] && !(timing[0].OTIO_SCHEMA.startsWith('FreezeFrame') || timing[0].time_scalar >= 0)));
      const speedFx = odd ? undefined : timing.find(e => !e.OTIO_SCHEMA.startsWith('TimeEffect'));
      const freeze = !!speedFx && (speedFx.OTIO_SCHEMA.startsWith('FreezeFrame') || speedFx.time_scalar === 0);
      const speed = speedFx && !freeze ? speedFx.time_scalar : 1;
      const zero = (media && p.media[media].start) || 0;
      // 不到一帧的片段取整后会贴到前一段上：往后挪，至少一帧
      const start = Math.max(Math.round(secs * fps), edge);
      secs += sec(range.duration);
      const item = { id: itemId(cb.id), kind: cb.kind || (type === 'text' ? 'text' : audio ? 'audio' : 'video'), name: c.name || '', start, duration: Math.max(1, Math.round(secs * fps) - start), ...(media ? { media } : {}), in: asked ? Math.max(0, range.start_time?.rate === fps ? range.start_time.value : sec(range.start_time) * fps) : f(range.start_time) - zero, speed, ...(freeze ? { freeze: true } : {}), enabled: c.enabled !== false, props: { ...(isObj(cb.props) ? cb.props : {}), ...(asked ? { data: isObj(asked.data) ? asked.data : {}, schedule: Array.isArray(asked.schedule) ? asked.schedule : [] } : {}) }, ...(cb.link ? { link: cb.link } : {}), ...(typeof cb.voice?.media === 'string' && Number.isFinite(cb.voice.at) ? { voice: { media: cb.voice.media, at: cb.voice.at, ...(cb.voice.lead > 0 ? { lead: cb.voice.lead } : {}) } } : {}), markers: [], extra };
      const rest = effects.filter(e => e !== speedFx);
      if (rest.length) item.extra.effects = rest;
      if (speedFx && (speedFx.name || Object.keys(speedFx.metadata || {}).length)) item.extra.speedFx = { metadata: speedFx.metadata || {}, name: speedFx.name || '' };
      item.markers = (c.markers || []).map(m => {
        const at = m.metadata?.vibecut?.at;
        return markerOf(m, Number.isInteger(at) ? at : freeze ? 0 : Math.round((f(m.marked_range?.start_time) - zero - item.in) / speed));
      });
      if (media && effects.length !== (c.effects || []).length && !decorOf(p, media)?.faces) p.media[rootOf(p, media)].decorLost = true;
      track.items.push(item);
      last = item.id; gapped = false; edge = item.start + item.duration;
    }
    if (transitions.length) track.extra.transitions = transitions;
    sortItems(track);
    p.tracks.push(track);
  }
  if (!p.tracks.some(t => t.role === 'main')) {
    const bottom = [...p.tracks].reverse().find(t => t.type === 'video');
    if (bottom) bottom.role = 'main';
    else p.tracks.push({ id: id(null, 't'), type: 'video', role: 'main', name: '', locked: false, hidden: false, muted: false, items: [], extra: {} });
  }
  if (!bee) {
    p.tracks = p.tracks.map((t, i) => [t, i]).sort((a, b) => rankOf(a[0]) - rankOf(b[0]) || a[1] - b[1]).map(([t]) => t);
    let at = 0;
    for (const c of p.tracks.find(t => t.role === 'main').items) { if (c.start !== at) p.settings.magnet = false; at = c.start + c.duration; }
  }
  // 流水号不能比已有的编号小，不然新编号会撞上
  const used = [...p.tracks.flatMap(t => [t.id, ...t.items.flatMap(c => [c.id, ...c.markers.map(m => m.id)])]), ...p.markers.map(m => m.id), ...p.groups.map(g => g.id), ...Object.keys(p.media)];
  p.seq = Math.max(p.seq + made, ...used.map(x => Number(/^[a-z]+(\d+)$/.exec(x)?.[1] || 0)));
  return p;
}

// 地址最后一段当素材名；百分号编码坏了就用原样
function fileName(url) {
  const last = String(url || '').split('/').pop() || '';
  try { return decodeURIComponent(last); } catch { return last; }
}
// 帧率：先看 global_start_time，再看视频轨的片段，再看别处；大于 1000 的是音频采样率，不算
function pickRate(doc) {
  const ok = r => r > 0 && r < 1000;
  if (ok(doc.global_start_time?.rate)) return doc.global_start_time.rate;
  for (const t of doc.tracks?.children || []) {
    if (t.kind === 'Audio') continue;
    for (const c of t.children || []) { const r = c.source_range?.duration?.rate; if (ok(r)) return r; }
  }
  return firstRate(doc, ok) || 30;
}
function firstRate(node, ok) {
  if (!node || typeof node !== 'object') return 0;
  if (node.OTIO_SCHEMA?.startsWith('RationalTime') && ok(node.rate)) return node.rate;
  for (const v of Object.values(node)) { const r = firstRate(v, ok); if (r) return r; }
  return 0;
}
