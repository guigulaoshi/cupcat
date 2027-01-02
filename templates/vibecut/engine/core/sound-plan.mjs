// 自动处理声音怎么定（纯函数）：量出来的数（tools/voice.mjs 的 measureVoice）→ 用哪几样、各用多重、为什么；一步没过复核往哪退；最后写给用户看的小结。
// 规则只写在这里。相对的数都是跟说话比，单位 dB，越负越小声。
export const RULES = {
  scene: 0.5,          // 说话不到一半时间：当现场声，环境声默认留着
  around: -20,         // 环境声比说话低不到 20 dB：人在外面、在热闹的地方说话，也当现场声
  tonal: 0.15,         // 空当里有这么多带调子的声音：有音乐，或者别人在远处说话
  music: [-28, -10],   // 带调子的声音在这之间：分离；更小声的降噪就够；更响的像唱歌，不动
  wind: -20, windShare: -6,   // 100 Hz 以下比说话低不到 20 dB，又占了底噪的大头：风声
  clean: -55, sceneClean: -40,   // 底噪低到这样就不降噪
  loud: -45,           // 底噪比这响：全力降噪，不然中等
  limits: [100, 30, 12],   // 降噪最多压多少 dB：全力、中等、轻
  echo: 0.6,           // 余音超过这么多秒：提一句有回声
  changed: 0.015, gone: 0.005, chops: 1 / 400,   // 复核：真变了的字、没了的字、断字最多占几成
  volume: 0.02,        // 响度只动音量，字变了是识别的事：只看没了的字（这么多）和断字
};
const NAMES = { denoise: '降噪', repair: '去风声', separate: '人声分离', breaths: '去气口', loudness: '响度' };
const HEAVY = { 100: '全力', 30: '中等', 12: '轻' };
const r0 = n => Math.abs(Math.round(n));

// 环境声留多少，由用户定：keep 留着、less 压低一点、clear 说话清楚为主（跟口播一样去底噪、风声、背景音乐）。没说的：现场声留着，口播 clear
export const AMBIENCE = ['keep', 'less', 'clear'];
// m：量出来的数加上 lufs、tp（整条的响度和真峰值）。ask：{ skip: [不要哪几样], level（去气口的轻重）, lufs, tp（目标）, ambience（环境声留多少，AMBIENCE，没给看是不是现场声） }
// 回 { scene, steps: [{ fn, params, why }], skipped: [{ fn, why }], notes: [] }，照先后排：分离或降噪 → 去气口 → 响度
export function decide(m, { skip = [], level = 'soft', lufs = -14, tp = -1, ambience = '' } = {}) {
  const R = RULES, steps = [], skipped = [], notes = [], scene = m.spoken < R.scene || m.noise > R.around, air = ambience || (scene ? 'keep' : 'clear');
  const add = (fn, params, why) => (skip.includes(fn) ? skipped.push({ fn, why: '你说了不做' }) : steps.push({ fn, params, why })), pass = (fn, why) => skipped.push({ fn, why });
  if (m.words < 3) return { scene: true, steps, skipped, notes: ['没听出有人在说话，声音原样不动'] };
  const music = m.gap >= 1 && m.tonal >= R.tonal;
  if (music && (scene || m.tone > R.music[1])) return { scene, steps, skipped, notes: ['像唱歌或者现场音乐，声音原样不动；要处理哪一样就点名说'] };
  const clean = scene && air !== 'clear' ? R.sceneClean : R.clean;
  // 不让去风声、不让分离的，退回降噪那几条
  if (air === 'keep') pass('denoise', ambience ? '你说了留着环境声' : `这是现场，环境声留着；想让说话更清楚就说一声，能压低一点，也能尽量去掉`);
  else if (air === 'less') { if (m.noise <= clean) pass('denoise', `底噪比说话低 ${r0(m.noise)} dB，已经很干净`); else add('denoise', { limit: 12 }, `照你说的，环境声压低一点，不全去掉`); }
  else if (!skip.includes('repair') && m.rumble != null && m.rumble > R.wind && m.rumble - m.noise >= R.windShare) add('repair', { breath: false }, '底下有明显的低频风声');
  else if (!skip.includes('separate') && music && m.tone > R.music[0]) add('separate', {}, `说话的时候后面有音乐或者别人的声音，比说话低 ${r0(m.tone)} dB`);
  else if (m.noise <= clean) pass('denoise', `底噪比说话低 ${r0(m.noise)} dB，已经很干净`);
  else if (m.noise > R.loud) add('denoise', { limit: 100 }, `底噪听得见，比说话低 ${r0(m.noise)} dB`);
  else add('denoise', { limit: 30 }, `底噪比说话低 ${r0(m.noise)} dB，很轻，压一点就够`);
  // 底噪盖着的换气，降完噪才听得出来：前面有处理就照样去找一遍
  if (m.loud) add('breaths', { level }, `听得出来的换气 ${m.loud} 处`);
  else if (steps.length && air === 'clear') add('breaths', { level }, '底噪处理完再找一遍');
  else pass('breaths', '没有听得出来的换气');
  if (Math.abs(m.lufs - lufs) <= 0.5 && m.tp <= tp) pass('loudness', `已经是 ${m.lufs} LUFS`);
  else add('loudness', { lufs, tp }, `现在 ${m.lufs} LUFS，要 ${lufs}`);
  if (m.echo != null && m.echo > R.echo) notes.push(`房间有回声（余音约 ${m.echo.toFixed(1)} 秒），没有稳妥的办法自动去，没动`);
  return { scene, steps, skipped, notes };
}

