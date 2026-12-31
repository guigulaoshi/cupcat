// 「多久没动静算卡住」由测试拨钟，不真等：stallClock(t, 毫秒) 只接管时长正好是这么多毫秒的定时，别的照常走。
// 导出的每一步（取声音、出画面、编码）用的是同一个时限，压得很短真等的话，机器一忙，前面没卡的步骤先被当成卡住。
//   pass(毫秒)：钟往前拨，到点的当场触发；waiting()：正有几处在等
export function stallClock(t, ms) {
  const real = globalThis.setTimeout, clear = globalThis.clearTimeout, live = new Map();
  let now = 0;
  t.mock.method(globalThis, 'setTimeout', (fn, after, ...a) => { if (after !== ms) return real(fn, after, ...a); const k = { unref: () => k, ref: () => k }; live.set(k, { at: now + ms, fn: () => fn(...a) }); return k; });
  t.mock.method(globalThis, 'clearTimeout', k => { if (!live.delete(k)) clear(k); });
  return { waiting: () => live.size, pass: by => { now += by; for (const [k, x] of [...live]) if (x.at <= now) { live.delete(k); x.fn(); } } };
}
