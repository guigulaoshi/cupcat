// 手机 App 的对话：手机 App 只是界面，只跟服务器说话，里面不放 Agent、不放终端，Agent 由服务器去用。
// Agent 还是在电脑上终端服务（term/term-server.mjs）的会话里跑，和剪辑页中栏是同一个会话；这里把它变成手机看得懂的几样东西：
// - 读：对话记录（Claude 存在 ~/.claude/projects/ 的 jsonl，几百兆的也有，只读尾部）解析成「我说的」「Agent 说的」「干了哪些活」「问你的选项」；
// - 屏幕上的选项：权限确认这类菜单不进对话记录，从会话的屏幕内容里认（只认带 ❯ 光标的 1. 2. 3. 那一组）；
// - 写：手机说的话按“粘贴”送进会话再按回车；按键只放行 Esc、回车、上下、Tab、数字。
// 都要手机钥匙（phone.mjs 放行），终端服务的口令只在这边用。
import { mkdir, readdir, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { idOk } from '../common/paths.mjs';
import { phaseOf } from '../platform/agent/phase.mjs';
import { CHUNK, CHUNK_MAX, logDirName, parseLog, readTail, toolLabel } from '../platform/agent/transcript.mjs';

// 在干活：会话这么久之内还有新输出（Claude 想事情时转圈的字一直在动）
const BUSY_MS = 8000;
// 一页至少这么多条，不够就往前多读
const PAGE_ITEMS = 40;
// 能送进会话的按键
const KEYS = { esc: '\x1b', enter: '\r', up: '\x1b[A', down: '\x1b[B', tab: '\t', 'shift-tab': '\x1b[Z' };
for (let i = 1; i <= 9; i++) KEYS[String(i)] = String(i);


// —— 屏幕：把会话最近的输出在一个简单的终端里重放一遍，得到现在屏幕上的字 ——
const wide = cp => (cp >= 0x1100 && cp <= 0x115f) || (cp >= 0x2e80 && cp <= 0xa4cf) || (cp >= 0xac00 && cp <= 0xd7a3) || (cp >= 0xf900 && cp <= 0xfaff) || (cp >= 0xfe30 && cp <= 0xfe4f) || (cp >= 0xff00 && cp <= 0xff60) || (cp >= 0xffe0 && cp <= 0xffe6) || (cp >= 0x1f300 && cp <= 0x1faff);
export function screenText(raw, cols = 400, rows = 120) {
  const text = typeof raw === 'string' ? raw : raw.toString('utf8');
  const blank = () => new Array(cols).fill(' ');
  let grid = Array.from({ length: rows }, blank), r = 0, c = 0, saved = [0, 0];
  const down = () => { if (++r >= rows) { grid.shift(); grid.push(blank()); r = rows - 1; } };
  const clamp = () => { r = Math.max(0, Math.min(rows - 1, r)); c = Math.max(0, Math.min(cols - 1, c)); };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '\x1b') {
      const n = text[i + 1];
      if (n === '[') {
        let j = i + 2; while (j < text.length && /[0-9;?<>=! ]/.test(text[j])) j++;
        const params = text.slice(i + 2, j).replace(/[?<>=! ]/g, ''), f = text[j], nums = params.split(';').map(x => Number(x) || 0), k = nums[0] || 1;
        i = j;
        if (f === 'A') r -= k; else if (f === 'B') r += k; else if (f === 'C') c += k; else if (f === 'D') c -= k;
        else if (f === 'E') { r += k; c = 0; } else if (f === 'F') { r -= k; c = 0; } else if (f === 'G') c = k - 1; else if (f === 'd') r = k - 1;
        else if (f === 'H' || f === 'f') { r = (nums[0] || 1) - 1; c = (nums[1] || 1) - 1; }
        else if (f === 'J') { const m = nums[0] || 0; if (m >= 2) grid = Array.from({ length: rows }, blank); else if (m === 0) { grid[r].fill(' ', c); for (let y = r + 1; y < rows; y++) grid[y] = blank(); } else { for (let y = 0; y < r; y++) grid[y] = blank(); grid[r].fill(' ', 0, c + 1); } }
        else if (f === 'K') { const m = nums[0] || 0; if (m === 0) grid[r].fill(' ', c); else if (m === 1) grid[r].fill(' ', 0, c + 1); else grid[r] = blank(); }
        clamp();
      } else if (n === ']') { let j = i + 2; while (j < text.length && text[j] !== '\x07' && !(text[j] === '\x1b' && text[j + 1] === '\\')) j++; i = text[j] === '\x1b' ? j + 1 : j; }
      else if (n === '7') { saved = [r, c]; i++; } else if (n === '8') { [r, c] = saved; i++; }
      else if (n === 'M') { r = Math.max(0, r - 1); i++; } else if (n === '(' || n === ')') i += 2; else i++;
      continue;
    }
    if (ch === '\r') c = 0; else if (ch === '\n') down(); else if (ch === '\b') c = Math.max(0, c - 1); else if (ch === '\t') c = Math.min(cols - 1, (Math.floor(c / 8) + 1) * 8);
    else if (ch >= ' ') {
      const cp = ch.codePointAt(0); const w = wide(cp) ? 2 : 1; const s = cp > 0xffff ? text.slice(i, ++i + 1) : ch;
      if (c + w > cols) { c = 0; down(); }
      grid[r][c] = s; if (w === 2 && c + 1 < cols) grid[r][c + 1] = '';
      c += w;
    }
  }
  return grid.map(row => row.join('').trimEnd());
}
// 屏幕上的选项菜单：最下面那组 1. 2. 3.，其中一行带 ❯（终端里光标停在那一项）；问题是选项上面最近那行字
// 没有编号的确认（Claude 刚进一个目录时问“信不信任这个文件夹”那种）：最下面一行写着 Enter to confirm / Esc to cancel，
// 紧挨着它上面是几行选项，其中一行带 ❯ 光标。这种没法按数字选，每一项带上要按的键（上/下挪到那一项再回车）。
// 认不出来的话，送字时的回车会落在默认那一项上——信任文件夹那个默认是“No, exit”，Agent 当场退出，话也丢了。
function plainMenu(tail) {
  let f = -1;
  for (let i = tail.length - 1; i >= Math.max(0, tail.length - 4); i--) if (/Enter to confirm|Esc to cancel/.test(tail[i])) { f = i; break; }
  if (f < 2) return null;
  const opts = [];
  for (let i = f - 1; i >= 0 && opts.length < 7; i--) {
    const m = /^\s?([❯›])\s+(\S.*)$/.exec(tail[i]) || /^(\s{2,})(\S.*)$/.exec(tail[i]);
    if (!m || m[2].length > 90) break;
    opts.push({ label: m[2].trim(), on: /[❯›]/.test(m[1]), i });
  }
  opts.reverse();
  const at = opts.findIndex(x => x.on);
  if (opts.length < 2 || opts.length > 6 || at < 0 || opts.filter(x => x.on).length !== 1) return null;
  // 问的是什么：往上找到这个框开头的那条横线，取它下面头两行
  let top = opts[0].i - 1;
  while (top >= 0 && !/^[\s─━]{20,}$/.test(tail[top])) top--;
  const q = tail.slice(top + 1, top + 3).map(l => l.trim()).filter(Boolean).join(' ') || tail[opts[0].i - 1].trim();
  return { q, options: opts.map((x, k) => ({ n: k + 1, label: x.label, keys: [...new Array(Math.abs(k - at)).fill(k > at ? 'down' : 'up'), 'enter'] })) };
}
export function findMenu(lines) {
  const tail = lines.map(l => l.replace(/[│┃╎]/g, ' ').trimEnd()).filter((l, i, a) => l || i === a.length - 1);
  const opt = /^\s*([❯›>])?\s*([1-9])[.)]\s+(\S.*?)\s*$/;
  let found = [];
  for (let i = tail.length - 1; i >= Math.max(0, tail.length - 40); i--) {
    const m = opt.exec(tail[i]);
    if (!m) { if (found.length && found.at(-1).n === 1) break; continue; }
    const n = Number(m[2]);
    if (found.length && n !== found.at(-1).n - 1) { if (n === 1 || found.at(-1).n !== 1) found = []; else break; }
    found.push({ n, label: m[3].trim(), on: !!m[1], i });
    if (n === 1) break;
  }
  found.reverse();
  if (!found.length || found[0].n !== 1 || found.length < 2 || !found.some(x => x.on)) return plainMenu(tail);
  let q = '';
  for (let i = found[0].i - 1; i >= Math.max(0, found[0].i - 6); i--) { const t = tail[i].replace(/[╭╮╰╯─━]/g, '').trim(); if (t) { q = t; break; } }
  return { q, options: found.map(x => ({ n: x.n, label: x.label })) };
}

