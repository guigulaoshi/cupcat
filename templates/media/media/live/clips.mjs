// 直播记录页的「提取口播」：照 templates/live/skills/live-clips 的做法，一场直播一键跑完。
// 1. 准备材料：后台跑 live-clips/scripts/prepare.py（转写、读上屏话题），产物在主目录 .local/live-clips/<编号>/。
// 2. 判断：把 topics.md 和判断标准交给设置里选的对话 Agent，要回一份 JSON 候选清单；清单存本机 contexts/creator/research/直播口播候选/<日期> <开播时分>.md（一天播两场各一份）。
// 3. 「剪这条」：从录像里截这一段原片放进 videos/<项目>/sources/，在剪辑页新开这个项目，本片要求写进这条视频的 AGENTS.md，再把提示词送给剪辑页的 Agent。
// 直播录像本身给页面放：只认这一场记录里列着的录像文件名，支持拖进度（Range）。
import { spawn } from 'node:child_process';
import { createReadStream, existsSync } from 'node:fs';
import { copyFile, mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { writeAgents } from '../common/chat-agents.mjs';
import { python as findPython } from '../lib/portable.mjs';

const LEVELS = ['直接能剪', '补录后能剪', '只够合集'];
const PREP_MAX = 40 * 60e3;
const VIDEO_TYPES = { '.mp4': 'video/mp4', '.mov': 'video/quicktime', '.m4v': 'video/mp4', '.mkv': 'video/x-matroska' };

// 判断标准：跟 live-clips 的 SKILL.md「判断够不够一条口播」一致
const RULES = `逐个话题读下面的 topics.md，相邻、同一主题的话题可以连起来算一条。够剪成一条独立口播的要同时满足：
- 一个观点讲完整：上屏的问题就是现成的开头；中间有理由、例子或自己的经历至少两层展开；有落点能收尾。只是读题、一两句带过、跟观众闲聊、调软件的不算。
- 量够：去掉读题和闲聊后，有效的话约 250 字以上（原速约一分钟）。不到的只能放进多问合集。
- 画面在：这段录像覆盖 90% 以上才能直接剪；覆盖不够的标“补录后能剪”，缺什么写清楚。
- 以主播说的为准：只用主播在直播里真说了的观点和经历，不补、不改；转写里听不清的地方在 missing 里标出来，不猜。
观众反应只当加分项。涉及雇主内部情况、家人隐私、具体社会新闻评价的照样列出，在 risk 里写明。
按推荐程度排序。只回一个 JSON 数组，不要别的字，每一项：
{"title": "建议标题方向（用主播的原话提炼）", "point": "核心观点一句话", "from": 开始秒数（从开播算的整数）, "to": 结束秒数, "level": "直接能剪" | "补录后能剪" | "只够合集", "missing": "缺什么，没有就空", "risk": "风险，没有就空"}`;

export function parseCandidates(text) {
  const s = String(text || ''), a = s.indexOf('['), b = s.lastIndexOf(']');
  if (a < 0 || b <= a) throw new Error('Agent 没回候选清单');
  let raw;
  try { raw = JSON.parse(s.slice(a, b + 1)); } catch { throw new Error('Agent 返回的候选清单格式不对'); }
  if (!Array.isArray(raw)) throw new Error('Agent 没回候选清单');
  return raw.map(c => ({
    title: String(c?.title || '').trim().slice(0, 60),
    point: String(c?.point || '').trim().slice(0, 300),
    from: Math.max(0, Math.round(Number(c?.from) || 0)),
    to: Math.max(0, Math.round(Number(c?.to) || 0)),
    level: LEVELS.includes(c?.level) ? c.level : '只够合集',
    missing: String(c?.missing || '').trim().slice(0, 300),
    risk: String(c?.risk || '').trim().slice(0, 300),
  })).filter(c => c.title && c.to > c.from);
}

const clock = s => `${Math.floor(s / 3600)}:${String(Math.floor(s / 60) % 60).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
const day = ms => { const d = new Date(ms); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const local = ms => new Date(ms).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });

export function candidatesMd(live, list) {
  const out = [`# ${day(live.start)} 直播口播候选`, '', `直播 ${live.id}，${local(live.start)} 开播。`, ''];
  list.forEach((c, i) => {
    out.push(`## ${i + 1}. ${c.title}`, '', `- 观点：${c.point}`, `- 时间：开播后 ${clock(c.from)}–${clock(c.to)}（当地 ${local(live.start + c.from * 1000)}–${local(live.start + c.to * 1000)}）`, `- 等级：${c.level}`);
    if (c.missing) out.push(`- 缺：${c.missing}`);
    if (c.risk) out.push(`- 风险：${c.risk}`);
    out.push('');
  });
  return out.join('\n');
}

