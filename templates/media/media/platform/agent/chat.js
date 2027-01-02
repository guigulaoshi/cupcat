// 对话页：把这一条的 Agent 对话画出来，说的话、选的选项送回去。对话在终端服务里跑（platform/agent/host.mjs），这一页只是窗口。
const params = new URLSearchParams(location.search), q = `?id=${encodeURIComponent(params.get('id') ?? '')}`;
const phone = params.get('phone') === '1';
if (phone) document.documentElement.dataset.phone = '1';
// 地址都写相对的：电脑上这一页在终端服务的根下面，手机上在局域网入口的 /term/ 下面
const post = (path, body, type = 'application/json') => fetch(path + q, { method: 'POST', body: typeof body === 'string' || body instanceof Blob ? body : JSON.stringify(body || {}), headers: { 'Content-Type': type } });
const $ = id => document.getElementById(id);
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
// 聊天内容（说的话、回答、问题和选项）：不跟着界面语言换
const own = (tag, cls, text) => { const e = el(tag, cls, text); e.translate = false; return e; };

// —— 一小段 Markdown：段落、标题、列表、代码、表格、粗体、链接；先转义，HTML 只认 <br> 和几个不带属性的行内标签 ——
const esc = s => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const inline = s => {
  const slots = [];
  const hold = html => `\x00${slots.push(html) - 1}\x00`;
  let out = esc(s.replace(/\x00/g, ''))
    .replace(/`([^`]+)`/g, (_, c) => hold(`<code>${c}</code>`))
    .replace(/&lt;br\s*\/?&gt;/gi, () => hold('<br>'));
  // 只放行不带属性、配得上对的；带属性的、没关上的、别的标签照样当字
  for (let was = ''; was !== out;) { was = out; out = out.replace(/&lt;(sup|sub|kbd|del|s|mark)&gt;((?:(?!&lt;\1&gt;)[\s\S])*?)&lt;\/\1&gt;/gi, (_, tag, t) => `${hold(`<${tag.toLowerCase()}>`)}${t}${hold(`</${tag.toLowerCase()}>`)}`); }
  out = out
    // 本机图片（file:// 或绝对路径，Agent 写成图片或链接都算）：直接显示，经终端服务的 api/agent/image 取
    .replace(/!?\[([^\]]*)\]\(((?:file:\/\/)?\/[^)\s\x00]+?\.(?:png|jpe?g|webp|gif))\)/gi, (_, alt, at) => {
      const raw = at.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"');
      const altText = alt.replace(/\x00(\d+)\x00/g, (_, i) => (slots[Number(i)] ?? '').replace(/<[^>]+>/g, ''));
      return hold(`<img class="pic" src="api/agent/image${q}&path=${encodeURIComponent(raw)}" alt="${altText}" loading="lazy">`);
    })
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s\x00]+)\)/g, (_, label, url) => hold(`<a href="${url}" target="_blank" rel="noreferrer">${label}</a>`))
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  for (let n = 0; n < 10 && /\x00\d+\x00/.test(out); n++) {
    out = out.replace(/\x00(\d+)\x00/g, (_, i) => slots[Number(i)] ?? '');
  }
  return out;
};
function md(text) {
  const lines = String(text).split('\n'), out = [];
  for (let i = 0; i < lines.length;) {
    const line = lines[i];
    if (/^```/.test(line)) {
      const body = [];
      for (i++; i < lines.length && !/^```/.test(lines[i]); i++) body.push(lines[i]);
      i++; out.push(`<pre><code>${esc(body.join('\n'))}</code></pre>`); continue;
    }
    if (/^\s*\|.*\|\s*$/.test(line) && /^\s*\|[\s:|-]+\|\s*$/.test(lines[i + 1] || '')) {
      const cells = l => l.trim().replace(/^\||\|$/g, '').split('|').map(c => inline(c.trim()));
      const head = cells(line), rows = [];
      for (i += 2; i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i]); i++) rows.push(cells(lines[i]));
      out.push(`<table><thead><tr>${head.map(c => `<th>${c}</th>`).join('')}</tr></thead><tbody>${rows.map(r => `<tr>${r.map(c => `<td>${c}</td>`).join('')}</tr>`).join('')}</tbody></table>`);
      continue;
    }
    const h = /^#{1,6}\s+(.*)$/.exec(line);
    if (h) { out.push(`<h3>${inline(h[1])}</h3>`); i++; continue; }
    const list = /^\s*([-*]|\d+[.)])\s+/.exec(line);
    if (list) {
      const ordered = /\d/.test(list[1]), items = [];
      for (; i < lines.length && /^\s*([-*]|\d+[.)])\s+/.test(lines[i]); i++) items.push(`<li>${inline(lines[i].replace(/^\s*([-*]|\d+[.)])\s+/, ''))}</li>`);
      out.push(ordered ? `<ol>${items.join('')}</ol>` : `<ul>${items.join('')}</ul>`);
      continue;
    }
    if (!line.trim()) { i++; continue; }
    // 第一行一定收进来：比如只有「|a|b|」、下面没有分隔行的，上面不当表格，这里也不收就一直原地打转
    const para = [inline(line)];
    for (i++; i < lines.length && lines[i].trim() && !/^(```|#{1,6}\s|\s*([-*]|\d+[.)])\s+)/.test(lines[i]) && !/^\s*\|.*\|\s*$/.test(lines[i]); i++) para.push(inline(lines[i]));
    out.push(`<p>${para.join('<br>')}</p>`);
  }
  return out.join('');
}

