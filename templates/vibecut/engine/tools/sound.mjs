// 自动处理声音：量这段录音 → 定用哪几样（core/sound-plan.mjs）→ 一样一样做 → 每做完一样再听一遍，跟处理前比，字少了、变了、断了就退到更轻的，还不行就不做那一样。
// 只管声音文件，不碰工程；工程怎么换上由命令行（cli.mjs 的 sound）做。每一样用哪种实现照用户选的（functions.mjs），做好的都在旁路文件夹里，再跑一次直接用。
import { damage, shakyAt } from '../core/words.mjs';
import { decide, lighter, problemOf } from '../core/sound-plan.mjs';
import { paramValues, PluginError } from '../core/plugins.mjs';
import { loudnessOf, samplesOf } from '../plugins/lib.mjs';
import { pluginFor } from './functions.mjs';
import { listen, listenThrice } from './listen.mjs';
import { processFile } from './process.mjs';
import { breathLevel, chops, measureVoice } from './voice.mjs';

// 量一份素材的声音：{ words, shaky, samples, measured }
export async function measure(src, dir, { log } = {}) {
  const { words, again } = await listenThrice(src, dir, { log }), samples = await samplesOf(src), { lufs, tp } = await loudnessOf(src);
  return { words, shaky: shakyAt(words, again), samples, measured: { ...measureVoice(samples, words), lufs, tp } };
}

// 只说打算怎么做：{ measured, plan }
export async function planSound(src, dir, { ask = {}, log } = {}) {
  const { measured } = await measure(src, dir, { log });
  return { measured, plan: decide(measured, ask) };
}

// 处理一份素材：回 { measured, plan, done: [{ fn, params, by, why, note, plugin, file, output }], back, check }，done 照先后一份接一份做出来
export async function treatSound(src, dir, { fps, ask = {}, log = () => {} } = {}) {
  const before = await measure(src, dir, { log }), { words, shaky, samples, measured } = before, plan = decide(measured, ask), plugins = {}, done = [], back = [];
  // 先把要用的几种实现都找好：选的那种没了、坏了的，一样都不做，直接报出来（用户明确 --skip 的退路不预载）
  for (const fn of new Set(plan.steps.flatMap(s => { const next = lighter(s, plan); return [s.fn, ...(next && !ask.skip?.includes(next.fn) ? [next.fn] : [])]; }))) plugins[fn] = await pluginFor(fn);
  const has = (fn, k) => !!plugins[fn]?.params?.[k];
  let now = src, last = samples, check = null;
  for (const first of plan.steps) {
    // 去风声用的那种自己压换气、关不掉的：不叠第二遍
    if (first.fn === 'breaths' && done.some(s => s.fn === 'repair' && !has('repair', 'breath'))) { plan.skipped.push({ fn: 'breaths', why: '去风声用的那种做法自己会压换气，不叠两遍' }); continue; }
    for (let step = first; step;) {
      const plugin = plugins[step.fn], params = paramValues(plugin, Object.fromEntries(Object.entries(step.params).filter(([k]) => has(step.fn, k)))), output = plugin.outputs ? Object.keys(plugin.outputs)[0] : 'sound';
      let why = '', made = null, after = null, found = null;
      try {
        log(`${plugin.name || plugin.id} ${JSON.stringify(params)}`);
        made = await processFile(plugin, { src: now, dir, params, fps, log });
        if (!made.files[output]) throw new PluginError(`插件 ${plugin.id} 没交回 ${output}`);
        if (Array.isArray(made.data?.breaths) && !made.data.breaths.length) { plan.skipped.push({ fn: step.fn, why: '没有找到要压的换气' }); break; }
        const heard = await listen(made.files[output], dir, { log });
        after = await samplesOf(made.files[output]);
        const cuts = chops(samples, after, words), diff = damage(words, heard, shaky);
        if (step.fn === 'loudness') diff.changed = check?.changed || [];   // 只动音量，听着变了的是识别的事
        why = problemOf(step.fn, diff, cuts); found = { ...diff, chops: cuts.length };
      } catch (e) { if (!(e instanceof PluginError)) throw e; why = `没做成：${e.message}`; }
      if (!why) {
        const note = Array.isArray(made.data?.breaths) ? `压了 ${made.data.breaths.length} 处，从比说话低 ${Math.round(-breathLevel(last, words, made.data.breaths))} dB 到低 ${Math.round(-breathLevel(after, words, made.data.breaths))} dB` : '';
        done.push({ fn: step.fn, params: step.params, why: step.why || first.why, note, by: plugin.by || plugin.name, plugin, given: params, file: made.files[output], output });
        now = made.files[output]; last = after; check = found;
        break;
      }
      const next = lighter(step, { scene: plan.scene, has }), to = next && ask.skip?.includes(next.fn) ? null : next;
      back.push({ step, why, to });
      step = to;
    }
  }
  return { measured, plan, done, back, check };
}
