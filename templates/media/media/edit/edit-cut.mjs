// 剪辑页右栏的编辑器：FableCut 的网页部分（cut/vendor/fablecut，原样不改），工程和素材都在剪辑后台。
// 这里只做三件事：把编辑器页面和它的文件发出去；替它向剪辑后台取这一条的当前版本、取素材；
// 把它改出来的东西（一组片段操作）交给剪辑后台，由剪辑后台校验后存成一个新版本（不可变版本，见 SKILL.md「剪辑页」）。
// 剪辑后台的地址和口令只在服务端用，不进网页。
import { mkdir, mkdtemp, readdir, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { Readable } from 'node:stream';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { fromOtio } from '../../../vibecut/engine/core/otio.mjs';
import { cleanDeliverables, cleanPlan, FINAL_COVERS, updateDeliverables } from '../../../vibecut/engine/serve.mjs';
import { SCRIPT_FILES, createScriptFiles, findScript, scriptRev } from '../../../vibecut/src/script-file.mjs';
import { renameRetry, withFileLock } from '../lib/portable.mjs';
import { findMainRoot, shortName } from '../common/paths.mjs';
import { LOADING_CSS, loading, loadingInline } from '../common/loading.mjs';

const here = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf', '.otf': 'font/otf', '.wasm': 'application/wasm',
  '.mp3': 'audio/mpeg', '.webm': 'video/webm', '.gif': 'image/gif', '.aac': 'audio/aac', '.flac': 'audio/flac', '.wav': 'audio/wav', '.m4a': 'audio/mp4', '.ogg': 'audio/ogg', '.md': 'text/plain; charset=utf-8' };
// 交给剪辑后台的操作只用这三种：片段整段换掉（先删后加）就够表达编辑器里的任何片段改动，外加工程的几项设置
export const CUT_OPS = new Set(['addClip', 'removeClip', 'setProject']);
// 手机端判定：显式 ?phone=1 或手机 UA / Client Hints（绝不误伤 Mac 桌面端窄窗口）
export const isMobileReq = (req, url) =>
  url?.searchParams?.get('phone') === '1' ||
  req?.headers?.['sec-ch-ua-mobile'] === '?1' ||
  /Android|iPhone|iPod|Mobile/i.test(String(req?.headers?.['user-agent'] || ''));
const PAGE_HEAD = '<script src="/edit/cut/web/boot.js"></script>';

