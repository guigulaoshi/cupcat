// 「人设画像」页：向服务要这段对话的人设与语气画像（GET /api/persona → { text, at }），用共用的 md.js 排版；没有就显示空白默认态，读不到给重试。
// 外壳换深浅色、全屏避让照规矩跟；窗口回到前面重读一遍（Agent 可能刚更新了画像）。
(() => {
  const q = new URLSearchParams(location.search);
  const $ = id => document.getElementById(id);
  const tone = t => { document.documentElement.dataset.mode = t === 'dark' ? 'dark' : 'light'; };
  tone(q.get('tone') || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'));
  addEventListener('message', e => {
    if (e.data?.catbox === 'tone') tone(e.data.tone);
    if (e.data?.catbox === 'safe') for (const k of ['top', 'right', 'bottom', 'left', 'exit']) document.documentElement.style.setProperty(`--safe-${k}`, `${Number(e.data[k]) || 0}px`);
  });
  const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };
  const day = at => { const d = new Date(at); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
  let last = null, sent = 0, seen = 0;   // sent、seen：问的先后，后问的已经画上了，先问的晚到就不用
  async function load() {
    const n = ++sent; let got = null;
    try { const r = await fetch('/api/persona', { cache: 'no-store' }); if (r.ok) got = await r.json(); } catch { /* 服务在重启 */ }
    const doc = $('doc');
    if (!got) {
      if (last) return;   // 读过一次就留着上次的
      const box = el('div', 'persona-empty'), again = el('button', '', '重试');
      again.type = 'button'; again.onclick = () => { doc.replaceChildren(el('div', 'cb-loading cb-page')); void load(); };
      box.append(el('b', '', '没连上'), again);
      doc.removeAttribute('translate'); doc.replaceChildren(box);
      return;
    }
    if (n < seen) return;
    seen = n;
    if (last && last.at === got.at && last.text === got.text) return;
    last = { at: got.at, text: got.text };
    if (!got.text.trim()) {
      const box = el('div', 'persona-empty');
      box.append(el('b', '', '还没有人设画像'), el('span', '', '在对话里让 Agent 根据往期文案总结一份人设与语气画像'));
      doc.removeAttribute('translate'); doc.replaceChildren(box);
      $('at').textContent = '';
      return;
    }
    doc.setAttribute('translate', 'no');
    doc.innerHTML = window.cupcatMarkdown(got.text);
    $('at').textContent = got.at ? `更新于 ${day(got.at)}` : '';
  }
  document.addEventListener('visibilitychange', () => { if (!document.hidden) void load(); });
  addEventListener('focus', () => void load());
  addEventListener('message', e => { if (e.data?.catbox === 'shown' && e.data.on) void load(); });   // 猫窝右栏里切回这一页不会有 focus
  void load();
})();
