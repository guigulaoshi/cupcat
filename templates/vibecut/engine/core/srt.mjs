// 剪辑的 SRT 字幕：读成 [{ start, end, text }]（整数帧，按工程帧率），从工程的文字片段写出来。纯函数。
const FRAME = /(\d+):(\d{2}):(\d{2})[,.](\d{1,3})/;
const seconds = s => { const m = FRAME.exec(s); return m ? +m[1] * 3600 + +m[2] * 60 + +m[3] + +m[4].padEnd(3, '0') / 1000 : NaN; };
const stamp = (f, fps) => {
  const ms = Math.round(f / fps * 1000), pad = (n, k = 2) => String(n).padStart(k, '0');
  return `${pad(Math.floor(ms / 3600000))}:${pad(Math.floor(ms / 60000) % 60)}:${pad(Math.floor(ms / 1000) % 60)},${pad(ms % 1000, 3)}`;
};

// 读 SRT：每条一个时间行（00:00:01,000 --> 00:00:02,500）加几行字；序号行可有可无；起止换成帧、至少一帧；空的、时间看不懂的跳过
export function parseSrt(text, fps) {
  const out = [];
  for (const block of String(text).replace(/^﻿/, '').replace(/\r/g, '').split(/\n\s*\n/)) {
    const lines = block.split('\n').map(l => l.trim()).filter(Boolean);
    const i = lines.findIndex(l => l.includes('-->'));
    if (i < 0) continue;
    const [a, b] = lines[i].split('-->').map(seconds), words = lines.slice(i + 1).join('\n');
    if (!Number.isFinite(a) || !Number.isFinite(b) || !words) continue;
    const start = Math.round(a * fps), end = Math.max(start + 1, Math.round(b * fps));
    out.push({ start, end, text: words });
  }
  return out.sort((x, y) => x.start - y.start);
}

// 写 SRT：给的文字片段（不给就是工程里所有没停用的文字片段）按起点排
// 有字幕轨就只写字幕轨，没有就写所有文字轨
export function formatSrt(p, items) {
  const subs = p.tracks.filter(t => t.type === 'text' && t.role === 'captions'), from = subs.length ? subs : p.tracks.filter(t => t.type === 'text');
  const list = (items || from.flatMap(t => t.items.filter(c => c.enabled))).filter(c => c.kind === 'text').sort((a, b) => a.start - b.start);
  return list.map((c, i) => `${i + 1}\n${stamp(c.start, p.fps)} --> ${stamp(c.start + c.duration, p.fps)}\n${c.props.text ?? c.name}\n`).join('\n');
}

// 识别出来的一个个字词（[{ from, to, text }]，时间是毫秒）拼成一条条字幕：碰到标点就断（标点不留），没标点的到 maxLen 个字也断。
// 回 [{ start, end, text }]（帧），给 captions 操作用
const BREAKS = '，。！？；、,.!?;…\n';
const SOFT = '.,', alnum = ch => /[0-9A-Za-z]/.test(ch || '');
export function groupWords(words, fps, maxLen = 14) {
  const out = [];
  let text = '', from = 0, to = 0;
  const flush = () => {
    const t = text.trim();
    if (t) { const start = Math.round(from / 1000 * fps); out.push({ start, end: Math.max(start + 1, Math.round(to / 1000 * fps)), text: t }); }
    text = '';
  };
  for (let i = 0; i < words.length; i++) {
    const w = words[i], next = String(words[i + 1]?.text ?? '');
    let piece = String(w.text ?? ''), stop = false;
    // 半角的点和逗号夹在字母数字中间（3.5、1,000、example.com）是字的一部分，不断
    while (piece && BREAKS.includes(piece.at(-1))) {
      if (SOFT.includes(piece.at(-1)) && alnum(piece.length > 1 ? piece.at(-2) : text.at(-1)) && alnum(next[0])) break;
      piece = piece.slice(0, -1); stop = true;
    }
    while (piece && BREAKS.includes(piece[0])) {
      if (SOFT.includes(piece[0]) && alnum(text.at(-1)) && alnum(piece[1] ?? next[0])) break;
      piece = piece.slice(1); flush();
    }
    if (piece.trim()) {
      if (text.trim() && [...(text + piece).trim()].length > maxLen) flush();
      if (!text.trim()) from = w.from;
      text += piece; to = w.to;
    }
    if (stop) flush();
  }
  flush();
  return out;
}
