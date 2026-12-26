// 从源码里抓出写在引号里的中文，给「英文界面有没有漏翻」的测试用。
// 脚本：跳过注释和正则，模板串里插的值用 HOLE 占着，套在里面的字另算一条；页面：标签之间的字和几种提示属性。
export const HOLE = '\u0000';
const HAN = /[㐀-鿿]/;
export function scriptStrings(src) {
  const out = [];
  let i = 0;
  const escaped = () => { i += 2; return src[i - 1] === 'n' ? '\n' : src[i - 1]; };
  const string = q => { let s = ''; for (i++; src[i] !== q;) s += src[i] === '\\' ? escaped() : src[i++]; i++; return s; };
  const template = () => {
    let s = '';
    for (i++; src[i] !== '`';) {
      if (src[i] === '\\') s += escaped();
      else if (src.startsWith('${', i)) { i += 2; code(true); s += HOLE; }
      else s += src[i++];
    }
    i++; return s;
  };
  // inside：在 ${…} 里，碰到配对的 } 就回去；last：前一个有意义的字，用来分 / 是除号还是正则
  function code(inside) {
    let depth = 0, last = '';
    while (i < src.length) {
      const c = src[i];
      if (src.startsWith('//', i)) { while (i < src.length && src[i] !== '\n') i++; continue; }
      if (src.startsWith('/*', i)) { i = src.indexOf('*/', i) + 2; continue; }
      if (c === '\'' || c === '"' || c === '`') { const s = c === '`' ? template() : string(c); if (HAN.test(s)) out.push(s); last = c; continue; }
      if (c === '/' && (!last || '(,=:[!&|?{};>+'.includes(last) || /\breturn\s*$/.test(src.slice(Math.max(0, i - 10), i)))) {
        let set = false;
        for (i++; src[i] !== '/' || set; i++) { if (src[i] === '\\') i++; else if (src[i] === '[') set = true; else if (src[i] === ']') set = false; }
        i++; last = ')'; continue;
      }
      if (c === '{') depth++;
      if (c === '}' && depth-- === 0 && inside) { i++; return; }
      if (/\S/.test(c)) last = c;
      i++;
    }
  }
  code(false);
  return [...new Set(out)];
}
export function pageStrings(html) {
  const body = html.replace(/<!--[\s\S]*?-->/g, '').replace(/<(script|style)\b[\s\S]*?<\/\1>/g, '');
  return [...new Set([...body.matchAll(/\b(?:title|aria-label|placeholder|alt|data-hold)="([^"]*)"/g), ...body.matchAll(/>([^<]+)</g)].map(m => m[1].trim()).filter(s => HAN.test(s)))];
}
