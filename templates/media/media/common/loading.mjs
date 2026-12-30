// 服务端拼出来的页面（手机预览、手机录音、终端等待页）要转圈时用：样式就是网页里 /loading.css 那一份（web/loading.css，由平台同步来），这里不另写。
// 这些页可能经 CatBox 的 /svc/<端口>/ 反代打开，绝对地址的 /loading.css 不一定取得到，所以嵌进页面里。
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const css = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'web', 'loading.css'), 'utf8');
export const LOADING_CSS = css.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\s*\n\s*/g, '').trim();
// 一块转圈 / 一行里的小圈；label 是给读屏的（英文页传英文）
export const loading = (label = '正在读') => `<div class="cb-loading" role="status" aria-label="${label}"></div>`;
export const loadingInline = (label = '正在读') => `<span class="cb-loading inline" role="status" aria-label="${label}"></span>`;
