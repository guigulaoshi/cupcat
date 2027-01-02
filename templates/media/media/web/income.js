// 「收支」页：按月/按年极简双向柱图（上收入、下支出紧贴零轴）+ 点击后显示「收入 − 支出 = 净收入」与逐笔明细。
(() => {
  const keep = window.catboxKeep;
  const FX = { CNY: 1, USD: 7, CAD: 5.1 };
  const SYM = { CNY: '¥', USD: '$', CAD: 'CA$' };
  const INCOME_KIND_OPTS = [
    ['sponsorship', '商单合作'],
    ['live_gift', '直播打赏'],
    ['platform_ad', '广告分成'],
    ['affiliate', '橱窗 / 带货'],
    ['other', '其他收入'],
  ];
  const EXPENSE_KIND_OPTS = [
    ['ai_tools', 'AI 与 Agent 订阅'],
    ['cloud_storage', '云盘与存储'],
    ['software', '软件与服务'],
    ['equipment', '设备与器材'],
    ['production', '拍摄与外包'],
    ['other_expense', '其他支出'],
  ];
  const KIND_LABELS = Object.fromEntries([...INCOME_KIND_OPTS, ...EXPENSE_KIND_OPTS]);
  const STATUS_LABELS = { negotiating: '洽谈中', confirmed: '已定待发', published: '已发待结', paid: '已到账', cancelled: '已取消' };

  const initGran = keep?.get('gran');
  const state = {
    gran: (initGran === 'year' || initGran === 'all') ? initGran : 'month',
    pick: '',
    entries: [],
    monthly: [],
    yearly: [],
    live_auto: [],
    works: [],
    slots: [],
  };

  const $ = s => document.querySelector(s);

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

  function money(n, cur = 'CNY') {
    const num = Number(n) || 0;
    const sign = num < 0 ? '-' : '';
    return `${sign}${SYM[cur] || `${cur} `}${Math.abs(num).toLocaleString('en-US', { maximumFractionDigits: 2 })}`;
  }

  function notifyOverlay(open) {
    if (window.parent !== window) window.parent.postMessage({ catbox: 'overlay', open: !!open }, '*');
  }
  window.catboxPageBack = () => {
    if (!$('#inc-drawer').hidden) { closeDrawer(); return true; }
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

  async function api(url, opts = {}) {
    const res = await fetch(url, {
      ...opts,
      headers: { ...(opts.body ? { 'Content-Type': 'application/json', 'X-Cupcat': '1' } : {}), ...(opts.headers || {}) },
    });
    const data = await res.json().catch(() => ({}));
    return { ok: res.ok, status: res.status, data };
  }

  function entryDate(r) {
    if (r.status === 'paid') return r.paid_at || r.expected_at || r.created_at || '';
    return r.expected_at || r.created_at || '';
  }

  function monthRange(minYm, maxYm) {
    const [sy, sm] = minYm.split('-').map(Number);
    const [ey, em] = maxYm.split('-').map(Number);
    const out = [];
    for (let y = sy, m = sm; y < ey || (y === ey && m <= em);) {
      out.push(`${y}-${String(m).padStart(2, '0')}`);
      m++;
      if (m > 12) { m = 1; y++; }
    }
    return out;
  }

  function buildSlots() {
    if (state.gran === 'all') {
      if (!state.yearly.length) return [];
      const s = {
        key: 'all',
        actScale: 0,
        pasScale: 0,
        expScale: 0,
        pendScale: 0,
        negScale: 0,
        forecastExtra: 0,
        inProgress: false,
        inByCur: {},
        actByCur: {},
        pasByCur: {},
        expByCur: {},
      };
      for (const r of state.yearly) {
        const cur = r.currency || 'CNY';
        const rate = FX[cur] || 1;
        const act = Number(r.active_income) || 0;
        const pas = Number(r.passive_income) || 0;
        const paid = Number(r.paid_total ?? r.income_total) || 0;
        const exp = Number(r.expense_total) || 0;
        s.actScale += act * rate;
        s.pasScale += pas * rate;
        s.expScale += exp * rate;
        if (paid > 0) s.inByCur[cur] = (s.inByCur[cur] || 0) + paid;
        if (act > 0) s.actByCur[cur] = (s.actByCur[cur] || 0) + act;
        if (pas > 0) s.pasByCur[cur] = (s.pasByCur[cur] || 0) + pas;
        if (exp > 0) s.expByCur[cur] = (s.expByCur[cur] || 0) + exp;
      }
      return [s];
    }
    const map = new Map();
    const isYear = state.gran === 'year';
    const src = isYear ? state.yearly : state.monthly;
    const keys = [];
    for (const r of src) {
      const k = isYear ? r.year : r.month;
      if (!k || (isYear ? !/^\d{4}$/.test(k) : !/^\d{4}-\d{2}$/.test(k))) continue;
      keys.push(k);
    }
    if (!keys.length) return [];
    keys.sort((a, b) => a.localeCompare(b));
    const ordered = isYear ? [...new Set(keys)] : monthRange(keys[0], keys[keys.length - 1]);

    for (const k of ordered) {
      map.set(k, {
        key: k,
        actScale: 0,
        pasScale: 0,
        expScale: 0,
        pendScale: 0,
        negScale: 0,
        forecastExtra: 0,
        inProgress: false,
        inByCur: {},
        actByCur: {},
        pasByCur: {},
        expByCur: {},
      });
    }
    for (const r of src) {
      const k = isYear ? r.year : r.month;
      const s = map.get(k);
      if (!s) continue;
      const cur = r.currency || 'CNY';
      const rate = FX[cur] || 1;
      const act = Number(r.active_income) || 0;
      const pas = Number(r.passive_income) || 0;
      const paid = Number(r.paid_total ?? r.income_total) || 0;
      const exp = Number(r.expense_total) || 0;
      const pend = Number(r.pending_total) || 0;
      const neg = Number(r.negotiating_total) || 0;
      s.actScale += act * rate;
      s.pasScale += pas * rate;
      s.expScale += exp * rate;
      s.pendScale += pend * rate;
      s.negScale += neg * rate;
      if (paid > 0) s.inByCur[cur] = (s.inByCur[cur] || 0) + paid;
      if (act > 0) s.actByCur[cur] = (s.actByCur[cur] || 0) + act;
      if (pas > 0) s.pasByCur[cur] = (s.pasByCur[cur] || 0) + pas;
      if (exp > 0) s.expByCur[cur] = (s.expByCur[cur] || 0) + exp;
    }
    const slots = [...map.values()];
    if (!isYear && slots.length) {
      const now = new Date();
      const nowYm = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
      const target = slots.find(x => x.key === nowYm) || (slots[slots.length - 1].key >= nowYm ? slots[slots.length - 1] : null);
      if (target) {
        const recentDone = slots.filter(x => x.key < nowYm && (x.actScale + x.pasScale) > 0).slice(-3);
        const avgPas = recentDone.length
          ? recentDone.reduce((sum, x) => sum + x.pasScale, 0) / recentDone.length
          : 0;
        const avgTotal = recentDone.length
          ? recentDone.reduce((sum, x) => sum + x.actScale + x.pasScale, 0) / recentDone.length
          : 0;
        const pipeline = target.pendScale + target.negScale;
        const baseline = avgPas > 0
          ? Math.max(0, avgPas - target.pasScale)
          : (pipeline > 0 ? 0 : Math.max(0, avgTotal - (target.actScale + target.pasScale)));
        target.forecastExtra = Math.round(pipeline + baseline);
        target.inProgress = true;
      }
    }
    return slots;
  }

  function ensurePick() {
    if (state.pick && state.slots.some(s => s.key === state.pick)) return;
    // 默认选最新的一个月或一年（不写死到 keep，只有用户主动点选时才记住）
    state.pick = state.slots.at(-1)?.key || '';
  }

  function renderHeader() {
    for (const b of document.querySelectorAll('#inc-gran [data-gran]')) {
      b.setAttribute('aria-selected', String(b.dataset.gran === state.gran));
    }
  }

  function fmtCurMap(obj, sign = '') {
    const pairs = Object.entries(obj).filter(([, v]) => v > 0);
    if (!pairs.length) return '¥0';
    return pairs.map(([c, v]) => `${sign}${money(v, c)}`).join(' · ');
  }

  let scaleRaf = 0;

  // 按当前可视窗口内露出的月份/年份动态缩放纵轴高度，避免被视口外的历史最高柱压扁
  function updateVisibleScale() {
    const scrollBox = $('#inc-chart-sec .inc-chart-scroll');
    if (!scrollBox || !state.slots.length) return;
    const cols = [...scrollBox.querySelectorAll('.inc-col')];
    if (!cols.length) return;
    const left = scrollBox.scrollLeft;
    const right = left + scrollBox.clientWidth;
    let visMax = 0;
    for (let i = 0; i < cols.length; i++) {
      const col = cols[i];
      const mid = col.offsetLeft + col.offsetWidth / 2;
      if (mid >= left && mid <= right) {
        const s = state.slots[i];
        visMax = Math.max(visMax, s.actScale + s.pasScale + s.forecastExtra, s.expScale);
      }
    }
    if (visMax <= 0) {
      visMax = Math.max(1, ...state.slots.map(s => Math.max(s.actScale + s.pasScale + s.forecastExtra, s.expScale)));
    }
    const BAR_MAX = 86;
    for (let i = 0; i < cols.length; i++) {
      const s = state.slots[i];
      const col = cols[i];
      const inTotal = s.actScale + s.pasScale;
      const clampedIn = Math.min(inTotal, visMax);
      const totalInH = inTotal > 0 ? Math.max(4, Math.round((clampedIn / visMax) * BAR_MAX)) : 0;
      let actH = s.actScale > 0 ? Math.max(2, Math.round((Math.min(s.actScale, visMax) / visMax) * BAR_MAX)) : 0;
      let pasH = s.pasScale > 0 ? Math.max(2, Math.round((Math.min(s.pasScale, visMax) / visMax) * BAR_MAX)) : 0;
      let estH = s.forecastExtra > 0 ? Math.max(4, Math.round((Math.min(s.forecastExtra, visMax) / visMax) * BAR_MAX)) : 0;
      if (actH + pasH + estH > BAR_MAX) {
        const k = BAR_MAX / (actH + pasH + estH);
        if (actH > 0) actH = Math.max(2, Math.round(actH * k));
        if (pasH > 0) pasH = Math.max(2, Math.round(pasH * k));
        if (estH > 0) estH = Math.max(4, BAR_MAX - actH - pasH);
      } else if (totalInH > actH + pasH && actH + pasH > 0) {
        if (actH >= pasH) actH = totalInH - pasH;
        else pasH = totalInH - actH;
      }
      const expH = s.expScale > 0 ? Math.max(4, Math.round((Math.min(s.expScale, visMax) / visMax) * BAR_MAX)) : 0;
      const estEl = col.querySelector('.inc-bar-forecast');
      const actEl = col.querySelector('.inc-bar-active');
      const pasEl = col.querySelector('.inc-bar-passive');
      const expEl = col.querySelector('.inc-bar-exp');
      if (estEl) estEl.style.height = `${estH}px`;
      if (actEl) actEl.style.height = `${actH}px`;
      if (pasEl) pasEl.style.height = `${pasH}px`;
      if (expEl) expEl.style.height = `${expH}px`;
    }
  }

  function scheduleVisibleScale() {
    if (scaleRaf) return;
    scaleRaf = requestAnimationFrame(() => {
      scaleRaf = 0;
      updateVisibleScale();
    });
  }

  function renderChart({ scrollToPick = false } = {}) {
    const sec = $('#inc-chart-sec');
    const prevScroll = sec.querySelector('.inc-chart-scroll')?.scrollLeft ?? null;
    sec.replaceChildren();
    if (!state.slots.length) return;

    const isMonth = state.gran === 'month';

    const cols = state.slots.map((s, idx) => {
      const inTotal = s.actScale + s.pasScale;
      const hasAct = s.actScale > 0;
      const hasPas = s.pasScale > 0;
      const hasEst = s.forecastExtra > 0;
      const hasExp = s.expScale > 0;

      const tip = [s.key === 'all' ? '全部' : s.key];
      if (inTotal > 0) tip.push(`+${fmtCurMap(s.inByCur)}`);
      if (hasEst) tip.push(`预计 +${money(Math.round(inTotal + s.forecastExtra), 'CNY')}`);
      if (hasExp) tip.push(`-${fmtCurMap(s.expByCur)}`);

      const curYear = s.key.slice(0, 4);
      const prevYear = idx > 0 ? state.slots[idx - 1].key.slice(0, 4) : '';
      const isYearStart = isMonth && (idx === 0 || curYear !== prevYear);
      const isYearCut = isMonth && idx > 0 && curYear !== prevYear;

      return el('button', {
        type: 'button',
        class: `inc-col${state.pick === s.key ? ' active' : ''}${isYearCut ? ' year-cut' : ''}`,
        'data-pick': s.key,
        title: tip.join('\u3000'),
        'aria-label': s.key === 'all' ? '全部' : s.key,
        'aria-pressed': String(state.pick === s.key),
      },
        isYearStart ? el('span', { class: 'inc-yr-mark', translate: 'no' }, curYear) : null,
        el('span', { class: 'inc-up' },
          (hasAct || hasPas || hasEst)
            ? el('span', { class: 'inc-bar-stack' },
                // 未结束月份的预测收入虚线框叠在最上方；主动（绿色）在中、被动（蓝色）贴零轴
                hasEst ? el('span', { class: `inc-bar-forecast${(hasAct || hasPas) ? ' stacked' : ''}`, style: 'height:4px' }) : null,
                hasAct ? el('span', { class: `inc-bar-active${hasEst ? ' capped' : ''}`, style: 'height:2px' }) : null,
                hasPas ? el('span', { class: `inc-bar-passive${!hasAct ? ' solo' : ''}${hasEst && !hasAct ? ' capped' : ''}`, style: 'height:2px' }) : null,
              )
            : null,
        ),
        el('span', { class: 'inc-down' },
          hasExp ? el('span', { class: 'inc-bar-exp', style: 'height:2px' }) : null,
        ),
      );
    });

    const hasAnyForecast = state.slots.some(s => s.forecastExtra > 0);
    const chartCls = state.gran === 'year' ? ' yearly' : (state.gran === 'all' ? ' all' : '');
    const scrollBox = el('div', { class: 'inc-chart-scroll', 'data-swipe': '' },
      el('div', { class: `inc-chart${chartCls}` },
        el('i', { class: 'inc-zeroline', 'aria-hidden': 'true' }),
        ...cols,
      ),
    );
    scrollBox.addEventListener('scroll', scheduleVisibleScale, { passive: true });

    sec.append(
      el('div', { class: 'inc-legend' },
        el('span', null, el('i', { class: 'inc-dot pas' }), '被动'),
        el('span', null, el('i', { class: 'inc-dot act' }), '主动'),
        hasAnyForecast ? el('span', null, el('i', { class: 'inc-dot est' }), '预测') : null,
        el('span', null, el('i', { class: 'inc-dot exp' }), '支出'),
      ),
      scrollBox,
    );

    const alignScroll = () => {
      const maxScroll = Math.max(0, scrollBox.scrollWidth - scrollBox.clientWidth);
      if (scrollToPick) {
        const active = scrollBox.querySelector('.inc-col.active');
        if (!active || active.offsetLeft >= maxScroll) {
          // 默认及选中项在最右一屏内时，右边严格停到最新的一个月或一年
          scrollBox.scrollLeft = maxScroll;
        } else {
          const target = active.offsetLeft - Math.max(0, scrollBox.clientWidth - active.offsetWidth);
          scrollBox.scrollLeft = Math.min(maxScroll, Math.max(0, target));
        }
      } else if (prevScroll != null) {
        scrollBox.scrollLeft = Math.min(maxScroll, prevScroll);
      }
      updateVisibleScale();
    };
    alignScroll();
    requestAnimationFrame(alignScroll);
  }

  function renderEquation(slot) {
    if (!slot) return null;
    const inCors = Object.keys(slot.inByCur).filter(c => slot.inByCur[c] > 0);
    const expCors = Object.keys(slot.expByCur).filter(c => slot.expByCur[c] > 0);
    const allCors = [...new Set([...inCors, ...expCors])];
    const singleCur = allCors.length <= 1 ? (allCors[0] || 'CNY') : null;

    const roundClean = n => (Math.abs(n) >= 100 ? Math.round(n) : Math.round(n * 100) / 100);
    let cur, actVal, pasVal, expVal, netVal;
    if (singleCur) {
      cur = singleCur;
      actVal = roundClean(slot.actByCur[cur] || 0);
      pasVal = roundClean(slot.pasByCur[cur] || 0);
      expVal = roundClean(slot.expByCur[cur] || 0);
      netVal = roundClean(actVal + pasVal - expVal);
    } else {
      // 多币种混杂时统一折算成人民币，保证每项只显示一个干净数字且左右严格相等
      cur = 'CNY';
      actVal = Math.round(slot.actScale);
      pasVal = Math.round(slot.pasScale);
      expVal = Math.round(slot.expScale);
      netVal = actVal + pasVal - expVal;
    }

    return el('div', { class: 'inc-eq' },
      el('div', { class: 'inc-eq-cell' },
        el('span', { class: 'inc-eq-lbl' }, '净收入'),
        el('span', { class: `inc-eq-val${netVal < 0 ? ' exp' : (netVal > 0 ? ' pos' : '')}`, translate: 'no' }, money(netVal, cur)),
      ),
      el('span', { class: 'inc-eq-op', 'aria-hidden': 'true' }, '='),
      el('div', { class: 'inc-eq-cell' },
        el('span', { class: 'inc-eq-lbl' }, '主动收入'),
        el('span', { class: 'inc-eq-val pos', translate: 'no' }, money(actVal, cur)),
      ),
      el('span', { class: 'inc-eq-op', 'aria-hidden': 'true' }, '+'),
      el('div', { class: 'inc-eq-cell' },
        el('span', { class: 'inc-eq-lbl' }, '被动收入'),
        el('span', { class: 'inc-eq-val pas', translate: 'no' }, money(pasVal, cur)),
      ),
      el('span', { class: 'inc-eq-op', 'aria-hidden': 'true' }, '−'),
      el('div', { class: 'inc-eq-cell' },
        el('span', { class: 'inc-eq-lbl' }, '总支出'),
        el('span', { class: 'inc-eq-val exp', translate: 'no' }, money(expVal, cur)),
      ),
    );
  }

  function renderRow(r) {
    const isExp = r.direction === 'expense';
    const isPending = !isExp && r.status !== 'paid';
    const rawDate = entryDate(r);
    const dateShort = /^\d{4}-\d{2}-\d{2}/.test(rawDate)
      ? (state.gran === 'all' ? rawDate.slice(2, 10) : rawDate.slice(5, 10))
      : '—';
    const amt = isExp ? -Math.abs(Number(r.net_amount) || 0) : Number(r.net_amount) || 0;
    const sep = () => el('span', { class: 'inc-sep', 'aria-hidden': 'true' }, '·');

    const meta = [];
    if (!isExp) {
      meta.push(el('span', { class: r.income_mode === 'active' ? 'inc-tag-act' : 'inc-tag-pas' }, r.income_mode === 'active' ? '主动' : '被动'));
      meta.push(sep(), el('span', null, KIND_LABELS[r.kind] || r.kind));
      if (isPending) meta.push(sep(), el('span', null, STATUS_LABELS[r.status] || r.status));
    } else {
      meta.push(el('span', { class: 'inc-tag-exp' }, '支出'));
      meta.push(sep(), el('span', null, KIND_LABELS[r.kind] || r.kind));
    }
    if (r.platform) meta.push(sep(), el('span', { translate: 'no' }, r.platform));
    else if (r.brand) meta.push(sep(), el('span', { translate: 'no' }, r.brand));

    return el('article', { class: 'inc-row clickable', 'data-edit': r.id },
      el('span', { class: 'inc-row-date', translate: 'no' }, dateShort),
      el('div', { class: 'inc-row-main' },
        el('div', { class: 'inc-row-title', translate: 'no' }, r.title),
        el('div', { class: 'inc-row-meta' }, ...meta),
      ),
      el('div', { class: 'inc-row-right' },
        !isExp && isPending && r.status !== 'cancelled'
          ? el('button', { type: 'button', class: 'inc-link-btn', 'data-mark-paid': r.id }, '标记已到账')
          : null,
        el('span', { class: `inc-row-amt${isExp ? ' exp' : (isPending ? ' pend' : '')}`, translate: 'no' }, isExp ? money(amt, r.currency) : `+${money(amt, r.currency)}`),
      ),
    );
  }

  function renderLedger() {
    const box = $('#inc-ledger');
    const pick = state.pick;
    const slot = state.slots.find(s => s.key === pick) || null;

    if (!pick) {
      box.replaceChildren(el('div', { class: 'inc-empty' },
        el('b', null, '这一段没有收支记录'),
        el('span', null, '直接在对话里让我记一笔或导入账单即可。'),
      ));
      return;
    }

    const isAll = state.gran === 'all';
    const inPeriod = state.entries.filter(r => {
      if (r.status === 'cancelled') return false;
      if (isAll) return true;
      if (state.gran === 'year' && r.year) return r.year === pick;
      if (state.gran === 'month' && r.month) return r.month === pick;
      return entryDate(r).startsWith(pick);
    });

    const liveEsts = state.live_auto.filter(lb =>
      !lb.overridden_by_manual
      && lb.gross_yuan > 0
      && (isAll || lb.month.startsWith(pick)),
    );

    const titleText = isAll ? '全部' : (state.gran === 'year' ? `${pick} 年` : pick);
    const head = el('div', { class: 'inc-ledger-head' },
      el('h2', (isAll || state.gran === 'year') ? null : { translate: 'no' }, titleText),
    );

    const eq = renderEquation(slot);

    const liveRows = liveEsts.map(lb => el('article', { class: 'inc-row' },
      el('span', { class: 'inc-row-date', translate: 'no' }, `${lb.month.slice(5, 7)}-28`),
      el('div', { class: 'inc-row-main' },
        el('div', { class: 'inc-row-title' }, '直播打赏流水估算'),
        el('div', { class: 'inc-row-meta' },
          el('span', { class: 'inc-tag-act' }, '主动'),
          el('span', { class: 'inc-sep', 'aria-hidden': 'true' }, '·'),
          el('span', null, '直播打赏'),
        ),
      ),
      el('div', { class: 'inc-row-right' },
        el('button', { type: 'button', class: 'inc-link-btn', 'data-live-settle': lb.month, 'data-live-gross': lb.gross_yuan }, '填实提'),
        el('span', { class: 'inc-row-amt', translate: 'no' }, `+${money(lb.gross_yuan, 'CNY')}`),
      ),
    ));

    const listBody = (inPeriod.length || liveRows.length)
      ? el('div', { class: `inc-list${isAll ? ' all' : ''}` }, ...inPeriod.map(renderRow), ...liveRows)
      : el('div', { class: 'inc-empty' }, el('b', null, '这一段没有收支记录'));

    box.replaceChildren(head, eq, listBody);
  }

  function renderAll({ scrollToPick = true } = {}) {
    state.slots = buildSlots();
    ensurePick();
    renderHeader();
    renderChart({ scrollToPick });
    renderLedger();
  }

  async function load({ silent = false } = {}) {
    if (!silent) {
      $('#inc-ledger').replaceChildren(el('div', { class: 'cb-loading cb-page', role: 'status', 'aria-label': '正在加载收支记录' }));
    }
    const { ok, data } = await api('/api/income/list');
    if (!ok) {
      $('#inc-ledger').replaceChildren(el('div', { class: 'inc-empty' }, el('b', null, '暂时读不到收支记录')));
      return;
    }
    state.entries = data.entries || [];
    state.monthly = data.monthly || [];
    state.yearly = data.yearly || [];
    state.live_auto = data.live_auto || [];
    state.works = data.works || [];
    renderAll({ scrollToPick: !silent });
  }

  function fillWorks(selectedId = '') {
    const sel = $('#f-work');
    sel.replaceChildren(el('option', { value: '' }, '暂不关联视频'));
    for (const w of state.works) {
      const opt = el('option', { value: w.id, translate: 'no' }, w.label);
      if (String(w.id) === String(selectedId)) opt.selected = true;
      sel.append(opt);
    }
  }

  function syncFormDirection(dir, selectedKind = '') {
    const isExp = dir === 'expense';
    const kindSel = $('#f-kind');
    const opts = isExp ? EXPENSE_KIND_OPTS : INCOME_KIND_OPTS;
    kindSel.replaceChildren(...opts.map(([v, label]) => el('option', { value: v }, label)));
    kindSel.value = opts.some(([v]) => v === selectedKind) ? selectedKind : opts[0][0];
    $('#f-income-row').hidden = isExp;
    $('#f-expense-row').hidden = !isExp;
    $('#f-rebate-wrap').hidden = isExp;
    $('#f-net-wrap').hidden = isExp;
    $('#f-expected-wrap').hidden = isExp;
    $('#f-brand-label').textContent = isExp ? '服务商 / 商家' : '品牌 / 甲方';
    $('#f-gross-label').textContent = isExp ? '支出金额' : '合同总额';
    $('#f-paid-label').textContent = isExp ? '扣款 / 支付日' : '实际到账日';
  }

  function openDrawer(entry = null, preset = null) {
    const src = entry || preset || null;
    const dir = src?.direction || 'income';
    fillWorks(src?.work_id || '');
    $('#f-direction').value = dir;
    syncFormDirection(dir, src?.kind || '');
    $('#inc-form-title').textContent = entry ? '编辑收支记录' : (dir === 'expense' ? '记一笔支出' : '记一笔收入');
    $('#f-id').value = entry?.id || '';
    $('#f-title').value = src?.title || '';
    $('#f-channel').value = src?.channel || 'offline';
    $('#f-status').value = src?.status || 'paid';
    $('#f-brand').value = src?.brand || '';
    $('#f-platform').value = src?.platform || '';
    $('#f-currency').value = src?.currency || (dir === 'expense' ? 'USD' : 'CNY');
    $('#f-gross').value = src?.gross_amount != null ? src.gross_amount : '';
    $('#f-rebate').value = src?.rebate_rate != null ? Math.round((Number(src.rebate_rate) || 0) * 1000) / 10 : 0;
    $('#f-net').value = src?.net_amount != null ? src.net_amount : '';
    $('#f-expected').value = src?.expected_at || '';
    $('#f-paid').value = src?.paid_at || new Date().toISOString().slice(0, 10);
    $('#f-recurring').checked = !!src?.recurring;
    $('#f-tax-cat').value = src?.tax_category || '';
    $('#f-terms').value = src?.terms || '';
    $('#f-del').hidden = !entry;
    $('#inc-mask').hidden = false;
    $('#inc-drawer').hidden = false;
    notifyOverlay(true);
  }

  function closeDrawer() {
    if ($('#inc-drawer').hidden) return;
    $('#inc-mask').hidden = true;
    $('#inc-drawer').hidden = true;
    notifyOverlay(false);
  }

  $('#inc-gran').addEventListener('click', e => {
    const b = e.target.closest('[data-gran]');
    if (!b || b.dataset.gran === state.gran) return;
    state.gran = b.dataset.gran;
    state.pick = '';
    keep?.set('gran', state.gran);
    renderAll({ scrollToPick: true });
  });

  let chartDrag = null;
  let suppressChartClick = false;

  function endChartDrag(e) {
    if (!chartDrag || (e && e.pointerId !== chartDrag.id)) return;
    const { box, moved, id } = chartDrag;
    chartDrag = null;
    box.classList.remove('grab');
    if (moved) {
      try { if (box.hasPointerCapture?.(id)) box.releasePointerCapture(id); } catch {}
      suppressChartClick = true;
      requestAnimationFrame(() => { suppressChartClick = false; });
    }
  }

  $('#inc-chart-sec').addEventListener('pointerdown', e => {
    if (e.pointerType === 'touch' || e.button !== 0) return;
    const box = e.target.closest('.inc-chart-scroll');
    if (!box) return;
    suppressChartClick = false;
    chartDrag = { id: e.pointerId, box, x: e.clientX, left: box.scrollLeft, moved: false };
  });
  window.addEventListener('pointermove', e => {
    if (!chartDrag || e.pointerId !== chartDrag.id) return;
    const dx = e.clientX - chartDrag.x;
    if (!chartDrag.moved) {
      if (Math.abs(dx) < 4) return;
      chartDrag.moved = true;
      chartDrag.box.classList.add('grab');
      try { chartDrag.box.setPointerCapture?.(e.pointerId); } catch {}
    }
    e.preventDefault();
    chartDrag.box.scrollLeft = chartDrag.left - dx;
    scheduleVisibleScale();
  });
  window.addEventListener('pointerup', endChartDrag);
  window.addEventListener('pointercancel', endChartDrag);

  $('#inc-chart-sec').addEventListener('click', e => {
    if (suppressChartClick) {
      suppressChartClick = false;
      e.preventDefault();
      return;
    }
    const col = e.target.closest('[data-pick]');
    if (!col) return;
    state.pick = col.dataset.pick;
    for (const c of $('#inc-chart-sec').querySelectorAll('.inc-col')) {
      const on = c.dataset.pick === state.pick;
      c.classList.toggle('active', on);
      c.setAttribute('aria-pressed', String(on));
    }
    renderHeader();
    renderLedger();
  });
  window.addEventListener('resize', scheduleVisibleScale);

  $('#inc-ledger').addEventListener('click', async e => {
    const paidBtn = e.target.closest('[data-mark-paid]');
    if (paidBtn) {
      e.stopPropagation();
      const hit = state.entries.find(x => x.id === Number(paidBtn.dataset.markPaid));
      if (!hit) return;
      paidBtn.setAttribute('aria-busy', 'true');
      const { ok, data } = await api('/api/income/save', {
        method: 'POST',
        body: JSON.stringify({ ...hit, status: 'paid', paid_at: new Date().toISOString().slice(0, 10) }),
      });
      paidBtn.removeAttribute('aria-busy');
      if (!ok) { alert(data?.error || '操作没存上，请重试'); return; }
      load({ silent: true });
      return;
    }
    const settle = e.target.closest('[data-live-settle]');
    if (settle) {
      e.stopPropagation();
      const m = settle.dataset.liveSettle;
      const gross = Number(settle.dataset.liveGross || 0);
      openDrawer(null, {
        direction: 'income',
        channel: 'platform',
        title: `${m} 直播实提收入`,
        kind: 'live_gift',
        status: 'paid',
        platform: '抖音 + B站',
        currency: 'CNY',
        gross_amount: gross,
        rebate_rate: 0.5,
        paid_at: `${m}-28`,
        terms: '按平台实际提现金额填写，保存后自动替换该月直播流水估算',
      });
      return;
    }
    const row = e.target.closest('[data-edit]');
    if (row) {
      const hit = state.entries.find(x => x.id === Number(row.dataset.edit));
      if (hit) openDrawer(hit);
    }
  });

  $('#f-direction').addEventListener('change', e => {
    const dir = e.target.value;
    syncFormDirection(dir);
    if (!$('#f-id').value) {
      $('#f-currency').value = dir === 'expense' ? 'USD' : 'CNY';
      $('#f-status').value = 'paid';
      $('#inc-form-title').textContent = dir === 'expense' ? '记一笔支出' : '记一笔收入';
    }
  });
  $('#inc-close').addEventListener('click', closeDrawer);
  $('#inc-mask').addEventListener('click', closeDrawer);

  $('#inc-form').addEventListener('submit', async e => {
    e.preventDefault();
    const btn = $('#f-save');
    btn.setAttribute('aria-busy', 'true');
    const dir = $('#f-direction').value;
    const payload = {
      id: $('#f-id').value ? Number($('#f-id').value) : null,
      direction: dir,
      kind: $('#f-kind').value,
      channel: dir === 'expense' ? 'offline' : $('#f-channel').value,
      status: dir === 'expense' ? ($('#f-id').value ? ($('#f-status').value || 'paid') : 'paid') : $('#f-status').value,
      title: $('#f-title').value,
      brand: $('#f-brand').value,
      platform: $('#f-platform').value,
      currency: $('#f-currency').value,
      gross_amount: Number($('#f-gross').value || 0),
      rebate_rate: dir === 'expense' ? 0 : Number($('#f-rebate').value || 0),
      net_amount: dir === 'expense' || $('#f-net').value === '' ? '' : Number($('#f-net').value),
      work_id: $('#f-work').value ? Number($('#f-work').value) : null,
      expected_at: dir === 'expense' ? '' : $('#f-expected').value,
      paid_at: $('#f-paid').value,
      recurring: dir === 'expense' && $('#f-recurring').checked ? 1 : 0,
      tax_category: dir === 'expense' ? $('#f-tax-cat').value : '',
      terms: $('#f-terms').value,
    };
    const { ok, data } = await api('/api/income/save', { method: 'POST', body: JSON.stringify(payload) });
    btn.removeAttribute('aria-busy');
    if (ok) { closeDrawer(); load({ silent: true }); }
    else alert(data?.error || '保存失败，请检查输入后重试');
  });

  $('#f-del').addEventListener('click', async () => {
    const id = Number($('#f-id').value);
    if (!id) return;
    $('#f-del').setAttribute('aria-busy', 'true');
    const { ok, data } = await api('/api/income/delete', { method: 'POST', body: JSON.stringify({ id }) });
    $('#f-del').removeAttribute('aria-busy');
    if (ok) { closeDrawer(); load({ silent: true }); }
    else alert(data?.error || '删除失败，请重试');
  });

  load();
})();
