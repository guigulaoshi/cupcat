// 服务端拼出来的页面（手机预览、手机录音、终端等待页）要转圈时用：和网页里 /loading.css 同一个蜂蜜色转圈（web/loading.svg，模板里只放这一份）。
// 这些页可能经 CatBox 的 /svc/<端口>/ 反代打开，绝对地址的 /loading.css 不一定取得到，所以把图直接嵌进样式里。
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const svg = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'web', 'loading.svg'), 'utf8').trim();
const url = `url("data:image/svg+xml,${encodeURIComponent(svg).replace(/'/g, '%27')}")`;
// 样式：.cb-loading 是一块（居中、留高度），加 inline 是一行字的位置上的小圈
export const LOADING_CSS = `.cb-loading{display:flex;align-items:center;justify-content:center;min-height:96px}.cb-loading::before{content:"";width:26px;height:26px;background:${url} center/contain no-repeat}.cb-loading.inline{display:inline-flex;min-height:0;vertical-align:middle}.cb-loading.inline::before{width:16px;height:16px}`;
// 一块转圈 / 一行里的小圈；label 是给读屏的（英文页传英文）
export const loading = (label = '正在读') => `<div class="cb-loading" role="status" aria-label="${label}"></div>`;
export const loadingInline = (label = '正在读') => `<span class="cb-loading inline" role="status" aria-label="${label}"></span>`;
