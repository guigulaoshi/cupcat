// 「互动」页交互脚本：极简待处理流、完整前置对话链、内嵌观众两维追踪（互动次数 + 正/负面 + 备注）与忽略/点赞/接受闭环。
(() => {
  const state = {
    items: [],
    counts: {},
    empty_reason: 'all_done',
    drafts: new Map(),
    threads: new Map(),
    toastTimer: 0,
    activePerson: null,
  };

  const $ = s => document.querySelector(s);
  const uid = () => (crypto?.randomUUID ? crypto.randomUUID() : `op-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`);

  function el(tag, attrs = null, ...children) {
    const node = document.createElement(tag);
    if (attrs) {
      for (const [k, v] of Object.entries(attrs)) {
        if (v == null || v === false) continue;
        if (k === 'class') node.className = v;
        else if (k === 'hidden') node.hidden = !!v;
        else if (k === 'value') node.value = String(v);
        else node.setAttribute(k, v === true ? '' : String(v));
      }
    }
    for (const c of children) {
      if (c == null || c === false) continue;
      if (Array.isArray(c)) { for (const x of c) if (x != null && x !== false) node.append(x); }
      else node.append(typeof c === 'string' ? document.createTextNode(c) : c);
    }
    return node;
  }

  function btn(text, cls, attrs = {}) {
    return el('button', { type: 'button', class: cls, ...attrs }, text);
  }

  function notifyOverlay(open) {
    if (window.parent !== window) window.parent.postMessage({ catbox: 'overlay', open: !!open }, '*');
  }
  window.catboxPageBack = () => {
    if (!$('#eng-drawer').hidden) { closeDrawer(); return true; }
    return false;
  };
  window.addEventListener('message', e => {
    const m = e.data;
    if (m && m.catbox === 'safe') {
      const r = document.documentElement.style;
      for (const k of ['top', 'right', 'bottom', 'left', 'exit']) r.setProperty(`--safe-${k}`, `${Number(m[k]) || 0}px`);
    } else if (m && m.catbox === 'back') {
      window.catboxPageBack();
    }
  });

  function fmtTime(iso) {
    if (!iso) return '';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    const diff = Date.now() - d.getTime();
    if (diff < 3600e3) return `${Math.max(1, Math.round(diff / 60000))} 分钟前`;
    if (diff < 86400e3) return `${Math.round(diff / 3600e3)} 小时前`;
    return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  }

  function sentimentMeta(author) {
    const s = author?.sentiment || '';
    const manual = author?.sentiment_source === 'manual';
    if (s === 'positive') return { cls: 'eng-sent pos', label: manual ? '正面' : '偏正面' };
    if (s === 'negative') return { cls: 'eng-sent neg', label: manual ? '负面' : '偏负面' };
    if (s === 'neutral' && manual) return { cls: 'eng-sent', label: '中性' };
    return null;
  }

  function toast(msg, { undo = null, actionLabel = '', onAction = null } = {}) {
    clearTimeout(state.toastTimer);
    $('#eng-toast-msg').textContent = msg;
    const actionBtn = $('#eng-toast-undo');
    if (undo) {
      actionBtn.textContent = '撤销';
      actionBtn.hidden = false;
      actionBtn.onclick = () => { $('#eng-toast').hidden = true; undo(); };
    } else if (actionLabel && onAction) {
      actionBtn.textContent = actionLabel;
      actionBtn.hidden = false;
      actionBtn.onclick = () => { $('#eng-toast').hidden = true; onAction(); };
    } else {
      actionBtn.hidden = true;
      actionBtn.onclick = null;
    }
    $('#eng-toast').hidden = false;
    state.toastTimer = setTimeout(() => { $('#eng-toast').hidden = true; }, (undo || onAction) ? 6000 : 3200);
  }

  async function api(url, opts = {}) {
    const res = await fetch(url, {
      ...opts,
      headers: { ...(opts.body ? { 'Content-Type': 'application/json', 'X-Cupcat': '1' } : {}), ...(opts.headers || {}) },
    });
    const data = await res.json().catch(() => ({}));
    return { ok: res.ok, status: res.status, data };
  }

  function syncCount() {
    const cnt = $('#cnt-todo');
    if (cnt) cnt.textContent = state.counts.todo ? String(state.counts.todo) : '';
  }

  function emptyBox(title, sub) {
    return el('div', { class: 'eng-empty' }, el('b', null, title), sub ? el('span', null, sub) : null);
  }

  function renderEmpty() {
    const map = {
      no_accounts: ['还没连上自媒体账号', '先在「设置 › 连接」登录至少一个平台，再抓取评论。'],
      has_unjudged: ['还有未判断的评论', '已抓到新评论，筛选完成后会出现在这里。'],
      all_done: ['都处理完了', '当前没有待处理的评论。'],
    };
    const [t, sub] = map[state.empty_reason] || map.all_done;
    return emptyBox(t, sub);
  }

  function buildCard(it) {
    const cls = ['eng-card'];
    if (it.is_risk) cls.push('is-risk');
    const norm = s => String(s || '').trim().replace(/\s+/g, ' ');
    const hasAiDraft = !!(it.ai_draft && it.draft_outcome !== 'rejected');
    const draftVal = state.drafts.has(it.id) ? state.drafts.get(it.id) : (it.reply_draft || it.ai_draft || '');
    const isEdited = !!(norm(draftVal) && ((it.ai_draft && norm(draftVal) !== norm(it.ai_draft)) || !it.ai_draft));
    const thread = state.threads.get(it.id);

    const videoHref = it.post_url || it.url || '';
    const videoEl = videoHref
      ? el('a', { class: 'eng-video', href: videoHref, target: '_blank', rel: 'noopener', translate: 'no' }, it.post_title)
      : el('span', { class: 'eng-video', translate: 'no' }, it.post_title);

    const sep = () => el('span', { class: 'eng-sep', 'aria-hidden': 'true' }, '·');
    const meta = el('div', { class: 'eng-meta' },
      el('span', { class: 'eng-plat', translate: 'no' }, it.platform_name),
      sep(),
      videoEl,
      sep(),
      el('span', null, `${it.like_count} 赞`),
      sep(),
      el('span', null, fmtTime(it.occurred_at)),
    );

    const chainItems = Array.isArray(it.thread_chain) && it.thread_chain.length
      ? it.thread_chain
      : (it.parent_body ? [{ author_name: '', is_me: false, body: it.parent_body }] : []);
    const chainBox = chainItems.length
      ? el('div', { class: 'eng-chain' },
          ...chainItems.map(n => el('div', { class: n.is_me ? 'eng-chain-item me' : 'eng-chain-item' },
            n.author_name
              ? el('div', { class: 'eng-chain-author' },
                  el('span', { translate: 'no' }, n.author_name),
                  n.is_me ? el('span', null, '（我）') : null,
                )
              : null,
            el('div', { class: 'eng-chain-body', translate: 'no' }, n.body),
          )),
        )
      : null;

    const sent = sentimentMeta(it.author);
    const interCnt = Math.max(1, Number(it.author?.interaction_count) || 1);
    const authorRow = el('div', { class: 'eng-author-row' },
      btn(it.author.name, 'eng-author-btn', { 'data-person': it.author.id || '', translate: 'no' }),
      sep(),
      el('span', { class: 'eng-author-stat' }, `互动 ${interCnt} 次`),
      sent ? sep() : null,
      sent ? el('span', { class: sent.cls }, sent.label) : null,
      el('span', { class: 'eng-spacer' }),
      it.author.id
        ? btn(it.author.note ? '改备注' : '加备注', 'eng-link-btn', { 'data-person': it.author.id, 'data-focus-note': '1' })
        : null,
    );

    const noteBox = it.author?.note
      ? el('div', { class: 'eng-author-note' }, el('b', null, '备注：'), el('span', { translate: 'no' }, it.author.note))
      : null;

    const extraBox = (it.extra_in_thread || []).length
      ? el('div', { class: 'eng-extra' },
          el('b', null, `同楼另有 ${it.extra_in_thread.length} 条候选`),
          ...it.extra_in_thread.map(x => el('div', { translate: 'no' }, `${x.author_name}: ${x.body}`)),
        )
      : null;

    const threadBox = thread
      ? el('div', { class: 'eng-thread-box' },
          ...thread.items.map(t => el('div', { class: t.is_me ? 'eng-thread-item me' : 'eng-thread-item' },
            el('b', { translate: 'no' }, t.author_name || '观众'),
            t.is_me ? el('span', null, '（我）') : null,
            ': ',
            el('span', { translate: 'no' }, t.body),
          )),
        )
      : null;

    const draftHintText = isEdited
      ? '已修改 · 接受后将记录学习'
      : (hasAiDraft ? '已预填 · 可直接修改' : '');

    const draftBox = el('div', { class: 'eng-reply' },
      el('div', { class: 'eng-draft-head' },
        el('span', { class: 'eng-draft-label' }, '回复草稿'),
        el('div', { class: 'eng-draft-tools' },
          el('span', { class: isEdited ? 'eng-draft-edited' : '', 'data-edited-flag': it.id }, draftHintText),
          hasAiDraft
            ? btn('换一版', 'eng-link-btn', { 'data-act': 'redraft', 'data-id': it.id })
            : btn('起草', 'eng-link-btn', { 'data-act': 'draft', 'data-id': it.id }),
        ),
      ),
      el('textarea', { 'data-draft-id': it.id, placeholder: '输入回复，或点「起草」生成…', value: draftVal }),
    );

    const moreMenu = el('div', { class: 'eng-more' },
      btn('⋯', 'eng-btn ghost', { 'data-act': 'more', 'data-id': it.id, 'aria-label': '更多操作' }),
      el('div', { class: 'eng-menu', hidden: true },
        it.url ? btn('打开原评', '', { 'data-act': 'open-origin', 'data-id': it.id }) : null,
        btn('看整楼', '', { 'data-act': 'thread', 'data-id': it.id }),
        btn('复制评论原文', '', { 'data-act': 'copy-body', 'data-id': it.id }),
      ),
    );

    const actions = el('div', { class: 'eng-actions' },
      btn('忽略', 'eng-btn ignore-btn', { 'data-act': 'ignore', 'data-id': it.id }),
      btn('点赞', 'eng-btn like-btn', { 'data-act': 'like', 'data-id': it.id }),
      btn('接受', 'eng-btn primary', { 'data-act': 'accept', 'data-id': it.id }),
      el('span', { class: 'eng-spacer' }),
      moreMenu,
    );

    return el('article', { class: cls.join(' '), 'data-id': it.id },
      meta,
      chainBox,
      authorRow,
      noteBox,
      el('div', { class: 'eng-body', translate: 'no' }, it.body),
      extraBox,
      threadBox,
      draftBox,
      actions,
    );
  }

  function renderList() {
    const box = $('#eng-list');
    if (!state.items.length) {
      box.replaceChildren(renderEmpty());
      return;
    }
    box.replaceChildren(...state.items.map(buildCard));
  }

  async function load({ silent = false } = {}) {
    if (!silent) {
      $('#eng-list').replaceChildren(el('div', { class: 'cb-loading cb-page', role: 'status', 'aria-label': '正在加载评论' }));
    }
    const { ok, data } = await api('/api/engage/list?tab=todo');
    if (!ok) {
      $('#eng-list').replaceChildren(emptyBox('暂时读不到评论', '请稍后再试。'));
      return;
    }
    const incoming = data.items || [];
    if (silent && state.drafts.size) {
      const ids = new Set(incoming.map(x => x.id));
      for (const old of state.items) {
        if (state.drafts.has(old.id) && !ids.has(old.id)) incoming.unshift(old);
      }
    }
    state.items = incoming;
    state.counts = data.counts || {};
    state.empty_reason = data.empty_reason || 'all_done';
    syncCount();
    renderList();
  }

  async function doAction(it, action, btnEl) {
    if (btnEl) btnEl.setAttribute('aria-busy', 'true');
    const apiAction = action === 'accept' ? 'engage' : action;
    const draft = apiAction === 'like'
      ? ''
      : (state.drafts.has(it.id) ? state.drafts.get(it.id) : (it.reply_draft || it.ai_draft || '')).trim();
    const { ok, status, data } = await api('/api/engage/action', {
      method: 'POST',
      body: JSON.stringify({
        comment_id: it.id,
        action: apiAction,
        operation_id: uid(),
        seen_action_id: it.latest_action_id || 0,
        verdict_id: it.verdict_id,
        reply_draft: draft,
      }),
    });
    if (btnEl) btnEl.removeAttribute('aria-busy');
    if (status === 409) {
      toast(data.error || '状态已在别的设备更新，已刷新');
      await load({ silent: true });
      return;
    }
    if (!ok) {
      toast(data.error || '操作没存上，请重试');
      return;
    }
    if (apiAction === 'engage') {
      if (draft && navigator.clipboard?.writeText) await navigator.clipboard.writeText(draft).catch(() => {});
      state.drafts.delete(it.id);
      const openOpt = it.url ? { actionLabel: '打开原评', onAction: () => window.open(it.url, '_blank', 'noopener') } : {};
      if (data.auto_evolving) toast('已接受并复制，系统正在后台精进回复提示词', openOpt);
      else if (data.feedback_outcome === 'edited') toast('已接受并复制，已记下你的改法用于精进提示词', openOpt);
      else if (draft) toast('已接受并复制', openOpt);
      else toast('已接受', openOpt);
    } else if (apiAction === 'like') {
      state.drafts.delete(it.id);
      const openOpt = it.url ? { actionLabel: '打开原评', onAction: () => window.open(it.url, '_blank', 'noopener') } : {};
      toast('已标为仅点赞', openOpt);
    } else if (apiAction === 'ignore') {
      state.drafts.delete(it.id);
      const latestActId = data.item?.latest_action_id || 0;
      const msg = data.auto_evolving_rules
        ? '已忽略，系统正在根据忽略记录更新筛选规则'
        : '已忽略，同类评论以后会减少推送';
      toast(msg, {
        undo: () => doAction({ ...it, latest_action_id: latestActId }, 'reopen', null),
      });
    } else if (apiAction === 'reopen') {
      toast('已放回「待处理」');
    }
    await load({ silent: true });
  }

  async function openPerson(personId, { focusNote = false } = {}) {
    if (!personId) return;
    state.activePerson = personId;
    $('#eng-mask').hidden = false;
    $('#eng-drawer').hidden = false;
    notifyOverlay(true);
    const body = $('#fan-body');
    body.replaceChildren(el('div', { class: 'cb-loading', role: 'status', 'aria-label': '正在加载观众资料' }));
    const { ok, data } = await api(`/api/engage/person?id=${personId}`);
    if (state.activePerson !== personId || $('#eng-drawer').hidden) return;
    if (!ok) {
      body.replaceChildren(emptyBox('读不到观众记录', ''));
      return;
    }
    const p = data.person;
    $('#fan-title').textContent = p.name;

    const sep = () => el('span', { class: 'eng-sep', 'aria-hidden': 'true' }, '·');
    const headSec = el('div', { class: 'fan-sec' },
      el('div', { class: 'fan-inline' },
        el('span', { class: 'eng-plat', translate: 'no' }, p.platform_name),
        sep(),
        el('span', null, `互动 ${Math.max(1, p.interaction_count || 1)} 次`),
        sep(),
        el('span', null, `我回过 ${p.my_reply_count || 0} 次`),
      ),
      el('div', { class: 'fan-author-sub' }, `首次出现 ${fmtTime(p.first_seen_at)} · 最近 ${fmtTime(p.last_seen_at)}`),
    );

    const curSent = p.sentiment || '';
    const sentSec = el('div', { class: 'fan-sec' },
      el('h3', null, '态度倾向'),
      el('div', { class: 'fan-sent-group', 'data-pid': p.id },
        btn('正面', 'fan-sent-btn', { 'data-sent': 'positive', 'aria-pressed': String(curSent === 'positive') }),
        btn('中性', 'fan-sent-btn', { 'data-sent': 'neutral', 'aria-pressed': String(curSent === 'neutral') }),
        btn('负面', 'fan-sent-btn', { 'data-sent': 'negative', 'aria-pressed': String(curSent === 'negative') }),
      ),
      p.sentiment_source === 'auto'
        ? el('div', { class: 'fan-author-sub' }, '自动判断，点选即可固定')
        : null,
    );

    const noteTa = el('textarea', { class: 'fan-note-ta', id: 'fan-note-input', placeholder: '输入对这位观众的备注…', translate: 'no', value: p.note || '' });
    const noteSec = el('div', { class: 'fan-sec' },
      el('h3', null, '备注'),
      noteTa,
      el('div', { class: 'eng-actions' },
        btn('保存备注', 'eng-btn primary', { id: 'fan-save-note', 'data-pid': p.id }),
      ),
    );

    const commentsSec = el('div', { class: 'fan-sec' },
      el('h3', null, `历史评论（${data.comments.length}）`),
      ...(data.comments.length
        ? data.comments.map(c => el('div', { class: 'fan-row' },
            el('div', { class: 'fan-author-sub' },
              el('span', { translate: 'no' }, `${c.platform_name} · ${c.post_title || ''}`),
              ' · ',
              el('span', null, fmtTime(c.occurred_at)),
            ),
            el('div', { translate: 'no' }, c.body),
          ))
        : [el('span', { class: 'fan-author-sub' }, '暂无评论')]),
    );

    const repliesSec = data.my_replies.length
      ? el('div', { class: 'fan-sec' },
          el('h3', null, '我回过他'),
          ...data.my_replies.map(r => el('div', { class: 'fan-row' },
            el('div', { class: 'fan-author-sub', translate: 'no' }, r.post_title || ''),
            el('div', null, el('span', null, '原评：'), el('span', { translate: 'no' }, r.target_body)),
            el('div', null, el('span', null, '我回：'), r.reply_text ? el('span', { translate: 'no' }, r.reply_text) : el('span', null, '（已确认回复）')),
          )),
        )
      : null;

    const liveSec = data.live_events.length
      ? el('div', { class: 'fan-sec' },
          el('h3', null, `直播发言与礼物（${data.live_events.length}）`),
          ...data.live_events.map(ev => el('div', { class: 'fan-row' },
            el('div', { class: 'fan-author-sub' },
              el('span', { translate: 'no' }, ev.live_title || ev.platform_name),
              ' · ',
              el('span', null, fmtTime(ev.occurred_at)),
            ),
            ev.kind === 'gift'
              ? el('div', null, el('span', null, '礼物：'), el('span', { translate: 'no' }, `${ev.body || ''} ×${ev.count || 1}`))
              : el('div', { translate: 'no' }, ev.body || ''),
          )),
        )
      : null;

    body.replaceChildren(...[headSec, sentSec, noteSec, commentsSec, repliesSec, liveSec].filter(Boolean));
    if (focusNote) noteTa.focus();
  }

  function closeDrawer() {
    if ($('#eng-drawer').hidden) return;
    $('#eng-mask').hidden = true;
    $('#eng-drawer').hidden = true;
    state.activePerson = null;
    notifyOverlay(false);
  }

  $('#eng-list').addEventListener('input', e => {
    const ta = e.target.closest('textarea[data-draft-id]');
    if (!ta) return;
    const cid = Number(ta.dataset.draftId);
    state.drafts.set(cid, ta.value);
    const it = state.items.find(x => x.id === cid);
    const flag = document.querySelector(`[data-edited-flag="${cid}"]`);
    if (flag) {
      const cur = ta.value.trim().replace(/\s+/g, ' ');
      const orig = String(it?.ai_draft || '').trim().replace(/\s+/g, ' ');
      const edited = Boolean(cur && cur !== orig);
      flag.className = edited ? 'eng-draft-edited' : '';
      flag.textContent = edited ? '已修改 · 接受后将记录学习' : (orig ? '已预填 · 可直接修改' : '');
    }
  });

  $('#eng-list').addEventListener('click', async e => {
    const personBtn = e.target.closest('[data-person]');
    if (personBtn) {
      openPerson(Number(personBtn.dataset.person), { focusNote: personBtn.dataset.focusNote === '1' });
      return;
    }
    const targetBtn = e.target.closest('[data-act]');
    if (!targetBtn) return;
    const id = Number(targetBtn.dataset.id);
    const it = state.items.find(x => x.id === id);
    if (!it) return;
    const act = targetBtn.dataset.act;

    if (act === 'more') {
      const menu = targetBtn.nextElementSibling;
      const wasHidden = menu ? menu.hidden : true;
      for (const m of document.querySelectorAll('.eng-more-menu')) m.hidden = true;
      if (menu) menu.hidden = !wasHidden;
      return;
    }
    if (act === 'thread') {
      if (state.threads.has(id)) { state.threads.delete(id); renderList(); return; }
      targetBtn.setAttribute('aria-busy', 'true');
      const { ok, data } = await api(`/api/engage/thread?id=${id}`);
      targetBtn.removeAttribute('aria-busy');
      if (ok) { state.threads.set(id, data); renderList(); }
      return;
    }
    if (act === 'draft') {
      targetBtn.setAttribute('aria-busy', 'true');
      const { ok, data } = await api('/api/engage/draft', { method: 'POST', body: JSON.stringify({ comment_id: id }) });
      targetBtn.removeAttribute('aria-busy');
      if (!ok) { toast(data.error || '起草失败'); return; }
      state.drafts.set(id, data.draft || '');
      await load({ silent: true });
      return;
    }
    if (act === 'redraft') {
      targetBtn.setAttribute('aria-busy', 'true');
      if (it.ai_draft) {
        await api('/api/engage/draft-feedback', { method: 'POST', body: JSON.stringify({ comment_id: id, outcome: 'rejected' }) });
      }
      const { ok, data } = await api('/api/engage/draft', { method: 'POST', body: JSON.stringify({ comment_id: id }) });
      targetBtn.removeAttribute('aria-busy');
      if (!ok) { toast(data.error || '起草失败'); return; }
      state.drafts.set(id, data.draft || '');
      toast('已记下未采用并重写了一版');
      await load({ silent: true });
      return;
    }
    if (act === 'copy-body') {
      for (const m of document.querySelectorAll('.eng-more-menu')) m.hidden = true;
      await navigator.clipboard?.writeText(it.body).catch(() => {});
      toast('评论原文已复制，可在原平台搜索定位');
      return;
    }
    if (act === 'open-origin') {
      for (const m of document.querySelectorAll('.eng-more-menu')) m.hidden = true;
      if (it.url) window.open(it.url, '_blank', 'noopener');
      return;
    }
    await doAction(it, act, targetBtn);
  });

  $('#fan-close').addEventListener('click', closeDrawer);
  $('#eng-mask').addEventListener('click', closeDrawer);
  $('#fan-body').addEventListener('click', async e => {
    const sentBtn = e.target.closest('[data-sent]');
    if (sentBtn) {
      const group = sentBtn.closest('[data-pid]');
      const pid = Number(group?.dataset.pid);
      if (!pid) return;
      const next = sentBtn.getAttribute('aria-pressed') === 'true' ? '' : sentBtn.dataset.sent;
      sentBtn.setAttribute('aria-busy', 'true');
      const { ok } = await api('/api/engage/fan/note', { method: 'POST', body: JSON.stringify({ person_id: pid, sentiment: next }) });
      sentBtn.removeAttribute('aria-busy');
      if (ok) {
        toast('观众备注已保存');
        await load({ silent: true });
        openPerson(pid);
      } else {
        toast('保存备注失败');
      }
      return;
    }
    const saveBtn = e.target.closest('#fan-save-note');
    if (saveBtn) {
      const pid = Number(saveBtn.dataset.pid);
      const notes = $('#fan-note-input')?.value || '';
      saveBtn.setAttribute('aria-busy', 'true');
      const { ok } = await api('/api/engage/fan/note', { method: 'POST', body: JSON.stringify({ person_id: pid, notes }) });
      saveBtn.removeAttribute('aria-busy');
      if (ok) {
        toast('观众备注已保存');
        await load({ silent: true });
        openPerson(pid);
      } else {
        toast('保存备注失败');
      }
    }
  });

  document.addEventListener('click', e => {
    if (!e.target.closest('.eng-more-wrap')) {
      for (const m of document.querySelectorAll('.eng-more-menu')) m.hidden = true;
    }
  });

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && document.activeElement?.tagName !== 'TEXTAREA') load({ silent: true });
  });

  load();
})();
