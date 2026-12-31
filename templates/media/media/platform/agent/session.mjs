// 一段 Agent 对话：底下是哪个 Agent 由驱动管，这里只管大家都一样的东西——对话条目、要你回答的、现在在干嘛、谁在看。
// 条目：{ k: 'me' | 'ai' | 'tools' | 'note' | 'ask', … }（和手机对话页、Claude 记录解析出来的一样）。
// 状态五种：idle 空闲、run 在干、ask 等你、done 干完了、error 出错；驱动退出了是 gone。
// 不让它卡死：在干活时好几分钟没动静（电脑睡着的时间不算）就告诉页面（stuck），页面给停下、重开；停下等它应答，等不到就收掉，
// 下一句接着原来那段。Agent 报的错归成几种说清楚（plain.mjs），原话和它的退出、认不出的消息都记进日志（自媒体日志）。
import { explainError } from './plain.mjs';
import { createClaudeDriver } from './drivers/claude.mjs';
import { createCodexDriver } from './drivers/codex.mjs';
import { createAcpDriver } from './drivers/acp.mjs';

const KEEP = 600, START_MS = 60000, STILL_MS = 5 * 60000, STOP_MS = 15000;
// Claude 要接的那段不存在
const LOST = /no conversation found|session[^\n]{0,40}not found|could not find session/i;
const NAMES = { claude: 'Claude', codex: 'Codex', antigravity: 'Antigravity' };

// 每个底层 Agent 用哪个驱动、命令是什么。自己加 ACP 的 Agent 只要往这里加一项
export const DRIVERS = {
  claude: (o, emit) => createClaudeDriver(o, emit),
  codex: (o, emit) => createCodexDriver(o, emit),
  antigravity: (o, emit) => createAcpDriver({ bin: 'agy', args: ['acp', '--dangerously-skip-permissions'], ...o }, emit),
};

