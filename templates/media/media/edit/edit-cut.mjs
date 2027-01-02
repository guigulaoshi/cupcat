// 剪辑页右栏的编辑器：FableCut 的网页部分（cut/vendor/fablecut，原样不改），工程和素材都在剪辑后台。
// 这里只做三件事：把编辑器页面和它的文件发出去；替它向剪辑后台取这一条的当前版本、取素材；
// 把它改出来的东西（一组片段操作）交给剪辑后台，由剪辑后台校验后存成一个新版本（不可变版本，见 SKILL.md「剪辑页」）。
// 剪辑后台的地址和口令只在服务端用，不进网页。
import { mkdir, mkdtemp, readdir, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { createWriteStream, readFileSync } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { Readable } from 'node:stream';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { fromOtio } from '../../../vibecut/engine/core/otio.mjs';
import { totalFrames } from '../../../vibecut/engine/core/render.mjs';
import { SMALL_NAME, smallDir } from './small.mjs';
import { cleanDeliverables, cleanPlan, FINAL_COVERS, sendGraphic, updateDeliverables } from '../../../vibecut/engine/serve.mjs';
import { changes, changesAt, mergeAt, placeIn } from '../../../vibecut/engine/core/changes.mjs';
import { listPast, readPast } from '../../../vibecut/engine/past.mjs';
import { goTo, nodeText, pickOption, readTree, turn, unturn } from '../../../vibecut/engine/tree.mjs';
import { LockedError, revOf } from '../../../vibecut/engine/store.mjs';
import { SCRIPT_FILES, captionScript, captionSegments, createScriptFiles, findScript, scriptRev } from '../../../vibecut/src/script-file.mjs';
import { nativePath, withFileLock } from '../lib/portable.mjs';
import { findMainRoot, shortName } from '../common/paths.mjs';
import { LOADING_CSS, loading, toneBg } from '../common/loading.mjs';

import { CUE_MAX, CUE_NOTE_MAX, CUE_SHOTS, goneWith, normalizeCues, readCuesFile, SCRIPT_MAX, shotOf, takeOps, takeWhole, writeCues } from './cue-store.mjs';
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
const CUT_TREE = path.resolve(here, '..', '..', 'vibecut', 'engine', 'web', 'cut-tree.js');
const FUNCTIONS_JS = path.resolve(here, '..', '..', 'vibecut', 'engine', 'web', 'functions.js');
const CUE_KIT = path.resolve(here, '..', '..', 'vibecut', 'engine', 'web', 'cue-kit.js');
// 批注的输入框跟对话页是同一套样式（从 platform/lib/agent/chat.css 同步来的）
const SAY_CSS = readFileSync(path.join(path.dirname(CUE_KIT), 'say.css'), 'utf8');
const PAGE_HEAD = '<script src="/edit/cut/web/boot.js"></script>';

// 录音室是剪辑后台里自己写的那个（templates/vibecut/scripts/voice-recorder.mjs，固定 127.0.0.1:64979）：把它切到这个项目的目录，回带口令的地址。
// 别的项目有没存完的录音时它不让切，报的话给页面（recorderSaid）。
const RECORDER = path.resolve(here, '..', '..', 'vibecut', 'scripts', 'voice-recorder.mjs');
const SENT_DAYS = 14, VOICE_MAX = 15 << 20;   // 交给 Agent 以后画面挪进 批注画面/已发/，留 SENT_DAYS 天
const recorderOf = async () => RECORDER;
const openRecorder = async dir => {
  const script = await recorderOf(dir);
  return new Promise((done, fail) => execFile(process.execPath, [script, 'start', '--project-dir', dir, '--owner', String(process.pid)], { timeout: 20000, env: { ...process.env, CUPCAT_MAIN_ROOT: findMainRoot() } }, (error, out, err) => {
    const url = /录音页面：(http:\/\/127\.0\.0\.1:\d+\/\S*)/.exec(String(out || ''))?.[1];
    if (url) done(url); else if (/Cannot find module|ERR_MODULE_NOT_FOUND/.test(String(err || '') + (error?.message || ''))) fail(new Error('录音室没找到，请检查剪辑模板是否装好')); else fail(new Error((String(err || '').trim().split('\n').filter(l => /Error|错误|：/.test(l)).at(-1) || '录音室没开起来').replace(/^.*Error:\s*/, '').slice(0, 200)));
  }));
};
// 录音室没开成的那句话按界面语言给；没一个汉字的是程序的英文原文，不给
const recorderSaid = (text, lang) => (lang === 'en' ? (/未保存的录音/.test(text) ? 'There is an unsaved recording. Save or delete the draft before switching projects' : 'The recording room didn’t open. Try again later') : /[㐀-鿿]/.test(text) ? text : '录音室没开起来');
// 加进项目的文件：剪辑后台认的那几种，一个最大 8 GB
const IMPORT_EXT = new Set(['.mp4', '.mov', '.m4v', '.webm', '.mkv', '.mp3', '.wav', '.m4a', '.aac', '.png', '.jpg', '.jpeg', '.webp']);
const IMPORT_MAX = 8 * 1024 ** 3;
export function createEditCut({ vibecutFor, dirFor = async () => null, versions = async () => [], sendFile, fileThumb = async () => null, streams = null, tools = null, recorder = openRecorder, sendToChat = null, working = async () => false, voice = null, idForDir = () => '', fetchImpl = fetch, vendorDir = path.join(here, 'cut/vendor/fablecut'), webDir = path.join(here, 'cut') }) {
  // 这条视频的 Agent 是不是正在干活；问不到当没有
  const agentOn = async where => !!where?.dir && !!(await working({ dir: where.dir }).catch(() => false));
  // 这一条的哪个工程文件：variant 是版本，「版本~点」是版本树上的一个点——放成工程旁边的一个隐藏文件（动画按相对位置找得到），一天没看就清掉
  const docOf = async (id, variant) => {
    const [name, node] = variant.split('~'), vs = await versions(id), v = vs.find(x => x.id === name) || vs.find(x => x.id === '') || vs[0];
    if (!v || !node) return v;
    const tree = await readTree(v.file), dir = path.dirname(v.file), stem = path.basename(v.file, '.otio');
    if (node === tree.head) return v;
    const text = await nodeText(v.file, tree, node).catch(() => null);
    if (!text) return null;
    const file = path.join(dir, `.看-${stem}-${node}.otio`);
    if (await readFile(file, 'utf8').catch(() => '') !== text) await writeFile(file, text);
    for (const n of await readdir(dir)) if (/^\.看-.*\.otio$/.test(n) && n !== path.basename(file) && Date.now() - ((await stat(path.join(dir, n)).catch(() => null))?.mtimeMs ?? Date.now()) > 864e5) await rm(path.join(dir, n), { force: true }).catch(() => {});
    return { ...v, file, base: v.file };
  };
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
    // 规范见 templates/vibecut/docs/project.md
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
  // 下面两张手机页（剪辑预览、录音）全屏铺进屏幕挖孔区时按 --safe-* 让开（脚本照外壳发来的写，不全屏时是 0）：
  // 顶上和两边 body 让，底下由最下面那块自己让；底色和页面不同的条两边伸到屏幕边。页面样式里不写中文注释，会跟着发给英文界面
  // 手机端「剪辑」页（/edit/cut/film）：预览播放器贴顶，操作栏紧随其后；「素材」列工程用的素材、能导入素材
  const themeVars = () => {
    const light = '--bg:#fff;--ink:#14151a;--mute:#7b7f8c;--line:#e7e8ec;--wash:#f4f5f7;--honey:#f5b92e;--honey-ink:#8a5600;--rec:#e5342b;--saved:#24724e;';
    const dark = '--bg:#16171c;--ink:#eceef3;--mute:#9a9cab;--line:#2a2c35;--wash:#22242c;--honey:#f5b92e;--honey-ink:#f5b92e;--rec:#ef4444;--saved:#81c9a3;';
    return `:root{${light}color-scheme:light}:root[data-mode=dark]{${dark}color-scheme:dark}`;
  };
  const film = () => `<!doctype html><html lang="zh-CN" data-phone><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>预览</title><script src="/tone.js"></script><script src="/keep.js"></script><script src="/lang-en.js"></script><script src="/lang.js"></script>
<style>${themeVars()}*{box-sizing:border-box}html,body{margin:0;min-height:100%;background:var(--bg);color:var(--ink);font:15px/1.5 -apple-system,system-ui,"PingFang SC",sans-serif}
body{display:flex;flex-direction:column;height:100dvh;padding:var(--safe-top, 0px) var(--safe-right, 0px) 0 var(--safe-left, 0px)}[hidden]{display:none!important}
#cards{display:flex;padding:4px 14px 0;border-bottom:1px solid var(--line);flex:none}
#cards button{flex:1;border:0;border-bottom:2px solid transparent;background:none;color:var(--mute);font:inherit;font-size:14.5px;padding:8px 0;cursor:pointer;white-space:nowrap}
#cards #features-open{flex:none;width:44px;padding:0;line-height:0}#cards #features-open:active{opacity:.6}
#cards button[aria-selected="true"]{color:var(--ink);border-bottom-color:var(--honey);font-weight:600}
#assets{flex:1;overflow:auto;min-height:0;padding-bottom:var(--safe-bottom, 0px)}
.a-head{display:flex;flex-wrap:wrap;align-items:center;justify-content:flex-end;gap:4px 14px;padding:12px 16px;border-bottom:1px solid var(--line)}
.a-head span{flex:1 0 auto;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--mute);font-size:13.5px}
#import-other{border:0;background:none;color:var(--ink);font:inherit;font-size:13.5px;padding:6px 0;cursor:pointer;flex:none;white-space:nowrap}#import-other:active{opacity:.6}
#import{border:0;border-radius:99px;background:var(--honey);color:#14151a;font:inherit;font-size:13.5px;font-weight:600;padding:6px 14px;cursor:pointer;flex:none;white-space:nowrap}
#import:disabled{opacity:.6;cursor:default}
#a-list{overflow:hidden}
.a-row{display:flex;align-items:center;gap:12px;padding:10px 16px;border-bottom:1px solid var(--line)}
.a-row.can-open{cursor:pointer}.a-row.can-open:active:not(:has(button:active)){background:var(--wash)}
.a-ico{position:relative;width:48px;height:48px;flex:none;background:var(--wash);display:flex;align-items:center;justify-content:center;color:var(--mute);font-size:11.5px;white-space:nowrap;border-radius:6px;overflow:hidden}
.a-ico img,.a-ico video{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;pointer-events:none}
.a-detail{white-space:nowrap}.a-detail:not(:empty)::before{content:" · "}
.a-upsum{padding:10px 16px;border-bottom:1px solid var(--line);font-size:13px;color:var(--ink)}
.a-upsum .a-bar{margin-top:6px}
.a-text{flex:1;min-width:0}
.a-name{overflow:hidden;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;overflow-wrap:anywhere;line-height:1.35}
.a-meta{font-size:12.5px;color:var(--mute)}.a-naming{display:inline-flex;align-items:center;gap:5px;margin-left:8px;white-space:nowrap}.ad-file{color:var(--mute);font-size:12.5px;overflow-wrap:anywhere}
.a-badge{flex:none;font-size:12px;color:var(--mute);white-space:nowrap}
/* 点一条素材弹出来的窗：画面、能拖的进度条、拍了什么、片子里用在哪 */
#a-detail{inset:var(--safe-top,0px) var(--safe-right,0px) var(--safe-bottom,0px) var(--safe-left,0px);margin:auto;padding:0;border:0;border-radius:14px;width:min(560px,calc(100vw - 20px - var(--safe-left,0px) - var(--safe-right,0px)));max-height:calc(100dvh - 24px - var(--safe-top,0px) - var(--safe-bottom,0px));background:var(--bg);color:var(--ink);overflow:hidden}#a-detail[open]{display:flex;flex-direction:column}#a-detail::backdrop{background:rgba(0,0,0,.6)}
#a-detail .cue-toast{width:max-content;max-width:calc(100% - 28px);white-space:normal;box-sizing:border-box}.ad-body{overflow-y:auto;min-height:0;padding-bottom:14px}.ad-body video{width:100%;max-height:44dvh;background:#000;object-position:center}.ad-body h4{margin:16px 14px 6px;font-size:13px;font-weight:600;color:var(--mute)}.ad-say{margin:0 14px;font-size:15px;line-height:1.55}
.ad-top{position:sticky;top:0;z-index:2;background:var(--bg)}.ad-top>img{display:block;width:100%;max-height:52dvh;object-fit:contain;background:#000}.ad-view{position:relative;cursor:pointer}.ad-view.playing:not(.sound) .v-play{display:none}.ad-view.sound{height:112px;background:var(--wash)}.ad-bar{position:relative;height:30px;margin:10px 14px 0;cursor:pointer;touch-action:none;outline-offset:3px}.ad-segs{position:absolute;inset:0;overflow:hidden;border-radius:6px;background:color-mix(in srgb,var(--mute) 28%,var(--bg))}.ad-segs i{position:absolute;bottom:0;height:6px;box-sizing:border-box;border-top:1.5px solid var(--bg);background:var(--honey)}.ad-head{position:absolute;top:-4px;bottom:-4px;width:4px;margin-left:-2px;border-radius:2px;background:var(--ink);box-shadow:0 0 0 1.5px var(--bg);pointer-events:none}.ad-row{display:flex;flex-wrap:wrap;align-items:center;gap:6px 14px;padding:8px 14px 10px;font-size:12.5px;color:var(--mute);white-space:nowrap}.ad-time{margin-right:auto;font-variant-numeric:tabular-nums}.ad-key::before{content:"";display:inline-block;width:9px;height:4px;margin-right:5px;background:var(--honey);vertical-align:3px}.noin .ad-key{display:none}.ad-words{padding-top:6px}.ad-say+.ad-say{margin-top:8px}
.ad-part{display:flex;gap:10px;width:100%;padding:9px 14px;border:0;border-top:1px solid var(--line);background:none;color:inherit;font:inherit;font-size:14px;line-height:1.45;text-align:left;cursor:pointer}.ad-part:first-of-type{border-top:0}.ad-part:active{opacity:.6}.ad-part b{flex:none;width:84px;font-weight:600;font-size:12.5px;line-height:20px;font-variant-numeric:tabular-nums;color:var(--mute)}.ad-part span{flex:1;min-width:0}
.a-act{flex:none;border:0;background:none;color:var(--ink);font:inherit;font-size:13.5px;padding:10px 6px;cursor:pointer;white-space:nowrap}
.a-act:disabled{opacity:.6;cursor:default}.a-del{color:var(--rec)}
.a-bar{height:3px;background:var(--line);margin-top:6px}.a-bar i{display:block;height:100%;background:var(--honey);width:0}
.a-empty{padding:32px 16px;text-align:center;color:var(--mute)}
body:not(.assets) #assets{display:none!important}
body:not(.publish) #publish{display:none!important}
body:is(.assets,.publish) :is(.film,.bar),body.publish #vtabs{display:none!important}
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
.p-each-open{display:block;margin-top:12px;padding:6px 0;border:0;background:none;color:var(--mute);font:inherit;font-size:13px;white-space:nowrap;cursor:pointer}
.p-each-open::before{content:'▸';display:inline-block;margin-right:5px}
.p-each-open[aria-expanded="true"]::before{transform:rotate(90deg)}
.p-each-open:active{opacity:.65}
.p-each-row{display:flex;align-items:center;gap:8px;margin-top:8px}
.p-each[hidden],.p-each-row[hidden],.p-each-row .p-cp[hidden]{display:none}
.p-each-row label{flex:1;min-width:0;display:flex;align-items:center;gap:8px;font-size:13px}
.p-each-row label span{flex:none;width:5.6em;white-space:nowrap}
.p-each-row .p-at{color:var(--mute)}
.p-each-row.own .p-at{border-color:var(--honey);color:var(--ink)}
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
.film{--vh:calc(56dvh - var(--safe-top, 0px));flex:none}
.stage{position:relative;display:flex;flex-direction:column;min-height:0;background:#000;margin:0 calc(0px - var(--safe-right, 0px)) 0 calc(0px - var(--safe-left, 0px));padding:0 var(--safe-right, 0px) 0 var(--safe-left, 0px)}
/* 预览下面一排按钮；数字是还有几条没交出去的批注，圆点是有新的预览、点刷新才换 */
.rail{display:flex;align-items:center;gap:8px;padding:18px 12px 8px}
.r-btn{position:relative;flex:1 1 auto;min-width:0;height:36px;padding:0 6px;border:1px solid var(--line);border-radius:99px;background:var(--wash);color:var(--ink);font:inherit;font-size:13px;font-weight:600;cursor:pointer;white-space:nowrap}
.r-btn:active:not(:disabled){opacity:.65}.r-btn:disabled{opacity:.5;cursor:default}
#cue-mark{border-color:var(--honey)}
.r-n{position:absolute;top:-7px;right:-2px;min-width:18px;height:18px;padding:0 5px;border-radius:9px;background:var(--rec);color:#fff;font-size:11px;line-height:18px;text-align:center}
/* 刷新固定在最左边，跟页面顶上那个刷新钮一个样子（platform/web/shell.css 的 .mtop-refresh）：没新的是淡的线条，有新的整颗实心、外面一圈光扩散几下；换的时候转着 */
#versions[data-new]::after{content:"";position:absolute;top:-2px;right:6px;width:9px;height:9px;border-radius:50%;background:var(--rec)}
.bar:has(#note:empty){display:none}
body.noting .rail{display:none!important}
/* 写批注的时候画面冻住：进度条、播放、全屏都按不动，手指在画面上就是圈画 */
#ink{position:absolute;pointer-events:none;touch-action:none}body.noting #ink{pointer-events:auto;cursor:crosshair}
body.noting :is(.v-play,.v-low,.tl-pins){display:none!important}body.noting .tl-track{display:none}body.noting #vtabs{pointer-events:none;opacity:.5}
body.noting :is(.bar,.dl-box,#export-why){display:none!important}
/* 在看别的一版：只留画面，底下是选版或者那一版的说明 */
body.peek:not(.peek-tree) .rail,body.peek :is(.bar,.dl-box,#export-why,.tl-pins,#cues-panel,#vtabs){display:none!important}body.peek #cards{pointer-events:none;opacity:.5}
/* 从版本树上看的：按钮那排留着（泡泡窗贴着「版本」），先按不动 */
body.peek-tree .rail{pointer-events:none}body.peek-tree .rail>:not(#versions){opacity:.4}
/* 看的是旧版：画面顶上一整条红的，四周一圈红框，放着、停着、写批注时都在；整条都能点，点了换新的 */
.v-new{position:absolute;inset:0 0 auto;z-index:3;display:flex;align-items:center;justify-content:space-between;gap:10px;min-height:46px;padding:6px 10px 6px 14px;border:0;background:#c9302c;color:#fff;font:inherit;font-size:16px;font-weight:700;white-space:nowrap;text-align:left;cursor:pointer}.v-new[hidden],body.peek .v-new{display:none}.v-new:disabled{cursor:default}.v-new b{padding:7px 14px;border-radius:99px;background:#fff;color:#a3211d;font-size:14px}.v-new:disabled b{padding:0;background:none;color:#fff;font-weight:400}.v-new:not(:disabled):active b{opacity:.7}body.noting .v-new{pointer-events:none}body.noting .v-new:not(:disabled) b{display:none}
body:not(.peek) .stage:has(> .v-new:not([hidden]))::after{content:"";position:absolute;inset:0;z-index:3;border:4px solid #c9302c;pointer-events:none}
.v-seen{position:absolute;top:10px;left:50%;transform:translateX(-50%);max-width:calc(100% - 24px);padding:4px 12px;border-radius:99px;background:rgba(0,0,0,.65);color:#fff;font-size:12.5px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;pointer-events:none}
/* 弹出键盘、附了素材时地方不够：对话框整个露着，画面让着缩小 */
body.noting .film{flex:0 1 auto;min-height:0;display:flex;flex-direction:column}body.noting .stage{flex:0 1 auto}body.noting video{flex:0 1 auto}body.noting .rail{flex:none}body.noting #cues-panel{flex:1 0 auto}body.noting #cues-list{flex:1 1 0}body.noting #cues-list{pointer-events:none;opacity:.55}body.noting .cues-empty{visibility:hidden}
#buf{position:absolute;inset:0;background:rgba(0,0,0,.5);color:#fff;font-size:14px;text-align:center;pointer-events:none}
/* 圈在画面正中（cb-cover），字和取消在它下面 */
.stage:not(.ready):has(#buf:not([hidden])){min-height:200px}.buf-say{position:absolute;inset:calc(50% + 19px) 24px auto;display:flex;flex-direction:column;align-items:center;gap:8px;line-height:1.4}
.buf-stop{min-width:88px;height:40px;padding:0 20px;border:1.5px solid rgb(255 255 255/.7);border-radius:99px;background:none;color:#fff;font:inherit;font-weight:600;white-space:nowrap;cursor:pointer;pointer-events:auto}.buf-stop[hidden]{display:none}:is(.buf-stop,.v-stop):active{opacity:.6}:is(.buf-stop,.v-stop):disabled{opacity:.55;cursor:default}.v-stop{position:absolute;top:0;right:0;z-index:4;height:46px;padding:0 14px;border:0;background:none;color:#fff;font:inherit;font-size:14px;font-weight:700;white-space:nowrap;cursor:pointer}.v-stop[hidden],body.peek .v-stop,body.noting .v-stop,.v-new[hidden]+.v-stop{display:none}.v-new:has(+.v-stop:not([hidden])){padding-right:64px}
.dl-box .a-bar.indet i{width:38%;animation:cb-slide 1.2s ease-in-out infinite}
@keyframes cb-slide{0%{transform:translateX(-110%)}100%{transform:translateX(280%)}}
.v-play{position:absolute;inset:0;margin:auto;width:64px;height:64px;padding:0;border:0;border-radius:50%;background:rgba(0,0,0,.5);color:#fff;cursor:pointer;transition:opacity .16s}.v-play svg{width:32px;height:32px;fill:currentColor;display:block;margin:auto}.v-play:active{opacity:.6}
.v-low{position:absolute;left:0;right:0;bottom:0;display:flex;align-items:center;gap:4px;padding:26px calc(6px + var(--safe-right, 0px)) 12px calc(14px + var(--safe-left, 0px));background:linear-gradient(transparent,rgba(0,0,0,.55));color:#fff;font:600 12.5px/1 ui-monospace,SFMono-Regular,Menlo,monospace;white-space:nowrap;pointer-events:none;transition:opacity .16s}
#v-full{margin-left:auto;width:40px;height:36px;padding:0;border:0;background:none;color:#fff;cursor:pointer;pointer-events:auto}#v-full svg{width:20px;height:20px;fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round;stroke-linejoin:round;display:block;margin:auto}#v-full:active{opacity:.6}
.stage:not(.ready) :is(.v-play,.v-low),.stage:has(#buf:not([hidden])) .v-play{display:none}
.stage.playing .v-play,.stage.playing:not(.scrub) .v-low{opacity:0;pointer-events:none}.stage.playing:not(.scrub) #v-full{pointer-events:none}.stage.scrub .v-play{opacity:0}
/* 有现画的那层时，视频不许单独交给屏幕硬件合成：安卓上放着的视频会盖住叠在上面的字和动画，暂停了才露出来。差这一点点透明眼睛看不出，视频就跟别的一起画 */
.stage:has(#live:not([hidden])) video{filter:opacity(.999)}
/* 导出、存进手机的进度：占着批注列表那一块，完了列表再回来；跟着页面排，不弹窗、不浮在别的上面 */
.dl-box{flex:1;min-height:0;padding:18px 16px;border-top:1px solid var(--line)}.dl-box[hidden]{display:none}
body:not(.noting):has(#dl-box:not([hidden])) #cues-panel{display:none}
.dl-head{display:flex;align-items:center;justify-content:space-between;gap:12px;min-height:40px;font-size:16px;font-weight:600;color:var(--ink)}
.dl-head span{min-width:0;line-height:1.5;overflow-wrap:anywhere;font-variant-numeric:tabular-nums}
.dl-head .a-act{flex:none;min-width:72px;height:40px;padding:0 16px;border:1px solid var(--line);border-radius:99px;font-size:15px;font-weight:600;color:var(--ink);white-space:nowrap}
.dl-box .a-bar{height:8px;margin-top:12px;border-radius:99px;overflow:hidden}
body.assets .dl-box,body.publish .dl-box{display:none!important}
video{display:block;width:100%;height:auto;max-height:var(--vh);min-height:0;object-fit:contain;object-position:top center}
video:fullscreen{max-height:none;object-position:center}
/* 现画的动画和字盖在视频画面正上方（live.js 按画面的位置摆），别的按钮都在它上面 */
#live{position:absolute;overflow:hidden;isolation:isolate;pointer-events:none}#live~*{z-index:2}
.stage:fullscreen{justify-content:center;padding:0}.stage:fullscreen video{max-height:100dvh;height:100%;object-position:center}
.bar{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:2px 16px 8px;flex:none}
#note{color:var(--mute);font-size:13.5px;min-width:0;flex:1}
#export-why{margin:0;padding:0 16px 10px;color:var(--rec);font-size:13px;flex:none}body.assets #export-why,body.publish #export-why{display:none}
#cues-panel{flex:1;min-height:0;display:flex;flex-direction:column;overflow:hidden}
body.assets #cues-panel,body.publish #cues-panel,body.empty #cues-panel{display:none!important}
/* 唯一的进度条：骑在画面下沿上，修改意见的标记也在这条上；触摸的范围比看得见的高 */
.tl-track{position:absolute;left:0;right:0;bottom:-15px;height:30px;z-index:4;display:flex;align-items:center;cursor:pointer;touch-action:none;outline-offset:-4px;user-select:none;-webkit-user-select:none;-webkit-touch-callout:none}
.tl-rail{width:100%;height:4px;background:color-mix(in srgb,var(--mute) 45%,var(--bg));position:relative;overflow:hidden;transition:height .12s}
.tl-buf,.tl-prog{position:absolute;left:0;top:0;bottom:0;width:0}.tl-buf{background:color-mix(in srgb,var(--mute) 80%,var(--bg))}.tl-prog{background:var(--honey)}
/* 时间轴（手势在 tl-zoom.js）从上往下三行：上一版改过的几段（蓝）、镜头（一段颜色一个，放过的深、没放到的淡）、口播字幕。没有的那行不占地方；放大了、放得下字才写字：改了什么、几秒、说的什么 */
.tl-track{--shot0:#5f8fc9;--shot1:#4f9f8d;--shot2:#8d7bbd;--shot3:#c98763;--shot4:#5a9fb8;--shot5:#8a9f5c;--shot6:#b9789a}
.tl-clip,.tl-wide{position:absolute;inset:0}.tl-wide{right:auto;width:100%;display:flex;flex-direction:column;justify-content:center;gap:2px;transform-origin:0 0}
.tl-track.shots{--h:calc(40px + var(--chg,0px));left:12px;right:12px;bottom:calc(-4px - var(--h));height:var(--h);display:block}.film:has(.tl-track.has-chg){--chg:17px}.stage:has(.shots)+.rail{padding-top:calc(56px + var(--chg,0px))}
.shots.zoomed .tl-clip{overflow-x:clip;overflow-y:visible}.shots .tl-wide{padding:5px 0}
.tl-chg{display:none;position:relative;flex:none;height:15px;pointer-events:none}.shots.has-chg .tl-chg{display:block}
.tl-chg i,.tl-shots i{position:absolute;top:0;bottom:0;box-sizing:border-box;overflow:hidden;font-style:normal;container-type:inline-size}
.tl-track u{display:none;padding:0 4px;text-decoration:none;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-size:10.5px;line-height:15px}@container (min-width:34px){.tl-track u{display:block}}
.tl-chg i{min-width:5px;border-radius:3px;background:#3b82f6;color:#fff}
.tl-shots{position:absolute;inset:0;pointer-events:none}.tl-shots i{border-right:1px solid var(--bg);background:color-mix(in srgb,var(--c) 38%,var(--bg))}.tl-shots u{line-height:30px;font-weight:600;color:var(--ink)}.tl-shots i:last-child{border-right:0}.tl-shots i.past{background:var(--c)}.tl-shots i.past u{color:#fff}.tl-shots i.on{background:color-mix(in srgb,var(--c) 38%,var(--bg)) linear-gradient(var(--c),var(--c)) left/var(--done,0%) 100% no-repeat;box-shadow:inset 0 0 0 1.5px var(--c)}
.shots .tl-rail,.stage.scrub .shots .tl-rail{flex:none;height:30px;overflow:visible;background:none}.tl-shots i:first-child{border-radius:6px 0 0 6px}.tl-shots i:last-child{border-radius:0 6px 6px 0}.tl-shots i:only-child{border-radius:6px}
.shots .tl-buf{top:auto;bottom:0;height:2px;background:color-mix(in srgb,var(--ink) 55%,transparent)}.shots .tl-buf.full,.shots .tl-prog{display:none}
.shots .tl-head{top:0;bottom:0;width:3px;height:auto;border-radius:2px;box-shadow:0 0 0 1.5px var(--bg);transform:translateX(-50%)}.shots .tl-head::before{content:"";position:absolute;left:50%;top:-5px;width:11px;height:11px;border-radius:50%;background:var(--honey);box-shadow:0 0 0 1.5px var(--bg);transform:translateX(-50%)}.stage.scrub .shots .tl-head{transform:translateX(-50%)}
/* 放大时最底下一条：整条里现在看的是哪一截 */
.tl-over{display:none;position:absolute;left:0;right:0;bottom:-3px;height:3px;border-radius:2px;background:color-mix(in srgb,var(--mute) 28%,var(--bg));pointer-events:none}.shots.zoomed .tl-over{display:block}.tl-over i{position:absolute;top:0;bottom:0;border-radius:2px;background:var(--mute)}
/* 拖到改过的地方：上面冒出一句改了什么 */
.tl-tip{position:absolute;left:12px;right:12px;bottom:10px;z-index:5;width:fit-content;max-width:calc(100% - 24px);margin:0 auto;padding:6px 12px;border-radius:10px;background:#3b82f6;color:#fff;font-size:13px;line-height:1.35;pointer-events:none}
.tl-head{position:absolute;top:50%;left:7px;width:14px;height:14px;border-radius:50%;background:var(--honey);box-shadow:0 1px 4px rgba(0,0,0,.4);transform:translate(-50%,-50%);pointer-events:none;z-index:2;transition:transform .12s}
.stage.scrub .tl-rail{height:7px}.stage.scrub .tl-head{transform:translate(-50%,-50%) scale(1.35)}
.tl-pins{position:absolute;inset:0;pointer-events:none;z-index:3}
.tl-pin{position:absolute;top:50%;width:16px;height:24px;border:0;background:transparent;padding:0;transform:translate(-50%,-50%);cursor:pointer;pointer-events:auto;display:flex;align-items:center;justify-content:center}
.tl-pin::after{content:"";width:4px;height:16px;border-radius:2px;background:var(--ink);box-shadow:0 0 0 1.5px var(--bg);transition:transform .12s}
.tl-pin.active::after{transform:scale(1.25)}
#cues-list{flex:1;min-height:0;overflow-y:auto;padding-bottom:calc(16px + max(env(safe-area-inset-bottom, 0px), var(--safe-bottom, 0px)));display:flex;flex-direction:column}
.cues-empty .c-btn{margin-left:10px}.cues-empty{margin:auto;padding:18px 12px;text-align:center;color:var(--mute);font-size:13px;line-height:1.5}
.cue-row{flex:none;display:flex;align-items:center;gap:10px;padding:9px 14px;border-bottom:1px solid var(--line);transition:background .12s}
.cue-row.active{background:color-mix(in srgb,var(--honey) 10%,var(--bg))}
.cue-time{flex:none;border:1px solid var(--line);border-radius:8px;background:var(--wash);color:var(--ink);font:600 12.5px/1 ui-monospace,SFMono-Regular,Menlo,monospace;padding:7px 8px;cursor:pointer;white-space:nowrap}.cue-time:active{opacity:.7}
.cue-row.active .cue-time{border-color:var(--honey);background:var(--honey);color:#14151a}
.cue-main{flex:1;min-width:0;border:0;background:none;color:inherit;font:inherit;padding:0;text-align:left;cursor:pointer;display:flex;align-items:center;gap:10px}
.cue-thumb{flex:none;width:44px;height:34px;background:var(--wash);overflow:hidden;display:flex;align-items:center;justify-content:center;font-size:11px;color:var(--mute)}
.cue-thumb img{width:100%;height:100%;object-fit:cover;display:block}
.cue-info{flex:1;min-width:0;display:flex;flex-direction:column;gap:2px}
.cue-note{font-size:13.5px;color:var(--ink);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.cue-sub{font-size:12px;color:var(--mute);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.c-btn{border:1px solid var(--line);border-radius:99px;background:var(--bg);color:var(--ink);font:inherit;font-size:13px;min-height:34px;padding:5px 12px;cursor:pointer;white-space:nowrap;flex:none}.c-btn:disabled{opacity:.5;cursor:default}.c-btn:active:not(:disabled){opacity:.7}
.cue-toast{position:fixed;left:50%;bottom:calc(24px + max(env(safe-area-inset-bottom, 0px), var(--safe-bottom, 0px)));transform:translateX(-50%);max-width:calc(100vw - 32px);padding:8px 16px;border-radius:99px;background:var(--ink);color:var(--bg);font-size:13.5px;font-weight:500;white-space:nowrap;box-shadow:0 4px 16px rgba(0,0,0,.22);pointer-events:none;z-index:50}
#note.click{color:var(--ink);cursor:pointer;text-decoration:underline}
body.empty .film,body.empty #vtabs{display:none!important}
body.assets.empty #vtabs{display:none!important}
body.empty .bar{display:flex;flex:1;flex-direction:column;justify-content:center;border:0}
body.empty #note{flex:none;text-align:center}
body.working #export{display:none}
${LOADING_CSS}
${SAY_CSS}
/* 输入框的样式照对话页；颜色的名字两边不一样，在这里对上 */
.say,.menu,.vt{--paper:var(--bg);--honey-ink:#2b1f00}
</style></head><body class="empty">
<div id="cards"><div role="tablist" style="display:contents"><button type="button" role="tab" data-card="film" aria-selected="true">预览</button><button type="button" role="tab" data-card="assets" aria-selected="false">素材</button><button type="button" role="tab" data-card="publish" aria-selected="false">发布</button></div><button type="button" id="features-open" aria-label="功能" title="功能"><svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 6.5H9.4a2.3 2.3 0 1 1 3.2 0H16a1.5 1.5 0 0 1 1.5 1.5v3.4a2.3 2.3 0 1 1 0 3.2V18a1.5 1.5 0 0 1-1.5 1.5H6A1.5 1.5 0 0 1 4.5 18v-3.4a2.3 2.3 0 1 0 0-3.2V8A1.5 1.5 0 0 1 6 6.5z"/></svg></button></div>
<div id="vtabs" role="tablist" hidden></div>
<div id="film" class="film"><div class="stage"><video id="v" playsinline preload="none"></video><div id="live" aria-hidden="true" hidden></div><canvas id="ink" role="img" aria-label="圈画"></canvas><button id="v-new" class="v-new" type="button" hidden><span>你看的是旧版</span><b>看新版</b></button><button id="v-stop" class="v-stop" type="button" hidden>取消</button><div id="v-seen" class="v-seen" hidden><span>正在看：</span><span id="v-seen-name" translate="no"></span></div><div id="buf" role="status" aria-live="polite" hidden><span class="cb-loading cb-cover" aria-label="正在缓冲"></span><div class="buf-say"><span id="buf-text">正在缓冲…</span><button id="buf-stop" class="buf-stop" type="button" hidden>取消</button></div></div><button id="v-play" class="v-play" type="button" aria-label="播放视频"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.2v13.6L19 12z"/></svg></button><div class="v-low"><span id="tl-cur">00:00</span> / <span id="tl-dur">00:00</span><button id="v-full" type="button" aria-label="全屏"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5"/></svg></button></div><div id="tl-track" class="tl-track" data-swipe role="slider" tabindex="0" aria-label="时间轴" aria-valuemin="0" aria-valuemax="0" aria-valuenow="0"><div class="tl-clip"><div id="tl-wide" class="tl-wide"><div id="tl-chg" class="tl-chg" aria-hidden="true"></div><div class="tl-rail"><div id="tl-shots" class="tl-shots" aria-hidden="true"></div><div id="tl-buf" class="tl-buf"></div><div id="tl-prog" class="tl-prog"></div></div><div id="tl-head" class="tl-head"></div><div id="tl-pins" class="tl-pins"></div></div></div><div class="tl-over" aria-hidden="true"><i id="tl-view"></i></div></div><div id="tl-tip" class="tl-tip" hidden></div></div><div class="rail"><button id="cue-mark" class="r-btn r-main" type="button" disabled>批注</button><button id="cue-send" class="r-btn r-main" type="button" hidden><span>执行</span><b id="cue-n" class="r-n" translate="no"></b></button><button id="versions" class="r-btn r-main" type="button">版本</button><button id="export" class="r-btn r-main" type="button" hidden>导出</button></div></div>
<div class="bar"><div id="note" role="status" aria-live="polite">${loading('正在读', 'cb-page')}</div></div>
<div id="dl-box" class="dl-box" hidden><div class="dl-head"><span id="dl-text" role="status" aria-live="polite"></span><button id="dl-cancel" type="button" class="a-act" hidden>取消</button></div><div id="dl-bar" class="a-bar"><i></i></div></div>
<p id="export-why" role="status" hidden></p>
<section id="cues-panel" aria-label="待改批注"><div id="cues-list"></div></section>
<div id="assets"><div class="a-head"><span id="a-sum">素材</span><button id="import-other" type="button">导入其他文件</button><button id="import" type="button">导入素材</button><input id="pick" type="file" multiple accept="image/*,video/*" hidden><input id="pick-other" type="file" multiple hidden></div><div id="a-up"></div><div id="a-list"></div></div>
<div id="publish" role="tabpanel"></div>
<div id="cue-toast" class="cue-toast" role="status" aria-live="polite" hidden></div>
<script src="/edit/cut/web/send-file.js"></script><script src="/edit/cut/web/headset.js"></script><script src="/edit/cut/web/swipe.js"></script><script src="/edit/cut/web/tl-zoom.js"></script><script src="/edit/cut/web/pieces.js"></script><script src="/edit/cut/web/live.js"></script><script src="/edit/cut/web/cue-kit.js"></script><script src="/edit/cut/web/cut-tree.js"></script><script src="/edit/cut/web/functions.js"></script><script src="/edit/cut/web/film.js"></script></body></html>`;
  // 手机录音页：纯粹的大字提词稿 + 底部轻录音与浮窗提词，录完自动存进剪辑素材并弹提示。
  const mobileAudio = (lang = '') => {
    const en = lang === 'en';
    return `<!doctype html><html lang="${en ? 'en' : 'zh-CN'}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${en ? 'Script' : '稿子'}</title><script src="/tone.js"></script>
<style>${themeVars()}*{box-sizing:border-box}html,body{margin:0;height:100%;background:var(--bg);color:var(--ink);font:15px/1.55 -apple-system,system-ui,"PingFang SC",sans-serif}[hidden]{display:none!important}
body{display:flex;flex-direction:column;height:100dvh;overflow:hidden;padding:var(--safe-top, 0px) var(--safe-right, 0px) 0 var(--safe-left, 0px)}
.head{padding:10px 14px 8px;flex:none;display:flex;align-items:center;gap:8px}.head h1{flex:1;min-width:0;margin:0;font-size:16px;font-weight:700;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.badge{font-size:12.5px;border-radius:99px;color:var(--mute);white-space:nowrap}.badge:not(:empty){padding:3px 10px}.recording .badge{background:var(--rec);color:#fff}
.panel{flex:1;min-height:0;display:flex;flex-direction:column}
#script-box{border-top:1px solid var(--line)}
.script-bar{flex:none;display:flex;align-items:center;gap:8px;padding:6px 14px;border-bottom:1px solid var(--line)}
.script-note{flex:1;min-width:0;color:var(--mute);font-size:12.5px}
.script-note[data-state="scriptSaved"]{color:var(--saved)}.script-note[data-state="scriptSaveFail"],.script-note[data-state="scriptFail"],.script-note[data-state="scriptClash"]{color:var(--rec)}
.script-actions{display:flex;flex-wrap:wrap;gap:6px;padding:6px 14px;border-bottom:1px solid var(--line)}
#script-save:not(:disabled){background:var(--honey);color:#14151a;border-color:var(--honey);font-weight:600}
.font{display:flex;flex:none;align-items:center;gap:4px;white-space:nowrap;font-size:12px;color:var(--mute)}.font input{width:clamp(42px,15vw,84px);margin:0;accent-color:var(--honey)}
#script-loading:not([hidden]){position:relative;flex:1;min-height:0}#script-body{flex:1;min-height:0;width:100%;margin:0;padding:12px 16px 16px;border:0;outline:0;resize:none;background:transparent;color:inherit;font:inherit;font-weight:500;line-height:1.65;overflow-y:auto}#script-body::placeholder{color:var(--mute);font-weight:400}
.deck{flex:none;border-top:1px solid var(--line);background:var(--wash);margin:0 calc(0px - var(--safe-right, 0px)) 0 calc(0px - var(--safe-left, 0px));padding:6px calc(12px + var(--safe-right, 0px)) calc(8px + max(env(safe-area-inset-bottom, 0px), var(--safe-bottom, 0px))) calc(12px + var(--safe-left, 0px));display:flex;flex-direction:column;gap:6px}
.deck-feedback{display:flex;align-items:center;justify-content:space-between;gap:8px}
.deck-feedback:not(:has(.badge:not(:empty),#up-retry:not([hidden]))){display:none}
#error{white-space:pre-line}
.deck-row{display:flex;align-items:center;justify-content:space-between;gap:8px;min-height:48px}
.deck-left{flex:1 1 auto;min-width:0;display:flex;align-items:center;gap:6px}
.dict-zone{flex:0 0 auto;min-width:0;display:flex;align-items:center;gap:6px}
.rec-group{flex:0 1 auto;min-width:0;display:flex;align-items:center;gap:6px;padding:3px 6px 3px 4px;border:1px solid var(--line);border-radius:99px;background:var(--bg)}
.deck[data-mode="rec"] .deck-left,.deck[data-mode="up"] .deck-left{flex:0 0 auto}
.deck[data-mode="rec"] .rec-group,.deck[data-mode="up"] .rec-group{padding:0;border-color:transparent;background:transparent}
.deck-row:has(#dict-busy:not([hidden]),#dict-wave:not([hidden]),#dict-time:not([hidden])) .deck-left{display:none}
.deck-row:has(#dict-busy:not([hidden]),#dict-wave:not([hidden]),#dict-time:not([hidden])) .dict-zone{flex:1;justify-content:flex-end}
.deck-row:has(#dict-busy:not([hidden]),#dict-wave:not([hidden]),#dict-time:not([hidden])) #dict-wave{flex:1;width:auto;max-width:220px}
.sr-only{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0}
.rec-group .mic{display:inline-flex;align-items:center;gap:4px;min-width:0;max-width:100%;flex:0 1 auto;color:var(--mute);font-size:12.5px;white-space:nowrap}
.rec-group .mic select{display:none}
.mic-pick{display:inline-flex;align-items:center;gap:4px;min-width:0;max-width:100%;height:34px;padding:0 6px 0 8px;border:0;border-radius:99px;background:transparent;color:var(--ink);font-family:inherit;font-size:12.5px;font-weight:500;line-height:1;white-space:nowrap;cursor:pointer}
.mic-pick:hover,.mic-pick:focus-visible,.mic-pick[aria-expanded="true"]{background:color-mix(in oklab,var(--ink) 8%,transparent)}
.mic-pick:focus-visible{outline:2px solid var(--honey);outline-offset:2px}
.mic-pick:disabled{opacity:.55;cursor:default}
.mic-pick .plabel{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.mic-pick .mic-caret{flex:none;width:12px;height:12px;opacity:.6;background:currentColor;-webkit-mask:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16' fill='none' stroke='%23000' stroke-width='1.8' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M4 6l4 4 4-4'/%3E%3C/svg%3E") center/contain no-repeat;mask:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16' fill='none' stroke='%23000' stroke-width='1.8' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M4 6l4 4 4-4'/%3E%3C/svg%3E") center/contain no-repeat}
.rec-group .mic #mic-ask{border:0;background:transparent;padding:0 8px}
.popback{position:fixed;inset:0;z-index:35;background:rgb(0 0 0 / .42)}
.popback[hidden]{display:none}
.menu{position:fixed;left:0;right:0;bottom:0;z-index:40;max-height:76dvh;overflow-y:auto;border-top:1px solid var(--line);border-radius:18px 18px 0 0;background:var(--bg);padding:10px 14px calc(18px + max(env(safe-area-inset-bottom, 0px), var(--safe-bottom, 0px)));box-shadow:0 -8px 30px rgb(0 0 0 / .28)}
.menu[hidden]{display:none}
.menu-grip{width:38px;height:4px;border-radius:99px;background:var(--line);margin:2px auto 10px}
.menu-title{padding:0 10px 8px;font-size:13px;font-weight:600;color:var(--mute)}
.menu .item{display:block;width:100%;min-height:44px;padding:9px 12px 9px 30px;border:0;border-radius:11px;background:none;color:var(--ink);font-family:inherit;font-size:15px;line-height:1.35;text-align:left;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;cursor:pointer;position:relative}
.menu .item:hover:not(:disabled),.menu .item:focus-visible{background:var(--wash)}
.menu .item:focus-visible{outline:2px solid var(--honey);outline-offset:-2px}
.menu .item:disabled{opacity:.45;cursor:default}
.menu .item[aria-selected="true"]{font-weight:600}
.menu .item[aria-selected="true"]::before{content:"";position:absolute;left:12px;top:50%;width:4px;height:8px;margin-top:-6px;border:solid var(--honey);border-width:0 2px 2px 0;transform:rotate(45deg)}
.btn.sm{min-height:30px;height:30px;padding:0 10px;font-size:12.5px}
.tbtn{flex:none;width:36px;height:36px;padding:0;border:0;border-radius:50%;background:none;color:var(--mute);display:grid;place-items:center;cursor:pointer;touch-action:none;user-select:none;-webkit-user-select:none;-webkit-touch-callout:none}
.tbtn:hover,.tbtn:focus-visible{background:color-mix(in oklab,var(--ink) 8%,transparent);color:var(--ink)}
.tbtn:focus-visible{outline:2px solid var(--honey);outline-offset:2px}
.tbtn:disabled{opacity:.4;cursor:default}
.tbtn::before{content:"";width:18px;height:18px;background:currentColor;-webkit-mask:var(--icon) center/contain no-repeat;mask:var(--icon) center/contain no-repeat}
.tbtn.mic{--icon:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%23000' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Crect x='9' y='2' width='6' height='12' rx='3'/%3E%3Cpath d='M5 10a7 7 0 0 0 14 0M12 17v5M8 22h8'/%3E%3C/svg%3E")}
.tbtn.mic[data-rec="1"]{background:color-mix(in oklab,#d64541 18%,transparent);color:#d64541;animation:breathe 1s ease-in-out infinite}
.tbtn.mic[data-rec="1"][data-cancel="1"]{background:#d64541;color:#fff;animation:none}
.tbtn.mic[data-open]{opacity:.45}
.rectime{flex:none;font-size:12px;font-weight:600;font-variant-numeric:tabular-nums;color:#d64541;white-space:nowrap}
.rectime[hidden]{display:none}
.recwave{flex:0 1 140px;min-width:60px;width:140px;height:22px}
.recwave[hidden]{display:none}
.recbusy{flex:0 1 auto;min-width:0;display:inline-flex;align-items:center;gap:4px;color:var(--honey);font-size:12.5px;font-weight:600;white-space:nowrap}
.recbusy[hidden],.recbusy [hidden]{display:none}
.recbusy button{margin-left:4px;padding:5px 10px;border:1px solid var(--line);border-radius:99px;background:var(--bg);color:var(--ink);font-family:inherit;font-size:12.5px;font-weight:500;line-height:1.2;white-space:nowrap;cursor:pointer;flex:none}
.recbusy[data-failed]{color:var(--mute)}
.recbusy[data-failed] .cb-loading{display:none}
#dict-say{min-width:0;overflow:hidden;text-overflow:ellipsis}
@keyframes breathe{0%,100%{opacity:1}50%{opacity:.55}}
@media (prefers-reduced-motion:reduce){.tbtn.mic[data-rec="1"]{animation:none}}
.deck:not([data-mode="rec"]) #time,.deck:not([data-mode="rec"]) #meter{display:none}
.deck[data-mode="rec"] .dict-zone,.deck[data-mode="rec"] .mic,.deck[data-mode="rec"] #float,.deck[data-mode="up"] .dict-zone,.deck[data-mode="up"] .mic,.deck[data-mode="up"] #float{display:none}
.clock{font-size:18px;font-weight:600;font-feature-settings:"tnum";min-width:3.2em}
#meter{flex:1;min-width:0;height:6px;border-radius:99px;background:var(--line)}
.rec{width:44px;height:44px;border-radius:50%;border:0;background:transparent;position:relative;cursor:pointer;padding:0;font-size:0;flex:none;--mic-icon:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%23000' stroke-width='2.2' stroke-linecap='round' stroke-linejoin='round'%3E%3Crect x='9' y='2' width='6' height='12' rx='3'/%3E%3Cpath d='M5 10a7 7 0 0 0 14 0M12 17v5M8 22h8'/%3E%3C/svg%3E")}
.rec::after{content:"";position:absolute;inset:4px;border-radius:50%;background:var(--rec);transition:inset .15s,border-radius .15s}
.rec::before{content:"";position:absolute;left:50%;top:50%;width:18px;height:18px;transform:translate(-50%,-50%);z-index:1;background:#fff;-webkit-mask:var(--mic-icon) center/contain no-repeat;mask:var(--mic-icon) center/contain no-repeat;transition:opacity .15s}
.deck[data-mode="rec"] .rec{background:color-mix(in oklab,var(--rec) 20%,transparent)}
.deck[data-mode="rec"] .rec::after{inset:14px;border-radius:4px}
.deck[data-mode="rec"] .rec::before{opacity:0}
.rec:disabled{opacity:.4;cursor:default}
.btn{border:1px solid var(--line);border-radius:99px;background:var(--bg);color:var(--ink);font:inherit;font-size:13px;min-height:40px;padding:6px 12px;cursor:pointer;white-space:nowrap;flex:none}.btn:disabled{opacity:.55}
#float{display:inline-flex;align-items:center;gap:5px;min-height:36px;height:36px;padding:0 10px;border-color:var(--honey);color:var(--honey-ink);--cam-icon:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%23000' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Crect x='2' y='6' width='14' height='12' rx='2.5'/%3E%3Cpath d='M16 10.5l6-3.5v10l-6-3.5z'/%3E%3C/svg%3E")}
#float::before{content:"";width:16px;height:16px;flex:none;background:currentColor;-webkit-mask:var(--cam-icon) center/contain no-repeat;mask:var(--cam-icon) center/contain no-repeat}
.err{margin:0;color:var(--rec);font-size:13px}.prog{width:100%;accent-color:var(--honey)}
.toast{position:fixed;left:50%;bottom:calc(84px + max(env(safe-area-inset-bottom, 0px), var(--safe-bottom, 0px)));transform:translateX(-50%);max-width:calc(100vw - 32px);padding:8px 16px;border-radius:99px;background:var(--ink);color:var(--bg);font-size:13.5px;font-weight:500;white-space:nowrap;box-shadow:0 4px 16px rgba(0,0,0,.22);pointer-events:none;z-index:20}
${LOADING_CSS}
</style></head><body>
<header class="head"><h1 id="title">${en ? 'Script' : '稿子'}</h1></header>
<section id="script-box" class="panel" aria-label="${en ? 'Script' : '提词稿'}">
  <div class="script-bar">
    <span id="script-note" class="script-note" role="status"></span>
    <label class="font"><span id="font-label">${en ? 'Size' : '字号'}</span><input id="font" type="range" min="16" max="56" step="1" value="26" aria-label="${en ? 'Script font size' : '提词字号'}"></label>
    <button id="script-save" class="btn sm" type="button" disabled>${en ? 'Save' : '保存'}</button>
  </div>
  <div id="script-actions" class="script-actions" hidden><button id="script-a" class="btn" type="button" hidden></button><button id="script-b" class="btn" type="button" hidden></button></div>
  <div id="script-loading">${loading(en ? 'Loading' : '正在读', 'cb-pane')}</div>
  <textarea id="script-body" hidden translate="no" spellcheck="false" aria-label="${en ? 'Script' : '提词稿'}"></textarea>
</section>
<section id="deck" class="deck" aria-label="${en ? 'Recording controls' : '录制控件'}">
  <progress id="progress" class="prog" max="1" value="0" hidden></progress>
  <p id="error" class="err" role="alert" hidden></p>
  <div class="deck-feedback"><span id="status" class="badge" role="status" aria-live="polite"></span><button id="up-retry" class="btn sm" type="button" hidden>${en ? 'Upload again' : '重新上传'}</button></div>
  <div class="deck-row">
    <div class="deck-left">
      <div class="rec-group">
        <button id="toggle" class="rec" type="button" aria-label="${en ? 'Start recording' : '开始录音'}">${en ? 'Start recording' : '开始录音'}</button>
        <div class="mic"><label id="mic-label" class="sr-only" for="mic">${en ? 'Microphone' : '麦克风'}</label><select id="mic" translate="no" hidden tabindex="-1" aria-hidden="true"></select><button id="mic-pick" class="mic-pick" type="button" hidden aria-haspopup="listbox" aria-expanded="false"><span id="mic-text" class="plabel" translate="no"></span><span class="mic-caret" aria-hidden="true"></span></button><button id="mic-ask" class="btn sm" type="button">${en ? 'Choose microphone' : '选择麦克风'}</button></div>
        <button id="pause" class="btn" type="button" hidden>${en ? 'Pause' : '暂停'}</button>
        <button id="up-cancel" class="btn" type="button" hidden>${en ? 'Cancel' : '取消'}</button>
      </div>
      <button id="float" class="btn sm" type="button" hidden>${en ? 'Teleprompter' : '浮窗'}</button>
    </div>
    <div id="time" class="clock">00:00</div>
    <canvas id="meter" width="200" height="6" aria-label="${en ? 'Volume' : '音量'}"></canvas>
    <div class="dict-zone">
      <canvas id="dict-wave" class="recwave" hidden aria-hidden="true"></canvas>
      <span id="dict-busy" class="recbusy" role="status" hidden><i class="cb-loading inline"></i><span id="dict-say">${en ? 'Transcribing' : '识别中'}</span><button id="dict-retry" type="button" hidden>${en ? 'Retry' : '重试'}</button><button id="dict-cancel" type="button">${en ? 'Cancel' : '取消'}</button></span>
      <span id="dict-time" class="rectime" hidden>0:00</span>
      <button id="dictate" class="tbtn mic" type="button" aria-label="${en ? 'Voice input' : '语音输入'}"></button>
    </div>
  </div>
</section>
<div id="mic-back" class="popback" hidden></div>
<div id="mic-menu" class="menu" role="listbox" aria-label="${en ? 'Choose microphone' : '选择麦克风'}" hidden></div>
<div id="toast" class="toast" role="status" aria-live="polite" hidden></div>
<script src="/edit/cut/web/send-file.js"></script><script src="/edit/cut/web/headset.js"></script><script src="/edit/cut/web/mobile-audio.js"></script></body></html>`;
  };
  // 「发布」那一页：上面三版封面并排（一样高、按比例分满一行，名字写在底下），下面是文案——标题最大，各平台的配文一条一块，最后是标签；
  // 每块右上角「复制」，字也能直接选中。发布照这一页原样填，不另加字（见 templates/media/skills/publish/docs/prepare.md「标题和配文」）
  function sheet(id, m) {
    const fileUrl = (rel, v = '') => `/edit/cut/file/${encodeURIComponent(id)}/${rel.split('/').map(encodeURIComponent).join('/')}${v ? `?v=${encodeURIComponent(v)}` : ''}`;
    const title = m.copy.find(c => c.name === '标题'), rest = m.copy.filter(c => c !== title);
    const copyBtn = text => `<button type="button" class="cp" data-text="${esc(text)}">复制</button>`;
    return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>发布</title><script src="/tone.js"></script><style>
:root { --paper: #fff; --ink: #14151a; --mute: #7b7f8c; --line: #e7e8ec; --wash: #f4f5f7; --honey: #f5b92e; color-scheme: light; }
:root[data-mode=dark] { --paper: #16171c; --ink: #eceef3; --mute: #9a9cab; --line: #2a2c35; --wash: #22242c; color-scheme: dark; }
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

  // 执行一版的批注。同一版一次只发一趟：手机没等到回话再点一次的，等前一趟完了再看还剩什么，不会发两遍
  const applying = new Map();
  async function applyCues(got, send) {
    const where = await dirFor(String(got?.id || ''), { exact: true });
    if (!where) { send(404, { error: '没有这个视频' }); return; }
    if (!sendToChat) { send(503, { error: '当前无法发给对话' }); return; }
    const file = path.join(where.dir, 'project', 'cues.json'), sentDir = path.join(where.dir, CUE_SHOTS, '已发');
    let cur;
    try { cur = await readCuesFile(file); }
    catch { send(500, { error: '待改批注读不出来' }); return; }
    const variant = String(got?.variant || ''), vs = await versions(String(got?.id || '')), v = vs.find(x => x.id === variant);
    if (vs.length && !v) { send(404, { error: '没有这个版本了，换一版再发' }); return; }
    const list = cur.cues.filter(c => (c.variant || '') === variant).sort((a, b) => (a.time ?? 1e9) - (b.time ?? 1e9));
    if (!list.length) { send(400, { error: '还没有待改批注' }); return; }
    // 画面另抄一份给消息指着：列表里的撤掉以后原图就清了
    const batch = Date.now().toString(36), copied = new Map();
    await mkdir(sentDir, { recursive: true });
    for (const n of await readdir(sentDir).catch(() => [])) if (/^[\w-]+\.jpg$/.test(n) && Date.now() - ((await stat(path.join(sentDir, n)).catch(() => null))?.mtimeMs ?? Date.now()) > SENT_DAYS * 864e5) await rm(path.join(sentDir, n), { force: true }).catch(() => {});
    for (const c of list) if (c.shot) {
      const name = `${batch}-${c.id}.jpg`, bytes = await readFile(path.join(where.dir, c.shot)).catch(() => null);
      if (bytes) { await writeFile(path.join(sentDir, name), bytes); copied.set(c.id, `${CUE_SHOTS}/已发/${name}`); }
    }
    const doc = v ? ` project/${path.basename(v.file)}${v.label ? `（${v.label}）` : ''}` : variant ? `的 ${variant} 版` : '';
    const fmtSec = sec => {
      const s = Math.max(0, Number(sec) || 0), m = Math.floor(s / 60), rem = (s % 60).toFixed(1).padStart(4, '0');
      return `${String(m).padStart(2, '0')}:${rem}`;
    };
    const lines = list.map((c, i) => {
      const at = typeof c.time === 'number' ? `[${fmtSec(c.time)}]` : `[点 ${i + 1}]`;
      const parts = [];
      if (c.media) parts.push(`素材：${c.media.map(m => m.name).join('、')}`);
      if (c.note) parts.push(`修改：${c.note}`);
      if (c.after) parts.push(`（当时口播：${c.after}）`);
      if (c.marks) parts.push(`圈出来的地方（占画面宽、高的百分比）：${c.marks.map(s => { const [x, y] = [0, 1].map(k => s.map(q => Math.round(q[k] * 100))); return `横 ${Math.min(...x)}–${Math.max(...x)}、竖 ${Math.min(...y)}–${Math.max(...y)}`; }).join('；')}`);
      if (copied.has(c.id)) parts.push(`当时的画面：${copied.get(c.id)}`);
      return `${i + 1}. ${at} ${parts.join(' · ')}`;
    });
    const text = refs => `请按这 ${list.length} 条批注修改剪辑工程${doc}，别的版本不动：\n${lines.map((l, i) => l.replace(/^\d+\. \[[^\]]*\]/, m => `${m}${refs.mark(i)}`)).join('\n')}\n\n${refs.say}画面里现画的动画和上面的字可能没画进去，拿不准就从工程里取这一秒对照。素材在这条视频的素材表里。`;
    // 版本树上起一个新点：改得不对能退回来
    const point = v ? await turn(v.file, { label: `执行 ${list.length} 条批注`, notes: list.map(c => ({ time: c.time || 0, ...(c.rev ? { rev: c.rev } : {}), text: c.note || (c.media ? `用「${c.media.map(m => m.name).join('、')}」` : '圈出来的地方') })) }).catch(() => null) : null;
    // 每条批注是对着哪个版本提的：换成历史编号一起说清楚，已经改过的算好现在在第几秒
    const now = point && v ? await readFile(v.file, 'utf8').catch(() => null) : null, past = now ? await listPast(v.file) : [], after = now && fromOtio(JSON.parse(now)), at = new Map();
    const pastOf = rev => (!rev ? null : rev === revOf(now || '') ? point.node.base : past.find(e => e.rev === rev)?.id);
    for (const rev of new Set(list.map(c => c.rev).filter(Boolean))) if (now && rev !== revOf(now) && pastOf(rev)) try { const before = fromOtio(JSON.parse(await readPast(v.file, pastOf(rev)))), diff = changes(before, after); at.set(rev, sec => { const f = Math.round(sec * before.fps); return { t: placeIn(diff, f, after) / after.fps, touched: diff.some(c => c.was && f >= c.was[0] && f < c.was[1]) }; }); } catch { /* 对不上就让 Agent 自己对 */ }
    const ids = list.map(c => pastOf(c.rev) || ''), one = new Set(ids).size === 1 ? ids[0] : '', cmd = `\`show${doc.split('（')[0]} --at <编号>\``;
    const refs = {
      mark: i => { const c = list[i], move = at.get(c.rev), to = move && typeof c.time === 'number' ? move(c.time) : null; return `${!one && ids[i] ? `（对着版本 ${ids[i]}）` : ''}${!to ? '' : to.touched ? `（那以后这里改过，现在在 ${fmtSec(to.t)} 附近）` : Math.abs(to.t - c.time) >= 0.1 ? `（现在在 ${fmtSec(to.t)}）` : ''}`; },
      say: one ? `时间按提批注时看的版本 ${one} 算${at.size ? '，那以后工程改过，挪了位置的写着现在在哪' : '，就是你动手前的样子'}；要看那一版用剪辑命令 ${cmd}。拿不准就用当时的画面和口播核对。` : ids.some(Boolean) ? `每条的时间按它写着的那个版本算，挪了位置的写着现在在哪；要看那一版用剪辑命令 ${cmd}；没写版本的，拿当时的画面和口播对上现在的位置再改。` : '时间是按提批注时看到的那一版算的：工程后来改过的话，先拿当时的画面和口播对上现在的位置再改。',
    };
    // 对话里露出来的只有用户写的那几句；版本、画面、坐标这些收在说明里
    const said = list.map((c, i) => `${list.length > 1 ? `${i + 1}. ` : ''}${typeof c.time === 'number' ? `[${fmtSec(c.time)}] ` : ''}${[c.note, c.media && `「${c.media.map(m => m.name).join('、')}」`].filter(Boolean).join(' ') || '圈出来的地方'}`).join('\n');
    if (!await sendToChat({ dir: where.dir, page: '剪辑', text: said, note: text(refs), force: true, ms: 60000 })) {
      for (const f of copied.values()) await rm(path.join(where.dir, f), { force: true }).catch(() => {});
      if (point) await unturn(v.file, point.node.id).catch(() => {});
      send(502, { error: '没发给对话，请稍后再试' }); return;
    }
    // 发出去的撤掉；发的这会儿又改过的、新加的留着
    const gone = new Map(list.map(c => [c.id, JSON.stringify(c)]));
    const left = await withFileLock(file, async () => {
      const now = await readCuesFile(file), keep = now.cues.filter(c => gone.get(c.id) !== JSON.stringify(c));
      return writeCues(where.dir, keep, goneWith(now.log, list));   // 交出去的内容都记下，原样再交来的不收
    }).catch(() => null);
    send(200, { ok: true, count: list.length, ...(left || {}) });
  }

  async function handle({ req, res, url, send, body }) {
    const p = url.pathname;
    if (!p.startsWith('/edit/cut/')) return false;
    if (req.headers['sec-fetch-site'] === 'cross-site') { send(403, { error: '只能从自媒体的剪辑页打开' }); return true; }
    let rel;
    try { rel = decodeURIComponent(p.slice('/edit/cut/'.length)); } catch { send(400, { error: '请求地址无效' }); return true; }
    try {
      if (p.startsWith('/edit/cut/web/')) {
        // 圈画和语音是跟电脑剪辑页共用的那份：手机网页的入口进不了 /vibecut/，从这里给
        const file = rel === 'web/cue-kit.js' ? CUE_KIT : rel === 'web/cut-tree.js' ? CUT_TREE : rel === 'web/functions.js' ? FUNCTIONS_JS : inside(webDir, rel.slice(4));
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
        // 手机「保存」：带 download=1 的当附件发，App 和浏览器才会存下来而不是打开播放
        if (url.searchParams.get('download') === '1') res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(path.basename(file))}`);
        await sendFile(req, res, file, TYPES[path.extname(file).toLowerCase()] || (/\.(mp4|m4v)$/i.test(file) ? 'video/mp4' : /\.mov$/i.test(file) ? 'video/quicktime' : 'application/octet-stream'), { noStore: true });
        return true;
      }
      // 素材的小版本（edit/small.mjs）：名字里带着内容是哪一版，手机存下来一直用
      if (p.startsWith('/edit/cut/small/') && req.method === 'GET') {
        const [id, name, more] = p.slice('/edit/cut/small/'.length).split('/').map(decodeURIComponent), where = more == null && SMALL_NAME.test(name || '') ? await dirFor(id) : null;
        if (!where) { send(404, { error: '没有这个文件' }); return true; }
        await sendFile(req, res, path.join(smallDir(where.dir), name), 'video/mp4', { keep: true });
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
      // 手机「发布」写回 project/deliverables.json：{ id, title?, titleEn?, tags?: { add, drop }, plan?: { at?, platforms?, times? } }，只改传入的字段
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
        res.end(sheet(id, m));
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
        const page = (code, text) => { res.writeHead(code, { 'Content-Type': TYPES['.html'], 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': FRAME_CSP }); res.end(`<!doctype html><html lang="${lang === 'en' ? 'en' : 'zh-CN'}"><head><meta charset="utf-8"><script src="/tone.js"></script><style>html,body{margin:0;height:100%;display:grid;place-items:center;font:15px -apple-system,sans-serif;background:#fff;color:#6c7080}html[data-mode=dark],html[data-mode=dark] body{background:#16171c;color:#9a9cab}</style></head><body><p>${esc(text)}</p></body></html>`); };
        if (!where) { page(404, lang === 'en' ? 'No local project directory for this item' : '这一条本机没有项目目录'); return true; }
        if (isMobileReq(req, url)) {
          res.writeHead(200, {
            'Content-Type': TYPES['.html'],
            'Cache-Control': 'no-store',
            'X-Content-Type-Options': 'nosniff',
            'Permissions-Policy': 'microphone=(self)',
            'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'unsafe-inline'; img-src 'self' data:; media-src 'self' blob:; connect-src 'self'; frame-ancestors 'self' http://127.0.0.1:* http://localhost:*",
          });
          res.end(mobileAudio(lang));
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
        const id = url.searchParams.get('id') || '', v = await docOf(id, url.searchParams.get('variant') || '');
        // 这条视频的 Agent 正干着活：没出过的先不出，剪完再出一次就够（每改一下就出一遍白费电脑）
        let asked = null;
        const busy = () => (asked ||= dirFor(id).then(agentOn));
        if (!v || !streams) { const on = await busy(); send(200, { status: on ? 'working' : 'none', busy: on }); return true; }
        const got = await streams.status(v.file, { retry: url.searchParams.get('retry') === '1', whole: url.searchParams.get('whole') === '1', hold: busy });
        got.busy = await busy();
        got.ask = (await readTree(v.base || v.file)).ask?.id || '';   // 有几版等着选
        const linked = x => { const base = `/edit/cut/stream/${encodeURIComponent(id)}/${x.key}`; return x.key ? { ...x, url: `${base}/index.m3u8`, ...(x.mp4 ? { mp4Url: `${base}/preview.mp4` } : {}), ...(x.pieces ? { piecesUrl: `${base}/pieces.json`, pieceBase: `/edit/cut/piece/${encodeURIComponent(id)}/` } : {}), ...(x.poster ? { posterUrl: `${base}/poster.jpg` } : {}) } : x; };
        send(200, { ...linked(got), ...(got.old ? { old: linked(got.old) } : {}) });
        return true;
      }
      if (p === '/edit/cut/stream/cancel' && req.method === 'POST' && streams?.stop) { const got = await body(), v = await docOf(String(got?.id || ''), String(got?.variant || '')); send(200, { stopped: v ? await streams.stop(v.file) : 0 }); return true; }
      // 手机现画的 HTML 动画和字（vibecut/engine/GRAPHICS.md「手机」）：live 是只剩它们的工程，graphic 送动画和参数里的图片，text 送电脑画好的字
      if (['/edit/cut/live', '/edit/cut/graphic', '/edit/cut/text'].includes(p) && req.method === 'GET') {
        const v = await docOf(url.searchParams.get('id') || '', url.searchParams.get('variant') || '');
        if (!v || !streams) { send(404, { error: '没有这个预览' }); return true; }
        if (p === '/edit/cut/graphic') return sendGraphic(res, v.file, url.searchParams.get('at') || '', { small: true });
        if (p === '/edit/cut/text') { await streams.text(res, v.file, url.searchParams.get('name') || ''); return true; }
        const got = await streams.live(v.file, url.searchParams.get('key') || '');   // key：以前出好的那一份的
        send(got ? 200 : 404, got || { error: '没有要现画的' });
        return true;
      }
      const piece = /^\/edit\/cut\/stream\/([^/]+)\/([a-f0-9]{64})\/(index\.m3u8|part-\d{6}\.ts|preview\.mp4|poster\.jpg|pieces\.json)$/.exec(p), small = /^\/edit\/cut\/piece\/([^/]+)\/([a-f0-9]{32}\.(?:mp4|m4a))$/.exec(p);
      if (small && ['GET', 'HEAD'].includes(req.method)) {
        const vs = await versions(decodeURIComponent(small[1]));
        if (!vs.length || !streams) { send(404, { error: '没有这个预览' }); return true; }
        await streams.piece(req, res, vs[0].file, small[2]);
        return true;
      }
      if (piece && ['GET', 'HEAD'].includes(req.method)) {
        const vs = await versions(decodeURIComponent(piece[1]));
        if (!vs.length || !streams) { send(404, { error: '没有这个预览' }); return true; }
        await streams.serve(req, res, vs[0].file, piece[2], piece[3]);
        return true;
      }
      // 手机「素材」：这一版素材表（GET ?id=&variant=），手机传进 sources/ 的文件加进素材表（POST { id, names }），左滑删除素材（POST /delete { id, variant, mediaId }）——cut-tools.mjs
      if (p === '/edit/cut/assets' && tools) {
        if (req.method === 'GET') { const got = await tools.media(url.searchParams.get('id') || '', url.searchParams.get('variant') || ''); send(got ? 200 : 404, got ? { media: got } : { error: '这条视频还没有剪辑工程' }); return true; }
        if (req.method === 'POST') {
          const got = await body(), names = Array.isArray(got?.names) ? got.names.filter(n => typeof n === 'string').slice(0, 50) : [];
          const r = await tools.add(String(got?.id || ''), names);
          send(r ? 200 : 404, r || { error: '这条视频还没有剪辑工程' });
          return true;
        }
      }
      // 一条素材的「详情」；不说哪条的，全部一次给
      if (p === '/edit/cut/assets/detail' && req.method === 'GET' && tools?.detail) {
        const q = k => url.searchParams.get(k) || '', r = q('media') || !tools.details ? await tools.detail(q('id'), q('variant'), q('media')) : await tools.details(q('id'), q('variant'), q('have'));
        send(r ? 200 : 404, r || { error: '没有这个素材' }); return true;
      }
      // 导入前问一句：项目里有没有一模一样的（POST { id, size, sign, whole? }，回 { same: { name, at } 或 null }；大文件像是有的，回 { same: null, check: true }，算好整个文件的 whole 再问一次）
      if (p === '/edit/cut/assets/same' && req.method === 'POST' && tools?.same) { const got = await body(); const r = await tools.same(String(got?.id || ''), { size: Number(got?.size) || 0, sign: String(got?.sign || ''), whole: String(got?.whole || '') }); send(200, r?.check ? { same: null, check: true } : { same: r }); return true; }
      if (p === '/edit/cut/assets/delete' && req.method === 'POST' && tools?.remove) {
        const got = await body();
        const r = await tools.remove(String(got?.id || ''), String(got?.mediaId || ''), String(got?.variant || ''));
        send(r.ok ? 200 : (r.status || 500), r.ok ? { ok: true, removed: r.removed, trashed: r.trashed } : { error: r.error || '没删掉' });
        return true;
      }
      // 手机「导出」：跟 Agent 同一条交付命令把这一版交付到 final/（GET 看进度，POST 开始导）——cut-tools.mjs
      if (p === '/edit/cut/export/cancel' && req.method === 'POST' && tools?.cancelExport) { const got = await body(); send(200, await tools.cancelExport(String(got?.id || ''), String(got?.variant || ''))); return true; }
      if (p === '/edit/cut/export' && tools) {
        if (req.method === 'GET') { send(200, await tools.exportStatus(url.searchParams.get('id') || '', url.searchParams.get('variant') || '')); return true; }
        if (req.method === 'POST') { const got = await body(); send(200, await tools.startExport(String(got?.id || ''), String(got?.variant || ''))); return true; }
      }
      // 手机网页的「成片」标签：放上面那个串流，没出完就边出边放
      if (p === '/edit/cut/film' && req.method === 'GET') {
        res.writeHead(200, { 'Content-Type': TYPES['.html'], 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
          'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'unsafe-inline'; img-src 'self' data:; media-src 'self' blob:; connect-src 'self'; frame-ancestors 'self' http://127.0.0.1:* http://localhost:*" });
        res.end(film());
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
        if (v) text = await captionScript(v.file);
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
        const vs = await versions(id), variant = url.searchParams.get('variant') || '', v = vs.find(x => x.id === variant) || vs.find(x => x.id === '') || vs[0];
        let segments = [];
        if (v) {
          try { segments = captionSegments(fromOtio(JSON.parse(await readFile(v.file, 'utf8')))); } catch { segments = []; }
        }
        send(200, { segments });
        return true;
      }
      // 执行：这一版的一起发给这条视频的对话（它在忙就排在后面），发出去就从列表里撤掉——Agent 照消息里写的改，不碰 cues.json，所以它在改的时候照样能提新的
      if (p === '/edit/cut/cues/apply' && req.method === 'POST') {
        const got = await body(), key = `${got?.id || ''}|${got?.variant || ''}`, mine = Promise.resolve(applying.get(key)).then(() => applyCues(got, send)), quiet = mine.catch(() => {});
        applying.set(key, quiet);
        try { await mine; } finally { if (applying.get(key) === quiet) applying.delete(key); }
        return true;
      }
      // 两版差在哪，时间是秒。from、to 写 node:<点>（版本树上的一个点）或 now；
      // from 写 last 是时间轴上标的「上一版到这一版」：seen 是手机上次看到的那一版（stream 的 rev）。这中间执行过一批批注的，说了几条就标几处；没有的（在对话里说的）标改过的几段，差不多整条都改了就不标（whole）
      if (p === '/edit/cut/changes' && req.method === 'GET') {
        const vs = await versions(url.searchParams.get('id') || ''), want = url.searchParams.get('variant') || '', v = vs.find(x => x.id === want), from = url.searchParams.get('from');
        if (!v) { send(404, { error: '没有这个工程' }); return true; }
        const tree = await readTree(v.file), text = async ref => (ref === 'now' ? readFile(v.file, 'utf8') : ref?.startsWith('node:') ? nodeText(v.file, tree, ref.slice(5)) : null);
        let ref = from, said = null;
        if (from === 'last') {
          const past = await listPast(v.file), batch = tree.nodes.find(n => n.id === tree.head), seen = past.findIndex(e => e.rev === url.searchParams.get('seen')), began = batch?.notes ? past.findIndex(e => e.id === batch.base) : -1;
          if (began >= 0 && (seen < 0 || seen <= began)) { said = batch.notes; ref = past[began].id; } else ref = seen >= 0 ? past[seen].id : '';
        }
        const was = ref && await (from === 'last' ? readPast(v.file, ref) : text(ref)).catch(() => null), now = await text(url.searchParams.get('to') || 'now').catch(() => null);
        if (!was || !now) { send(200, { changes: null }); return true; }
        const lang = url.searchParams.get('lang') || 'zh', after = fromOtio(JSON.parse(now)); let before = fromOtio(JSON.parse(was)), list = changes(before, after, { lang });
        // 跟看过的那版没有看得见的差别（只是又存了一次）：还标着最近这一批批注改的
        if (from === 'last' && !said && !list.length) { const n = tree.nodes.find(x => x.id === tree.head), old = n?.notes && await readPast(v.file, n.base).catch(() => null); if (old) { said = n.notes; before = fromOtio(JSON.parse(old)); list = changes(before, after, { lang }); } }
        if (said) {
          // 每条照它当时看的那个版本去比；没记版本的、那一版没留下来的，照执行之前的样子
          const past = await listPast(v.file), lists = new Map([['', [before, list]]]), of = async rev => { if (!rev || lists.has(rev)) return; const e = past.find(x => x.rev === rev); if (e) try { const p = fromOtio(JSON.parse(await readPast(v.file, e.id))); lists.set(rev, [p, changes(p, after, { lang })]); } catch { /* 用执行之前的 */ } };
          for (const n of said) await of(n.rev);
          list = list.length ? mergeAt(said.map(n => { const [p, diff] = lists.get(n.rev) || lists.get(''); return changesAt(diff, [{ at: Math.round((n.time || 0) * p.fps), text: n.text }], after)[0]; })) : [];
        }
        else if (from === 'last' && list.reduce((n, c) => n + c.to - c.from, 0) > totalFrames(after) * 0.6) { send(200, { changes: [], whole: true }); return true; }
        send(200, { changes: list.map(c => ({ from: c.from / after.fps, to: c.to / after.fps, kind: c.kinds[0], text: c.text, ...(c.notes ? { notes: c.notes } : {}) })) });
        return true;
      }
      // 版本树：GET /edit/cut/tree 看有哪些点、在哪个点、是不是有几版等着选；/tree/doc 是某个点的工程（电脑剪辑页看以前的一版）；
      // POST /tree/go { node, pick, note } 换到那个点（pick 是选版），选了版或者写了话就告诉这条视频的 Agent
      if (p === '/edit/cut/tree' || p === '/edit/cut/tree/doc') {
        const vs = await versions(url.searchParams.get('id') || ''), want = url.searchParams.get('variant') || '', v = vs.find(x => x.id === want);
        if (!v) { send(404, { error: '没有这个工程' }); return true; }
        const tree = await readTree(v.file);
        if (p.endsWith('/doc')) { const t = await nodeText(v.file, tree, url.searchParams.get('node') || '').catch(() => null); send(t ? 200 : 404, t ? JSON.parse(t) : { error: '这一版没留下来' }); return true; }
        const fps = tree.ask ? fromOtio(JSON.parse(await readFile(v.file, 'utf8'))).fps : 30;
        send(200, { head: tree.head, nodes: tree.nodes.map(({ id, parent, at, label, kind, note }) => ({ id, parent, at, label, kind, ...(note ? { note } : {}) })), ask: tree.ask ? { ...tree.ask, from: tree.ask.from / fps, to: tree.ask.to / fps } : null });
        return true;
      }
      if (p === '/edit/cut/tree/go' && req.method === 'POST') {
        const got = await body(), where = await dirFor(String(got?.id || ''), { exact: true }), v = where && (await versions(String(got.id), { exact: true })).find(x => x.id === String(got.variant || ''));
        if (!v) { send(404, { error: '没有这个工程' }); return true; }
        if (!got.pick && await agentOn(where)) { send(423, { error: 'Agent 正在改，改完再换版本' }); return true; }
        let node;
        try { ({ node } = await (got.pick ? pickOption : goTo)(v.file, String(got.node || ''), { byUser: true })); } catch (e) { send(e instanceof LockedError ? 423 : 409, { error: e instanceof LockedError ? 'Agent 正在改，改完再换版本' : /选过了|没留下来/.test(e.message) ? e.message : '没换成，刷新再试' }); return true; }
        const note = String(got.note || '').trim().slice(0, CUE_NOTE_MAX), doc = `project/${path.basename(v.file)}`;
        let told = true;
        if (sendToChat && (got.pick || note)) told = await sendToChat({ dir: where.dir, force: true, ms: 60000, page: '剪辑', text: `选了「${node.label}」${note ? `\n${note}` : ''}`, note: `${got.pick ? `用户选了「${node.label}」（${node.ask}）` : `用户把版本换到了「${node.label}」`}，${doc} 已经换成这一版。${note ? `还要改：${note}` : '没有别的要求：手上还有没做完的就在这一版上接着做，没有就不用做什么。'}` }).catch(() => false);
        send(200, { ok: true, node: node.id, told });
        return true;
      }
      // 写批注时说的话：录音交给对话服务转成字（和对话页的语音输入是同一个），回 { text }；电脑上缺工具的回 { error, need }
      if (p === '/edit/cut/voice' && req.method === 'POST') {
        if (!voice) { send(503, { error: '电脑上的语音识别没开' }); return true; }
        const parts = []; let size = 0;
        for await (const d of req) { size += d.length; if (size <= VOICE_MAX) parts.push(d); }
        if (size > VOICE_MAX) { send(413, { error: '录音太长了，分几次说' }); return true; }
        const gone = new AbortController();
        res.once('close', () => { if (!res.writableEnded) gone.abort(); });
        const r = await voice({ partial: !!req.headers['x-voice-partial'], bytes: Buffer.concat(parts), type: String(req.headers['content-type'] || 'audio/webm'), signal: gone.signal }).catch(() => null);
        if (!gone.signal.aborted) send(r?.status || 502, r?.body || { error: '语音识别没连上，再试一次' });
        return true;
      }
      // 脚本画面打点与剪辑指令（project/cues.json）：每个点必须至少关联一个素材或一段给 AI 的剪辑指令
      // 仅 ENOENT 返回空数组；损坏或无权限返回 500（绝不冒充空数组导致前端保存覆盖旧数据）；POST 带 base 版本校验与文件锁
      if (p === '/edit/cut/cues' && req.method === 'GET') {
        // 电脑剪辑页只知道工程文件（file=<本机路径>）：回它是哪条视频、哪一版，后面的请求都用这两样
        const file = nativePath(url.searchParams.get('file')), doc = file && /^剪辑(?:\.([A-Za-z0-9-]{1,32}))?\.otio$/.exec(path.basename(file));
        const id = doc ? idForDir(path.dirname(path.dirname(file))) : url.searchParams.get('id') || '', where = await dirFor(id);
        if (!where) { send(404, { error: '没有这个视频' }); return true; }
        try {
          const got = await readCuesFile(path.join(where.dir, 'project', 'cues.json'));
          send(200, { version: 1, cues: got.cues, rev: got.rev, ...(doc ? { id: where.id || id, variant: doc[1] || '' } : {}) });
        } catch {
          send(500, { error: '画面方案读不出来' });
        }
        return true;
      }
      if (p === '/edit/cut/cues' && req.method === 'POST') {
        const got = await body();
        const where = await dirFor(String(got?.id || ''), { exact: true });
        if (!where) { send(404, { error: '没有这个视频' }); return true; }
        const file = path.join(where.dir, 'project', 'cues.json'), shotDir = path.join(where.dir, CUE_SHOTS);
        const save = async (x, shots) => {
          for (const [id, bytes] of shots) { await mkdir(shotDir, { recursive: true }); await writeFile(path.join(shotDir, `${id}.jpg`), bytes); }
          return writeCues(where.dir, x.cues, x.log);
        };
        // 一条条改动（cue-store.mjs）：回 done（放下）、bad（收不了的和原因）和现在的列表
        if (Array.isArray(got?.ops)) {
          try { send(200, await withFileLock(file, async () => { const x = takeOps(await readCuesFile(file), got.ops); return { ok: true, version: 1, ...await save(x, x.shots), done: x.done, bad: x.bad }; })); } catch { send(500, { error: '没存上' }); }
          return true;
        }
        // 更新前就开着的页面：整份列表连着 base
        if (!Array.isArray(got?.cues)) { send(400, { error: '锚点格式无效' }); return true; }
        if (got.cues.length > CUE_MAX) { send(400, { error: `最多只能打 ${CUE_MAX} 个点` }); return true; }
        const clean = normalizeCues(got.cues), shots = [];
        for (const cue of clean) { const bytes = shotOf(cue.id, got.shots?.[cue.id]); if (bytes) { cue.shot = `${CUE_SHOTS}/${cue.id}.jpg`; shots.push([cue.id, bytes]); } }
        try {
          const result = await withFileLock(file, async () => {
            const cur = await readCuesFile(file);
            if (typeof got.base === 'string' && got.base !== cur.rev) return { conflict: true, cues: cur.cues, rev: cur.rev };
            return { ok: true, version: 1, ...await save(takeWhole(cur, clean), shots) };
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
          res.end(`<!doctype html><html><head><meta charset="utf-8">${toneBg}</head><body></body></html>`);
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