export function createEditChat({ edit, fetchImpl = fetch, transcriptRoot = path.join((process.env.CLAUDE_CONFIG_DIR || path.join(homedir(), '.claude')), 'projects'), now = () => Date.now(), pasteDelay = 150, imageDir = null }) {
  const term = async (api, { method = 'GET', id, body, wait = 5000 } = {}) => {
    const t = await edit.termInfo();
    if (!t) throw Object.assign(new Error('终端服务没起来'), { status: 503 });
    const q = id ? `?id=${encodeURIComponent(id)}` : '';
    return fetchImpl(`http://127.0.0.1:${t.port}/api/${api}${q}`, { method, headers: { Authorization: `Bearer ${t.token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(wait) });
  };
  // 这一条接的是哪个对话记录：命令里 --resume 的那个编号；没有就是会话目录里最新的那个
  async function logFor(id) {
    const where = await edit.resolve(id);
    if (!where) return null;
    const cli = /--resume ([\w-]{8,80})/.exec(where.command || where.take || '')?.[1];
    if (cli) { const f = await edit.transcript(cli); if (f) return f; }
    let dir; try { dir = path.join(transcriptRoot, logDirName(await realpath(where.cwd))); } catch { return ''; }
    let best = '', at = 0;
    for (const n of await readdir(dir).catch(() => [])) {
      if (!n.endsWith('.jsonl')) continue;
      const m = await stat(path.join(dir, n)).then(s => s.mtimeMs, () => 0);
      if (m > at) { at = m; best = path.join(dir, n); }
    }
    return best;
  }
  // 会话开着没有、在不在干活
  async function stateOf(id) {
    let list = [];
    try { const r = await term('sessions', { wait: 1500 }); if (r.ok) list = (await r.json()).sessions; } catch { return { term: false, on: false, busy: false }; }
    const s = list.find(x => x.id === id);
    return { term: true, on: !!s, busy: !!s && now() - (s.outAt || 0) < BUSY_MS, out: s?.outAt || 0 };
  }
  // 剪辑页左栏：开着的每一条 Agent 现在在干嘛（见 platform/agent/phase.mjs）。对话记录在哪查一次留 20 秒；记录文件没变大就不重读，只按现在的时间重算
  const logs = new Map(), tails = new Map();
  async function claudeLog(id) {
    const had = logs.get(id);
    if (had && now() - had.at < 20000) return had.file;
    const where = await edit.resolve(id);
    // 终端里跑的不是 Claude（设置里选了 Codex、Antigravity）：没有 Claude 的对话记录可读
    const file = where && /(^|[\s;|&])claude\s/.test(`${where.command || where.take || ''} `) ? await logFor(id) : '';
    logs.set(id, { file, at: now() });
    return file;
  }
  const why = p => {
    if (p.phase === 'ask') return p.tool === 'ExitPlanMode' ? '等你批计划' : p.tool === 'menu' ? '等你选' : '问你问题';
    if (p.phase !== 'wait') return '';
    if (p.tool === 'ScheduleWakeup') return `定了 ${new Date(p.until).toTimeString().slice(0, 5)} 回来`;
    return (p.open ? '' : '后台') + toolLabel(p.tool, p.input);
  };
  async function phases() {
    let list;
    try { const r = await term('sessions', { wait: 1500 }); if (!r.ok) return { term: false, phases: {} }; list = (await r.json()).sessions; } catch { return { term: false, phases: {} }; }
    const out = {};
    for (const id of [...tails.keys()]) if (!list.some(x => x.id === id)) { tails.delete(id); logs.delete(id); }
    await Promise.all(list.map(async s => {
      // 对话方式的会话：状态是 Agent 自己报的（platform/agent/session.mjs），不用猜
      if (s.kind === 'chat') { out[s.id] = { phase: s.phase === 'run' || s.phase === 'ask' ? s.phase : 'done', why: s.why || '', out: s.phase === 'run' || s.phase === 'ask' ? s.outAt || 0 : s.doneAt || 0 }; return; }
      const busy = now() - (s.outAt || 0) < BUSY_MS;
      let p = null;
      try {
        const file = await claudeLog(s.id), size = file ? (await stat(file)).size : 0;
        if (file) {
          let tail = tails.get(s.id);
          if (tail?.file !== file || tail.size !== size) { tail = { file, size, lines: (await readTail(file, size, 200e3)).lines }; tails.set(s.id, tail); }
          p = phaseOf(tail.lines, { now: now(), startedAt: s.startedAt || 0 });
        }
      } catch { p = null; }
      // 没有 Claude 的对话记录：照终端屏幕猜，在动就是在干活，不动就是干完了
      if (!p) p = { phase: busy ? 'run' : 'done' };
      // 记录上这一轮没完、手头又没有工具在跑，屏幕却一分钟没动了：它多半已经停在输入框（出错退回来的），算干完
      else if (p.phase === 'run' && !p.open && !busy && now() - (p.since || 0) > 60000) p = { phase: 'done' };
      // 有工具等着回来、屏幕又不动了：可能是弹着要你批准的选项；没有选项、屏幕一分钟都没动（工具在跑时它的计时一直在走），就是早停了。
      // 问你问题、要你批计划时屏幕上也是一组选项，没有了也是早停了
      else if ((p.phase === 'ask' || ((p.phase === 'run' || p.phase === 'wait') && p.open)) && !busy) {
        if (await menuOf(s.id, s.outAt)) { if (p.phase !== 'ask') p = { phase: 'ask', tool: 'menu' }; }
        else if (now() - (s.outAt || 0) > 60000) p = { phase: 'done' };
      }
      out[s.id] = { phase: p.phase, why: why(p), out: s.outAt || 0 };
    }));
    return { term: true, phases: out };
  }
  // 这条会话屏幕上现在的内容（终端服务的重放）；读不到回 null
  async function readScreen(id) {
    let raw = Buffer.alloc(0), failed = false;
    const ac = new AbortController(), timer = setTimeout(() => ac.abort(), 3000);
    try {
      const t = await edit.termInfo();
      const r = await fetchImpl(`http://127.0.0.1:${t.port}/api/out?id=${encodeURIComponent(id)}`, { headers: { Authorization: `Bearer ${t.token}` }, signal: ac.signal });
      const reader = r.body.getReader(); let text = '';
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        text += Buffer.from(value).toString('latin1');
        const m = /event: replay\ndata: ([A-Za-z0-9+/=]*)\n/.exec(text);
        if (m) { raw = Buffer.from(m[1], 'base64'); break; }
        if (/\ndata: [^\n]*\n\n/.test(text) && !text.includes('event: replay')) break;
      }
    } catch { failed = true; } finally { clearTimeout(timer); ac.abort(); }
    return failed ? null : raw;
  }
  // 贴进去的字有没有真的出现在屏幕上：不管是哪个 Agent、屏幕上是什么，只有它正在等人说话时贴的字才会显示出来；
  // 弹着确认框、选项、别的界面时贴的字不会出现。比的时候去掉空白和框线（字会折行、宽字符后面带空格）。
  const squash = t => String(t).replace(/[\s│┃╎]/g, '');
  async function landed(id, needles) {
    for (let i = 0; i < 6; i++) {
      await sleep(i ? 300 : pasteDelay);
      const raw = await readScreen(id);
      if (raw?.length) { const scr = squash(screenText(raw.subarray(-200000)).filter(l => l.trim()).slice(-80).join('\n')); if (needles.some(n => scr.includes(n)) || /\[Pasted/i.test(scr.slice(-3000))) return true; }
    }
    return false;
  }
  // 屏幕上的菜单：会话安静下来才看；同一次输出看过就不重看（fresh：送字之前要现看一眼，不用记着的）
  const menus = new Map(), lines = new Map(), asked = new Map();
  async function menuOf(id, out, fresh = false) {
    const had = menus.get(id);
    if (!fresh && had && had.out === out) return had.menu;
    const raw = await readScreen(id), failed = raw === null;
    // 屏幕没读到（超时、连不上）：不记成“没有菜单”，沿用上次看到的，下回再读
    if (failed) return had?.menu || null;
    // 重放用的格子比真终端大，刚开的会话内容都在格子上半截，下面全是空行：整张都交给 findMenu（它自己去掉空行、只看最后一段）
    const menu = raw?.length ? findMenu(screenText(raw.subarray(-200000))) : null;
    menus.set(id, { out, menu });
    return menu;
  }
  // 会话没开就开（和剪辑页一样问目录和命令）；这段对话刚在 Claude 应用里聊着的，要 take 才接过来
  async function ensure(id, take) {
    const r = await term('open', { method: 'POST', id, body: { cols: 100, rows: 30, take: !!take }, wait: 100000 });
    const j = await r.json().catch(() => ({}));
    if (r.ok) return { ok: true, startedAt: Number(j.startedAt) || 0, kind: j.kind || 'term' };
    return { ok: false, status: r.status, ...j };
  }
  async function fetchIn(id, data) {
    const t = await edit.termInfo();
    const r = await fetchImpl(`http://127.0.0.1:${t.port}/api/in?id=${encodeURIComponent(id)}`, { method: 'POST', headers: { Authorization: `Bearer ${t.token}` }, body: data, signal: AbortSignal.timeout(5000) });
    return r.ok;
  }
  const sleep = ms => new Promise(r => setTimeout(r, ms));

  // 对话里贴的图存在 imageDir，一张一个文件；超过七天的删掉
  async function savePics(pics) {
    if (!pics.length) return [];
    await mkdir(imageDir, { recursive: true });
    for (const n of await readdir(imageDir).catch(() => [])) {
      const f = path.join(imageDir, n);
      if (now() - (await stat(f).then(x => x.mtimeMs, () => now())) > 7 * 864e5) await rm(f, { force: true });
    }
    const out = [], at = now();
    for (const [k, m] of pics.entries()) {
      const f = path.join(imageDir, `${at}-${k + 1}.${m[1] === 'jpeg' ? 'jpg' : m[1]}`);
      await writeFile(f, Buffer.from(m[2], 'base64'));
      out.push(f);
    }
    return out;
  }
  async function handle({ req, url, send, body }) {
    const p = url.pathname;
    if (req.method === 'GET' && p === '/api/edit/phases') { send(200, await phases()); return true; }
    if (!p.startsWith('/api/edit/') || !['/api/edit/chat', '/api/edit/say', '/api/edit/key', '/api/edit/restart', '/api/edit/open'].includes(p)) return false;
    try {
      if (req.method === 'GET' && p === '/api/edit/chat') {
        const id = url.searchParams.get('id') || '';
        if (!idOk(id)) { send(400, { error: '编号不对' }); return true; }
        const state = await stateOf(id), file = await logFor(id);
        const before = url.searchParams.has('before') ? Number(url.searchParams.get('before')) : NaN;
        let items = [], from = 0, size = 0;
        if (file) {
          size = (await stat(file)).size;
          // 手机带着上次看到的大小来、文件没变：不重读
          if (!Number.isFinite(before) && Number(url.searchParams.get('size')) === size) items = null;
          else {
            let want = CHUNK, got;
            for (;;) {
              got = await readTail(file, Number.isFinite(before) ? before : size, want);
              items = parseLog(got.lines);
              if (items.length >= PAGE_ITEMS || got.from === 0 || want >= CHUNK_MAX) break;
              want *= 4;
            }
            // 读到的全给：往上翻是从这一段的起点接着读，裁掉的就再也翻不到了
            from = got.from;
          }
        }
        // 记录没变（items 是空的）时沿用上次读到的那个没答的提问
        const pending = items ? items.findLast(x => x.k === 'ask' && !x.done) : asked.get(id);
        if (items && !Number.isFinite(before)) asked.set(id, pending);
        let menu = state.on && !state.busy ? await menuOf(id, state.out) : null;
        // 屏幕上那组选项就是对话记录里还没答的提问：手机上只显示提问那张卡
        if (menu && pending && menu.options.some(o => pending.questions.some(q => q.options.some(l => l && o.label.startsWith(l.slice(0, 12)))))) menu = { ...menu, dup: true };
        send(200, { items, before: from > 0 ? from : null, size, log: !!file, state: { ...state, menu } });
        return true;
      }
      if (req.method !== 'POST') return false;
      const j = (await body()) || {}, id = String(j.id || '');
      if (!idOk(id)) { send(400, { error: '编号不对' }); return true; }
      if (p === '/api/edit/say') {
        const text = String(j.text || '').replace(/\r\n?/g, '\n').replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '').trim().slice(0, 20000);
        const pics = (Array.isArray(j.images) ? j.images : []).slice(0, 6).map(u => /^data:image\/(png|jpeg|webp|gif);base64,([A-Za-z0-9+/=]+)$/.exec(String(u))).filter(Boolean);
        if (!text && !pics.length) { send(400, { error: '没有字' }); return true; }
        if (pics.length && !imageDir) { send(400, { error: '这里收不了图' }); return true; }
        // 同一条会话的话一句一句送：前一句粘贴、回车完了才轮到下一句，连着发也不会串在一起
        const turn = (lines.get(id) || Promise.resolve()).catch(() => {}).then(() => deliver());
        lines.set(id, turn);
        async function deliver() {
        const got = await ensure(id, j.take);
        if (!got.ok) { send(got.status === 409 ? 409 : 502, got); return; }
        // 对话方式：直接交给 Agent，不用贴字、看屏幕
        if (got.kind === 'chat') {
          const files = await savePics(pics);
          const r = await term('agent/send', { method: 'POST', id, body: { text: [text, ...files].filter(Boolean).join('\n') } });
          send(r.ok ? 200 : 502, r.ok ? {} : { error: '没送进去' });
          return;
        }
        // 刚开的会话（一分钟内才起来的）：等 Agent 起来（有了输出、又安静下来）再送，最多等 25 秒。
        // 早就开着的不等——Agent 正在干活时说的话就是插话，直接送进去
        if (now() - got.startedAt < 60000) for (let i = 0; i < 50; i++) { const s = await stateOf(id); if (s.out && !s.busy) break; if (s.out && i > 6 && now() - s.out > 1500) break; await sleep(500); }
        // 屏幕上正有一组选项等着选：这时送字会落在选项上、回车还会替用户选一项，字也丢了。不送，让用户先选。
        // 每次送之前现看一眼屏幕，不管它是不是还在出字
        { const s = await stateOf(id); if (s.on && await menuOf(id, s.out, true)) { send(423, { error: 'Agent 在等你选一个选项，先选了再说' }); return; } }
        // 贴的图：先存成文件，再把文件路径一张一张粘贴进去，Agent 的输入框认得图片路径，自己变成图片附件
        const files = await savePics(pics);
        for (const f of files) {
          if (!(await fetchIn(id, `\x1b[200~${f}\x1b[201~`))) { send(502, { error: '没送进去' }); return; }
          await sleep(pasteDelay * 4);
        }
        // 括号粘贴：多行字整段进输入框，不会一行一行地被当成回车发出去
        if (text && !(await fetchIn(id, `\x1b[200~${text}\x1b[201~`))) { send(502, { error: '没送进去' }); return; }
        // 回车之前先确认字真的进了 Agent 的输入框。没出现就是它现在不在等人说话（弹着没认出来的确认、别的界面）：
        // 不按回车（回车会落在别的东西上），告诉那边去看终端，让用户自己处理
        // 只发图没有字：认图片附件的记号，或者（Agent 没把路径变成附件时）图片的文件名
        const needles = text ? [squash(text.split('\n').find(l => l.trim()) || text).slice(0, 8)] : ['[Image', ...files.map(f => path.basename(f))];
        if (!(await landed(id, needles))) { send(423, { error: 'Agent 现在没在等你说话，看一下终端', raw: true }); return; }
        if (!(await fetchIn(id, '\r'))) { send(502, { error: '没送进去' }); return; }
        send(200, {});
        }
        await turn;
        return true;
      }
      if (p === '/api/edit/key') {
        // 一个键，或者一串键（没编号的确认要先上下挪再回车），一个一个按
        const names = Array.isArray(j.keys) ? j.keys.slice(0, 12).map(String) : [String(j.key || '')];
        if (!names.length || names.some(k => !Object.hasOwn(KEYS, k))) { send(400, { error: '不认这个键' }); return true; }
        const got = await ensure(id, j.take);
        if (!got.ok) { send(got.status === 409 ? 409 : 502, got); return true; }
        if (got.kind === 'chat') { send(409, { chat: true, error: '这一条是对话方式，在对话里点选项' }); return true; }
        let sent = true;
        for (const [k, name] of names.entries()) { if (k) await sleep(80); if (!(await fetchIn(id, KEYS[name]))) { sent = false; break; } }
        send(sent ? 200 : 502, {});
        return true;
      }
      if (p === '/api/edit/open') {
        // 先把会话开起来（Agent 起来要几秒），之后说话不用等；正在 Claude 应用里开着的不抢
        const got = await ensure(id, false);
        send(got.ok ? 200 : got.status === 409 ? 409 : 502, got);
        return true;
      }
      if (p === '/api/edit/restart') {
        // 换了 Agent、模型、强度：收掉会话再按新的设置开（接着同一段对话）
        await term('close', { method: 'POST', id }).catch(() => null);
        await sleep(1500);
        const got = await ensure(id, true);
        send(got.ok ? 200 : got.status === 409 ? 409 : 502, got);
        return true;
      }
    } catch (e) { send(e.status || 502, { error: String(e.message || e).slice(0, 200) }); return true; }
    return false;
  }
  return { handle, logFor, stateOf, term, ensure };
}
