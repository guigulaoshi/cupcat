// 测试只等条件、不等时间：until(检查, 等的是什么) 反复看条件，成立就往下走、回它的值；等满上限还不成立就算没过，报出等的是什么（不写就报检查的原文；写成函数的到没等到时才算，用来带上当时页面上是什么）。
// 上限只是失败兜底，按机器忙时给足：真撞上它就是 bug（测试没等对东西，或被测代码没做到），要查，不是调大。
export async function until(check, what, ms = 20000) {
  const end = Date.now() + ms;
  for (let v, wrong; ; await new Promise(r => setTimeout(r, 20))) {   // 轮询：看一眼条件，不成立隔一下再看
    v = await Promise.resolve().then(check).catch(e => { wrong = e; });
    if (v) return v;
    if (Date.now() > end) throw new Error(`等不到：${typeof what === 'function' ? await what() : what || check}${wrong ? `（最后一次检查出错：${wrong.message}）` : ''}`);
  }
}