// —— 画条目 ——
const log = $('log');
let items = [], phase = 'idle';
const nearBottom = () => log.scrollHeight - log.scrollTop - log.clientHeight < 80;
function view(it) {
  const row = el('div', `row ${it.k}`);
  if (it.k === 'me') { const bubble = el('div', 'bubble'); bubble.append(own('span', '', it.text), ...(it.pics ? [` 〔图 ${it.pics} 张〕`] : [])); row.append(bubble); }
  else if (it.k === 'ai') { row.translate = false; row.innerHTML = md(it.text); }
  else if (it.k === 'note') row.textContent = it.text;
  else if (it.k === 'tools') {
    const box = el('details'), sum = el('summary');
    sum.append(own('span', '', it.list.at(-1) || ''), ...(it.n > 1 ? [el('b', '', `等 ${it.n} 步`)] : []));
    const ol = el('ol'); for (const t of it.list) ol.append(own('li', '', t));
    box.append(sum, ol); row.append(box);
  } else if (it.k === 'ask') askView(it, row);
  return row;
}
function askView(it, row) {
  if (it.done || !it.id) {
    row.classList.add('closed');
    row.textContent = it.kind === 'permission' ? `${it.title || '要权限'} · 已回答` : it.kind === 'plan' ? '批计划 · 已回答' : `${(it.questions || []).map(x => x.q).join(' / ')} · 已回答`;
    return;
  }
  if (it.kind === 'question') {
    const picks = it.questions.map(() => new Set());
    for (const [n, qq] of it.questions.entries()) {
      const box = el('div', 'q');
      if (qq.header) box.append(own('div', 'head', qq.header));
      box.append(own('h4', '', qq.q));
      const opts = el('div', 'opts');
      for (const o of qq.options) {
        const b = own('button', 'opt'); b.type = 'button'; b.setAttribute('aria-pressed', 'false');
        b.append(o.label, ...(o.desc ? [el('small', '', o.desc)] : []));
        b.onclick = () => {
          if (!qq.multi) picks[n].clear();
          if (picks[n].has(o.label)) picks[n].delete(o.label); else picks[n].add(o.label);
          for (const x of opts.children) x.setAttribute('aria-pressed', String(picks[n].has(x.firstChild.textContent)));
          // 一个问题、单选：点了就是回答
          if (it.questions.length === 1 && !qq.multi) answer(it, { answers: [[o.label]] });
        };
        opts.append(b);
      }
      box.append(opts); row.append(box);
    }
    if (it.questions.length > 1 || it.questions.some(x => x.multi)) {
      const ok = el('button', 'opt main done', '确定'); ok.type = 'button';
      ok.onclick = () => answer(it, { answers: picks.map(s => [...s]) });
      row.append(ok);
    }
    return;
  }
  row.append(el('h4', '', it.title || '要权限'));
  if (it.text) row.append(own('pre', '', it.text));
  const opts = el('div', 'opts');
  for (const [n, o] of (it.options || []).entries()) { const b = el('button', `opt${n === 0 ? ' main' : ''}`, o.label); b.type = 'button'; b.onclick = () => answer(it, { option: o.id }); opts.append(b); }
  row.append(opts);
}
async function answer(it, reply) {
  for (const b of log.querySelectorAll(`[data-ask="${CSS.escape(it.id)}"] button`)) b.disabled = true;
  const r = await post('api/agent/answer', { ask: it.id, reply }).catch(() => null);
  // 没送到：按钮放开，能再答一次
  if (!r?.ok) for (const b of log.querySelectorAll(`[data-ask="${CSS.escape(it.id)}"] button`)) b.disabled = false;
}
function draw(i) {
  const stick = nearBottom();
  const node = view(items[i]);
  if (items[i].k === 'ask' && items[i].id) node.dataset.ask = items[i].id;
  const old = log.children[i];
  if (old) old.replaceWith(node); else log.append(node);
  if (stick) log.scrollTop = log.scrollHeight;
}
function drawAll() { log.replaceChildren(); for (let i = 0; i < items.length; i++) draw(i); log.scrollTop = log.scrollHeight; }
function setPhase(p) {
  phase = p;
  document.documentElement.dataset.phase = p;
  const stop = (p === 'run' || p === 'ask') && !text.value.trim();
  go.textContent = stop ? '停' : '发送'; go.classList.toggle('stop', stop);
  $('stopit').hidden = !(p === 'run' || p === 'ask');
}