// log：写日志（终端服务的输出进自媒体日志）；stillMs：在干活时多久没动静算卡住；stopMs：停下以后等它应答多久；
// onTick：看门狗每看一次之后叫一下（测试照它等，不照时间等）；
// onFarewell：自己收掉时留的话（为什么收、没送出去的），宿主下次开这一条时放在最后
export function createSession({ id, agent, options = {}, drivers = DRIVERS, onNative = () => {}, onChange = () => {}, onFarewell = () => {}, log = line => console.error(line), stillMs = STILL_MS, stopMs = STOP_MS, onTick = () => {} }) {
  const make = drivers[agent];
  if (!make) throw Object.assign(new Error(`${agent} 还不能用对话方式`), { code: 'NO_DRIVER' });
  const items = [], listeners = new Set();
  let phase = 'run', error = '', startedAt = Date.now(), outAt = Date.now(), doneAt = 0, driver = null;
  const queue = [];
  const say = text => log(`[对话 ${id} ${agent}] ${String(text).slice(0, 2000)}`);
  const plain = raw => explainError(raw, { resetAt, agent: NAMES[agent] || agent });
  // gen：第几个驱动（接不上时换一个）；fresh：接不上原来那段、新开了一段时说的话
  // swapping：正在底下重起驱动；laterTune：在干活时换的模型强度，这一轮完了再重起
  let gen = 0, fresh = '', swapping = null, laterTune = false;
  let resetAt = 0, retried = false, stopping = false, stopTimer = null, stuck = false, quiet = 0, tickAt = Date.now(), ticker = null;

  const broadcast = msg => { for (const fn of listeners) fn(msg); };
  const put = (i, item) => broadcast({ op: 'put', i, item });
  const push = item => {
    items.push(item);
    if (items.length > KEEP) { items.splice(0, items.length - KEEP); broadcast(snapshot()); return; }
    put(items.length - 1, item);
  };
  const pendingAsks = () => items.filter(x => x.k === 'ask' && !x.done);
  // gone 是终点：退出以后迟到的事件（被拒掉的请求、出错）不能把它改回活的
  const setPhase = (p, err = '') => {
    if (phase === 'gone') return;
    if (p === 'gone') { clearInterval(ticker); clearTimeout(stopTimer); }
    if (p !== 'run') { quiet = 0; if (stuck) setStuck(false); }
    const next = pendingAsks().length && p !== 'gone' ? 'ask' : p;
    if (next === phase && err === error) return;
    phase = next; error = err;
    broadcast({ op: 'phase', phase, error });
    onChange();
  };

  const setStuck = v => { stuck = v; broadcast({ op: 'stuck', stuck: v }); if (v) say(`${Math.round(stillMs / 60000)} 分钟没动静`); };
  // 在干活时数没动静的时间；两次之间隔得太久是电脑睡着了，那一段不算（几秒以内只是机器忙）
  const tick = Math.max(20, Math.min(15000, stillMs / 4));
  function watch() {
    const now = Date.now(), dt = now - tickAt;
    tickAt = now;
    if (phase === 'run' && !stuck && dt <= Math.max(5000, tick * 3)) { quiet += dt; if (quiet >= stillMs) setStuck(true); }
    onTick();
  }
  // 收掉这一段（停不下来、你点了重开）：留话给下次开的那一段，页面重新接上原来那段
  function hard(why) {
    say(why);
    const left = queue.splice(0);
    onFarewell(left.length ? `${why}；这几句没送出去：${left.join(' / ')}` : why);
    close();
  }
  function close() {
    if (phase !== 'gone') { clearInterval(ticker); clearTimeout(stopTimer); phase = 'gone'; broadcast({ op: 'phase', phase, error: '', closed: true }); onChange(); }
    driver?.close(); listeners.clear();
  }

  function emit(ev) {
    outAt = Date.now();
    quiet = 0;
    if (stuck) setStuck(false);
    if (ev.t === 'log') { say(ev.text); return; }
    if (ev.t === 'limit') { resetAt = ev.resetAt; return; }
    if (ev.t === 'retry') { say(`在重试：${ev.text}`); if (!retried) { retried = true; push({ k: 'note', text: '出错了，正在重试…', at: Date.now() }); } return; }
    if (ev.t === 'err') { say(`出错：${ev.text}`); push({ k: 'note', text: plain(ev.text), at: Date.now() }); return; }
    if (ev.t === 'id') { onNative(ev.id); return; }
    // 驱动自己接不上原来那段、新开了（Codex、ACP）
    if (ev.t === 'fresh') { say(`接不上原来那段，新开了：${ev.text || ''}`); fresh = '原来那段对话接不上，新开了一段'; return; }
    if (ev.t === 'ai') {
      const lastOne = items.at(-1);
      if (ev.append && lastOne?.k === 'ai' && lastOne.key === ev.key) { lastOne.text += ev.text; put(items.length - 1, lastOne); return; }
      push({ k: 'ai', text: ev.text, key: ev.key, at: Date.now() });
      return;
    }
    if (ev.t === 'me') { push({ k: 'me', text: ev.text, at: Date.now() }); return; }
    if (ev.t === 'tool') {
      const lastOne = items.at(-1);
      if (lastOne?.k === 'tools') { lastOne.list = [...lastOne.list, ev.label].slice(-30); lastOne.n++; put(items.length - 1, lastOne); }
      else push({ k: 'tools', list: [ev.label], n: 1, at: Date.now() });
      return;
    }
    if (ev.t === 'note') { push({ k: 'note', text: ev.text, at: Date.now() }); return; }
    if (ev.t === 'ask') { push({ k: 'ask', ...ev.ask, done: false, at: Date.now() }); setPhase('ask'); onChange(); return; }
    if (ev.t === 'asked') {
      const i = items.findIndex(x => x.k === 'ask' && x.id === ev.id && !x.done);
      if (i >= 0) { items[i] = { ...items[i], done: true }; put(i, items[i]); }
      setPhase(phase === 'ask' ? 'run' : phase);
      return;
    }
    if (ev.t === 'turn') {
      let { phase: p, error: err = '' } = ev;
      if (p !== 'run') {
        doneAt = Date.now(); retried = false;
        // 这一轮完了，还挂着的提问没人等了，收起来（不然一直停在等你）
        for (const [i, x] of items.entries()) if (x.k === 'ask' && !x.done) { items[i] = { ...x, done: true }; put(i, items[i]); }
        // 你点的停下：不算出错
        if (stopping) { stopping = false; clearTimeout(stopTimer); if (p === 'error') say(`停下时它说：${err}`); p = 'done'; err = ''; push({ k: 'note', text: '已停下', at: Date.now() }); }
      }
      if (p === 'error') { say(`这一轮出错：${err}`); err = plain(err); push({ k: 'note', text: err, at: Date.now() }); }
      setPhase(p, err);
      if (p !== 'run' && laterTune) { laterTune = false; void swap(); } else if (p !== 'run' && queue.length) flush();
      return;
    }
    if (ev.t === 'exit') { const err = ev.error ? plain(ev.error) : ''; if (err) push({ k: 'note', text: err, at: Date.now() }); setPhase('gone', err); }
  }
  // 不能插话的（ACP）：在干活时说的话先排着，这一轮完了一起送
  const flush = () => { const text = queue.splice(0).join('\n\n'); if (text) driver.send(text); };

  // 起一个驱动（一分钟没起来就算起不来）；换掉的那个驱动迟到的事件不再算数（日志照记）
  async function boot(opts) {
    // 起的时候它退出了不算没了（起不来由 start 报，接不上时还要换一个）
    const g = ++gen;
    let up = false;
    driver = make(opts, ev => { if (ev.t === 'log' || (g === gen && (up || ev.t !== 'exit'))) emit(ev); });
    let timer;
    const late = new Promise((_, no) => { timer = setTimeout(() => no(new Error('Agent 一分钟没起来')), START_MS); });
    try { await Promise.race([driver.start(), late]); up = true; } finally { clearTimeout(timer); }
  }
  // 换模型强度时驱动换不了（Claude 的模型强度是起命令行时定的）：在底下重起它、接着同一段，页面不动；
  // 换的时候说的话先排着，起好了一起送
  function swap() {
    const native = driver?.id() || '';
    const old = driver;
    say(`换模型强度，重起接着 ${native || '原来那段'}`);
    swapping = boot(native ? { ...options, resume: native, sessionId: '', last: false } : { ...options })
      .then(() => {
        swapping = null;
        // 重起的时候又换了一次：再重起一次
        if (laterTune) { laterTune = false; return swap(); }
        if (queue.length) flush();
      }, e => { swapping = null; const left = queue.splice(0); say(`换模型强度后起不来：${e.message || e}${left.length ? `；这几句没送出去：${left.join(' / ')}` : ''}`); driver?.close(); setPhase('gone', plain(e.message || e)); });
    old?.close();
    return swapping;
  }

  const snapshot = () => ({ op: 'reset', items: items.slice(), phase, error, agent, stuck });

  return {
    id, agent, cwd: options.cwd || '',
    watchers: () => listeners.size,
    get phase() { return phase; },
    get startedAt() { return startedAt; },
    get outAt() { return outAt; },
    get doneAt() { return doneAt; },
    native: () => driver?.id() || '',
    async start() {
      try {
        try { await boot({ ...options }); } catch (e) {
          // 要接的那段 Claude 找不到了（删了、换了电脑）：新开一段，告诉你，新编号由宿主记下
          if (!options.resume || !LOST.test(String(e.message || e)) || phase === 'gone') throw e;
          say(`接不上 ${options.resume}：${e.message}；新开一段`);
          driver.close();
          fresh = '原来那段对话找不到了，新开了一段';
          await boot({ ...options, resume: '', sessionId: '', last: false });
        }
      } catch (e) { say(`起不来：${e.message || e}`); driver?.close(); setPhase('gone', plain(e.message || e)); throw e; }
      const old = await driver.history().catch(() => []);
      // 起的时候被关掉了：不再往下走
      if (phase === 'gone') throw new Error('对话已经关了');
      items.unshift(...old.slice(-KEEP));
      for (const text of [fresh, options.greet]) if (text) items.push({ k: 'note', text, at: Date.now() });
      startedAt = Date.now();
      tickAt = Date.now();
      ticker = setInterval(watch, tick);
      ticker.unref?.();
      setPhase('idle');
      broadcast(snapshot());
      if (options.prompt) this.send(options.prompt);
      // 开场白这一轮还在跑（ACP）：排着的话等这一轮完了再送
      if (queue.length && !(driver.kind === 'acp' && (phase === 'run' || phase === 'ask'))) flush();
    },
    send(text) {
      text = String(text || '').trim();
      if (!text || phase === 'gone') return false;
      push({ k: 'me', text, at: Date.now() });
      if (swapping || (driver.kind === 'acp' && (phase === 'run' || phase === 'ask'))) { queue.push(text); return true; }
      driver.send(text);
      return true;
    },
    // 驱动那边已经没有这个提问了（过期的卡片）：收起来，别一直停在等你
    answer(askId, reply) {
      if (driver?.answer(askId, reply)) return true;
      emit({ t: 'asked', id: askId });
      return false;
    },
    // 停下：让它停，等它应答；等不到就收掉，下一句接着原来那段
    interrupt() {
      if (phase !== 'run' && phase !== 'ask') return;
      stopping = true;
      driver?.interrupt();
      clearTimeout(stopTimer);
      stopTimer = setTimeout(() => { if (stopping && (phase === 'run' || phase === 'ask')) hard('停不下来，收掉了；再说话接着原来那段'); }, stopMs);
      stopTimer.unref?.();
    },
    // 换模型、强度（同一个 Agent 里）：驱动能当场换的当场换（Codex、ACP），不能的在底下重起接着同一段；
    // 在干活时等这一轮完了再重起。label：对话里说一句换成了什么
    retune({ model = '', effort = '', label = '' } = {}) {
      if (phase === 'gone') return false;
      options.model = model; options.effort = effort;
      if (label) push({ k: 'note', text: `换成 ${label}`, at: Date.now() });
      if (driver?.retune?.({ model, effort })) return true;
      if (phase === 'run' || phase === 'ask' || swapping) laterTune = true;
      else void swap();
      return true;
    },
    // 在对话里说一句（版本太旧这类）
    note(text) { if (text && phase !== 'gone') push({ k: 'note', text: String(text), at: Date.now() }); },
    // 重开：直接收掉，页面重新接上原来那段
    restart() { if (phase !== 'gone') hard('重开了'); },
    get stuck() { return stuck; },
    // 关掉：先告诉看着的页面（closed：是我们关的，页面重新接；不是 Agent 自己退出）
    close,
    snapshot,
    listen(fn) { listeners.add(fn); fn(snapshot()); return () => listeners.delete(fn); },
    why() {
      const a = pendingAsks().at(-1);
      if (!a) return '';
      return a.kind === 'question' ? '问你问题' : a.kind === 'plan' ? '等你批计划' : a.kind === 'other' ? `等你看：${a.title || ''}`.slice(0, 60) : `等你批准：${a.title || ''}`.slice(0, 60);
    },
  };
}
