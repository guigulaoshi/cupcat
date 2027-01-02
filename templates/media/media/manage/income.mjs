// 「收支」管理页后端：统一记录收入（水上/水下商单、广告分成、橱窗带货、直播打赏）与业务支出（AI 订阅、云盘存储、软件、设备、外包等），
// 支持按月收支净额汇总、直播打赏自动并入、固定月付一键续记、按年报税汇总与 CSV 导出。
// 严格隐私隔离：income_entries 不进 safe-query 公开查询，不送入任何评论判断通道，仅随本机快照备份。
import { existsSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { ingest, SCHEMA_VERSION, storeDb } from '../common/db.mjs';

const INCOME_KINDS = new Set(['sponsorship', 'platform_ad', 'live_gift', 'affiliate', 'other']);
const ACTIVE_INCOME_KINDS = new Set(['sponsorship', 'live_gift']);
const EXPENSE_KINDS = new Set(['ai_tools', 'cloud_storage', 'software', 'equipment', 'production', 'other_expense']);
const ALL_KINDS = new Set([...INCOME_KINDS, ...EXPENSE_KINDS]);
const DIRECTIONS = new Set(['income', 'expense']);
const CHANNELS = new Set(['platform', 'offline']);
const STATUSES = new Set(['negotiating', 'confirmed', 'published', 'paid', 'cancelled']);
const PLATFORM_NAMES = { douyin: '抖音', bilibili: 'B站', xiaohongshu: '小红书', wechat: '视频号', youtube: 'YouTube', tiktok: 'TikTok' };
const KIND_CSV_LABELS = {
  sponsorship: '商单合作',
  platform_ad: '广告分成',
  affiliate: '橱窗/带货',
  live_gift: '直播打赏',
  other: '其他收入',
  ai_tools: 'AI与Agent订阅',
  cloud_storage: '云盘与存储',
  software: '软件与服务',
  equipment: '设备与器材',
  production: '拍摄与外包',
  other_expense: '其他支出',
};
const DEFAULT_TAX_CAT = {
  ai_tools: 'Software & AI Subscriptions',
  cloud_storage: 'Cloud Storage & Hosting',
  software: 'Software & Subscriptions',
  equipment: 'Equipment & Gear',
  production: 'Production & Contractors',
  other_expense: 'Other Business Expense',
};

function openRo(db) {
  if (!existsSync(db)) return null;
  const d = new DatabaseSync(db, { readOnly: true });
  try {
    d.exec('PRAGMA busy_timeout = 5000');
    const v = d.prepare("SELECT value FROM schema_meta WHERE key = 'schema_version'").get()?.value;
    if (Number(v) !== SCHEMA_VERSION) {
      d.close();
      throw new Error(`自媒体数据库版本 ${v}，需要 ${SCHEMA_VERSION}`);
    }
    return d;
  } catch (e) {
    try { d.close(); } catch {}
    throw e;
  }
}

const r2 = n => Math.round((Number(n) || 0) * 100) / 100;

// 决定一条收支归属哪个月（YYYY-MM）：已入账/已支付看 paid_at，其余看 expected_at，缺省回退 created_at
export function entryMonth(r) {
  const raw = r.status === 'paid'
    ? (r.paid_at || r.expected_at || r.created_at || '')
    : (r.expected_at || r.created_at || '');
  const m = /^(\d{4}-\d{2})/.exec(String(raw));
  return m ? m[1] : '未定月份';
}

function normalizeRow(r) {
  const kind = r.kind || 'other';
  const direction = DIRECTIONS.has(r.direction) ? r.direction : (EXPENSE_KINDS.has(kind) ? 'expense' : 'income');
  const channel = CHANNELS.has(r.channel) ? r.channel : (direction === 'expense' ? 'offline' : 'platform');
  const income_mode = direction === 'income' ? (ACTIVE_INCOME_KINDS.has(kind) ? 'active' : 'passive') : null;
  return {
    ...r,
    direction,
    channel,
    income_mode,
    recurring: Number(r.recurring) ? 1 : 0,
    tax_category: r.tax_category || (direction === 'expense' ? (DEFAULT_TAX_CAT[kind] || 'Other Business Expense') : null),
  };
}

function csvCell(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? String(v) : '';
  const s = v == null ? '' : String(v);
  // 防 CSV 公式注入（Excel/Sheets），但保留纯负数数值不被转成文本，并按 RFC 4180 转义
  const safe = /^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s) ? `'${s}` : s;
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

export function createIncome({ db = storeDb() } = {}) {
  function list({ direction = '', mode = '', status = '', kind = '', channel = '', month = '', year = '', q = '' } = {}) {
    const d = openRo(db);
    if (!d) {
      return {
        entries: [],
        totals: [],
        monthly: [],
        yearly: [],
        years: [],
        live_auto: [],
        recurring_templates: [],
        counts: { all: 0, income: 0, expense: 0, negotiating: 0, confirmed: 0, published: 0, paid: 0, cancelled: 0 },
        works: [],
      };
    }
    try {
      const hasTable = d.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='income_entries'").get();
      const works = d.prepare('SELECT id, COALESCE(title, name) AS label, name FROM works WHERE COALESCE(title, name) IS NOT NULL ORDER BY updated_at DESC LIMIT 120').all();
      const rawRows = hasTable ? d.prepare(`
        SELECT i.*, COALESCE(w.title, w.name) AS work_label
        FROM income_entries i
        LEFT JOIN works w ON w.id = i.work_id
        ORDER BY CASE i.status WHEN 'published' THEN 1 WHEN 'confirmed' THEN 2 WHEN 'negotiating' THEN 3 WHEN 'paid' THEN 4 ELSE 5 END,
                 COALESCE(i.paid_at, i.expected_at, i.created_at) DESC, i.id DESC
      `).all() : [];
      const allRows = rawRows.map(normalizeRow);

      // 1. 从 live_events 自动汇总每月直播礼物流水（与 live/room.mjs 同一口径：value * count / 10 ≈ 人民币元）
      const liveRows = d.prepare(`
        SELECT substr(occurred_at, 1, 7) AS month, platform,
               COUNT(*) AS gift_events,
               SUM(COALESCE(count, 1)) AS gift_count,
               SUM(COALESCE(value, 0) * COALESCE(count, 1)) / 10.0 AS gross_yuan
        FROM live_events
        WHERE kind = 'gift' AND occurred_at IS NOT NULL AND length(occurred_at) >= 7
        GROUP BY month, platform
        ORDER BY month DESC, gross_yuan DESC
      `).all();

      const liveByMonth = new Map();
      for (const lr of liveRows) {
        if (!liveByMonth.has(lr.month)) {
          liveByMonth.set(lr.month, { month: lr.month, currency: 'CNY', gross_yuan: 0, gift_events: 0, platforms: [] });
        }
        const b = liveByMonth.get(lr.month);
        const y = r2(lr.gross_yuan);
        b.gross_yuan = r2(b.gross_yuan + y);
        b.gift_events += Number(lr.gift_events) || 0;
        b.platforms.push({ platform: lr.platform, name: PLATFORM_NAMES[lr.platform] || lr.platform, gross_yuan: y, gift_events: Number(lr.gift_events) || 0 });
      }

      // 2. 统计各状态计数、币种总览、按月收支汇总与按年报税汇总（严格按币种分桶，绝不混加 CNY/USD）
      const counts = { all: 0, income: 0, expense: 0, negotiating: 0, confirmed: 0, published: 0, paid: 0, cancelled: 0 };
      const byCur = new Map();
      const monthMap = new Map();
      const yearMap = new Map();
      const manualLivePaidMonths = new Set();
      const recurringMap = new Map();

      const ensureCur = cur => {
        if (!byCur.has(cur)) byCur.set(cur, { currency: cur, paid: 0, expense: 0, net: 0, pending: 0, negotiating: 0, live_est: 0 });
        return byCur.get(cur);
      };
      const ensureMonth = (m, cur) => {
        const key = `${m}|${cur}`;
        if (!monthMap.has(key)) {
          monthMap.set(key, {
            month: m,
            currency: cur,
            sponsorship: 0,
            platform_ad: 0,
            affiliate: 0,
            live_gift: 0,
            live_estimated: 0,
            live_is_estimate: false,
            other: 0,
            active_income: 0,
            passive_income: 0,
            paid_total: 0,
            expense_total: 0,
            net_total: 0,
            pending_total: 0,
            negotiating_total: 0,
          });
        }
        return monthMap.get(key);
      };
      const ensureYear = (y, cur) => {
        const key = `${y}|${cur}`;
        if (!yearMap.has(key)) {
          yearMap.set(key, {
            year: y,
            currency: cur,
            income_total: 0,
            active_income: 0,
            passive_income: 0,
            platform_income: 0,
            offline_income: 0,
            expense_total: 0,
            net_income: 0,
            expense_by_kind: {},
          });
        }
        return yearMap.get(key);
      };

      for (const r of allRows) {
        const m = entryMonth(r);
        const y = /^\d{4}/.test(m) ? m.slice(0, 4) : '未定年份';
        r.month = m;
        r.year = y;
        if (!year || y === year) {
          counts.all++;
          if (r.direction === 'expense') counts.expense++;
          else counts.income++;
          if (counts[r.status] != null) counts[r.status]++;
        }
        if (r.status === 'cancelled') continue;

        const cur = r.currency || 'CNY';
        const net = Number(r.net_amount) || 0;
        const cb = ensureCur(cur);
        const mb = ensureMonth(m, cur);
        const yb = ensureYear(y, cur);

        if (r.direction === 'expense') {
          if (r.recurring) {
            const rkey = `${r.title}|${r.kind}|${cur}`;
            if (!recurringMap.has(rkey)) {
              recurringMap.set(rkey, {
                title: r.title,
                kind: r.kind,
                brand: r.brand,
                platform: r.platform,
                gross_amount: Number(r.gross_amount) || net,
                currency: cur,
                tax_category: r.tax_category,
                terms: r.terms,
                last_month: m,
              });
            }
          }
          if (r.status === 'paid') {
            cb.expense = r2(cb.expense + net);
            mb.expense_total = r2(mb.expense_total + net);
            yb.expense_total = r2(yb.expense_total + net);
            yb.expense_by_kind[r.kind] = r2((yb.expense_by_kind[r.kind] || 0) + net);
          }
        } else {
          if (r.status === 'paid') {
            cb.paid = r2(cb.paid + net);
            mb.paid_total = r2(mb.paid_total + net);
            if (r.income_mode === 'active') mb.active_income = r2(mb.active_income + net);
            else mb.passive_income = r2(mb.passive_income + net);
            if (mb[r.kind] != null) mb[r.kind] = r2(mb[r.kind] + net);
            if (r.kind === 'live_gift' && cur === 'CNY') manualLivePaidMonths.add(m);
            yb.income_total = r2(yb.income_total + net);
            if (r.income_mode === 'active') yb.active_income = r2(yb.active_income + net);
            else yb.passive_income = r2(yb.passive_income + net);
            if (r.channel === 'offline') yb.offline_income = r2(yb.offline_income + net);
            else yb.platform_income = r2(yb.platform_income + net);
          } else if (r.status === 'confirmed' || r.status === 'published') {
            cb.pending = r2(cb.pending + net);
            mb.pending_total = r2(mb.pending_total + net);
          } else if (r.status === 'negotiating') {
            cb.negotiating = r2(cb.negotiating + net);
            mb.negotiating_total = r2(mb.negotiating_total + net);
          }
        }
      }

      // 并入直播礼物流水：若该月未手录 CNY 直播实提，则将自动流水估算并入月度与年度表并明确标注
      const liveAuto = [];
      for (const lb of liveByMonth.values()) {
        const hasManual = manualLivePaidMonths.has(lb.month);
        liveAuto.push({ ...lb, overridden_by_manual: hasManual });
        if (!hasManual && lb.gross_yuan > 0) {
          const cb = ensureCur('CNY');
          cb.live_est = r2(cb.live_est + lb.gross_yuan);
          const mb = ensureMonth(lb.month, 'CNY');
          mb.live_estimated = lb.gross_yuan;
          mb.live_gift = r2(mb.live_gift + lb.gross_yuan);
          mb.active_income = r2(mb.active_income + lb.gross_yuan);
          mb.live_is_estimate = true;
          mb.paid_total = r2(mb.paid_total + lb.gross_yuan);
          const yb = ensureYear(lb.month.slice(0, 4), 'CNY');
          yb.income_total = r2(yb.income_total + lb.gross_yuan);
          yb.active_income = r2(yb.active_income + lb.gross_yuan);
          yb.platform_income = r2(yb.platform_income + lb.gross_yuan);
        }
      }

      for (const cb of byCur.values()) cb.net = r2(cb.paid + cb.live_est - cb.expense);
      for (const mb of monthMap.values()) mb.net_total = r2(mb.paid_total - mb.expense_total);
      for (const yb of yearMap.values()) {
        yb.paid_total = yb.income_total;
        yb.net_income = r2(yb.income_total - yb.expense_total);
      }

      const allMonthly = [...monthMap.values()].sort((a, b) => b.month.localeCompare(a.month) || a.currency.localeCompare(b.currency));
      const allYearly = [...yearMap.values()].sort((a, b) => b.year.localeCompare(a.year) || a.currency.localeCompare(b.currency));
      const years = [...new Set(allYearly.map(y => y.year).filter(y => /^\d{4}$/.test(y)))].sort((a, b) => b.localeCompare(a));
      const monthly = year ? allMonthly.filter(m => m.month.startsWith(year)) : allMonthly;
      const yearly = year ? allYearly.filter(y => y.year === year) : allYearly;

      // 若按年份筛选，顶部 KPI 总览同步只汇总该年份（未选年份则汇总全部）
      const totals = year ? (() => {
        const curMap = new Map();
        for (const m of monthly) {
          if (!curMap.has(m.currency)) curMap.set(m.currency, { currency: m.currency, paid: 0, expense: 0, net: 0, pending: 0, negotiating: 0, live_est: 0 });
          const b = curMap.get(m.currency);
          b.paid = r2(b.paid + (m.paid_total - (m.live_is_estimate ? m.live_estimated : 0)));
          b.live_est = r2(b.live_est + (m.live_is_estimate ? m.live_estimated : 0));
          b.expense = r2(b.expense + m.expense_total);
          b.pending = r2(b.pending + m.pending_total);
          b.negotiating = r2(b.negotiating + m.negotiating_total);
          b.net = r2(b.paid + b.live_est - b.expense);
        }
        return [...curMap.values()];
      })() : [...byCur.values()];

      const entries = allRows.filter(r => {
        if (direction && r.direction !== direction) return false;
        if (mode && r.income_mode !== mode) return false;
        if (status && r.status !== status) return false;
        if (kind && r.kind !== kind) return false;
        if (channel && r.channel !== channel) return false;
        if (month && r.month !== month) return false;
        if (year && r.year !== year) return false;
        if (q) {
          const needle = q.toLowerCase();
          const hay = `${r.title || ''} ${r.brand || ''} ${r.platform || ''} ${r.terms || ''} ${r.tax_category || ''} ${r.work_label || ''}`.toLowerCase();
          if (!hay.includes(needle)) return false;
        }
        return true;
      });

      return {
        entries,
        totals,
        monthly,
        yearly,
        years,
        live_auto: liveAuto,
        recurring_templates: [...recurringMap.values()],
        counts,
        works,
      };
    } finally {
      d.close();
    }
  }

  function exportCsv({ year = '' } = {}) {
    const data = list({ year });
    const headers = ['日期', '月份', '方向', '类别', '水上/水下', '名称', '品牌/供应商', '平台', '币种', '原额', '返点比例', '净额(支出为负)', '状态', '报税归类', '每月固定', '备注'];
    const lines = [headers.map(csvCell).join(',')];
    for (const r of data.entries) {
      if (r.status === 'cancelled') continue;
      const date = r.paid_at || r.expected_at || (r.created_at || '').slice(0, 10);
      const signedNet = r.direction === 'expense' ? -Math.abs(Number(r.net_amount) || 0) : Number(r.net_amount) || 0;
      const row = [
        date,
        r.month,
        r.direction === 'expense' ? '支出' : '收入',
        KIND_CSV_LABELS[r.kind] || r.kind,
        r.direction === 'expense' ? '' : (r.channel === 'offline' ? '水下(私下)' : '水上(平台)'),
        r.title,
        r.brand || '',
        r.platform || '',
        r.currency || 'CNY',
        r.gross_amount,
        r.rebate_rate || 0,
        signedNet,
        r.status,
        r.tax_category || '',
        r.recurring ? '是' : '',
        r.terms || '',
      ];
      lines.push(row.map(csvCell).join(','));
    }
    return `\uFEFF${lines.join('\r\n')}\r\n`;
  }

  async function handle({ req, res, url, send, body, remote = false }) {
    if (!url.pathname.startsWith('/api/income/')) return false;
    const sub = url.pathname.slice('/api/income/'.length);

    if (req.method === 'GET' && sub === 'list') {
      if (remote) { send(403, { error: '只能在本机或主界面查看收支明细' }); return true; }
      try {
        send(200, list({
          direction: url.searchParams.get('direction') || '',
          mode: url.searchParams.get('mode') || '',
          status: url.searchParams.get('status') || '',
          kind: url.searchParams.get('kind') || '',
          channel: url.searchParams.get('channel') || '',
          month: url.searchParams.get('month') || '',
          year: url.searchParams.get('year') || '',
          q: url.searchParams.get('q') || '',
        }));
      } catch (e) { send(500, { error: e.message }); }
      return true;
    }

    if (req.method === 'GET' && sub === 'export.csv') {
      if (remote) { send(403, { error: '只能在本机或主界面导出收支明细' }); return true; }
      try {
        const year = (url.searchParams.get('year') || '').replace(/[^0-9]/g, '').slice(0, 4);
        const csv = exportCsv({ year });
        const filename = year ? `cupcat-tax-${year}.csv` : 'cupcat-finances-all.csv';
        res.writeHead(200, {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': `attachment; filename="${filename}"`,
          'Cache-Control': 'no-store',
        });
        res.end(csv);
      } catch (e) { send(500, { error: e.message }); }
      return true;
    }

    if (req.method === 'POST' && sub === 'copy-recurring') {
      if (remote) { send(403, { error: '只能在本机或主界面修改收支记录' }); return true; }
      const d = (await body()) || {};
      const month = /^\d{4}-\d{2}$/.test(String(d.month || '')) ? String(d.month) : new Date().toISOString().slice(0, 7);
      try {
        const snap = list();
        const existingKeys = new Set(
          snap.entries
            .filter(r => r.direction === 'expense' && r.status !== 'cancelled' && r.month === month)
            .map(r => `${r.title}|${r.kind}|${r.currency}`),
        );
        const toInsert = [];
        for (const tpl of snap.recurring_templates) {
          const key = `${tpl.title}|${tpl.kind}|${tpl.currency}`;
          if (existingKeys.has(key)) continue;
          toInsert.push({
            record_type: 'income',
            op: 'upsert',
            direction: 'expense',
            kind: tpl.kind,
            channel: 'offline',
            title: tpl.title,
            brand: tpl.brand || null,
            platform: tpl.platform || null,
            gross_amount: tpl.gross_amount,
            rebate_rate: 0,
            net_amount: tpl.gross_amount,
            currency: tpl.currency,
            status: 'paid',
            paid_at: `${month}-01`,
            recurring: 1,
            tax_category: tpl.tax_category || null,
            terms: tpl.terms || null,
          });
        }
        if (toInsert.length) await ingest(toInsert, { db });
        send(200, { ok: true, added: toInsert.length, month, ...list() });
      } catch (e) { send(400, { error: e.message }); }
      return true;
    }

    if (req.method === 'POST' && sub === 'save') {
      if (remote) { send(403, { error: '只能在本机或主界面修改收支记录' }); return true; }
      const d = (await body()) || {};
      const title = String(d.title || '').trim().slice(0, 160);
      const rawKind = String(d.kind || '').trim();
      const kind = ALL_KINDS.has(rawKind) ? rawKind : (d.direction === 'expense' ? 'ai_tools' : 'sponsorship');
      const direction = DIRECTIONS.has(d.direction) ? d.direction : (EXPENSE_KINDS.has(kind) ? 'expense' : 'income');
      const channel = CHANNELS.has(d.channel) ? d.channel : (direction === 'expense' ? 'offline' : 'platform');
      const status = STATUSES.has(d.status) ? d.status : (direction === 'expense' ? 'paid' : 'negotiating');
      if (!title) { send(400, { error: '请填写项目或收支名称' }); return true; }
      const gross = Number(d.gross_amount);
      if (!Number.isFinite(gross) || gross < 0) { send(400, { error: '金额必须是非负数字' }); return true; }
      let rebate = direction === 'expense' ? 0 : Number(d.rebate_rate || 0);
      if (!Number.isFinite(rebate) || rebate < 0) rebate = 0;
      if (rebate > 1 && rebate <= 100) rebate = rebate / 100;
      if (rebate > 1) { send(400, { error: '返点比例应在 0% 到 100% 之间' }); return true; }
      const net = direction === 'expense'
        ? r2(gross)
        : (d.net_amount !== '' && d.net_amount != null && Number.isFinite(Number(d.net_amount))
            ? Number(d.net_amount)
            : r2(gross * (1 - rebate)));
      const rec = {
        record_type: 'income',
        op: 'upsert',
        ...(Number.isInteger(Number(d.id)) && Number(d.id) > 0 ? { id: Number(d.id) } : {}),
        direction,
        kind,
        channel,
        title,
        brand: String(d.brand || '').trim().slice(0, 100) || null,
        platform: String(d.platform || '').trim().slice(0, 100) || null,
        work_id: Number.isInteger(Number(d.work_id)) && Number(d.work_id) > 0 ? Number(d.work_id) : null,
        gross_amount: gross,
        rebate_rate: rebate,
        net_amount: net,
        currency: String(d.currency || (direction === 'expense' ? 'USD' : 'CNY')).trim().toUpperCase().slice(0, 8) || 'CNY',
        status,
        expected_at: String(d.expected_at || '').trim().slice(0, 32) || null,
        paid_at: String(d.paid_at || '').trim().slice(0, 32) || (status === 'paid' ? new Date().toISOString().slice(0, 10) : null),
        recurring: direction === 'expense' && d.recurring ? 1 : 0,
        tax_category: String(d.tax_category || '').trim().slice(0, 100) || (direction === 'expense' ? (DEFAULT_TAX_CAT[kind] || null) : null),
        terms: String(d.terms || '').trim().slice(0, 1000) || null,
      };
      try {
        await ingest([rec], { db });
        send(200, { ok: true, ...list() });
      } catch (e) { send(400, { error: e.message }); }
      return true;
    }

    if (req.method === 'POST' && sub === 'delete') {
      if (remote) { send(403, { error: '只能在本机或主界面修改收支记录' }); return true; }
      const d = (await body()) || {};
      const id = Number(d.id);
      if (!Number.isInteger(id) || id <= 0) { send(400, { error: '缺少记录编号' }); return true; }
      try {
        await ingest([{ record_type: 'income', op: 'delete', id }], { db });
        send(200, { ok: true, ...list() });
      } catch (e) { send(400, { error: e.message }); }
      return true;
    }

    return false;
  }

  return { handle, list, exportCsv };
}