// —— 接上对话：没有就开一个；断了过一会儿重新接 ——
const cover = $('cover'), coverText = cover.querySelector('p'), coverBtn = cover.querySelector('button');
function veil(t, button, act) { coverText.textContent = t; cover.hidden = false; cover.classList.toggle('wait', !button && !!t); coverBtn.hidden = !button; coverBtn.textContent = button || ''; coverBtn.onclick = act || null; }
let stream = null, joined = 0;
async function join(extra = {}) {
  stream?.close();
  veil(joined ? '正在恢复' : '正在打开');
  let r;
  try { r = await post('api/open', { page: 'chat', ...extra }); } catch { return setTimeout(join, 2000); }
  if (r.status === 409) {
    const j = await r.json().catch(() => ({}));
    if (j.term) return location.replace(`term${location.search}`);
    return j.busy ? veil('这段对话正在 Claude 应用里', '接过来', () => join({ take: true })) : veil('', '');
  }
  // 起不来：说为什么，点了再开
  if (r.status === 502) { const j = await r.json().catch(() => ({})); return veil(j.error || '没能打开', '重新打开', () => join()); }
  if (r.status === 503) return veil('没能打开', '再试一次', () => join({ retry: true }));
  if (!r.ok) return setTimeout(join, 2000);
  stream = new EventSource(`api/agent/stream${q}`);
  stream.onmessage = e => {
    const m = JSON.parse(e.data);
    if (m.op === 'reset') { items = m.items; drawAll(); setPhase(m.phase); showStuck(!!m.stuck); cover.hidden = true; joined++; }
    else if (m.op === 'stuck') showStuck(m.stuck);
    else if (m.op === 'put') {
      const fresh = items[m.i] === undefined;
      items[m.i] = m.item; draw(m.i);
      // 这一段换了模型强度（可能是在别的窗口换的）：让剪辑页重新取现在用的
      if (fresh && m.item?.k === 'note' && /^换成 /.test(m.item.text || '')) window.parent.postMessage({ cupcat: 'want-tune' }, '*');
    }
    // 没了：我们关的（换 Agent、换模型强度）重新接；Agent 自己退出的停下来，点了再开（不然一直重开）
    else if (m.op === 'phase') { setPhase(m.phase); if (m.phase === 'gone') { showStuck(false); stream.close(); if (m.closed) setTimeout(join, 800); else veil(m.error || 'Agent 退出了', '重新打开', () => join()); } }
  };
  stream.onerror = () => { stream.close(); setTimeout(join, 2000); };
}
join();