// 录音室是剪辑后台里自己写的那个（templates/vibecut/scripts/voice-recorder.mjs，固定 127.0.0.1:64979）：把它切到这个项目的目录，回带口令的地址。
// 别的项目有没存完的录音时它不让切，报的话给页面（recorderSaid）。
const RECORDER = path.resolve(here, '..', '..', 'vibecut', 'scripts', 'voice-recorder.mjs');
const SCRIPT_MAX = 200000;
const CUE_MAX = 200;
const CUE_NOTE_MAX = 500;
const normalizeCues = list => {
  if (!Array.isArray(list)) return [];
  const clean = [];
  for (const item of list.slice(0, CUE_MAX)) {
    if (!item || typeof item !== 'object') continue;
    const note = String(item.note ?? '').trim().slice(0, CUE_NOTE_MAX);
    const m = item.media && typeof item.media === 'object' ? item.media : null;
    const mName = m ? String(m.name ?? '').trim().slice(0, 200) : '';
    const mKind = m && ['image', 'video', 'audio', 'other'].includes(m.kind) ? m.kind : 'image';
    const mUrl = m && typeof m.url === 'string' && m.url.startsWith('/edit/cut/file/') ? m.url : '';
    if (!mName && !note) continue;
    const rawTime = Number(item.time);
    const hasTime = item.time != null && item.time !== '' && Number.isFinite(rawTime) && rawTime >= 0;
    const src = item.source === 'timeline' || item.source === 'transcript' || item.source === 'script' ? item.source : '';
    clean.push({
      id: String(item.id || `cue-${clean.length + 1}`).slice(0, 48),
      offset: Math.max(0, Math.min(SCRIPT_MAX, Math.round(Number(item.offset) || 0))),
      ...(hasTime ? { time: Math.round(rawTime * 100) / 100 } : {}),
      ...(src ? { source: src } : {}),
      before: String(item.before ?? '').slice(-24),
      after: String(item.after ?? '').slice(0, 24),
      ...(mName ? { media: { name: mName, kind: mKind, ...(mUrl ? { url: mUrl } : {}) } } : {}),
      ...(note ? { note } : {}),
    });
  }
  return clean;
};
const cuesRev = list => (list.length ? createHash('sha1').update(JSON.stringify(list)).digest('hex').slice(0, 16) : '');
async function readCuesFile(file) {
  let raw;
  try { raw = await readFile(file, 'utf8'); }
  catch (e) { if (e.code === 'ENOENT') return { cues: [], rev: '' }; throw e; }
  const j = JSON.parse(raw);
  if (!j || typeof j !== 'object' || !Array.isArray(j.cues)) throw new Error('invalid cues file');
  const cues = normalizeCues(j.cues);
  return { cues, rev: cuesRev(cues) };
}
const recorderOf = async () => RECORDER;
const openRecorder = async dir => {
  const script = await recorderOf(dir);
  return new Promise((done, fail) => execFile(process.execPath, [script, 'start', '--project-dir', dir], { timeout: 20000, env: { ...process.env, CUPCAT_MAIN_ROOT: findMainRoot() } }, (error, out, err) => {
    const url = /录音页面：(http:\/\/127\.0\.0\.1:\d+\/\S*)/.exec(String(out || ''))?.[1];
    if (url) done(url); else if (/Cannot find module|ERR_MODULE_NOT_FOUND/.test(String(err || '') + (error?.message || ''))) fail(new Error('录音室没找到，请检查剪辑模板是否装好')); else fail(new Error((String(err || '').trim().split('\n').filter(l => /Error|错误|：/.test(l)).at(-1) || '录音室没开起来').replace(/^.*Error:\s*/, '').slice(0, 200)));
  }));
};
// 录音室没开成的那句话按界面语言给；没一个汉字的是程序的英文原文，不给
const recorderSaid = (text, lang) => (lang === 'en' ? (/未保存的录音/.test(text) ? 'There is an unsaved recording. Save or delete the draft before switching projects' : 'The recording room didn’t open. Try again later') : /[㐀-鿿]/.test(text) ? text : '录音室没开起来');
// 加进项目的文件：剪辑后台认的那几种，一个最大 8 GB
const IMPORT_EXT = new Set(['.mp4', '.mov', '.m4v', '.webm', '.mkv', '.mp3', '.wav', '.m4a', '.aac', '.png', '.jpg', '.jpeg', '.webp']);
const IMPORT_MAX = 8 * 1024 ** 3;
export function createEditCut({ vibecutFor, dirFor = async () => null, versions = async () => [], sendFile, fileThumb = async () => null, streams = null, tools = null, recorder = openRecorder, sendToChat = null, fetchImpl = fetch, vendorDir = path.join(here, 'cut/vendor/fablecut'), webDir = path.join(here, 'cut') }) {
  // 手机改稿：同一个文件排队写，记住写到第几次（seq）
  const scripts = createScriptFiles();
  // 只在 vendorDir / webDir 里面的文件
  const inside = (dir, rel) => { const file = path.resolve(dir, rel); return file.startsWith(dir + path.sep) ? file : null; };
  const call = async (hit, api, init = {}) => {
    const r = await fetchImpl(`${hit.origin}/api/${api}`, { ...init, headers: { Authorization: `Bearer ${hit.token}`, ...(init.body ? { 'Content-Type': 'application/json' } : {}) }, signal: AbortSignal.timeout(init.wait || 8000) });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw Object.assign(new Error(data.error || `剪辑后台回 ${r.status}`), { status: r.status });
    return data;
  };
  const latest = async hit => {
    const p = (await call(hit, 'projects')).find(x => x.id === hit.project);
    if (!p) throw Object.assign(new Error('剪辑后台里没有这个项目'), { status: 404 });
    return p.latest;
  };
  // 一个视频的几个版本（横屏、竖屏……）：剪辑后台项目设置里的 reviewVariants，一个版本指着一个版本号，右栏一个版本一个标签。
  // 没有就只有一个，跟着最新版本走
  const settingsOf = hit => call(hit, `projects/${encodeURIComponent(hit.project)}/settings`);
  const variantsOf = async hit => { const v = (await settingsOf(hit)).reviewVariants; return Array.isArray(v?.variants) ? v : null; };
  // 这个标签现在该看哪个版本号
  const head = async (hit, variant) => { if (variant) { const v = (await variantsOf(hit))?.variants.find(x => x.id === variant); if (v && Number.isInteger(v.revision)) return v.revision; } return latest(hit); };

  // —— 右栏除了视频的几个版本，还有「发布」（每条都有），和 Agent 按需要加的标签（比如 HTML 动画实时播放）——
  // 都读项目目录里剪辑后台的交付清单 project/deliverables.json：covers（名字、图片路径）、copy（名字、正文）、tags（标签），
  // 加上 views（Agent 写的：名字、type、路径；type 是 html / video / image）。没有清单时封面只认 final/ 里固定名字的图（封面.png 或三种比例），
  // 文案找库里这个项目的发布记录：标题和各平台的文字。
  const VIEW_TYPES = new Set(['html', 'video', 'image']);
  async function manifest(id) {
    const where = await dirFor(id);
    if (!where) return null;
    let m = {};
    try { m = JSON.parse(await readFile(path.join(where.dir, 'project', 'deliverables.json'), 'utf8')) || {}; } catch { m = {}; }
    const clean = x => String(x ?? '').trim();
    const got = cleanDeliverables(m), covers = got.covers, copy = got.copy, views = got.views.filter(v => VIEW_TYPES.has(v.type));
    let tags = got.tags;
    // 没有清单：只认 final/ 里固定名字的封面，不去 drafts/ 里翻（那里是候选旧稿）
    // 规范见 templates/vibecut/SKILL.md「项目和目录」
    if (!covers.length) for (const [name, file] of FINAL_COVERS) {
      try { if ((await stat(path.join(where.dir, 'final', file))).isFile()) covers.push({ name, path: `final/${file}` }); } catch { /* 没有这一张 */ }
    }
    if (!copy.length) {
      const seen = new Set();
      const add = (name, text) => { text = clean(text); if (text && !seen.has(text)) { seen.add(text); copy.push({ name, text }); } };
      for (const r of (await where.records?.()) || []) {
        add(r.target ? `${r.target} 标题` : '标题', r.title);
        const d = r.data || {};
        add('标题', d.title);
        for (const [k, v] of Object.entries(d.platforms && typeof d.platforms === 'object' && !Array.isArray(d.platforms) ? d.platforms : {})) {
          for (const f of ['title', 'text', 'desc', 'description']) if (typeof v?.[f] === 'string') add(`${k} ${f}`, v[f]);
          if (Array.isArray(v?.tags) && !tags.length) tags = [...new Set(v.tags.map(clean).filter(Boolean))];
        }
        for (const f of ['text', 'desc', 'description']) if (typeof d[f] === 'string') add(r.target ? `${r.target} ${f}` : f, d[f]);
      }
    }
    const stampedCovers = await Promise.all(covers.map(async c => {
      const info = await stat(path.join(where.dir, c.path)).catch(() => null);
      return { ...c, v: info?.isFile() ? `${Math.round(info.mtimeMs)}-${info.size}` : '' };
    }));
    return { dir: where.dir, covers: stampedCovers, copy, views, tags, plan: cleanPlan(m.plan) };
  }
  // 项目目录里的一个文件（不许出目录、不许点开头的）
  async function inProject(dir, rel) {
    if (!rel || rel.includes('\\') || rel.split(/[\\/]/).some(x => !x || x.startsWith('.'))) return null;
    try { const root = await realpath(dir), file = await realpath(path.join(dir, rel)); return file.startsWith(root + path.sep) ? file : null; } catch { return null; }
  }
  const esc = t => String(t).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  // 字幕轨（role: captions）上的字，按时间连起来；以及带精确时间戳的逐句列表
  const captionSegments = p => {
    const fps = Number(p?.fps) > 0 ? Number(p.fps) : 30;
    return (p?.tracks || []).filter(t => t.role === 'captions' && !t.hidden)
      .flatMap(t => t.items.filter(c => c.enabled !== false && c.kind === 'text'))
      .sort((a, b) => a.start - b.start)
      .map(c => ({
        start: Math.max(0, Math.round((Number(c.start) / fps) * 100) / 100),
        end: Math.max(0, Math.round(((Number(c.start) + Number(c.duration || 0)) / fps) * 100) / 100),
        text: String(c.props?.text || '').trim(),
      })).filter(s => s.text);
  };
  const captionText = p => captionSegments(p).map(s => s.text).join('\n');
  // 下面两张手机页（剪辑预览、录音）全屏铺进屏幕挖孔区时按 --safe-* 让开（脚本照外壳发来的写，不全屏时是 0）：
  // 顶上和两边 body 让，底下由最下面那块自己让；底色和页面不同的条两边伸到屏幕边。页面样式里不写中文注释，会跟着发给英文界面
  // 手机端「剪辑」页（/edit/cut/film）：预览播放器贴顶，操作栏紧随其后；「素材」列工程用的素材、能从手机导入
  const themeVars = tone => {
    const light = '--bg:#fff;--ink:#14151a;--mute:#7b7f8c;--line:#e7e8ec;--wash:#f4f5f7;--honey:#f5b92e;--honey-ink:#8a5600;--rec:#e5342b;--saved:#24724e;';
    const dark = '--bg:#16171c;--ink:#eceef3;--mute:#9a9cab;--line:#2a2c35;--wash:#22242c;--honey:#f5b92e;--honey-ink:#f5b92e;--rec:#ef4444;--saved:#81c9a3;';
    // 开着的时候外壳换了深浅色：页面收到就写 data-tone（cut/film.js）
    const forced = `:root[data-tone=dark]{${dark}color-scheme:dark}:root[data-tone=light]{${light}color-scheme:light}`;
    if (tone === 'dark') return `:root{${dark}color-scheme:dark}${forced}`;
    if (tone === 'light') return `:root{${light}color-scheme:light}${forced}`;
    return `:root{${light}color-scheme:light dark}@media(prefers-color-scheme:dark){:root{${dark}}}${forced}`;
  };
  const film = tone => `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>预览</title><script src="/lang-en.js"></script><script src="/lang.js"></script>
<style>${themeVars(tone)}*{box-sizing:border-box}html,body{margin:0;min-height:100%;background:var(--bg);color:var(--ink);font:15px/1.5 -apple-system,system-ui,"PingFang SC",sans-serif}
body{display:flex;flex-direction:column;height:100dvh;padding:var(--safe-top, 0px) var(--safe-right, 0px) 0 var(--safe-left, 0px)}[hidden]{display:none!important}
#cards{display:flex;padding:4px 14px 0;border-bottom:1px solid var(--line);flex:none}
#cards button{flex:1;border:0;border-bottom:2px solid transparent;background:none;color:var(--mute);font:inherit;font-size:14.5px;padding:8px 0;cursor:pointer;white-space:nowrap}
#cards button[aria-selected="true"]{color:var(--ink);border-bottom-color:var(--honey);font-weight:600}
#assets{flex:1;overflow:auto;min-height:0;padding-bottom:var(--safe-bottom, 0px)}
.a-head{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:12px 16px;border-bottom:1px solid var(--line)}
.a-head span{flex:1;min-width:0;color:var(--mute);font-size:13.5px}
#import-other{border:0;background:none;color:var(--ink);font:inherit;font-size:13.5px;padding:6px 0;cursor:pointer;flex:none;white-space:nowrap}#import-other:active{opacity:.6}
#import,#export{border:0;border-radius:99px;background:var(--honey);color:#14151a;font:inherit;font-size:13.5px;font-weight:600;padding:6px 14px;cursor:pointer;flex:none;white-space:nowrap}
#import:disabled,#export:disabled{opacity:.6;cursor:default}
#a-list{overflow:hidden}
.a-row{display:flex;align-items:center;gap:12px;padding:10px 16px;border-bottom:1px solid var(--line)}
.a-ico{position:relative;width:48px;height:48px;flex:none;background:var(--wash);display:flex;align-items:center;justify-content:center;color:var(--mute);font-size:11.5px;white-space:nowrap;border-radius:6px;overflow:hidden}
.a-ico img,.a-ico video{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;pointer-events:none}
.a-detail{white-space:nowrap}.a-detail:not(:empty)::before{content:" · "}
.a-upsum{padding:10px 16px;border-bottom:1px solid var(--line);font-size:13px;color:var(--ink)}
.a-upsum .a-bar{margin-top:6px}
.a-text{flex:1;min-width:0}
.a-name{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.a-meta{font-size:12.5px;color:var(--mute)}
.a-badge{flex:none;font-size:12px;color:var(--mute);white-space:nowrap}
.a-badge.on{color:var(--honey-ink)}
.a-act{flex:none;border:0;background:none;color:var(--ink);font:inherit;font-size:13.5px;padding:10px 6px;cursor:pointer;white-space:nowrap}
.a-act:disabled{opacity:.6;cursor:default}.a-del{color:var(--rec)}
.a-bar{height:3px;background:var(--line);margin-top:6px}.a-bar i{display:block;height:100%;background:var(--honey);width:0}
.a-empty{padding:32px 16px;text-align:center;color:var(--mute)}
body:not(.assets) #assets{display:none!important}
body:not(.publish) #publish{display:none!important}
body.assets .stage,body.assets .bar,body.publish .stage,body.publish .bar,body.publish #vtabs{display:none!important}
#publish{flex:1;overflow-y:auto;overflow-x:hidden;min-height:0;padding:12px 16px calc(20px + max(env(safe-area-inset-bottom, 0px), var(--safe-bottom, 0px)))}
.p-state{display:flex;align-items:center;justify-content:space-between;gap:8px;min-height:22px;margin-bottom:8px;font-size:12.5px;color:var(--mute)}
.p-state[data-kind="saved"]{color:var(--saved)}.p-state[data-kind="err"]{color:var(--rec)}
.p-sec{margin-bottom:18px;padding-bottom:16px;border-bottom:1px solid var(--line)}
.p-sec:last-child{margin-bottom:0;padding-bottom:0;border-bottom:0}
.p-head{display:flex;align-items:center;justify-content:space-between;gap:8px;margin:0 0 10px}
.p-head h2{margin:0;font-size:13.5px;font-weight:600;color:var(--mute)}
.p-none{margin:0;color:var(--mute);font-size:13.5px}
.p-covers{display:grid;grid-template-columns:repeat(auto-fill,minmax(130px,1fr));gap:10px}
.p-cover{margin:0;border:1px solid var(--line);border-radius:10px;overflow:hidden;background:var(--wash);cursor:pointer;display:flex;flex-direction:column}
.p-cover img{display:block;width:100%;aspect-ratio:4/3;object-fit:contain;background:var(--wash)}
.p-cover figcaption{padding:6px 8px;font-size:12px;color:var(--mute);text-align:center;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.p-field{display:flex;align-items:center;gap:8px;margin-bottom:10px}
.p-field:last-child{margin-bottom:0}
.p-input{flex:1;min-width:0;width:100%;border:1px solid var(--line);border-radius:10px;background:var(--wash);color:var(--ink);font:inherit;font-size:14.5px;padding:9px 12px;outline:0}
.p-input:focus{border-color:var(--honey);background:var(--bg)}
.p-input-title{font-weight:600}
.p-cp{flex:none;border:1px solid var(--line);border-radius:99px;background:var(--bg);color:var(--ink);font:inherit;font-size:12.5px;padding:5px 12px;cursor:pointer;white-space:nowrap}
.p-cp:active{opacity:.65}
.p-cp[data-done="1"]{background:var(--honey);border-color:var(--honey);color:#14151a;font-weight:600}
.p-block{position:relative;padding:10px 66px 10px 12px;border-radius:10px;background:var(--wash);margin-bottom:10px}
.p-block h3{margin:0 0 3px;font-size:12.5px;font-weight:600;color:var(--mute)}
.p-block p{margin:0;font-size:14px;white-space:pre-wrap;word-break:break-word;user-select:text}
.p-block .p-cp{position:absolute;top:8px;right:8px}
.p-tags{display:flex;flex-wrap:wrap;gap:8px;align-items:center}
.p-tag{display:inline-flex;align-items:center;gap:4px;max-width:100%;padding:4px 6px 4px 10px;border-radius:99px;border:1px solid var(--honey);background:var(--bg);font-size:13.5px}
.p-tag-text{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.p-tag-x{border:0;background:none;color:var(--mute);font:inherit;font-size:15px;line-height:1;padding:0 4px;cursor:pointer;white-space:nowrap}
.p-tag-add{border:1px dashed var(--line);border-radius:99px;background:var(--wash);color:var(--ink);font:inherit;font-size:14px;padding:4px 12px;cursor:pointer;white-space:nowrap}
.p-tag-input{width:120px;max-width:100%;border:1px solid var(--honey);border-radius:99px;background:var(--bg);color:var(--ink);font:inherit;font-size:13.5px;padding:4px 10px;outline:0}
.p-at-row{display:flex;align-items:center;gap:8px;margin-bottom:10px}
.p-at{flex:1;min-width:0;border:1px solid var(--line);border-radius:10px;background:var(--wash);color:var(--ink);font:inherit;font-size:14px;padding:8px 10px}
.p-platforms{display:flex;flex-wrap:wrap;gap:8px}
.p-plat{border:1px solid var(--line);border-radius:99px;background:var(--bg);color:var(--mute);font:inherit;font-size:13px;padding:6px 12px;cursor:pointer;white-space:nowrap}
.p-plat[aria-pressed="true"]{border-color:var(--honey);background:var(--honey);color:#14151a;font-weight:600}
.p-plat:active{opacity:.7}
.p-status{margin-top:12px;padding:10px 12px;border-radius:10px;background:var(--wash);display:flex;flex-direction:column;gap:8px}
.p-left{margin:0;font-size:13px;color:var(--ink);font-weight:500}
.p-st-row{display:flex;align-items:center;gap:8px;font-size:13px}
.p-st-row b{font-weight:600;white-space:nowrap}
.p-st-row time{flex:1;min-width:0;color:var(--mute);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.p-st{flex:none;padding:2px 8px;border-radius:99px;font-size:12px;background:var(--bg);border:1px solid var(--honey);color:var(--honey-ink);white-space:nowrap}
.p-st.out{border-color:var(--saved);color:var(--saved)}
#pub-viewer{inset:var(--safe-top, 0px) var(--safe-right, 0px) var(--safe-bottom, 0px) var(--safe-left, 0px);margin:auto;padding:0;border:0;border-radius:12px;max-width:calc(100vw - 24px - var(--safe-left, 0px) - var(--safe-right, 0px));max-height:calc(100dvh - 40px - var(--safe-top, 0px) - var(--safe-bottom, 0px));background:var(--bg);color:var(--ink);overflow:hidden}
#pub-viewer::backdrop{background:rgba(0,0,0,.72)}
.pv-head{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:10px 14px;border-bottom:1px solid var(--line)}
.pv-head h3{margin:0;font-size:14px;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.pv-close{border:0;background:none;color:var(--ink);font-size:20px;line-height:1;padding:4px 8px;cursor:pointer;white-space:nowrap}
.pv-body{padding:10px;display:flex;align-items:center;justify-content:center;background:#000}
.pv-body img{display:block;max-width:100%;max-height:calc(100dvh - 110px - var(--safe-top, 0px) - var(--safe-bottom, 0px));object-fit:contain}
#vtabs{display:flex;gap:8px;padding:10px 14px;overflow-x:auto;border-bottom:1px solid var(--line);flex:none}
#vtabs button{flex:none;border:1px solid var(--line);border-radius:99px;background:var(--bg);color:var(--mute);font:inherit;font-size:13.5px;padding:5px 14px;cursor:pointer}
#vtabs button[aria-selected="true"]{border-color:var(--honey);color:var(--honey-ink);font-weight:600}
.stage{position:relative;display:flex;flex-direction:column;min-height:0;background:#000;margin:0 calc(0px - var(--safe-right, 0px)) 0 calc(0px - var(--safe-left, 0px));padding:0 var(--safe-right, 0px) 0 var(--safe-left, 0px)}
#buf{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:12px;background:rgba(0,0,0,.5);color:#fff;font-size:14px;text-align:center;padding:0 24px;pointer-events:none}
#buf .cb-loading{min-height:0}#buf .cb-loading::before{width:40px;height:40px}
.buf-bar{width:min(220px,70%);height:4px;border-radius:99px;background:rgba(255,255,255,.24);overflow:hidden}
.buf-bar i,.v-buf i{display:block;height:100%;background:var(--honey);width:0;transition:width .18s linear}
.buf-bar.indet i,.dl-box .a-bar.indet i{width:38%;animation:cb-slide 1.2s ease-in-out infinite}
@keyframes cb-slide{0%{transform:translateX(-110%)}100%{transform:translateX(280%)}}
.v-buf{position:absolute;left:0;right:0;bottom:0;height:3px;background:rgba(255,255,255,.16);pointer-events:none;overflow:hidden}
.dl-box{padding:0 16px 10px;flex:none}
.dl-head{display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:12.5px;color:var(--mute)}
.dl-head span{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dl-head .a-act{padding:2px 6px;font-size:12.5px}
.dl-box .a-bar{margin-top:5px;border-radius:99px;overflow:hidden}
body.assets .dl-box,body.publish .dl-box{display:none!important}
video{display:block;width:100%;height:auto;max-height:calc(60dvh - var(--safe-top, 0px));min-height:0;object-fit:contain;object-position:top center}
video:fullscreen{max-height:none;object-position:center}
.bar{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:10px 16px;border-top:1px solid var(--line);flex:none}
#note{color:var(--mute);font-size:13.5px;min-width:0;flex:1}
#export-why{margin:0;padding:0 16px 10px;color:var(--rec);font-size:13px;flex:none}body.assets #export-why,body.publish #export-why{display:none}
#cues-panel{flex:1;min-height:0;display:flex;flex-direction:column;border-top:1px solid var(--line);overflow:hidden}
body.assets #cues-panel,body.publish #cues-panel,body.empty #cues-panel{display:none!important}
.tl-bar{flex:none;display:flex;align-items:center;gap:10px;padding:8px 16px 6px;background:var(--bg);border-bottom:1px solid var(--line)}
.tl-clock{flex:none;font:600 11.5px/1 ui-monospace,SFMono-Regular,Menlo,monospace;color:var(--mute);min-width:3.2em;user-select:none}.tl-clock.r{text-align:right}
.tl-track{flex:1;min-width:0;height:28px;position:relative;display:flex;align-items:center;cursor:pointer;touch-action:none}
.tl-rail{width:100%;height:6px;border-radius:99px;background:var(--line);position:relative;overflow:hidden}
.tl-prog{position:absolute;left:0;top:0;bottom:0;width:0;background:var(--honey);border-radius:99px}
.tl-head{position:absolute;top:50%;left:0;width:13px;height:13px;border-radius:50%;background:var(--ink);border:2.5px solid var(--bg);box-shadow:0 1px 4px rgba(0,0,0,.3);transform:translate(-50%,-50%);pointer-events:none;z-index:2}
.tl-pins{position:absolute;inset:0;pointer-events:none;z-index:3}
.tl-pin{position:absolute;top:50%;width:16px;height:24px;border:0;background:transparent;padding:0;transform:translate(-50%,-50%);cursor:pointer;pointer-events:auto;display:flex;align-items:center;justify-content:center}
.tl-pin::after{content:"";width:9px;height:9px;border-radius:50%;background:var(--honey);border:2px solid var(--bg);box-shadow:0 0 0 1.5px var(--honey-ink);transition:transform .12s}
.tl-pin.active::after{transform:scale(1.3);background:var(--honey-ink)}
.cues-head{flex:none;display:flex;align-items:center;justify-content:space-between;gap:8px;padding:7px 14px;border-bottom:1px solid var(--line);background:var(--wash)}
.cues-title{font-size:12.5px;font-weight:600;color:var(--mute);white-space:nowrap}
.cues-acts{display:flex;align-items:center;gap:6px;flex:none}
#cue-mark{border:1px solid var(--honey);border-radius:99px;background:var(--bg);color:var(--honey-ink);font:inherit;font-size:12.5px;font-weight:600;padding:4px 11px;cursor:pointer;white-space:nowrap;flex:none}#cue-mark:active:not(:disabled){opacity:.7}#cue-mark:disabled{opacity:.5;cursor:default}
#cue-send{border:0;border-radius:99px;background:var(--honey);color:#14151a;font:inherit;font-size:12.5px;font-weight:600;padding:5px 12px;cursor:pointer;white-space:nowrap;flex:none}#cue-send:active:not(:disabled){opacity:.7}#cue-send:disabled{opacity:.55;cursor:default}
#cues-list{flex:1;min-height:0;overflow-y:auto;padding:8px 12px calc(16px + max(env(safe-area-inset-bottom, 0px), var(--safe-bottom, 0px)));display:flex;flex-direction:column;gap:8px}
.cues-empty{margin:auto;padding:18px 12px;text-align:center;color:var(--mute);font-size:13px;line-height:1.5}
.cue-row{display:flex;align-items:center;gap:10px;padding:8px 10px;border:1px solid var(--line);border-radius:10px;background:var(--bg);transition:border-color .12s,background .12s}
.cue-row.active{border-color:var(--honey);background:color-mix(in srgb,var(--honey) 10%,var(--bg))}
.cue-time{flex:none;border:1px solid var(--line);border-radius:8px;background:var(--wash);color:var(--ink);font:600 12.5px/1 ui-monospace,SFMono-Regular,Menlo,monospace;padding:7px 8px;cursor:pointer;white-space:nowrap}.cue-time:active{opacity:.7}
.cue-row.active .cue-time{border-color:var(--honey);background:var(--honey);color:#14151a}
.cue-main{flex:1;min-width:0;border:0;background:none;color:inherit;font:inherit;padding:0;text-align:left;cursor:pointer;display:flex;align-items:center;gap:10px}
.cue-thumb{flex:none;width:44px;height:34px;border-radius:6px;background:var(--wash);overflow:hidden;display:flex;align-items:center;justify-content:center;font-size:11px;color:var(--mute)}
.cue-thumb img{width:100%;height:100%;object-fit:cover;display:block}
.cue-info{flex:1;min-width:0;display:flex;flex-direction:column;gap:2px}
.cue-note{font-size:13.5px;color:var(--ink);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.cue-sub{font-size:12px;color:var(--mute);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.cue-backdrop{position:fixed;inset:0;background:rgba(0,0,0,.45);z-index:40;display:flex;align-items:flex-end;justify-content:center}
.cue-sheet{width:100%;max-width:520px;max-height:84dvh;background:var(--bg);color:var(--ink);border-radius:16px 16px 0 0;display:flex;flex-direction:column;overflow:hidden;padding-bottom:max(env(safe-area-inset-bottom, 0px), var(--safe-bottom, 0px));box-shadow:0 -4px 24px rgba(0,0,0,.25)}
.cue-sheet-head{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:12px 16px;border-bottom:1px solid var(--line)}
.cue-sheet-head h2{margin:0;font-size:15px;font-weight:700}
.cue-ctx{margin:0;padding:8px 16px;font-size:12.5px;color:var(--mute);background:var(--wash);border-bottom:1px solid var(--line);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.cue-ctx b{color:var(--honey-ink);margin-right:6px;font-family:ui-monospace,SFMono-Regular,Menlo,monospace}
.cue-sheet-body{flex:1;min-height:0;overflow-y:auto;padding:12px 16px;display:flex;flex-direction:column;gap:12px}
.cue-sec-title{margin:0 0 6px;font-size:12.5px;font-weight:600;color:var(--mute)}
.cue-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(78px,1fr));gap:8px}
.cue-pick{border:1.5px solid var(--line);border-radius:8px;background:var(--wash);padding:0;overflow:hidden;cursor:pointer;display:flex;flex-direction:column;text-align:left;color:var(--ink)}
.cue-pick[aria-pressed="true"]{border-color:var(--honey);box-shadow:0 0 0 1.5px var(--honey)}
.cue-pick-img{width:100%;aspect-ratio:4/3;background:var(--bg);display:flex;align-items:center;justify-content:center;font-size:11px;color:var(--mute);overflow:hidden}
.cue-pick-img img{width:100%;height:100%;object-fit:cover;display:block}
.cue-pick-name{padding:4px 5px;font-size:11px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.cue-empty{margin:0;font-size:12.5px;color:var(--mute);padding:10px 12px;border-radius:8px;background:var(--wash);display:flex;align-items:center;gap:8px}
#cue-note-in{width:100%;min-height:72px;padding:9px 11px;border:1px solid var(--line);border-radius:10px;background:var(--wash);color:var(--ink);font:inherit;font-size:14px;resize:vertical;outline:0}#cue-note-in:focus{border-color:var(--honey);background:var(--bg)}
.cue-hint{margin:0;font-size:12px;color:var(--mute)}
.cue-sheet-foot{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:10px 16px;border-top:1px solid var(--line)}
.cue-sheet-foot-r{display:flex;align-items:center;gap:8px;margin-left:auto}
.c-btn{border:1px solid var(--line);border-radius:99px;background:var(--bg);color:var(--ink);font:inherit;font-size:13px;min-height:34px;padding:5px 12px;cursor:pointer;white-space:nowrap;flex:none}.c-btn:disabled{opacity:.5;cursor:default}.c-btn:active:not(:disabled){opacity:.7}
#cue-del{border-color:var(--rec);color:var(--rec)}
#cue-ok:not(:disabled){background:var(--honey);border-color:var(--honey);color:#14151a;font-weight:600}
.cue-toast{position:fixed;left:50%;bottom:calc(24px + max(env(safe-area-inset-bottom, 0px), var(--safe-bottom, 0px)));transform:translateX(-50%);max-width:calc(100vw - 32px);padding:8px 16px;border-radius:99px;background:var(--ink);color:var(--bg);font-size:13.5px;font-weight:500;white-space:nowrap;box-shadow:0 4px 16px rgba(0,0,0,.22);pointer-events:none;z-index:50}
#export-why.fixing,#export-why.warn{color:var(--honey-ink)}
#note.click{color:var(--ink);cursor:pointer;text-decoration:underline}
#reload{border:1px solid var(--line);border-radius:99px;background:var(--wash);color:var(--ink);font:inherit;font-size:13px;padding:5px 12px;cursor:pointer;flex:none}
body.empty .stage,body.empty #vtabs{display:none!important}
body.assets.empty #vtabs{display:none!important}
body.empty .bar{flex:1;flex-direction:column;justify-content:center;border:0}
body.empty #note{flex:none;text-align:center}
${LOADING_CSS}
</style></head><body class="empty">
<div id="cards" role="tablist"><button type="button" role="tab" data-card="film" aria-selected="true">预览</button><button type="button" role="tab" data-card="assets" aria-selected="false">素材</button><button type="button" role="tab" data-card="publish" aria-selected="false">发布</button></div>
<div id="vtabs" role="tablist" hidden></div>
<div class="stage"><video id="v" playsinline preload="none"></video><div id="buf" role="status" aria-live="polite" hidden><span class="cb-loading" aria-label="正在缓冲"></span><span id="buf-text">正在缓冲…</span><div id="buf-bar" class="buf-bar" hidden><i></i></div></div><div id="v-buf" class="v-buf" aria-hidden="true" hidden><i></i></div></div>
<div class="bar"><div id="note" role="status" aria-live="polite">${loadingInline()}</div><button id="reload" type="button" hidden>重新生成</button><button id="export" type="button" hidden>导出高清版</button></div>
<div id="dl-box" class="dl-box" hidden><div class="dl-head"><span id="dl-text" role="status" aria-live="polite"></span><button id="dl-cancel" type="button" class="a-act" hidden>取消</button></div><div id="dl-bar" class="a-bar"><i></i></div></div>
<p id="export-why" role="status" hidden></p>
<section id="cues-panel" aria-label="待改批注"><div class="tl-bar"><span id="tl-cur" class="tl-clock">00:00</span><div id="tl-track" class="tl-track" role="slider" aria-label="时间轴" aria-valuemin="0" aria-valuemax="0" aria-valuenow="0"><div class="tl-rail"><div id="tl-prog" class="tl-prog"></div></div><div id="tl-head" class="tl-head"></div><div id="tl-pins" class="tl-pins"></div></div><span id="tl-dur" class="tl-clock r">00:00</span></div><div class="cues-head"><span id="cues-title" class="cues-title">待改批注</span><div class="cues-acts"><button id="cue-mark" type="button" disabled>＋ 标记 00:00</button><button id="cue-send" type="button" hidden>交给 AI 改</button></div></div><div id="cues-list"></div></section>
<div id="assets"><div class="a-head"><span id="a-sum">素材</span><button id="import-other" type="button">导入其他文件</button><button id="import" type="button">从手机导入</button><input id="pick" type="file" multiple accept="image/*,video/*" hidden><input id="pick-other" type="file" multiple hidden></div><div id="a-up"></div><div id="a-list"></div></div>
<div id="publish" role="tabpanel"></div>
<div id="cue-backdrop" class="cue-backdrop" hidden><div class="cue-sheet" role="dialog" aria-modal="true" aria-labelledby="cue-sheet-title"><div class="cue-sheet-head"><h2 id="cue-sheet-title">配画面 / 剪辑指令</h2><button id="cue-close" type="button" class="c-btn">关闭</button></div><p id="cue-ctx" class="cue-ctx"></p><div class="cue-sheet-body"><div><h3 class="cue-sec-title">选择素材</h3><div id="cue-assets" class="cue-grid"></div></div><div><h3 id="cue-note-lbl" class="cue-sec-title">给 AI 的剪辑指令（可选）</h3><textarea id="cue-note-in" maxlength="500" aria-labelledby="cue-note-lbl" placeholder="例如：这里换这张图、放大特写、删掉口误…"></textarea></div><p class="cue-hint">至少选一个素材，或写一句给 AI 的剪辑指令。</p></div><div class="cue-sheet-foot"><button id="cue-del" type="button" class="c-btn" hidden>取消关联</button><div class="cue-sheet-foot-r"><button id="cue-cancel" type="button" class="c-btn">取消</button><button id="cue-ok" type="button" class="c-btn" disabled>确定</button></div></div></div></div>
<div id="cue-toast" class="cue-toast" role="status" aria-live="polite" hidden></div>
<script src="/edit/cut/web/send-file.js"></script><script src="/edit/cut/web/swipe.js"></script><script src="/edit/cut/web/film.js"></script></body></html>`;
  // 手机录音页：纯粹的大字提词稿 + 底部轻录音与浮窗提词，录完自动存进剪辑素材并弹提示。
  const mobileAudio = (tone, lang = '') => {
    const en = lang === 'en';
    return `<!doctype html><html lang="${en ? 'en' : 'zh-CN'}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${en ? 'Record' : '录音'}</title>
<style>${themeVars(tone)}*{box-sizing:border-box}html,body{margin:0;height:100%;background:var(--bg);color:var(--ink);font:15px/1.55 -apple-system,system-ui,"PingFang SC",sans-serif}[hidden]{display:none!important}
body{display:flex;flex-direction:column;height:100dvh;overflow:hidden;padding:var(--safe-top, 0px) var(--safe-right, 0px) 0 var(--safe-left, 0px)}
.head{padding:12px 16px 8px;flex:none}.head h1{margin:0;font-size:16px;font-weight:700;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.badge{font-size:12.5px;border-radius:99px;color:var(--mute);white-space:nowrap}.badge:not(:empty){padding:3px 10px}.recording .badge{background:var(--rec);color:#fff}
.panel{flex:1;min-height:0;display:flex;flex-direction:column}
#script-box{border-top:1px solid var(--line)}
.script-bar{flex:none;display:flex;align-items:center;gap:8px;padding:6px 14px;border-bottom:1px solid var(--line)}
.script-note{flex:1;min-width:0;color:var(--mute);font-size:12.5px}
.script-note[data-state="scriptSaved"]{color:var(--saved)}.script-note[data-state="scriptSaveFail"],.script-note[data-state="scriptFail"],.script-note[data-state="scriptClash"]{color:var(--rec)}
.script-actions{display:flex;flex-wrap:wrap;gap:6px;padding:6px 14px;border-bottom:1px solid var(--line)}
#script-save:not(:disabled){background:var(--honey);color:#14151a;border-color:var(--honey);font-weight:600}
.font{display:flex;flex:none;align-items:center;gap:4px;white-space:nowrap;font-size:12px;color:var(--mute)}.font input{width:clamp(42px,15vw,84px);margin:0;accent-color:var(--honey)}
#script-body{flex:1;min-height:0;width:100%;margin:0;padding:12px 16px 16px;border:0;outline:0;resize:none;background:transparent;color:inherit;font:inherit;font-weight:500;line-height:1.65;overflow-y:auto}#script-body::placeholder{color:var(--mute);font-weight:400}
.deck{flex:none;border-top:1px solid var(--line);background:var(--wash);margin:0 calc(0px - var(--safe-right, 0px)) 0 calc(0px - var(--safe-left, 0px));padding:8px calc(14px + var(--safe-right, 0px)) calc(8px + max(env(safe-area-inset-bottom, 0px), var(--safe-bottom, 0px))) calc(14px + var(--safe-left, 0px));display:flex;flex-direction:column}
.deck-feedback{display:flex;align-items:center;justify-content:space-between;gap:8px}
.deck-feedback:has(.badge:not(:empty),#up-retry:not([hidden])),.deck > #error,.deck > #progress{margin-bottom:6px}
#error{white-space:pre-line}
.deck-row{display:flex;align-items:center;gap:12px}
.clock{font-size:18px;font-weight:600;font-feature-settings:"tnum";min-width:3.2em}
#meter{flex:1;min-width:0;height:6px;border-radius:99px;background:var(--line)}
.rec{width:52px;height:52px;border-radius:50%;border:3px solid var(--ink);background:transparent;position:relative;cursor:pointer;padding:0;font-size:0;flex:none}
.rec::after{content:"";position:absolute;inset:5px;border-radius:50%;background:var(--rec);transition:inset .15s,border-radius .15s}
#pause:not([hidden]) ~ .rec::after{inset:14px;border-radius:5px}.rec:disabled{opacity:.4;cursor:default}
.btn{border:1px solid var(--line);border-radius:99px;background:var(--bg);color:var(--ink);font:inherit;font-size:13px;min-height:40px;padding:6px 12px;cursor:pointer;white-space:nowrap;flex:none}.btn:disabled{opacity:.55}
#float{border-color:var(--honey);color:var(--honey-ink)}
.err{margin:0;color:var(--rec);font-size:13px}.prog{width:100%;accent-color:var(--honey)}
.toast{position:fixed;left:50%;bottom:calc(92px + max(env(safe-area-inset-bottom, 0px), var(--safe-bottom, 0px)));transform:translateX(-50%);max-width:calc(100vw - 32px);padding:8px 16px;border-radius:99px;background:var(--ink);color:var(--bg);font-size:13.5px;font-weight:500;white-space:nowrap;box-shadow:0 4px 16px rgba(0,0,0,.22);pointer-events:none;z-index:20}
${LOADING_CSS}
</style></head><body>
<header class="head"><h1 id="title">${en ? 'Record' : '录音'}</h1></header>
<section id="script-box" class="panel" aria-label="${en ? 'Script' : '提词稿'}">
  <div class="script-bar">
    <span id="script-note" class="script-note" role="status"></span>
    <label class="font"><span id="font-label">${en ? 'Size' : '字号'}</span><input id="font" type="range" min="16" max="56" step="1" value="26" aria-label="${en ? 'Script font size' : '提词字号'}"></label>
    <button id="script-save" class="btn" type="button" disabled>${en ? 'Save' : '保存'}</button>
  </div>
  <div id="script-actions" class="script-actions" hidden><button id="script-a" class="btn" type="button" hidden></button><button id="script-b" class="btn" type="button" hidden></button></div>
  <div id="script-loading">${loading(en ? 'Loading' : '正在读')}</div>
  <textarea id="script-body" hidden translate="no" spellcheck="false" aria-label="${en ? 'Script' : '提词稿'}"></textarea>
</section>
<section id="deck" class="deck" aria-label="${en ? 'Audio recording' : '纯录音'}">
  <progress id="progress" class="prog" max="1" value="0" hidden></progress>
  <p id="error" class="err" role="alert" hidden></p>
  <div class="deck-feedback"><span id="status" class="badge" role="status" aria-live="polite"></span><button id="up-retry" class="btn" type="button" hidden>${en ? 'Upload again' : '重新上传'}</button></div>
  <div class="deck-row">
    <div id="time" class="clock">00:00</div>
    <canvas id="meter" width="200" height="6" aria-label="${en ? 'Volume' : '音量'}"></canvas>
    <button id="float" class="btn" type="button" hidden>${en ? 'Float prompter' : '浮窗提词'}</button>
    <button id="pause" class="btn" type="button" hidden>${en ? 'Pause' : '暂停'}</button>
    <button id="up-cancel" class="btn" type="button" hidden>${en ? 'Cancel' : '取消'}</button>
    <button id="toggle" class="rec" type="button" aria-label="${en ? 'Start recording' : '开始录音'}">${en ? 'Start recording' : '开始录音'}</button>
  </div>
</section>
<div id="toast" class="toast" role="status" aria-live="polite" hidden></div>
<script src="/edit/cut/web/send-file.js"></script><script src="/edit/cut/web/mobile-audio.js"></script></body></html>`;
  };
  // 「发布」那一页：上面三版封面并排（一样高、按比例分满一行，名字写在底下），下面是文案——标题最大，各平台的配文一条一块，最后是标签；
  // 每块右上角「复制」，字也能直接选中。发布照这一页原样填，不另加字（见 templates/media/skills/publish/SKILL.md）
  function sheet(id, m, tone) {
    const fileUrl = (rel, v = '') => `/edit/cut/file/${encodeURIComponent(id)}/${rel.split('/').map(encodeURIComponent).join('/')}${v ? `?v=${encodeURIComponent(v)}` : ''}`;
    const dark = tone === 'dark', title = m.copy.find(c => c.name === '标题'), rest = m.copy.filter(c => c !== title);
    const copyBtn = text => `<button type="button" class="cp" data-text="${esc(text)}">复制</button>`;
    return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>发布</title><style>
:root { --paper: ${dark ? '#16171c' : '#fff'}; --ink: ${dark ? '#eceef3' : '#14151a'}; --mute: ${dark ? '#9a9cab' : '#7b7f8c'}; --line: ${dark ? '#2a2c35' : '#e7e8ec'}; --wash: ${dark ? '#22242c' : '#f4f5f7'}; --honey: #f5b92e; }
* { box-sizing: border-box; } body { margin: 0; padding: 22px 24px 40px; background: var(--paper); color: var(--ink); font: 15px/1.6 -apple-system, "PingFang SC", sans-serif; }
section + section { margin-top: 28px; padding-top: 22px; border-top: 1px solid var(--line); }
.covers { display: flex; gap: 16px; align-items: flex-start; }
figure { margin: 0; flex: 1 1 0; min-width: 0; } figure img { display: block; width: 100%; height: auto; border-radius: 10px; background: var(--wash); box-shadow: 0 1px 4px rgb(0 0 0 / .18); }
figcaption { margin-top: 8px; color: var(--mute); font-size: 13px; text-align: center; }
.none { color: var(--mute); font-size: 14px; margin: 0; }
.block { position: relative; padding: 12px 70px 12px 16px; border-radius: 12px; background: var(--wash); } .block + .block { margin-top: 10px; }
.block h3 { margin: 0 0 2px; color: var(--mute); font-size: 13px; font-weight: 600; } .block p { margin: 0; white-space: pre-wrap; user-select: text; }
.block.title p { font-size: 20px; font-weight: 700; line-height: 1.45; }
.tags { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 4px; } .tags span { padding: 3px 12px; border-radius: 99px; border: 1px solid var(--honey); font-size: 14px; user-select: text; }
.cp { position: absolute; top: 10px; right: 10px; font: inherit; font-size: 12.5px; padding: 3px 12px; border-radius: 99px; border: 1px solid var(--line); background: var(--paper); color: var(--ink); cursor: pointer; }
.cp:hover { border-color: var(--ink); } .cp[data-done] { background: var(--honey); border-color: var(--honey); color: #14151a; }
</style></head><body>
<section><div class="covers">${m.covers.length ? m.covers.map(c => `<figure><img src="${esc(fileUrl(c.path, c.v))}" alt="${esc(c.name)}"><figcaption>${esc(c.name)}</figcaption></figure>`).join('') : '<p class="none">还没有封面</p>'}</div></section>
<section>${title ? `<div class="block title"><h3>标题</h3><p>${esc(title.text)}</p>${copyBtn(title.text)}</div>` : ''}${rest.map(c => `<div class="block"><h3>${esc(c.name)}</h3><p>${esc(c.text)}</p>${copyBtn(c.text)}</div>`).join('')}${!m.copy.length ? '<p class="none">还没有文案</p>' : ''}${m.tags?.length ? `<div class="block"><h3>标签</h3><div class="tags">${m.tags.map(t => `<span>${esc(t)}</span>`).join('')}</div>${copyBtn(m.tags.join(' '))}</div>` : ''}</section>
<script>for (const img of document.querySelectorAll('figure img')) { const fit = () => { if (img.naturalHeight) img.parentNode.style.flexGrow = img.naturalWidth / img.naturalHeight; }; img.complete ? fit() : img.addEventListener('load', fit); }
document.addEventListener('click', e => { const b = e.target.closest('.cp'); if (!b) return; navigator.clipboard.writeText(b.dataset.text).then(() => { b.dataset.done = ''; b.textContent = '已复制'; setTimeout(() => { delete b.dataset.done; b.textContent = '复制'; }, 1500); }, () => {}); });</script>
</body></html>`;
  }

  const FRAME_CSP = "frame-ancestors 'self' http://127.0.0.1:* http://localhost:*";

  async function page(res, id) {
    let html = await readFile(path.join(vendorDir, 'index.html'), 'utf8');
    html = html.replace('<head>', `<head>${PAGE_HEAD}`).replace('</head>', '<link rel="stylesheet" href="/edit/cut/web/cut.css"></head>');
    res.writeHead(200, { 'Content-Type': TYPES['.html'], 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'Content-Security-Policy': FRAME_CSP });
    res.end(html);
  }

  // 素材原样转给剪辑后台（带上拖进度要的 Range），回来的也原样转回去
  async function media(req, res, hit, rel) {
    const headers = { Authorization: `Bearer ${hit.token}` };
    if (req.headers.range) headers.Range = req.headers.range;
    let r;
    try { r = await fetchImpl(`${hit.origin}/media/${rel}`, { headers }); } catch { res.writeHead(502); return res.end(); }
    const out = { 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff' };
    for (const k of ['content-type', 'content-length', 'content-range', 'accept-ranges', 'last-modified']) { const v = r.headers.get(k); if (v) out[k] = v; }
    res.writeHead(r.status, out);
    if (!r.body) return res.end();
    // 拖进度条时浏览器会半路掐掉请求：pipeline 跟着收，不会卡在等 drain、也不留着剪辑后台那条连接
    await pipeline(Readable.fromWeb(r.body), res).catch(() => {});
  }

  async function handle({ req, res, url, send, body }) {
    const p = url.pathname;
    if (!p.startsWith('/edit/cut/')) return false;
    if (req.headers['sec-fetch-site'] === 'cross-site') { send(403, { error: '只能从自媒体的剪辑页打开' }); return true; }
    let rel;
    try { rel = decodeURIComponent(p.slice('/edit/cut/'.length)); } catch { send(400, { error: '请求地址无效' }); return true; }
    try {
      if (p.startsWith('/edit/cut/web/')) {
        const file = inside(webDir, rel.slice(4));
        if (!file || !/\.(js|css)$/.test(file)) { send(404, { error: '没有这个文件' }); return true; }
        await sendFile(req, res, file, TYPES[path.extname(file)]);
        return true;
      }
      // 素材地址：/edit/cut/media/<这一条>/<剪辑后台里的素材路径>
      if (p.startsWith('/edit/cut/media/')) {
        // 后面跟的是剪辑后台里的素材地址（/media/<剪辑后台项目>/…）去掉开头的 /media；只许取这一条自己那个项目的素材
        const [id, project, ...parts] = rel.slice('media/'.length).split('/');
        const hit = await vibecutFor(id);
        if (!hit || project !== hit.project || !parts.length || parts.includes('..')) { send(404, { error: '没有这个素材' }); return true; }
        await media(req, res, hit, [project, ...parts].map(encodeURIComponent).join('/'));
        return true;
      }
      // 项目目录里的文件（封面图、Agent 加的 HTML 动画和它引的东西、视频）：/edit/cut/file/<这一条>/<项目里的路径>
      if (p.startsWith('/edit/cut/file/') && req.method === 'GET') {
        const [id, ...parts] = rel.slice('file/'.length).split('/');
        const relative = parts.join('/');
        const where = await dirFor(id), file = where ? await inProject(where.dir, relative) : null;
        if (!file) { send(404, { error: '没有这个文件' }); return true; }
        if (url.searchParams.get('thumb') === '1') {
          const image = await fileThumb(id, relative);
          if (image) await sendFile(req, res, image, 'image/jpeg', { noStore: true });
          else send(404, { error: '这个文件没有缩略图' });
          return true;
        }
        // 手机「存到手机」：带 download=1 的当附件发，App 和浏览器才会存下来而不是打开播放
        if (url.searchParams.get('download') === '1') res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(path.basename(file))}`);
        await sendFile(req, res, file, TYPES[path.extname(file).toLowerCase()] || (/\.(mp4|m4v)$/i.test(file) ? 'video/mp4' : /\.mov$/i.test(file) ? 'video/quicktime' : 'application/octet-stream'), { noStore: true });
        return true;
      }
      // 手机 App 的「成片」与「发布」：能放的视频（Agent 加的视频标签、final/ 里的、drafts/ 第一层最近几个）、封面、文案、标签、排期，都是 JSON
      if (p === '/edit/cut/deliver' && req.method === 'GET') {
        const id = url.searchParams.get('id') || '', m = await manifest(id);
        if (!m) { send(200, { videos: [], covers: [], copy: [], tags: [], plan: cleanPlan(null), missing: true }); return true; }
        const fileUrl = (rel, v = '') => `/edit/cut/file/${encodeURIComponent(id)}/${rel.split('/').map(encodeURIComponent).join('/')}${v ? `?v=${encodeURIComponent(v)}` : ''}`;
        const VIDEO = /\.(mp4|m4v|mov)$/i, videos = [], seen = new Set();
        const add = (name, rel, at = 0) => { if (!seen.has(rel)) { seen.add(rel); videos.push({ name, url: fileUrl(rel), at }); } };
        for (const v of m.views.filter(v => v.type === 'video')) add(v.name, v.path);
        for (const [sub, most] of [['final', 6], ['drafts', 3]]) {
          const got = [];
          for (const n of await readdir(path.join(m.dir, sub)).catch(() => [])) {
            if (n.startsWith('.') || !VIDEO.test(n)) continue;
            const at = await stat(path.join(m.dir, sub, n)).then(s => (s.isFile() ? s.mtimeMs : 0), () => 0);
            if (at) got.push({ n, at });
          }
          for (const g of got.sort((a, b) => b.at - a.at).slice(0, most)) add(g.n.replace(VIDEO, ''), `${sub}/${g.n}`, Math.round(g.at));
        }
        send(200, { videos, covers: m.covers.map(c => ({ name: c.name, url: fileUrl(c.path, c.v) })), copy: m.copy, tags: m.tags, plan: m.plan });
        return true;
      }
      // 手机「发布」写回 project/deliverables.json：{ id, title?, titleEn?, tags?, plan? }，只改传入的字段
      if (p === '/edit/cut/deliver' && req.method === 'POST') {
        const got = await body();
        if (!got || typeof got !== 'object') { send(400, { error: '读不懂' }); return true; }
        const where = await dirFor(String(got.id || ''), { exact: true });
        if (!where) { send(404, { error: '没有这个视频' }); return true; }
        const want = {};
        for (const k of ['title', 'titleEn', 'tags', 'plan']) if (k in got) want[k] = got[k];
        // 清单里还没有文案、页面上显示的是发布记录里的：连着一起写进清单，免得改了标题别的就没了
        const shown = await manifest(String(got.id));
        const saved = await updateDeliverables(where.dir, want, { copy: shown?.copy, tags: shown?.tags }).catch(() => undefined);
        if (saved?.conflict) { send(409, { error: '交付清单读不懂，没改' }); return true; }
        if (!saved) { send(500, { error: '没存上' }); return true; }
        send(200, saved);
        return true;
      }
      if (p === '/edit/cut/sheet' && req.method === 'GET') {
        const id = url.searchParams.get('id') || '', m = (await manifest(id)) || { covers: [], copy: [], tags: [] };
        res.writeHead(200, { 'Content-Type': TYPES['.html'], 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': FRAME_CSP });
        res.end(sheet(id, m, url.searchParams.get('tone')));
        return true;
      }
      // 右栏「工具」里的录像机（开成一个标签）：本机有目录的项目才有；手机端只留纯录音（不调摄像头、不跳 64979），桌面端照旧跳录音室页面
      if (p === '/edit/cut/recorder' && req.method === 'GET') {
        const where = await dirFor(url.searchParams.get('id') || '');
        // 旧的短编号打开的：先换成精确编号，这一页后面的录音、存稿只认它
        if (where?.id && where.id !== url.searchParams.get('id')) {
          url.searchParams.set('id', where.id);
          res.writeHead(302, { Location: url.search, 'Cache-Control': 'no-store' }); res.end();
          return true;
        }
        const rawLang = url.searchParams.get('lang');
        const lang = rawLang === 'en' ? 'en' : rawLang === 'zh' ? 'zh' : '';
        const rawTone = url.searchParams.get('tone');
        const initTone = rawTone === 'dark' || rawTone === 'light' ? ` data-tone="${rawTone}"` : '';
        const bgCss = 'color-scheme:light dark;background:#fff;color:#6c7080}@media(prefers-color-scheme:dark){html:not([data-tone=light]),html:not([data-tone=light]) body{background:#16171c;color:#9a9cab}}html[data-tone=dark],html[data-tone=dark] body{background:#16171c;color:#9a9cab}html[data-tone=light],html[data-tone=light] body{background:#fff;color:#6c7080';
        const page = (code, text) => { res.writeHead(code, { 'Content-Type': TYPES['.html'], 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': FRAME_CSP }); res.end(`<!doctype html><html lang="${lang === 'en' ? 'en' : 'zh-CN'}"${initTone}><meta charset="utf-8"><style>html,body{margin:0;height:100%;display:grid;place-items:center;font:15px -apple-system,sans-serif;${bgCss}}</style><p>${esc(text)}</p><script>addEventListener('message',e=>{if(e.data&&e.data.catbox==='tone'&&(e.data.tone==='dark'||e.data.tone==='light'))document.documentElement.dataset.tone=e.data.tone;});</script></html>`); };
        if (!where) { page(404, lang === 'en' ? 'No local project directory for this item' : '这一条本机没有项目目录'); return true; }
        if (isMobileReq(req, url)) {
          res.writeHead(200, {
            'Content-Type': TYPES['.html'],
            'Cache-Control': 'no-store',
            'X-Content-Type-Options': 'nosniff',
            'Permissions-Policy': 'microphone=(self)',
            'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'unsafe-inline'; img-src 'self' data:; media-src 'self' blob:; connect-src 'self'; frame-ancestors 'self' http://127.0.0.1:* http://localhost:*",
          });
          res.end(mobileAudio(url.searchParams.get('tone'), lang));
          return true;
        }
        let to;
        try { to = await recorder(where.dir); } catch (e) { page(409, recorderSaid(e.message, lang)); return true; }
        // 白色还是深色跟着剪辑页走；浏览器里套在剪辑页框里的（embed=1、parent 是本机的剪辑页）一并带过去，录音室才报在不在录、听睡下叫醒
        const tone = url.searchParams.get('tone') === 'dark' ? 'dark' : 'light', q = new URLSearchParams({ tone });
        if (lang) q.set('lang', lang);
        const parent = url.searchParams.get('parent') || '';
        if (url.searchParams.get('embed') === '1' && /^http:\/\/127\.0\.0\.1:\d+$/.test(parent)) { q.set('embed', '1'); q.set('parent', parent); }
        res.writeHead(302, { Location: `${to}${to.includes('?') ? '&' : '?'}${q}`, 'Cache-Control': 'no-store' }); res.end();
        return true;
      }
      // 右栏上面那排标签：Agent 加的那几个（视频的几个版本见 variants，「发布」每条都有）
      if (p === '/edit/cut/views' && req.method === 'GET') {
        const id = url.searchParams.get('id') || '', m = await manifest(id);
        send(200, { views: (m?.views || []).map(v => ({ name: v.name, type: v.type, url: `/edit/cut/${v.type === 'html' ? 'file' : 'show'}/${encodeURIComponent(id)}/${v.path.split('/').map(encodeURIComponent).join('/')}` })) });
        return true;
      }
      // 视频、图片包一层页面放（不自动播放）
      if (p.startsWith('/edit/cut/show/') && req.method === 'GET') {
        const [id, ...parts] = rel.slice('show/'.length).split('/');
        const where = await dirFor(id), file = where ? await inProject(where.dir, parts.join('/')) : null;
        const info = file ? await stat(file).catch(() => null) : null;
        const v = info?.isFile() ? `?v=${Math.round(info.mtimeMs)}-${info.size}` : '';
        const src = `/edit/cut/file/${encodeURIComponent(id)}/${parts.map(encodeURIComponent).join('/')}${v}`, video = /\.(mp4|m4v|mov|webm)$/i.test(parts.at(-1) || '');
        res.writeHead(200, { 'Content-Type': TYPES['.html'], 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': FRAME_CSP });
        res.end(`<!doctype html><meta charset="utf-8"><style>html,body{margin:0;height:100%;background:#000;display:grid;place-items:center}video,img{max-width:100%;max-height:100%}</style>${video ? `<video src="${esc(src)}" controls preload="metadata"></video>` : `<img src="${esc(src)}" alt="">`}`);
        return true;
      }
      // 手机「成片」（edit-stream.mjs）：这一条剪辑工程的这一版（variant 是版本，空的是 剪辑.otio）的串流，没出就开始出
      if (p === '/edit/cut/stream' && req.method === 'GET') {
        const id = url.searchParams.get('id') || '', vs = await versions(id), variant = url.searchParams.get('variant') || '';
        const v = vs.find(x => x.id === variant) || vs.find(x => x.id === '') || vs[0];
        if (!v || !streams) { send(200, { status: 'none' }); return true; }
        const got = await streams.status(v.file, { retry: url.searchParams.get('retry') === '1' });
        const base = got.key ? `/edit/cut/stream/${encodeURIComponent(id)}/${got.key}` : '';
        send(200, base ? { ...got, url: `${base}/index.m3u8`, ...(got.mp4 ? { mp4Url: `${base}/preview.mp4` } : {}), ...(got.poster ? { posterUrl: `${base}/poster.jpg` } : {}) } : got);
        return true;
      }
      const piece = /^\/edit\/cut\/stream\/([^/]+)\/([a-f0-9]{64})\/(index\.m3u8|part-\d{6}\.ts|preview\.mp4|poster\.jpg)$/.exec(p);
      if (piece && ['GET', 'HEAD'].includes(req.method)) {
        const vs = await versions(decodeURIComponent(piece[1]));
        if (!vs.length || !streams) { send(404, { error: '没有这个预览' }); return true; }
        await streams.serve(req, res, vs[0].file, piece[2], piece[3]);
        return true;
      }
      // 手机「素材」：这一版素材表（GET ?id=&variant=），手机传进 sources/ 的文件加进素材表（POST { id, names }），左滑删除素材（POST /delete）——cut-tools.mjs
      if (p === '/edit/cut/assets' && tools) {
        if (req.method === 'GET') { const got = await tools.media(url.searchParams.get('id') || '', url.searchParams.get('variant') || ''); send(got ? 200 : 404, got ? { media: got } : { error: '这条视频还没有剪辑工程' }); return true; }
        if (req.method === 'POST') {
          const got = await body(), names = Array.isArray(got?.names) ? got.names.filter(n => typeof n === 'string').slice(0, 50) : [];
          const r = await tools.add(String(got?.id || ''), names);
          send(r ? 200 : 404, r || { error: '这条视频还没有剪辑工程' });
          return true;
        }
      }
      if (p === '/edit/cut/assets/delete' && req.method === 'POST' && tools?.remove) {
        const got = await body();
        const r = await tools.remove(String(got?.id || ''), String(got?.mediaId || ''));
        send(r.ok ? 200 : (r.status || 500), r.ok ? { ok: true, removed: r.removed } : { error: r.error || '没删掉' });
        return true;
      }
      // 手机「导出」：跟 Agent 同一条交付命令把这一版交付到 final/（GET 看进度，POST 开始导）——cut-tools.mjs
      if (p === '/edit/cut/export' && tools) {
        if (req.method === 'GET') { send(200, await tools.exportStatus(url.searchParams.get('id') || '', url.searchParams.get('variant') || '')); return true; }
        if (req.method === 'POST') { const got = await body(); send(200, await tools.startExport(String(got?.id || ''), String(got?.variant || ''))); return true; }
      }
      // 手机「音频预检」：1 秒纯音频混音实测整片响度与真峰值（不渲染画面）
      if (p === '/edit/cut/audio-check' && req.method === 'GET' && tools?.audioCheck) {
        send(200, await tools.audioCheck(url.searchParams.get('id') || '', url.searchParams.get('variant') || ''));
        return true;
      }
      // 手机网页的「成片」标签：放上面那个串流，没出完就边出边放
      if (p === '/edit/cut/film' && req.method === 'GET') {
        res.writeHead(200, { 'Content-Type': TYPES['.html'], 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
          'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'unsafe-inline'; img-src 'self' data:; media-src 'self' blob:; connect-src 'self'; frame-ancestors 'self' http://127.0.0.1:* http://localhost:*" });
        res.end(film(url.searchParams.get('tone')));
        return true;
      }
      // 提词稿：优先读项目里的文案文件，没有则用字幕轨兜底；已存在的空稿也保留文件来源。
      if (p === '/edit/cut/script' && req.method === 'GET') {
        const id = url.searchParams.get('id') || '';
        const where = await dirFor(id);
        if (!where) { send(404, { error: '没有这个视频' }); return true; }
        const found = await findScript(where.dir);
        if (found) {
          const { text, from } = found;
          send(200, text.length > SCRIPT_MAX ? { text: text.slice(0, SCRIPT_MAX), from, partial: true } : { text, from, rev: scriptRev(text) });
          return true;
        }
        // 剪辑工程里字幕轨（role: captions）的字
        let text = '';
        const vs = await versions(id), v = vs.find(x => x.id === '') || vs[0];
        try { if (v) text = captionText(fromOtio(JSON.parse(await readFile(v.file, 'utf8')))); } catch { text = ''; }
        if (!text) {
          const hit = await vibecutFor(id);
          if (hit) {
            try {
              const doc = (await call(hit, `projects/${encodeURIComponent(hit.project)}/revisions/${await latest(hit)}`)).document;
              const subs = (doc?.clips || []).filter(c => c.kind === 'text' && c.enabled !== false && [c.name, c.id].some(v => /^(字幕|sub[-_]|subtitle|caption)/i.test(v || '')));
              text = subs.sort((a, b) => a.start - b.start).map(c => String(c.props?.text || '').trim()).filter(Boolean).join('\n');
            } catch { text = ''; }
          }
        }
        send(200, { text: text.slice(0, SCRIPT_MAX), from: '', rev: '', ...(text.length > SCRIPT_MAX ? { partial: true } : {}) });
        return true;
      }
      // 存回本项目文案文件；稿子在别处改过时让用户选择。
      if (p === '/edit/cut/script' && req.method === 'POST') {
        const got = await body();
        const where = await dirFor(String(got?.id || ''), { exact: true });
        if (!where) { send(404, { error: '没有这个视频' }); return true; }
        const { text, from, seq, base, by } = got;
        if (typeof text !== 'string' || text.length > SCRIPT_MAX || !Number.isFinite(seq)) { send(400, { error: '稿子无效' }); return true; }
        const rel = SCRIPT_FILES.includes(from) ? from : SCRIPT_FILES[0], file = path.join(where.dir, rel);
        const saved = await scripts.save(file, { text, base: String(base || ''), by: String(by || ''), seq });
        send(saved.conflict ? 409 : 200, { ...saved, from: rel });
        return true;
      }
      // 已有剪辑工程的字幕轨时间戳（预览页打点时顺带记录当前秒数对应的口播语意，没有则返回空）
      if (p === '/edit/cut/transcript' && req.method === 'GET') {
        const id = url.searchParams.get('id') || '';
        const where = await dirFor(id);
        if (!where) { send(404, { error: '没有这个视频' }); return true; }
        const vs = await versions(id), v = vs.find(x => x.id === '') || vs[0];
        let segments = [];
        if (v) {
          try { segments = captionSegments(fromOtio(JSON.parse(await readFile(v.file, 'utf8')))); } catch { segments = []; }
        }
        send(200, { segments });
        return true;
      }
      // 把当前待改批注（delta）打包发给这条视频的对话让 AI 执行，执行完后由 AI 清空已处理的 delta
      if (p === '/edit/cut/cues/apply' && req.method === 'POST') {
        const got = await body();
        const where = await dirFor(String(got?.id || ''), { exact: true });
        if (!where) { send(404, { error: '没有这个视频' }); return true; }
        if (!sendToChat) { send(503, { error: '当前无法发给对话' }); return true; }
        let cur;
        try { cur = await readCuesFile(path.join(where.dir, 'project', 'cues.json')); }
        catch { send(500, { error: '待改批注读不出来' }); return true; }
        if (!cur.cues.length) { send(400, { error: '还没有待改批注' }); return true; }
        const sorted = [...cur.cues].sort((a, b) => (a.time ?? 1e9) - (b.time ?? 1e9));
        const fmtSec = sec => {
          const s = Math.max(0, Number(sec) || 0), m = Math.floor(s / 60), rem = (s % 60).toFixed(1).padStart(4, '0');
          return `${String(m).padStart(2, '0')}:${rem}`;
        };
        const lines = sorted.map((c, i) => {
          const at = typeof c.time === 'number' ? `[${fmtSec(c.time)}]` : `[点 ${i + 1}]`;
          const parts = [];
          if (c.media?.name) parts.push(`素材：${c.media.name}`);
          if (c.note) parts.push(`修改：${c.note}`);
          if (c.after) parts.push(`（当时口播：${c.after}）`);
          return `${i + 1}. ${at} ${parts.join(' · ')}`;
        });
        const text = `请按手机预览时间轴上的这 ${sorted.length} 条待改批注（delta）修改剪辑工程并重新生成预览：\n${lines.join('\n')}\n\n注：project/cues.json 只存本次待执行的修改增量（delta），改完并保存工程后请把已执行的条目从 project/cues.json 中删掉（全部改完写成 {"version":1,"cues":[]}）。`;
        const ok = await sendToChat({ dir: where.dir, text });
        if (!ok) { send(502, { error: '没发给对话，请稍后再试' }); return true; }
        send(200, { ok: true, count: sorted.length });
        return true;
      }
      // 脚本画面打点与剪辑指令（project/cues.json）：每个点必须至少关联一个素材或一段给 AI 的剪辑指令
      // 仅 ENOENT 返回空数组；损坏或无权限返回 500（绝不冒充空数组导致前端保存覆盖旧数据）；POST 带 base 版本校验与文件锁
      if (p === '/edit/cut/cues' && req.method === 'GET') {
        const where = await dirFor(url.searchParams.get('id') || '');
        if (!where) { send(404, { error: '没有这个视频' }); return true; }
        try {
          const got = await readCuesFile(path.join(where.dir, 'project', 'cues.json'));
          send(200, { version: 1, cues: got.cues, rev: got.rev });
        } catch {
          send(500, { error: '画面方案读不出来' });
        }
        return true;
      }
      if (p === '/edit/cut/cues' && req.method === 'POST') {
        const got = await body();
        const where = await dirFor(String(got?.id || ''), { exact: true });
        if (!where) { send(404, { error: '没有这个视频' }); return true; }
        if (!Array.isArray(got?.cues)) { send(400, { error: '锚点格式无效' }); return true; }
        if (got.cues.length > CUE_MAX) { send(400, { error: `最多只能打 ${CUE_MAX} 个点` }); return true; }
        const clean = normalizeCues(got.cues);
        const file = path.join(where.dir, 'project', 'cues.json');
        const hasBase = typeof got.base === 'string';
        try {
          const result = await withFileLock(file, async () => {
            const cur = await readCuesFile(file);
            if (hasBase && got.base !== cur.rev) return { conflict: true, cues: cur.cues, rev: cur.rev };
            const rev = cuesRev(clean);
            await mkdir(path.dirname(file), { recursive: true });
            const tmp = `${file}.${randomUUID()}.tmp`;
            try {
              await writeFile(tmp, JSON.stringify({ version: 1, cues: clean }, null, 2) + '\n');
              await renameRetry(tmp, file);
            } finally { await rm(tmp, { force: true }).catch(() => {}); }
            return { ok: true, version: 1, cues: clean, rev };
          });
          send(result.conflict ? 409 : 200, result);
        } catch {
          send(500, { error: '没存上' });
        }
        return true;
      }
      // 几个版本：有剪辑工程的按它的版本（剪辑版本.json），source 是 vibecut
      if (p === '/edit/cut/api/variants' && req.method === 'GET') {
        const vs = await versions(url.searchParams.get('id') || '');
        if (vs.length) { send(200, { variants: vs.map(v => ({ id: v.id, label: v.label })), default: (vs.find(v => v.id === '') || vs[0]).id, source: 'vibecut' }); return true; }
      }
      if (p.startsWith('/edit/cut/api/')) {
        const id = url.searchParams.get('id') || '';
        const hit = await vibecutFor(id, { exact: req.method !== 'GET' });
        if (!hit) { send(404, { error: '这一条在剪辑后台里还没有工程' }); return true; }
        const what = p.slice('/edit/cut/api/'.length);
        const variant = url.searchParams.get('variant') || '';
        if (req.method === 'GET' && what === 'variants') {
          const v = await variantsOf(hit);
          send(200, { variants: (v?.variants || []).filter(x => typeof x.id === 'string' && Number.isInteger(x.revision)).map(x => ({ id: x.id, label: String(x.label || x.id) })), default: v?.default || '' });
          return true;
        }
        if (req.method === 'GET' && what === 'doc') {
          const n = await head(hit, variant);
          const r = await call(hit, `projects/${encodeURIComponent(hit.project)}/revisions/${n}?preview`);
          send(200, { latest: n, document: r.document });
          return true;
        }
        if (req.method === 'GET' && what === 'state') {
          const job = url.searchParams.get('job');
          if (!job) { send(200, { latest: await head(hit, variant) }); return true; }
          const full = await call(hit, `projects/${encodeURIComponent(hit.project)}`, { wait: 15000 });
          const j = (full.jobs || []).find(x => x.id === job);
          send(200, { latest: full.latest, job: j ? { status: j.status, message: j.error || j.progress || '', result: j.result } : null });
          return true;
        }
        if (req.method === 'POST' && what === 'save') {
          const got = await body();
          const ops = got?.ops;
          if (!Number.isInteger(got?.base) || !Array.isArray(ops) || !ops.length || ops.length > 500 || ops.some(o => !CUT_OPS.has(o?.op))) { send(400, { error: '改动无效' }); return true; }
          // 剪辑后台的任务按交上去时的那个版本改、存在当时的最新版本后面：中间别人（Agent）存过新版本，就会把它盖掉，所以先在这里挡住
          // 有几个版本的：看的是这个版本现在指着的版本号（任务按它改，存成最新版本，存完再把这个版本指过去，见 pin）
          if (await head(hit, variant) !== got.base) { send(409, { error: '作品已有新版本' }); return true; }
          const label = variant ? (await variantsOf(hit))?.variants.find(x => x.id === variant)?.label : '';
          const job = await call(hit, `projects/${encodeURIComponent(hit.project)}/jobs`, { method: 'POST', body: JSON.stringify({ type: 'edit', text: `在剪辑页手动修改${label ? `（${label}）` : ''}`, base: got.base, ops }) });
          send(200, { job: job.id });
          return true;
        }
        // 存完了：这个版本改指新存的那个版本号（还指着原来那个才改，别人动过就不动）
        if (req.method === 'POST' && what === 'pin') {
          const got = await body(), v = await variantsOf(hit), mine = v?.variants.find(x => x.id === variant);
          if (!mine || !Number.isInteger(got?.from) || !Number.isInteger(got?.to)) { send(400, { error: '没有这个版本' }); return true; }
          if (mine.revision !== got.from) { send(409, { error: '这个版本已经指到别处' }); return true; }
          await call(hit, `projects/${encodeURIComponent(hit.project)}/settings`, { method: 'POST', body: JSON.stringify({ reviewVariants: { ...v, variants: v.variants.map(x => (x.id === variant ? { ...x, revision: got.to } : x)) } }) });
          send(200, {});
          return true;
        }
        // 加素材（拖进编辑器的文件）：文件先落在临时目录（带着原来的名字），交给剪辑后台导入——它自己拷进项目的 sources/、登记、存成新版本，这里不另留一份。
        // 有几个版本的：这个版本原来指着最新版本才跟着指到新版本；指着旧版本的不动它，素材进了项目但这个标签里看不到，照实说
        if (req.method === 'POST' && what === 'import') {
          const name = shortName(path.basename(String(url.searchParams.get('name') || '')).replace(/[\x00-\x1f:\\]/g, '').trim(), 200);
          if (!name || name.startsWith('.') || !IMPORT_EXT.has(path.extname(name).toLowerCase())) { req.resume(); send(400, { error: '这种文件加不进来' }); return true; }
          const tmp = await mkdtemp(path.join(tmpdir(), 'cupcat-import-')), file = path.join(tmp, name);
          try {
            let size = 0, tooBig = false;
            const ws = createWriteStream(file, { mode: 0o644 });
            try {
              await new Promise((resolve, reject) => {
                ws.on('error', reject);
                req.on('error', reject);
                req.on('aborted', () => reject(new Error('没传完')));
                req.on('data', d => {
                  if (tooBig) return;
                  size += d.length;
                  if (size > IMPORT_MAX) { tooBig = true; ws.destroy(); resolve(); return; }
                  if (!ws.write(d)) { req.pause(); ws.once('drain', () => req.resume()); }
                });
                req.on('end', () => { if (!tooBig) ws.end(resolve); });
              });
            } catch { ws.destroy(); send(400, { error: '没传完' }); return true; }
            if (tooBig) { req.resume(); send(400, { error: '文件太大了' }); return true; }
            const before = await latest(hit);
            await call(hit, `projects/${encodeURIComponent(hit.project)}/import`, { method: 'POST', body: JSON.stringify({ path: file }), wait: 600000 });
            const to = await latest(hit);
            if (variant) {
              const v = await variantsOf(hit), mine = v?.variants.find(x => x.id === variant);
              if (mine && mine.revision !== before) { send(409, { error: '素材已经进了项目，但这个版本不在最新版本上，这里看不到' }); return true; }
              if (mine) await call(hit, `projects/${encodeURIComponent(hit.project)}/settings`, { method: 'POST', body: JSON.stringify({ reviewVariants: { ...v, variants: v.variants.map(x => (x.id === variant ? { ...x, revision: to } : x)) } }) });
            }
            send(200, { latest: to, name });
          } finally { await rm(tmp, { recursive: true, force: true }).catch(() => {}); }
          return true;
        }
        send(404, { error: '没有这个接口' });
        return true;
      }
      if (req.method !== 'GET') return false;
      if (rel === '') {
        const id = url.searchParams.get('id') || '';
        if (!(await vibecutFor(id))) {
          res.writeHead(200, { 'Content-Type': TYPES['.html'], 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': FRAME_CSP });
          res.end(`<!doctype html><meta charset="utf-8"><body style="margin:0;background:${url.searchParams.get('tone') === 'dark' ? '#16171c' : '#fff'}"></body>`);
          return true;
        }
        await page(res, id);
        return true;
      }
      const file = inside(vendorDir, rel);
      if (!file) { send(404, { error: '没有这个文件' }); return true; }
      await sendFile(req, res, file, TYPES[path.extname(file)] || 'application/octet-stream');
      return true;
    } catch (e) {
      const status = e?.status === 409 ? 409 : e?.status === 404 ? 404 : 502;
      const msg = e?.status && typeof e.message === 'string' && e.message ? e.message : '剪辑服务暂时不可用，请稍后重试';
      if (!res.headersSent) send(status, { error: msg });
      else res.end();
      return true;
    }
  }
  return { handle };
}
