// 测试只等条件、不等时间：until(检查, 等的是什么) 反复看条件，成立就往下走；等满上限还不成立就算没过，报出等的是什么。
// 上限只是失败兜底：真撞上它就是 bug（测试没等对东西，或被测代码没做到），要查，不是调大。
export async function until(check, what, ms = 10000) {
  const end = Date.now() + ms;
  for (let v; ; await new Promise(r => setTimeout(r, 10))) {   // 轮询：看一眼条件，不成立隔一下再看
    v = await Promise.resolve().then(check).catch(() => undefined);
    if (v) return v;
    if (Date.now() > end) throw new Error(`等不到：${what}`);
  }
}
