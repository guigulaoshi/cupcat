// 各平台在线人数的走势：每十秒记一次各平台现在多少人在看（读不到记 0），留最近十分钟，直播台画成叠起来的面积图。只在内存里，重启服务从头记。
// 读人数的页面偶尔一两轮没报上来，一分钟内沿用上一次读到的数，过了一分钟还读不到才记 0（图上不会掉到 0 又弹回来）。
const STEP = 10000, POINTS = 61, HOLD = 60000;

// platforms：平台列表；seen(now)：各平台现在接没接上、在线多少人
export function createCrowd({ platforms, seen }) {
  const log = [], last = {};
  return {
    note(now = Date.now()) {
      const s = seen(now);
      const counts = Object.fromEntries(platforms.map(p => {
        if (s[p]?.connected && Number.isFinite(s[p].online)) { last[p] = { at: now, online: s[p].online }; return [p, s[p].online]; }
        return [p, last[p] && now - last[p].at < HOLD ? last[p].online : 0];
      }));
      // 最右边那个点一直是“现在”
      if (log.length && now - log.at(-1).at < STEP) { log.at(-1).counts = counts; return; }
      log.push({ at: now, counts });
      while (log.length > POINTS) log.shift();
    },
    // 最近一次记下的各平台人数
    latest: () => log.at(-1)?.counts || {},
    view() {
      const pad = POINTS - log.length;
      return { step: STEP, series: Object.fromEntries(platforms.map(p => [p, [...Array(pad).fill(0), ...log.map(c => c.counts[p])]])) };
    },
  };
}
