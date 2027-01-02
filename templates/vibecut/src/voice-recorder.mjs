import http from 'node:http';
import { renameRetry, svcPort, tagResponse } from '../engine/tools/portable.mjs';
import { createReadStream } from 'node:fs';
import { readFile, mkdir, open, rename, readdir, stat, lstat, access, writeFile, unlink } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { randomUUID, createHash } from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { SCRIPT_FILES, captionScript, createScriptFiles, findScript, scriptRev } from './script-file.mjs';

const web = fileURLToPath(new URL('../web/recorder/', import.meta.url));
const mimeExt = { 'audio/webm': 'webm', 'audio/mp4': 'm4a', 'audio/ogg': 'ogg', 'video/webm': 'webm', 'video/mp4': 'mp4' };
// 录音叫「配音-…」，录像（口播，带画面和声音）叫「口播-…」，都存进作品的 sources/
const TAKE = /^(配音-.*\.(webm|m4a|ogg)|口播-.*\.(webm|mp4))$/;
const isVideo = name => name.startsWith('口播-');
const audioMime = name => isVideo(name) ? (name.endsWith('.mp4') ? 'video/mp4' : 'video/webm') : name.endsWith('.webm') ? 'audio/webm' : name.endsWith('.ogg') ? 'audio/ogg' : 'audio/mp4';
const SCRIPT_MAX = 200000;
const exists = async file => access(file).then(() => true, () => false);
const readJson = async file => JSON.parse(await readFile(file, 'utf8'));
const fault = (message, status = 400) => Object.assign(new Error(message), { status });
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
async function atomicJson(file, value) {
  await mkdir(path.dirname(file), { recursive: true });
  const temp = `${file}.${randomUUID()}.tmp`;
  await writeFile(temp, JSON.stringify(value), { mode: 0o600 });
  await renameRetry(temp, file);
}
async function body(req, limit = 16 * 1024 * 1024) {
  const buffers = []; let size = 0;
  for await (const chunk of req) { size += chunk.length; if (size > limit) throw fault('单次传输过大，请重试', 413); buffers.push(chunk); }
  return Buffer.concat(buffers);
}
function run(binary, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(binary, args, { stdio: ['ignore', 'pipe', 'pipe'] }); let out = '', err = '';
    child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8');
    child.stdout.on('data', chunk => { out += chunk; }); child.stderr.on('data', chunk => { err = (err + chunk).slice(-4000); });
    child.on('error', reject); child.on('close', code => { if (code === 0) resolve(out); else { console.error(`录音处理出错：${err.trim()}`); reject(fault('这段录音处理不了', 422)); } });
  });
}
export async function analyseAudio(file) {
  const peaks = []; let samples = 0, peak = 0, inBin = 0, tail = Buffer.alloc(0);
  await new Promise((resolve, reject) => {
    const child = spawn(process.env.FFMPEG || 'ffmpeg', ['-v', 'error', '-i', file, '-map', '0:a:0', '-ac', '1', '-ar', '8000', '-f', 'f32le', 'pipe:1'], { stdio: ['ignore', 'pipe', 'pipe'] }); let err = '';
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', chunk => { err = (err + chunk).slice(-2000); });
    child.stdout.on('data', chunk => {
      const data = Buffer.concat([tail, chunk]), usable = data.length - data.length % 4;
      for (let i = 0; i < usable; i += 4) {
        const value = data.readFloatLE(i); if (Number.isFinite(value)) peak = Math.max(peak, Math.min(1, Math.abs(value)));
        samples++; inBin++; if (inBin === 400) { peaks.push(Number(peak.toFixed(5))); peak = 0; inBin = 0; }
      }
      tail = Buffer.from(data.subarray(usable));
    });
    child.on('error', reject); child.on('close', code => {
      if (code === 0 && samples) return resolve();
      if (err.trim()) console.error(`录音解不开：${err.trim()}`);
      reject(fault('没有录到能放的声音，录音草稿已保留', 422));
    });
  });
  if (inBin) peaks.push(Number(peak.toFixed(5)));
  const probe = JSON.parse(await run(process.env.FFPROBE || 'ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'json', file]));
  const duration = Number(probe.format?.duration);
  return { duration: Number.isFinite(duration) && duration > 0 ? duration : samples / 8000, peaks, binSeconds: 0.05 };
}
async function remux(input, output, ext, video = false) {
  const flags = ext === 'm4a' || ext === 'mp4' ? ['-movflags', '+faststart'] : [];
  const maps = video ? ['-map', '0:v:0', '-map', '0:a:0', '-c', 'copy'] : ['-map', '0:a:0', '-c:a', 'copy'];
  await run(process.env.FFMPEG || 'ffmpeg', ['-v', 'error', '-nostdin', '-y', '-i', input, ...maps, ...flags, output]);
}
function timestamp() {
  return new Intl.DateTimeFormat('sv-SE', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }).format(new Date()).replaceAll(':', '-').replace(' ', '-');
}
// 谁能把录音室嵌进来：正在跑的剪辑工作台，加上 CatBox 本身（右栏「录像」页直接嵌它；普通浏览器里打开 CatBox 也要能嵌）。只认本机 http
export function recorderEmbedOrigins({ workbench = '', catboxPort, catboxApi } = {}) {
  const port = catboxPort !== undefined ? catboxPort : (Number(process.env.CATBOX_PORT) || 4500);
  const api = catboxApi !== undefined ? catboxApi : (catboxPort !== undefined ? '' : (process.env.CATBOX_API || ''));
  const out = [];
  for (const raw of [workbench, api]) {
    if (!raw) continue;
    try { const u = new URL(raw); if (u.protocol === 'http:' && u.hostname === '127.0.0.1') out.push(u.origin); } catch { /* 忽略 */ }
  }
  if (!api && port) out.push(`http://127.0.0.1:${port}`);
  return [...new Set(out)];
}
export async function createRecorderServer({ projectDir, token, port = svcPort(64979), webDir = web, embedOrigins = [] }) {
  const parents = embedOrigins.map(value => {
    const origin = new URL(value);
    if (origin.protocol !== 'http:' || origin.hostname !== '127.0.0.1' || origin.username || origin.password || origin.pathname !== '/' || origin.search || origin.hash) throw new Error('录音室只能嵌入指定的本机工作室');
    return origin.origin;
  });
  const frameAncestors = parents.length ? parents.join(' ') : "'none'";
  let root = path.resolve(projectDir), listing;
  const jobs = new Map();
  let lastChunk = 0;
  const layouts = () => ({ sources: path.join(root, 'sources'), meta: path.join(root, 'project/recordings'), cache: path.join(root, 'project/.cache/recording'), trash: path.join(root, 'project/recordings/.trash') });
  const scripts = createScriptFiles();
  const serial = (key, task) => {
    const result = (jobs.get(key) || Promise.resolve()).catch(() => {}).then(task); jobs.set(key, result);
    result.finally(() => { if (jobs.get(key) === result) jobs.delete(key); }).catch(() => {}); return result;
  };
  const prepare = async () => { for (const folder of Object.values(layouts())) await mkdir(folder, { recursive: true }); };
  await prepare();
  const sessionDir = id => { if (!/^[a-z0-9-]{16,64}$/i.test(id)) throw fault('录音编号无效'); return path.join(layouts().cache, 'sessions', id); };
  const session = async id => {
    const dir = sessionDir(id); if (!await exists(path.join(dir, 'session.json'))) throw fault('找不到录音草稿', 404);
    const info = await readJson(path.join(dir, 'session.json'));
    const chunks = (await readdir(dir)).filter(n => /^\d{10}\.chunk$/.test(n)).sort();
    return { ...info, nextIndex: chunks.length, dir, chunks };
  };
  const publicSession = s => ({ id: s.id, name: s.name, created: s.created, nextIndex: s.nextIndex });
  const draftList = async () => {
    const dir = path.join(layouts().cache, 'sessions'); if (!await exists(dir)) return []; const list = [];
    for (const id of await readdir(dir)) {
      if (!/^[a-z0-9-]{16,64}$/i.test(id)) continue;
      let s;
      try { s = await session(id); } catch { continue; }
      if (!s.finished) list.push(publicSession(s));
    }
    return list;
  };
  const readRecord = async id => {
    if (!/^[a-z0-9-]{16,64}$/i.test(id)) throw fault('录音编号无效');
    const file = path.join(layouts().meta, `${id}.json`); if (!await exists(file)) throw fault('找不到录音', 404); return readJson(file);
  };
  const mediaPath = async info => {
    if (path.basename(info.name) !== info.name) throw fault('录音文件名无效'); const file = path.join(layouts().sources, info.name);
    if (!(await lstat(file)).isFile()) throw fault('录音文件无效'); return file;
  };
  const listRecords = async () => {
    if (listing) return listing;
    listing = serial('library', async () => {
      const l = layouts(), records = new Map(), list = [];
      for (const file of await readdir(l.meta)) { if (!/^[a-z0-9-]{16,64}\.json$/i.test(file)) continue; const info = await readJson(path.join(l.meta, file)); records.set(info.name, info); }
      for (const name of await readdir(l.sources)) {
        if (!TAKE.test(name)) continue; const source = path.join(l.sources, name);
        if (!(await lstat(source)).isFile()) continue; let info = records.get(name);
        if (!info) {
          // Repair older containers once; retain their original bytes in project cache.
          const id = digest(name).slice(0, 24), ext = path.extname(name).slice(1), fixed = path.join(l.cache, `${id}-fixed.${ext}`);
          try {
            const origStat = await stat(source);
            await remux(source, fixed, ext, isVideo(name)); const waveform = await analyseAudio(fixed), original = path.join(l.cache, 'originals', name);
            await mkdir(path.dirname(original), { recursive: true }); if (!await exists(original)) await rename(source, original); await rename(fixed, source);
            const details = await stat(source); info = { id, name, created: origStat.mtime.toISOString(), bytes: details.size, video: isVideo(name), ...waveform };
            await atomicJson(path.join(l.meta, `${id}.json`), info);
          } catch (e) {
            await unlink(fixed).catch(() => {});
            console.error(`跳过无法读取的录音 ${name}：${e.message}`);
            continue;
          }
        }
        list.push(info);
      }
      return list.sort((a, b) => b.created.localeCompare(a.created));
    });
    try { return await listing; } finally { listing = null; }
  };
  const finishSession = id => serial(`session:${id}`, async () => serial('library', async () => {
    const s = await session(id), l = layouts(); if (s.finished) return readRecord(id); if (!s.chunks.length) throw fault('尚未录到声音，草稿已保留', 422);
    const raw = path.join(s.dir, `raw.${s.ext}`), handle = await open(raw, 'w');
    try { for (const name of s.chunks) for await (const chunk of createReadStream(path.join(s.dir, name))) await handle.writeFile(chunk); await handle.sync(); } finally { await handle.close(); }
    const fixed = path.join(s.dir, `ready.${s.ext}`); await remux(raw, fixed, s.ext, isVideo(s.name)); const waveform = await analyseAudio(fixed), dest = path.join(l.sources, s.name);
    await rename(fixed, dest); const details = await stat(dest), info = { id, name: s.name, created: s.created, bytes: details.size, video: isVideo(s.name), ...waveform };
    await atomicJson(path.join(l.meta, `${id}.json`), info); await atomicJson(path.join(s.dir, 'session.json'), { id, name: s.name, ext: s.ext, created: s.created, finished: true });
    return info;
  }));
  const server = http.createServer(async (req, res) => {
    tagResponse(res);
    const origin = `http://127.0.0.1:${server.address().port}`;
    const reply = (code, value) => { res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(value)); };
    try {
      let url;
      try { url = new URL(req.url || '/', origin); } catch { throw fault('请求地址无效', 400); }
      if (req.headers.host !== new URL(origin).host) throw fault('访问地址无效', 403);
      if (req.headers.origin && req.headers.origin !== origin) throw fault('请从本机录音页操作', 403);
      // Cookies are shared across localhost ports; each recorder must use its own name.
      const cookieName = `vibecut_recorder_${server.address().port}`;
      if (url.pathname === '/' && url.searchParams.get('key') === token) res.setHeader('Set-Cookie', `${cookieName}=${token}; HttpOnly; SameSite=Strict; Path=/`);
      else if (!(req.headers.cookie || '').split(';').some(c => c.trim() === `${cookieName}=${token}`)) throw fault('请通过录音技能重新打开页面', 403);
      if (req.headers['x-recorder-project'] && req.headers['x-recorder-project'] !== encodeURIComponent(root)) throw fault('录音室已切换到另一作品，请重新打开当前作品的录音页', 409);
      if (req.method === 'GET' && url.pathname === '/api/context') return reply(200, { project: path.basename(root), projectDir: root, version: 3 });
      if (req.method === 'POST' && url.pathname === '/api/context') {
        const data = JSON.parse((await body(req, 16384)).toString()); if (jobs.size || (await draftList()).length) throw fault('还有未保存的录音，请先保存或删除草稿再切换作品', 409);
        if (!path.isAbsolute(data.projectDir)) throw fault('作品目录无效');
        const prevRoot = root;
        root = path.resolve(data.projectDir);
        try { await prepare(); } catch (e) { root = prevRoot; throw e; }
        return reply(200, { project: path.basename(root) });
      }
      if (req.method === 'GET' && url.pathname === '/api/script') {
        // 原样给（不修剪），提词器改完整份写回去；太长的只给前面一段，标 partial，提词器就不让改，免得写回去把后面截掉
        // 还没有稿子的，先给时间轴上口播字幕的字（跟手机稿子页一样），改了才存成稿子
        const { text, from } = await findScript(root) || { text: await captionScript(path.join(root, 'project', '剪辑.otio')), from: '' };
        return reply(200, text.length > SCRIPT_MAX ? { text: text.slice(0, SCRIPT_MAX), from, partial: true } : { text, from, rev: from ? scriptRev(text) : '' });
      }
      // 提词器里改了稿子：存回读出来的那个文件（不是这几个之一就存 project/文案.txt）；稿子在别处改过的不盖，回 409 让人选（script-file.mjs）
      if (req.method === 'POST' && url.pathname === '/api/script') {
        const { text, from, seq, base, by } = JSON.parse((await body(req, 4 * SCRIPT_MAX + 4096)).toString());
        if (typeof text !== 'string' || text.length > SCRIPT_MAX || !Number.isFinite(seq)) throw fault('稿子无效');
        const rel = SCRIPT_FILES.includes(from) ? from : SCRIPT_FILES[0], file = path.join(root, rel);
        const got = await serial('script', () => scripts.save(file, { text, base: String(base || ''), by: String(by || ''), seq }));
        return reply(got.conflict ? 409 : 200, { ...got, from: rel });
      }
      if (req.method === 'GET' && url.pathname === '/api/recordings') return reply(200, { recordings: await listRecords() });
      if (req.method === 'GET' && url.pathname === '/api/sessions') return reply(200, { sessions: await draftList() });
      if (req.method === 'POST' && url.pathname === '/api/sessions') {
        return reply(201, await serial('library', async () => {
          const { mime } = JSON.parse((await body(req, 16384)).toString()), kind = mime?.split(';')[0], ext = mimeExt[kind]; if (!ext) throw fault('不支持此录音格式', 415);
          const id = randomUUID(), created = new Date().toISOString(), name = `${kind.startsWith('video/') ? '口播' : '配音'}-${timestamp()}-${id.slice(0, 6)}.${ext}`, dir = sessionDir(id);
          await mkdir(dir, { recursive: true }); await atomicJson(path.join(dir, 'session.json'), { id, name, ext, created }); return { id, name, created, nextIndex: 0 };
        }));
      }
      const chunkRoute = url.pathname.match(/^\/api\/sessions\/([a-z0-9-]+)\/chunks\/(\d+)$/i);
      if (chunkRoute) lastChunk = Date.now();
      if (req.method === 'PUT' && chunkRoute) {
        const [, id, indexText] = chunkRoute, index = Number(indexText), data = await body(req); if (!data.length) throw fault('录音分块为空');
        return reply(200, await serial(`session:${id}`, async () => {
          const s = await session(id); if (s.finished) throw fault('这条录音已保存', 409); if (!Number.isSafeInteger(index) || index > s.nextIndex) throw fault('录音分块顺序不正确', 409);
          const file = path.join(s.dir, `${String(index).padStart(10, '0')}.chunk`);
          if (index < s.nextIndex) { if (digest(await readFile(file)) !== digest(data)) throw fault('重复分块内容不一致', 409); }
          else { const temp = `${file}.tmp`, handle = await open(temp, 'w'); try { await handle.writeFile(data); await handle.sync(); } finally { await handle.close(); } await renameRetry(temp, file); }
          return { nextIndex: Math.max(s.nextIndex, index + 1) };
        }));
      }
      const finishRoute = url.pathname.match(/^\/api\/sessions\/([a-z0-9-]+)\/finish$/i);
      if (req.method === 'POST' && finishRoute) return reply(200, await finishSession(finishRoute[1]));
      const draftDelete = url.pathname.match(/^\/api\/sessions\/([a-z0-9-]+)$/i);
      if (req.method === 'DELETE' && draftDelete) return reply(200, await serial(`session:${draftDelete[1]}`, async () => {
        const s = await session(draftDelete[1]); if (s.finished) throw fault('这条录音已保存，请在录音列表删除', 409);
        await rename(s.dir, path.join(layouts().trash, `draft-${s.id}`)); return { deleted: true };
      }));
      const recordRoute = url.pathname.match(/^\/api\/recordings\/([a-z0-9-]+)$/i);
      if (req.method === 'DELETE' && recordRoute) return reply(200, await serial('library', async () => {
        const info = await readRecord(recordRoute[1]), file = await mediaPath(info), l = layouts(), dir = path.join(l.trash, info.id); await mkdir(dir, { recursive: true });
        await atomicJson(path.join(dir, 'record.json'), { ...info, deletedAt: new Date().toISOString() }); await rename(file, path.join(dir, info.name));
        await rename(path.join(l.meta, `${info.id}.json`), path.join(dir, 'metadata.json')); return { deleted: true, id: info.id };
      }));
      if (req.method === 'GET' && url.pathname === '/api/trash') {
        const list = [], l = layouts();
        for (const id of await readdir(l.trash)) {
          const dir = path.join(l.trash, id);
          if (id.startsWith('draft-') && await exists(path.join(dir, 'session.json'))) { const s = await readJson(path.join(dir, 'session.json')); list.push({ id, name: s.name, draft: true }); }
          else if (await exists(path.join(dir, 'record.json'))) { const s = await readJson(path.join(dir, 'record.json')); list.push({ id, name: s.name, deletedAt: s.deletedAt }); }
        }
        return reply(200, { recordings: list });
      }
      const restore = url.pathname.match(/^\/api\/trash\/([a-z0-9-]+)\/restore$/i);
      if (req.method === 'POST' && restore) return reply(200, await serial('library', async () => {
        const id = restore[1], l = layouts(); if (!/^[a-z0-9-]{16,70}$/i.test(id)) throw fault('录音编号无效'); const dir = path.join(l.trash, id);
        if (id.startsWith('draft-')) { const s = await readJson(path.join(dir, 'session.json')); if (await exists(sessionDir(s.id))) throw fault('同名草稿已经存在', 409); await rename(dir, sessionDir(s.id)); return { restored: true }; }
        const info = await readJson(path.join(dir, 'record.json')); if (await exists(path.join(l.sources, info.name))) throw fault('同名录音已经存在', 409);
        await rename(path.join(dir, info.name), path.join(l.sources, info.name)); await rename(path.join(dir, 'metadata.json'), path.join(l.meta, `${id}.json`));
        await rename(path.join(dir, 'record.json'), path.join(dir, 'restored.json')); return { restored: true };
      }));
      const audio = url.pathname.match(/^\/audio\/([a-z0-9-]+)$/i);
      if ((req.method === 'GET' || req.method === 'HEAD') && audio) {
        const info = await readRecord(audio[1]), file = await mediaPath(info), { size } = await stat(file), headers = { 'Content-Type': audioMime(info.name), 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-store' };
        if (url.searchParams.has('download')) headers['Content-Disposition'] = `attachment; filename="recording${path.extname(info.name)}"; filename*=UTF-8''${encodeURIComponent(info.name)}`;
        let start = 0, end = size - 1, code = 200;
        if (req.headers.range) {
          const m = req.headers.range.match(/^bytes=(\d*)-(\d*)$/); if (!m || (!m[1] && !m[2])) { res.writeHead(416, { 'Content-Range': `bytes */${size}` }); return res.end(); }
          if (!m[1]) start = Math.max(0, size - Number(m[2])); else { start = Number(m[1]); if (m[2]) end = Math.min(end, Number(m[2])); }
          if (start > end || start >= size || !Number.isSafeInteger(start) || !Number.isSafeInteger(end)) { res.writeHead(416, { 'Content-Range': `bytes */${size}` }); return res.end(); }
          code = 206; headers['Content-Range'] = `bytes ${start}-${end}/${size}`;
        }
        headers['Content-Length'] = end - start + 1; res.writeHead(code, headers); if (req.method === 'HEAD') return res.end();
        return await pipeline(createReadStream(file, { start, end }), res);
      }
      const asset = { '/': 'index.html', '/app.js': 'app.js', '/swipe.js': 'swipe.js', '/tone.js': 'tone.js', '/style.css': 'style.css', '/loading.css': 'loading.css' }[url.pathname]; if (req.method !== 'GET' || !asset) throw fault('找不到页面', 404);
      const type = asset.endsWith('.html') ? 'text/html' : asset.endsWith('.js') ? 'text/javascript' : asset.endsWith('.svg') ? 'image/svg+xml' : 'text/css';
      res.writeHead(200, { 'Content-Type': `${type}; charset=utf-8`, 'Cache-Control': 'no-store', 'Permissions-Policy': 'microphone=(self), camera=(self)', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': `default-src 'self'; script-src 'self'; style-src 'self'; media-src 'self' blob:; connect-src 'self'; frame-ancestors ${frameAncestors}` }); res.end(await readFile(path.join(webDir, asset)));
    } catch (error) {
      // 自己抛的带 status，话是写给人看的；别的只进日志
      if (!error.status) console.error('录音室出错：', error);
      if (!res.headersSent) reply(error.status || 500, { error: error.status ? error.message : '没做成，稍后再试' }); else res.destroy();
    }
  });
  server.recording = () => jobs.size > 0 || Date.now() - lastChunk < 5000;   // 正录着（录的时候一秒来一段）或正在存
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, '127.0.0.1', resolve); }); return server;
}