// 这一步没过复核，换成哪样更轻的；没有更轻的回 null。has(功能, 参数)：选的那种实现有没有这个参数
export function lighter({ fn, params }, { scene = false, has = () => true } = {}) {
  if (fn === 'repair' || fn === 'separate') return { fn: 'denoise', params: { limit: scene ? 12 : 30 } };
  if (fn === 'denoise' && has(fn, 'limit')) { const next = RULES.limits.find(x => x < params.limit); return next ? { fn, params: { limit: next } } : null; }
  return fn === 'breaths' && params.level === 'strong' ? { fn, params: { level: 'soft' } } : null;
}

// 复核：fn 这一样做完，{ total, gone, changed }（core/words.mjs 的 damage）和断字的几处 → 没过的说为什么，过了回 ''
export function problemOf(fn, { total, gone, changed }, chops = []) {
  const say = list => list.slice(0, 5).map(x => `「${x.text}」`).join(''), R = RULES;
  if (gone.length > Math.max(1, total * (fn === 'loudness' ? R.volume : R.gone))) return `少了 ${gone.length} 个字：${say(gone)}`;
  if (fn !== 'loudness' && gone.length + changed.length > Math.max(1, total * R.changed)) return `${gone.length + changed.length} 个字听着变了：${say([...gone, ...changed])}`;
  return chops.length > Math.floor(total * R.chops) ? `${chops.length} 处断字：${say(chops)}` : '';
}

const stepName = ({ fn, params = {} }) => NAMES[fn] + (fn === 'denoise' && HEAVY[params.limit] ? `（${HEAVY[params.limit]}）` : fn === 'breaths' ? (params.level === 'strong' ? '（几乎去掉）' : '（压低）') : fn === 'loudness' ? `（${params.lufs} LUFS）` : '');
// 给用户看的几行。done：[{ fn, params, by, why, note? }]；back：[{ step, why, to（换成的那样）|null }]；check：{ total, gone, changed, unsure, chops } | null（只打算、没做）
export function summary({ name, measured: m, plan, done = null, back = [], check = null }) {
  const steps = done || plan.steps, out = [`「${name}」${!steps.length ? '声音没动' : `${done ? '声音处理好了' : '打算这样处理声音'}：${steps.map(stepName).join(' → ')}`}`];
  if (m.words) out.push(`量到的：底噪比说话低 ${r0(m.noise)} dB，听得出来的换气 ${m.loud} 处，整体 ${m.lufs} LUFS${plan.scene ? '，是现场声' : ''}`);
  for (const s of steps) out.push(`- ${stepName(s)}：${s.why}${s.note ? `；${s.note}` : ''}${s.by ? `（${s.by}）` : ''}`);
  for (const b of back) out.push(`- 退了一步：${stepName(b.step)}，${b.why}，${b.to ? `改用${stepName(b.to)}` : '这一样没做'}`);
  for (const s of plan.skipped) out.push(`- 没做${NAMES[s.fn]}：${s.why}`);
  for (const n of plan.notes) out.push(`- ${n}`);
  if (check && steps.length) { const bad = [...check.gone, ...check.changed]; out.push(`处理前后各听写一遍：${check.total} 个字${bad.length ? `，${bad.length} 个听着不太一样，在允许的范围里：${bad.map(x => `${x.at} 秒「${x.text}」`).join('、')}` : '都在，没有变'}${check.chops ? `，断字 ${check.chops} 处，也在允许的范围里` : '，没有断字'}${check.unsure ? `；另有 ${check.unsure} 处原声自己听几遍就不一样，不算` : ''}`); }
  return out.join('\n');
}
