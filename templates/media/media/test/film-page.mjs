// 手机剪辑页的界面测试共用：假服务里送页面自己的脚本（pageFile），扫页面上残留的中文（LEFT_CHINESE）。
import { takeOps } from '../edit/cue-store.mjs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

const root = path.join(import.meta.dirname, '..'), KIT = path.join(root, '..', '..', 'vibecut', 'engine', 'web');
// 页面引的脚本：圈画语音那两份跟电脑剪辑页共用（vibecut），别的在 cut/，语言表和加载动画在 web/
const fileOf = p => (/^\/edit\/cut\/web\/(cue-kit|cut-tree|functions)\.js$/.test(p) ? path.join(KIT, path.basename(p))
  : /^\/edit\/cut\/web\/[\w-]+\.js$/.test(p) ? path.join(root, 'cut', path.basename(p))
    : /^\/((tone|lang(-en)?)\.js|loading\.css)$/.test(p) ? path.join(root, 'web', path.basename(p)) : '');
// 是页面自己的脚本就送出去、回 true
export async function pageFile(res, url) {
  const file = fileOf(url.pathname);
  if (!file) return false;
  const body = await readFile(file).catch(() => null);
  res.writeHead(body ? 200 : 404, { 'Content-Type': file.endsWith('.css') ? 'text/css' : 'text/javascript' }); res.end(body);
  return true;
}

// 英文界面上还留着的中文：看得见的字、aria-label、title；标了 translate="no" 的（用户自己的内容）不算
export const LEFT_CHINESE = `(() => { const out = [], cn = /[\\u4e00-\\u9fff]/, w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT); for (let n; (n = w.nextNode());) if (cn.test(n.data) && !n.parentElement.closest('[translate="no"], script, style')) out.push(n.data); for (const e of document.querySelectorAll('[aria-label], [title]')) for (const a of ['aria-label', 'title']) if (cn.test(e.getAttribute(a) || '')) out.push(e.getAttribute(a)); return out; })()`;

// 假服务收批注：跟真的用同一套（edit/cue-store.mjs）。at 是 { cues, rev }，改动做在它上面，回要给页面的话
export function takeCues(at, raw) {
  const got = takeOps({ cues: at.cues, log: at.log ||= { ops: [], gone: [] } }, JSON.parse(raw).ops);
  at.log = got.log; at.cues = got.cues; at.rev = `${at.rev || ''}x`;
  return { ok: true, version: 1, cues: at.cues, rev: at.rev, done: got.done, bad: got.bad };
}