// 截哪一段：前后各多留 3 秒，落在哪几个录像文件里（OBS 切成好几个文件时按顺序接起来）；每个文件里的起点和长度，whole 是录像盖住了这段的九成以上
export function cutPlan(live, from, to) {
  const a = from - 3, b = to + 3, parts = [];
  let got = 0;
  for (const r of [...(live.recordings || [])].sort((x, y) => x.start - y.start)) {
    const s = (r.start - live.start) / 1000, e = ((r.end || r.start) - live.start) / 1000;
    const lo = Math.max(s, a), hi = Math.min(e, b);
    if (hi <= lo) continue;
    parts.push({ file: r.name, ss: +(lo - s).toFixed(2), t: +(hi - lo).toFixed(2) });
    got += Math.max(0, Math.min(e, to) - Math.max(s, from));
  }
  return parts.length ? { parts, whole: got >= (to - from) * 0.9 } : null;
}

const run = (cmd, args, opts = {}) => new Promise((resolve, reject) => {
  const p = spawn(cmd, args, { stdio: ['ignore', 'ignore', 'pipe'], ...opts });
  let err = '';
  p.stderr.setEncoding('utf8');
  p.stderr.on('data', d => { err = (err + d).slice(-2000); });
  const kill = opts.timeout ? setTimeout(() => p.kill('SIGTERM'), opts.timeout) : null;
  p.on('error', e => { if (kill) clearTimeout(kill); reject(new Error(e.code === 'ENOENT' ? `没找到 ${path.basename(cmd)}，先装上` : '录像没处理成，稍后再试')); });
  p.on('close', code => { if (kill) clearTimeout(kill); if (code === 0) return resolve(); const why = err.trim().split('\n').at(-1) || ''; console.error(`${path.basename(cmd)} 没跑成（${code}）：${why}`); reject(new Error(/[\u3400-\u9fff]/.test(why) ? why : '录像没处理成，稍后再试')); });
});