// —— 在干活却好几分钟没动静：停下（等它应答，等不到服务会收掉），或者直接重开；两样都接着原来那段 ——
const stuckBar = $('stuck');
function showStuck(on) { stuckBar.hidden = !on; for (const b of stuckBar.querySelectorAll('button')) b.disabled = false; }
$('halt').onclick = e => { e.currentTarget.disabled = true; post('api/agent/stop'); };
$('again').onclick = e => { e.currentTarget.disabled = true; post('api/agent/stop', { hard: true }); };

// —— 说话 ——
const form = $('say'), text = $('text'), go = $('go');
const grow = () => { text.style.height = 'auto'; text.style.height = `${Math.min(text.scrollHeight, 200)}px`; setPhase(phase); };
text.addEventListener('input', grow);
async function submit() {
  const said = text.value.trim();
  if (!said) { if (phase === 'run' || phase === 'ask') post('api/agent/stop'); return; }
  text.value = ''; grow();
  const r = await post('api/agent/send', { text: said }).catch(() => null);
  // 没送到放回输入框；等的时候又打了字的，接在后面
  if (!r?.ok) { text.value = text.value ? `${said}\n${text.value}` : said; grow(); }
}
form.onsubmit = e => { e.preventDefault(); submit(); };
text.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.keyCode !== 229) { e.preventDefault(); submit(); } });
// Esc 打断，和终端里一样
document.addEventListener('keydown', e => { if (e.key === 'Escape' && !(e.isComposing || e.keyCode === 229) && (phase === 'run' || phase === 'ask') && !$('sure').open) post('api/agent/stop'); });
// 电脑上没有发送键（回车送出）；干活时输入框里右下角出「停」
$('stopit').onclick = () => post('api/agent/stop');
const hidden = () => { try { return !!window.frameElement?.hasAttribute('data-off'); } catch { return false; } };
if (!phone) { if (!hidden()) text.focus(); window.addEventListener('focus', () => { if (!hidden()) text.focus(); }); }
window.visualViewport?.addEventListener('resize', () => { document.body.style.height = phone ? `${window.visualViewport.height}px` : ''; });

