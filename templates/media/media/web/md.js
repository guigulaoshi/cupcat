// 自媒体页面共用的 Markdown 排版：先整段转义，再认换行和几个不带属性的行内标签、标题、列表、表格、代码块、引用和行内的粗体、代码、链接。
// window.cupcatMarkdown(text, { img }) 回 HTML；img(alt, src) 由调用的页面决定文档里的图怎么取（不给就只留说明文字）。
(() => {
  const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const BACK = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'" };
  const unesc = s => String(s).replace(/&(?:amp|lt|gt|quot|#39);/g, m => BACK[m]);
  const safeHref = u => esc(unesc(u));
  function markdown(text, { img = alt => alt } = {}) {
    // 每一样认出来就先收起来换成记号，后面几样不会再到它里面去替换；最后把记号换回来
    function inline(s) {
      const held = [], hold = html => `\u0000${held.push(html) - 1}\u0000`;
      const plainAlt = a => a.replace(/\u0000(\d+)\u0000/g, (_, n) => held[n].replace(/<[^>]+>/g, ''));
      let out = esc(s.replaceAll('\u0000', ''))
        .replace(/`([^`]+)`/g, (_, code) => hold(`<code>${code}</code>`))
        .replace(/&lt;br\s*\/?&gt;/gi, () => hold('<br>'));
      // 只放行不带属性、配得上对的；带属性的、没关上的、别的标签照样当字
      for (let was = ''; was !== out;) { was = out; out = out.replace(/&lt;(sup|sub|kbd|del|s|mark)&gt;((?:(?!&lt;\1&gt;)[\s\S])*?)&lt;\/\1&gt;/gi, (_, tag, t) => `${hold(`<${tag.toLowerCase()}>`)}${t}${hold(`</${tag.toLowerCase()}>`)}`); }
      out = out
        .replace(/!\[([^\]]*)\]\(([^)\s\u0000]+)\)/g, (_, alt, src) => hold(img(plainAlt(alt), src)))
        .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s\u0000]+)\)/g, (_, t, href) => hold(`<a href="${safeHref(href)}" target="_blank" rel="noopener">${t}</a>`))
        .replace(/(^|[\s(（])(https?:\/\/[^\s\u0000<)），。、；：！？》】」』“”‘’]+)/g, (_, lead, href) => lead + hold(`<a href="${safeHref(href)}" target="_blank" rel="noopener">${href}</a>`))
        .replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>');
      while (/\u0000\d+\u0000/.test(out)) out = out.replace(/\u0000(\d+)\u0000/g, (_, n) => held[n]);
      return out;
    }
    const lines = String(text).replace(/\r/g, '').split('\n'), out = [];
    let i = 0;
    const cells = l => l.trim().replace(/^\||\|$/g, '').split('|').map(c => c.trim());
    while (i < lines.length) {
      const l = lines[i];
      if (/^```/.test(l)) { const buf = []; i++; while (i < lines.length && !/^```/.test(lines[i])) buf.push(lines[i++]); i++; out.push(`<pre><code>${esc(buf.join('\n'))}</code></pre>`); continue; }
      const h = l.match(/^(#{1,6})\s+(.*)$/);
      if (h) { const n = Math.min(h[1].length + 1, 6); out.push(`<h${n}>${inline(h[2])}</h${n}>`); i++; continue; }
      if (/^\s*\|.*\|\s*$/.test(l) && /^\s*\|?\s*:?-{2,}/.test(lines[i + 1] || '')) {
        const head = cells(l); i += 2; const rows = [];
        while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])) rows.push(cells(lines[i++]));
        out.push(`<div class="mat-table"><table><thead><tr>${head.map(c => `<th>${inline(c)}</th>`).join('')}</tr></thead><tbody>${rows.map(r => `<tr>${r.map(c => `<td>${inline(c)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`);
        continue;
      }
      if (/^\s*([-*]|\d+\.)\s+/.test(l)) {
        const ordered = /^\s*\d+\./.test(l), items = [];
        while (i < lines.length && /^\s*([-*]|\d+\.)\s+/.test(lines[i])) items.push(lines[i++].replace(/^\s*([-*]|\d+\.)\s+/, ''));
        out.push(`<${ordered ? 'ol' : 'ul'}>${items.map(t => `<li>${inline(t)}</li>`).join('')}</${ordered ? 'ol' : 'ul'}>`);
        continue;
      }
      if (/^>\s?/.test(l)) { const buf = []; while (i < lines.length && /^>\s?/.test(lines[i])) buf.push(lines[i++].replace(/^>\s?/, '')); out.push(`<blockquote>${inline(buf.join(' '))}</blockquote>`); continue; }
      if (/^\s*$/.test(l)) { i++; continue; }
      if (/^\s*(-{3,}|\*{3,})\s*$/.test(l)) { out.push('<hr>'); i++; continue; }
      const buf = [];
      while (i < lines.length && lines[i].trim() && !/^(#{1,6}\s|```|>|\s*([-*]|\d+\.)\s|\s*\|)/.test(lines[i])) buf.push(lines[i++]);
      if (!buf.length) buf.push(lines[i++]);
      out.push(`<p>${buf.map(inline).join('<br>')}</p>`);
    }
    return out.join('\n');
  }
  window.cupcatMarkdown = markdown;
  window.cupcatEsc = esc;
  window.cupcatUnesc = unesc;
})();