export function createClips({ mainRoot, skillsDir, getLive, ask, createProject, say, ffmpeg = 'ffmpeg', python = existsSync('/usr/bin/python3') ? ['/usr/bin/python3'] : findPython(), now = () => Date.now(), prepare, nameOk = () => true }) {
  const jobs = new Map(), [py, ...pre] = [].concat(python);
  const workDir = id => path.join(mainRoot, '.local/live-clips', id);
  const saved = id => path.join(workDir(id), 'candidates.json');
  const runPrepare = prepare || (id => run(py, [...pre, path.join(skillsDir, 'live-clips/scripts/prepare.py'), id], { cwd: mainRoot, timeout: PREP_MAX }));

  async function status(id) {
    const j = jobs.get(id);
    if (j && j.state !== 'done') return { state: j.state, error: j.error || '' };
    try { const d = JSON.parse(await readFile(saved(id), 'utf8')); return { state: 'done', candidates: d.candidates || [], picked: d.picked || {} }; } catch { return { state: 'idle' }; }
  }

  function start(id) {
    if (['preparing', 'judging'].includes(jobs.get(id)?.state)) return;
    const j = { state: 'preparing', at: now() };
    jobs.set(id, j);
    (async () => {
      const live = await getLive(id);
      if (!live) throw new Error('没有这一场');
      if (live.live) throw new Error('这一场还在播');
      await runPrepare(id);
      j.state = 'judging';
      const topics = await readFile(path.join(workDir(id), 'topics.md'), 'utf8').catch(() => { throw new Error('没找到准备好的话题对照，重新提取试一下'); });
      const list = parseCandidates(await ask(`${RULES}\n\n--- topics.md ---\n${topics}`));
      await mkdir(workDir(id), { recursive: true });
      await writeFile(saved(id), JSON.stringify({ at: now(), candidates: list, picked: {} }, null, 1));
      const notes = path.join(mainRoot, 'contexts/creator/research/直播口播候选');
      await mkdir(notes, { recursive: true });
      await writeFile(path.join(notes, `${day(live.start)} ${local(live.start).replace(':', '-')}.md`), candidatesMd(live, list));
      j.state = 'done';
    })().catch(e => {
      const msg = String(e?.message || '');
      const safe = /[\u3400-\u9fff]/.test(msg) && !/[/\\]\S+[/\\]/.test(msg);
      if (!safe) console.error('提取口播失败：', msg);
      j.state = 'error';
      j.error = safe ? msg : '提取口播失败，稍后再试';
    });
  }

  // 一条一条来：连点两下、几个窗口同时点，后来的等前面的做完，看得到它已经挑过
  let picking = Promise.resolve();
  const pick = (id, n) => { const next = picking.then(() => pickOne(id, n)); picking = next.catch(() => {}); return next; };
  async function pickOne(id, n) {
    const d = JSON.parse(await readFile(saved(id), 'utf8')), c = d.candidates?.[n];
    if (!c) throw Object.assign(new Error('没有这一条'), { status: 404 });
    if (d.picked?.[n]) return { project: d.picked[n] };
    const live = await getLive(id);
    const plan = live && cutPlan(live, c.from, c.to);
    if (!plan) throw Object.assign(new Error('这一段没有录像'), { status: 409 });
    const base = c.title.replace(/[\\/:*?"<>|\x00-\x1f]/g, '').replace(/^\.+/, '').trim().slice(0, 40) || `直播口播-${day(live.start)}`;
    let name = base;
    for (let k = 2; !nameOk(name) || (await stat(path.join(mainRoot, 'videos', name)).then(() => true, () => false)); k++) name = `${base}-${k}`;
    await mkdir(workDir(id), { recursive: true });
    const ext = path.extname(plan.parts[0].file) || '.mp4';
    const tmpOut = path.join(workDir(id), `cut-${n}-${now()}${ext}`);
    try {
      if (plan.parts.length === 1) {
        const [p] = plan.parts;
        await run(ffmpeg, ['-v', 'error', '-y', '-ss', String(p.ss), '-i', path.join(live.recordDir, p.file), '-t', String(p.t), '-c', 'copy', tmpOut], { timeout: 10 * 60e3 });
      } else {
        // 好几个文件：用 concat 清单接起来，每个文件写明从哪到哪
        const list = path.join(workDir(id), `cut-${n}.txt`), q = f => `'${f.replace(/'/g, "'\\''")}'`;
        await writeFile(list, plan.parts.map(p => `file ${q(path.join(live.recordDir, p.file))}\ninpoint ${p.ss}\noutpoint ${+(p.ss + p.t).toFixed(2)}\n`).join(''));
        await run(ffmpeg, ['-v', 'error', '-y', '-f', 'concat', '-safe', '0', '-i', list, '-c', 'copy', tmpOut], { timeout: 10 * 60e3 });
      }
      const { id: project } = await createProject(name);
      const sources = path.join(mainRoot, 'videos', name, 'sources');
      await mkdir(sources, { recursive: true });
      const out = path.join(sources, `直播原片-${day(live.start)}${ext}`);
      if (existsSync(tmpOut)) {
        try { await rename(tmpOut, out); } catch { await copyFile(tmpOut, out); await rm(tmpOut, { force: true }); }
      }
      // 本片要求写进这支视频自己的 AGENTS.md（规范 / 现状 / 资料三段，common/chat-agents.mjs）
      const brief = [`# ${name} 上下文`, '', '## 规范', '', '- 只用这一段里主播真说的话；读题、闲聊、调软件的部分不要；画面上的上屏问题条按剪辑规范处理。', '', '## 现状', '',
        `- 从直播挑出来的一条口播，待剪：核心观点：${c.point}`, `- 等级：${c.level}${plan.whole ? '' : '；录像没覆盖全这一段'}`];
      if (c.missing) brief.push(`- 缺：${c.missing}`);
      if (c.risk) brief.push(`- 风险：${c.risk}`);
      brief.push('', '## 资料', '', `- 直播原片 — \`sources/${path.basename(out)}\` — ${day(live.start)} 直播（编号 ${live.id}）开播后 ${clock(c.from)}–${clock(c.to)}，截自录像 ${plan.parts.map(p => p.file).join('、')}，前后各多留约 3 秒。`, '');
      const briefAt = await writeAgents(path.join(mainRoot, 'videos', name), brief.join('\n'));
      const latest = await readFile(saved(id), 'utf8').then(JSON.parse).catch(() => d);
      if (latest.at === d.at && latest.candidates?.[n]?.title === c.title) {
        latest.picked = { ...(latest.picked || {}), [n]: project };
        await writeFile(saved(id), JSON.stringify(latest, null, 1));
      }
      await say(project, `这是从直播里挑出来的一条口播，原片在 sources/ 里。先读 ${path.relative(mainRoot, briefAt)} 和剪辑规范 templates/vibecut/SKILL.md，照着剪成一条独立口播，剪好告诉我。`).catch(() => {});
      return { project };
    } finally { await rm(tmpOut, { force: true }).catch(() => {}); }
  }

  // 放录像：只放这一场列着的文件，带 Range
  async function video(id, name, req, res) {
    const live = await getLive(id), f = (live?.recordings || []).find(r => r.name === name);
    if (!f || name.includes('/') || name.includes('\0')) { res.writeHead(404); res.end(); return; }
    const file = path.join(live.recordDir, name), st = await stat(file).catch(() => null);
    if (!st?.isFile()) { res.writeHead(404); res.end(); return; }
    const type = VIDEO_TYPES[path.extname(name).toLowerCase()] || 'application/octet-stream';
    const pipe = opts => { if (res.destroyed) return; const s = createReadStream(file, opts); s.on('error', () => { if (!res.headersSent) res.writeHead(404); res.end(); }); res.on('close', () => s.destroy()); s.pipe(res); };
    const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
    if (!m) { res.writeHead(200, { 'Content-Type': type, 'Content-Length': st.size, 'Accept-Ranges': 'bytes' }); pipe(); return; }
    let a = m[1] === '' ? st.size - Number(m[2]) : Number(m[1]), b = m[1] !== '' && m[2] !== '' ? Number(m[2]) : st.size - 1;
    a = Math.max(0, a); b = Math.min(st.size - 1, b);
    if (a > b) { res.writeHead(416, { 'Content-Range': `bytes */${st.size}` }); res.end(); return; }
    res.writeHead(206, { 'Content-Type': type, 'Content-Length': b - a + 1, 'Content-Range': `bytes ${a}-${b}/${st.size}`, 'Accept-Ranges': 'bytes' });
    pipe({ start: a, end: b });
  }

  return { status, start, pick, video };
}