// 厂商、模型、强度：输入框下面三个下拉，旁边是这个模型还剩多少额度（5 小时、每周）。
// 剪辑页（外面那一层）告诉这一段能选哪些、现在是哪个、还剩多少；选了告诉它，由它存、交接、重开（见 web/edit.js）
const EFFORT = { minimal: '最小', low: '低', medium: '中', high: '高', xhigh: '超高', max: '最高', ultra: '极致' };
const vendorBox = $('vendor'), modelBox = $('model'), useBox = $('usage'), under = vendorBox.parentElement;
let tune = null;
const opt = (value, label, on) => { const o = document.createElement('option'); o.value = value; o.textContent = label; o.selected = on; return o; };
const modelsOf = agent => tune.models.filter(x => x.agent === agent);
// 模型和强度一个下拉：这家最好的那个模型（清单第一个）分高、中两项，别的模型只有一项、用高（能选强度的才带上）
const levelOf = (list, m, effort) => (m === list[0] && effort === 'medium' && m.efforts.includes('medium') ? 'medium' : m.efforts.includes('high') ? 'high' : '');
function choicesOf(list) {
  const top = list[0], out = [];
  if (top) {
    if (top.efforts.includes('high')) out.push([top, 'high', `${top.name} · 高`]);
    if (top.efforts.includes('medium')) out.push([top, 'medium', `${top.name} · 中`]);
    if (!out.length) out.push([top, '', top.name]);
  }
  for (const m of list.slice(1)) out.push([m, levelOf(list, m, ''), m.name]);
  return out;
}
function drawPick() {
  const agents = [...new Map(tune.models.map(x => [x.agent, x.group])).entries()];
  vendorBox.replaceChildren(...agents.map(([a, g]) => opt(a, g, a === tune.agent)));
  const list = modelsOf(tune.agent), all = choicesOf(list), key = (m, e) => `${m}|${e}`;
  // 现在用的不在这几项里（以前选的别的强度、清单里没有的模型）也列上，不悄悄改掉
  const now = key(tune.model, tune.effort || '');
  if (!all.some(([m, e]) => key(m.model, e) === now)) {
    const m = list.find(x => x.model === tune.model);
    all.push([{ model: tune.model }, tune.effort || '', `${m?.name || tune.model || '默认模型'}${tune.effort ? ` · ${EFFORT[tune.effort] || tune.effort}` : ''}`]);
  }
  modelBox.replaceChildren(...all.map(([m, e, text]) => opt(key(m.model, e), text, key(m.model, e) === now)));
}
function choose(want) {
  for (const b of [vendorBox, modelBox]) b.disabled = true;
  drawUsage([]); usageBy = {};
  window.parent.postMessage({ cupcat: 'pick', ...want }, '*');
}
// 换厂商：用这一段在它下面选过的模型强度，没选过用它第一个模型
// 换厂商要停下这一段、交接给另一家：先问一句，不换就把下拉放回去
const sure = $('sure');
function ask(title, text) {
  sure.querySelector('h3').textContent = title; sure.querySelector('p').textContent = text;
  sure.returnValue = '';
  sure.showModal();
  sure.querySelector('button.main').focus();
  return new Promise(r => sure.addEventListener('close', () => r(sure.returnValue === 'yes'), { once: true }));
}
vendorBox.onchange = async () => {
  const agent = vendorBox.value, list = modelsOf(agent), had = tune.tunes[agent] || {};
  const m = list.find(x => x.model === had.model) || list[0];
  if (!m) return;
  const name = m.group, busy = phase === 'run' || phase === 'ask';
  if (!(await ask(`换成 ${name}？`, `${busy ? '正在干的会停下，' : ''}这一段写好交接稿交给 ${name} 接着做。`))) { vendorBox.value = tune.agent; vendorBox.redraw(); return; }
  choose({ agent, model: m.model, effort: levelOf(list, m, had.effort) });
};
modelBox.onchange = () => {
  const [model, effort] = modelBox.value.split('|');
  choose({ agent: tune.agent, model, effort });
};
// 额度：两个圆环，「5」是 5 小时、「周」是每周，环的长短是还剩多少，颜色也是：剩一半以上绿、两成以上黄、再少红。
// 模型按钮右边画现在用的，菜单里每个模型旁边画它自己的。鼠标一停上去立刻出提示（还剩多少、几点恢复），移走就没
const WEEK = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
const clock = d => { const h = d.getHours(), m = d.getMinutes(); return `${h % 12 || 12}${m ? `:${String(m).padStart(2, '0')}` : ''}${h < 12 ? 'am' : 'pm'}`; };
let usageBy = {};
function ringsOf(windows) {
  const out = [];
  for (const [key, mark] of [['five', '5'], ['week', '周']]) {
    const w = (windows || []).find(x => x.key === key);
    if (!w) continue;
    const left = Math.max(0, Math.min(100, Math.round(Number(w.left) || 0)));
    const t = w.resetAt ? new Date(w.resetAt) : null, when = t ? (key === 'week' ? `${WEEK[t.getDay()]} ${clock(t)}` : clock(t)) : '';
    const r = el('span', `ring ${key} ${left >= 50 ? 'full' : left >= 20 ? 'half' : 'out'}`, mark);
    r.style.setProperty('--left', `${left}%`);
    r.dataset.tip = `${w.label}还剩 ${left}%${when ? `，${when} 恢复` : ''}`;
    r.setAttribute('role', 'meter'); r.setAttribute('aria-valuemin', '0'); r.setAttribute('aria-valuemax', '100'); r.setAttribute('aria-valuenow', String(left)); r.setAttribute('aria-label', r.dataset.tip);
    out.push(r);
  }
  return out;
}
function drawUsage(windows) { useBox.replaceChildren(...ringsOf(windows)); tip.hidden = true; }
const tip = el('div', 'tip'); tip.setAttribute('role', 'tooltip'); tip.hidden = true; document.body.append(tip);
document.addEventListener('pointerover', e => {
  const r = e.target.closest?.('.ring'); if (!r) return;
  tip.textContent = r.dataset.tip; tip.hidden = false;
  const box = r.getBoundingClientRect(), w = tip.offsetWidth;
  tip.style.left = `${Math.max(6, Math.min(box.left + box.width / 2 - w / 2, innerWidth - w - 6))}px`;
  tip.style.top = `${Math.max(6, box.top - tip.offsetHeight - 6)}px`;
});
document.addEventListener('pointerout', e => { if (e.target.closest?.('.ring') && !e.relatedTarget?.closest?.('.ring')) tip.hidden = true; });
// 厂商、模型用自己画的菜单：<select> 留着存选项和选中的（藏起来），上面盖一个按钮，点开往上弹一列，高度用满输入框上面的空间
const pop = el('div', 'menu'); pop.setAttribute('role', 'listbox'); pop.hidden = true; document.body.append(pop);
let popFor = null;
function closePop(back) {
  if (pop.hidden) return;
  pop.hidden = true; popFor.btn.setAttribute('aria-expanded', 'false');
  if (back) popFor.btn.focus();
  popFor = null;
}
function openPop(sel, btn) {
  if (popFor?.sel === sel) { closePop(true); return; }
  closePop(false);
  popFor = { sel, btn };
  pop.setAttribute('aria-label', sel.getAttribute('aria-label'));
  pop.replaceChildren(...[...sel.options].map(o => {
    const b = el('button', 'item'); b.type = 'button'; b.append(el('span', 'iname', o.textContent));
    if (sel === modelBox) { const rs = ringsOf(usageBy[o.value.split('|')[0]]); if (rs.length) { const box = el('span', 'irings'); box.append(...rs); b.append(box); } } b.setAttribute('role', 'option'); b.setAttribute('aria-selected', String(o.selected)); b.dataset.value = o.value;
    b.onclick = () => { closePop(true); if (sel.value !== o.value) { sel.value = o.value; sel.dispatchEvent(new Event('change')); } };
    return b;
  }));
  const r = btn.getBoundingClientRect();
  pop.style.left = `${Math.max(8, Math.min(r.left, innerWidth - 308))}px`;
  pop.style.bottom = `${innerHeight - r.top + 6}px`;
  pop.style.maxHeight = `${Math.max(120, r.top - 14)}px`;
  pop.style.minWidth = `${Math.max(r.width, 160)}px`;
  pop.hidden = false; btn.setAttribute('aria-expanded', 'true');
  const on = pop.querySelector('[aria-selected="true"]') || pop.firstChild;
  on?.scrollIntoView({ block: 'nearest' }); on?.focus();
}
pop.addEventListener('keydown', e => {
  const items = [...pop.children], i = items.indexOf(document.activeElement);
  if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closePop(true); }
  else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); items[(i + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus(); }
  else if (e.key === 'Home' || e.key === 'End') { e.preventDefault(); (e.key === 'Home' ? items[0] : items.at(-1))?.focus(); }
  else if (e.key === 'Tab') closePop(false);
});
document.addEventListener('pointerdown', e => { if (popFor && !pop.contains(e.target) && !popFor.btn.contains(e.target)) closePop(false); });
window.addEventListener('resize', () => closePop(false));
window.addEventListener('blur', () => closePop(false));
function menuFor(sel) {
  const btn = el('button', 'pick'); btn.type = 'button'; btn.id = `${sel.id}-btn`;
  btn.setAttribute('aria-haspopup', 'listbox'); btn.setAttribute('aria-expanded', 'false'); btn.setAttribute('aria-label', sel.getAttribute('aria-label'));
  const label = el('span', 'plabel'); btn.append(label);
  sel.classList.add('raw'); sel.classList.remove('pick'); sel.tabIndex = -1; sel.setAttribute('aria-hidden', 'true');
  sel.after(btn);
  const redraw = () => { label.textContent = sel.selectedOptions[0]?.textContent || ''; btn.disabled = sel.disabled; if (popFor?.sel === sel) closePop(false); };
  btn.onclick = () => openPop(sel, btn);
  btn.addEventListener('keydown', e => { if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); openPop(sel, btn); } });
  new MutationObserver(redraw).observe(sel, { attributes: true, attributeFilter: ['disabled'], childList: true, subtree: true });
  sel.addEventListener('change', redraw);
  sel.redraw = redraw;
  redraw();
}
menuFor(vendorBox); menuFor(modelBox);
window.addEventListener('message', e => {
  const d = e.data;
  if (e.source !== window.parent) return;
  if (d?.cupcat === 'usage' && tune && d.agent === tune.agent && d.model === tune.model && Array.isArray(d.windows)) { usageBy = d.byModel && typeof d.byModel === 'object' ? d.byModel : {}; drawUsage(d.windows); return; }
  if (d?.cupcat !== 'tune' || !Array.isArray(d.models)) return;
  tune = { models: d.models.filter(x => x && typeof x.name === 'string').map(x => ({ agent: String(x.agent), model: String(x.model), name: x.name, group: String(x.group || x.agent), efforts: Array.isArray(x.efforts) ? x.efforts.map(String) : [] })), tunes: d.tunes && typeof d.tunes === 'object' ? d.tunes : {}, agent: String(d.agent || ''), model: String(d.model || ''), effort: String(d.effort || '') };
  for (const b of [vendorBox, modelBox]) b.disabled = false;
  drawPick();
  under.hidden = !tune.models.length;
});


// 贴图、拖文件：交给服务存进项目的 drafts/，把路径放进输入框（Agent 认路径）
async function upload(files) {
  for (const f of files) {
    if (!/^image\/(png|jpeg|gif|webp)$|^application\/pdf$/.test(f.type)) continue;
    const r = await post('api/file', f, f.type).catch(() => null);
    const j = r?.ok ? await r.json() : null;
    if (j?.file) { text.value = `${text.value}${text.value && !/\s$/.test(text.value) ? ' ' : ''}${j.file} `; grow(); }
  }
  text.focus();
}
document.addEventListener('paste', e => {
  const cd = e.clipboardData; let files = [...(cd?.files || [])];
  if (!files.length) files = [...(cd?.items || [])].filter(i => i.kind === 'file').map(i => i.getAsFile()).filter(Boolean);
  if (!files.length) return; e.preventDefault(); upload(files);
}, true);
log.addEventListener('dragover', e => { e.preventDefault(); log.classList.add('drop'); });
log.addEventListener('dragleave', () => log.classList.remove('drop'));
log.addEventListener('drop', e => { e.preventDefault(); log.classList.remove('drop'); upload([...(e.dataTransfer?.files || [])]); });
