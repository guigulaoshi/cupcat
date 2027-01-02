#!/usr/bin/env node
// 评论抓取、规则初筛与严格隔离 AI 判断统一入口（手动和每晚定时共用锁和额度）。
//   node templates/media/media/bin/comments.mjs fetch [--source bilibili|douyin|xiaohongshu|youtube] [--video ID] [--budget 80] [--dry]
//   node templates/media/media/bin/comments.mjs screen [--limit 500]
//   node templates/media/media/bin/comments.mjs judge [--limit 200] [--max-minutes 10]
//   node templates/media/media/bin/comments.mjs run [--source S] [--limit 200]
import { existsSync, mkdirSync, openSync, closeSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { ingest, SCHEMA_VERSION, storeDb } from '../common/db.mjs';
import { findMainRoot, runtime, secret } from '../common/paths.mjs';
import { loadProfile, readProfile } from '../common/profile.mjs';
import { computeInputHash, DEFAULT_SCREEN_RULES, judgeBatchIsolated, RULE_VERSION, runIsolatedPrompt, screenComment } from '../manage/isolated-judge.mjs';
import { createEngage } from '../manage/engage.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CATBOX_ROOT = path.resolve(HERE, '..', '..', '..', '..');
// 网页端读评论由技能来做：哪个技能目录里有 reader.json（{ script, mode }）就用哪个，script 认得 guard <平台> --action open
const SKILLS_DIR = path.join(CATBOX_ROOT, 'templates', 'media', 'skills');
export function pageReader(dir = SKILLS_DIR) {
  for (const name of existsSync(dir) ? readdirSync(dir).sort() : []) {
    try { const j = JSON.parse(readFileSync(path.join(dir, name, 'reader.json'), 'utf8')); return { script: path.join(dir, name, j.script), mode: String(j.mode || name) }; } catch { /* 这个技能不管读评论 */ }
  }
  return null;
}
const LOCK_FILE = path.join(runtime, 'comments-fetch.lock');

const sleep = ms => new Promise(r => setTimeout(r, ms));
const randInt = (lo, hi) => Math.floor(lo + Math.random() * (hi - lo + 1));

// 单实例互斥锁：手动和每晚定时共用一把锁，防并发重抓
export function acquireLock(lockFile = LOCK_FILE) {
  mkdirSync(path.dirname(lockFile), { recursive: true });
  try {
    const fd = openSync(lockFile, 'wx');
    writeFileSync(fd, JSON.stringify({ pid: process.pid, at: new Date().toISOString() }));
    closeSync(fd);
    return () => { try { unlinkSync(lockFile); } catch {} };
  } catch (e) {
    if (e.code === 'EEXIST') {
      // 检查锁进程是否还活着
      try {
        const info = JSON.parse(readFileSync(lockFile, 'utf8'));
        if (info?.pid) {
          try { process.kill(info.pid, 0); } catch {
            unlinkSync(lockFile);
            return acquireLock(lockFile);
          }
        }
      } catch { /* 读不到就当锁有效 */ }
      throw new Error('已有另一轮评论抓取任务在运行，本次跳过（共用锁）');
    }
    throw e;
  }
}

function openRo(db = storeDb()) {
  const d = new DatabaseSync(db, { readOnly: true });
  d.exec('PRAGMA busy_timeout = 5000');
  const v = d.prepare("SELECT value FROM schema_meta WHERE key = 'schema_version'").get()?.value;
  if (Number(v) !== SCHEMA_VERSION) {
    d.close();
    throw new Error(`自媒体数据库 schema 版本是 ${v}，需要 ${SCHEMA_VERSION}`);
  }
  return d;
}

// 按设计稿第 5 节的 5 级优先级规划抓取任务
export function buildFetchPlan(db, { source = null, videoId = null, maxVideos = 25 } = {}) {
  const d = openRo(db);
  try {
    const srcWhere = source ? ' AND a.platform = ?' : '';
    const srcArg = source ? [source] : [];
    const plan = { priority1_threads: [], priority2_resume: [], priority3_recent_posts: [], priority4_hot: [], priority5_backfill: [] };

    if (videoId) {
      const p = d.prepare(`SELECT p.id, p.external_id, p.title, p.published_at, a.platform AS source FROM posts p JOIN accounts a ON a.id = p.account_id WHERE p.external_id = ?${srcWhere}`).all(videoId, ...srcArg);
      plan.priority3_recent_posts = p;
      return plan;
    }

    // 1. 待确认的楼、我参与过且近 14 天活跃的楼、待核实的楼（thread_coverage 不完整或缺失）
    plan.priority1_threads = d.prepare(`
      SELECT c.id AS comment_id, c.external_id AS comment_external_id, c.reply_count,
             p.external_id AS post_external_id, a.platform AS source
      FROM comments c
      JOIN accounts a ON a.id = c.account_id
      LEFT JOIN posts p ON p.id = c.post_id
      LEFT JOIN thread_coverage tc ON tc.comment_id = c.id
      LEFT JOIN (SELECT comment_id, action FROM comment_actions WHERE id IN (SELECT MAX(id) FROM comment_actions GROUP BY comment_id)) la ON la.comment_id = c.id
      WHERE c.parent_id IS NULL AND c.external_id IS NOT NULL AND c.deleted_at IS NULL
        AND (la.action = 'engage' OR (COALESCE(c.reply_count, 0) > 0 AND COALESCE(tc.is_complete, 0) = 0))
        ${srcWhere}
      ORDER BY (la.action = 'engage') DESC, c.last_seen_at DESC
      LIMIT 30
    `).all(...srcArg);

    // 2. 上次未抓完的续点
    plan.priority2_resume = d.prepare(`
      SELECT a.platform AS source, k.stream, k.cursor, k.high_watermark, k.metadata_json
      FROM crawl_checkpoints k JOIN accounts a ON a.id = k.account_id
      WHERE k.cursor IS NOT NULL AND k.cursor != ''${srcWhere}
      ORDER BY k.updated_at ASC LIMIT 10
    `).all(...srcArg);

    // 3. 最近 30 天发布或近期有变动的新视频
    const cut30 = new Date(Date.now() - 30 * 864e5).toISOString();
    plan.priority3_recent_posts = d.prepare(`
      SELECT p.id, p.external_id, p.title, p.published_at, a.platform AS source
      FROM posts p JOIN accounts a ON a.id = p.account_id
      WHERE p.kind = 'video' AND p.published_at >= ?${srcWhere}
      ORDER BY p.published_at DESC LIMIT ?
    `).all(cut30, ...srcArg, maxVideos);

    // 4. 近期视频热评更新（点赞刷新）
    plan.priority4_hot = plan.priority3_recent_posts.slice(0, 10);

    // 5. 老视频轮着回扫（保证每条最多 30 天查一次，即使总数不变也能抓到删旧加新的新评论）
    plan.priority5_backfill = d.prepare(`
      SELECT p.id, p.external_id, p.title, p.published_at, a.platform AS source,
             (SELECT MAX(c.last_seen_at) FROM comments c WHERE c.post_id = p.id) AS last_comment_scan
      FROM posts p JOIN accounts a ON a.id = p.account_id
      WHERE p.kind = 'video' AND (p.published_at IS NULL OR p.published_at < ?)${srcWhere}
      ORDER BY COALESCE(last_comment_scan, '') ASC, p.published_at DESC
      LIMIT 6
    `).all(cut30, ...srcArg);

    return plan;
  } finally {
    d.close();
  }
}

// 经 CatBox 平台连接只读请求 B站接口
async function biliFetch(targetUrl) {
  const api = (process.env.CATBOX_API || `http://127.0.0.1:${process.env.CATBOX_PORT || 4500}`).replace(/\/$/, '');
  const res = await fetch(`${api}/api/connections/fetch`, {
    method: 'POST',
    headers: { 'X-Catbox': '1', 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: 'bilibili', url: targetUrl }),
    signal: AbortSignal.timeout(25000),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`平台连接失败（${res.status}）：${text.slice(0, 120)}`);
  let outer;
  try { outer = JSON.parse(text); } catch { throw new Error('平台连接返回非 JSON'); }
  if (outer.status && outer.status >= 400) throw new Error(`B站 HTTP ${outer.status}`);
  const body = typeof outer.body === 'string' ? JSON.parse(outer.body) : outer;
  if (body.code === -412 || body.code === -352) throw Object.assign(new Error(`B站触发风控校验（code=${body.code}）`), { kind: 'captcha' });
  if (body.code === -101) throw Object.assign(new Error('B站登录态已失效'), { kind: 'auth' });
  if (body.code !== 0) throw new Error(`B站接口报错 code=${body.code} ${body.message || ''}`);
  return body.data || {};
}

function mapBiliReply(r, bvid, accountKey, myUid, rootExt = null) {
  const rpid = String(r.rpid_str || r.rpid || '');
  const parentExt = rootExt ? String(r.parent_str || r.parent || rootExt) : bvid;
  const uid = r.member?.mid != null ? String(r.member.mid) : null;
  const replyToUid = r.reply_control?.sub_reply_entry_text ? null : null;
  return {
    record_type: 'interaction',
    source: 'bilibili',
    account_key: accountKey,
    kind: rootExt ? 'reply' : 'comment',
    external_id: rpid,
    root_external_id: bvid,
    parent_external_id: parentExt,
    reply_to_external_id: r.dialog_str && String(r.dialog_str) !== rpid ? String(r.parent_str || r.parent || '') : replyToUid,
    body: r.content?.message || '',
    occurred_at: r.ctime ? new Date(r.ctime * 1000).toISOString() : null,
    url: `https://www.bilibili.com/video/${bvid}#reply${rpid}`,
    author: {
      external_id: uid,
      display_name: r.member?.uname || '',
      ...(myUid && uid ? { is_me: uid === myUid } : {}),
    },
    metrics: { like_count: Number(r.like) || 0, reply_count: Number(r.rcount ?? r.count) || 0 },
  };
}

async function fetchBilibili({ db, plan, budget = 80, accountKey = 'me', myUid = '', dry = false }) {
  const startedAt = new Date().toISOString();
  let used = 0, fetched = 0, inserted = 0;
  if (dry) return { source: 'bilibili', dry: true, plannedThreads: plan.priority1_threads.length, plannedPosts: plan.priority3_recent_posts.length };
  const aidCache = new Map();
  const getAid = async bvid => {
    if (aidCache.has(bvid)) return aidCache.get(bvid);
    if (used >= budget) return null;
    used++;
    const view = await biliFetch(`https://api.bilibili.com/x/web-interface/view?bvid=${encodeURIComponent(bvid)}`);
    const aid = view?.aid;
    if (aid) aidCache.set(bvid, aid);
    await sleep(randInt(1400, 3200));
    return aid || null;
  };
  let errKind = null, errMsg = null;
  try {
    // 1. 优先补齐未抓全的楼中楼与待确认楼
    for (const th of plan.priority1_threads.filter(x => x.source === 'bilibili')) {
      if (used >= budget) break;
      const aid = await getAid(th.post_external_id);
      if (!aid) continue;
      let pn = 1, totalFetched = 0, complete = true;
      while (used < budget && pn <= 5) {
        used++;
        const data = await biliFetch(`https://api.bilibili.com/x/v2/reply/reply?type=1&oid=${aid}&root=${th.comment_external_id}&ps=20&pn=${pn}`);
        const list = data.replies || [];
        const recs = list.map(r => mapBiliReply(r, th.post_external_id, accountKey, myUid, th.comment_external_id));
        totalFetched += recs.length;
        fetched += recs.length;
        const totalCount = Number(data.page?.count ?? totalFetched);
        complete = totalFetched >= totalCount || list.length < 20;
        recs.push({
          record_type: 'thread_coverage',
          source: 'bilibili',
          account_key: accountKey,
          comment_id: th.comment_id,
          is_complete: complete,
          reply_count_at_complete: complete ? totalCount : null,
          fetched_replies: totalFetched,
        });
        const r = await ingest(recs, { db });
        inserted += r.new || 0;
        if (complete) break;
        pn++;
        await sleep(randInt(1800, 4200));
      }
    }

    // 2. 新视频与老视频回扫（按最新 + 高赞）
    const posts = [...plan.priority3_recent_posts, ...plan.priority5_backfill]
      .filter(x => x.source === 'bilibili' && /^BV/i.test(x.external_id));
    const seenPost = new Set();
    for (const p of posts) {
      if (used >= budget || seenPost.has(p.external_id)) continue;
      seenPost.add(p.external_id);
      const aid = await getAid(p.external_id);
      if (!aid) continue;
      for (const sort of [0, 2]) { // 0=时间最新, 2=热度高赞
        if (used >= budget) break;
        used++;
        const data = await biliFetch(`https://api.bilibili.com/x/v2/reply?type=1&oid=${aid}&sort=${sort}&ps=20&pn=1`);
        const list = data.replies || [];
        const recs = [];
        for (const top of list) {
          recs.push(mapBiliReply(top, p.external_id, accountKey, myUid, null));
          const sub = top.replies || [];
          for (const s of sub) recs.push(mapBiliReply(s, p.external_id, accountKey, myUid, String(top.rpid_str || top.rpid)));
          const rcount = Number(top.rcount ?? top.count ?? 0);
          recs.push({
            record_type: 'thread_coverage',
            source: 'bilibili',
            account_key: accountKey,
            comment_external_id: String(top.rpid_str || top.rpid),
            is_complete: sub.length >= rcount,
            reply_count_at_complete: sub.length >= rcount ? rcount : null,
            fetched_replies: sub.length,
          });
        }
        fetched += recs.filter(x => x.record_type === 'interaction').length;
        if (recs.length) {
          const r = await ingest(recs, { db });
          inserted += r.new || 0;
        }
        await sleep(randInt(1800, 4000));
      }
    }
  } catch (e) {
    errKind = e.kind || 'fetch_error';
    errMsg = e.message;
  }
  const status = errKind ? (fetched > 0 ? 'partial' : errKind) : (used >= budget ? 'budget_reached' : 'success');
  await ingest([{
    record_type: 'source_run',
    source: 'bilibili',
    account_key: accountKey,
    stream: 'comments',
    started_at: startedAt,
    finished_at: new Date().toISOString(),
    status,
    planned_count: budget,
    fetched_count: fetched,
    new_count: inserted,
    error_kind: errKind,
    error_message: errMsg,
  }], { db });
  return { source: 'bilibili', status, used, fetched, inserted, error: errMsg };
}

// 抖音、小红书：没有公开接口，只能在网页上读；先问读评论的技能现在能不能读
async function checkPageReader(source, { db, accountKey = 'me' }) {
  const startedAt = new Date().toISOString();
  const reader = pageReader();
  if (!reader) {
    return { source, status: 'reader_unavailable', note: '没有在网页上读评论的技能，跳过' };
  }
  const r = spawnSync(process.execPath, [reader.script, 'guard', source, '--action', 'open'], { encoding: 'utf8' });
  let info = {};
  try { info = JSON.parse(r.stdout || '{}'); } catch {}
  const status = info.ok ? 'ready_for_foreground' : (info.code || 'blocked');
  await ingest([{
    record_type: 'source_run',
    source,
    account_key: accountKey,
    stream: 'comments',
    started_at: startedAt,
    finished_at: new Date().toISOString(),
    status,
    error_kind: info.ok ? null : (info.code || 'blocked'),
    error_message: info.ok ? null : (info.error || r.stderr?.trim() || '预算或冷却限制'),
    metadata: { mode: reader.mode, usage: info.usage || null },
  }], { db });
  return { source, status, ok: !!info.ok, detail: info };
}

// 按平台解析库里已有的主账号 handle 与本人外部编号（优先读原始 profile.accounts，其次回退到数据库 accounts / people）
export function resolvePlatformIdentity(db, source, { rawProfile = null, fallbackAccount = 'me' } = {}) {
  const raw = rawProfile || readProfile({ db }) || {};
  const accEntry = raw?.accounts?.[source] || {};
  let accountKey = '';
  let myUid = String(accEntry.uid || raw?.channels?.[source] || raw?.uids?.[source] || '').trim();
  const d = openRo(db);
  try {
    const accRow = d.prepare(`
      SELECT a.handle
      FROM accounts a
      LEFT JOIN posts p ON p.account_id = a.id
      WHERE a.platform = ?
      GROUP BY a.id
      ORDER BY COUNT(p.id) DESC, a.id ASC
      LIMIT 1
    `).get(source);
    if (accRow?.handle) accountKey = String(accRow.handle).trim();
    if (!myUid) {
      const meRow = d.prepare(`
        SELECT external_id FROM people
        WHERE platform = ? AND is_me = 1 AND external_id IS NOT NULL AND external_id != ''
        ORDER BY last_seen_at DESC, id DESC LIMIT 1
      `).get(source);
      if (meRow?.external_id) myUid = String(meRow.external_id).trim();
    }
  } finally {
    d.close();
  }
  if (!accountKey) {
    const h = String(accEntry.handle || '').replace(/^@/, '').trim();
    accountKey = h || fallbackAccount || 'me';
  }
  return { accountKey, myUid };
}

function sanitizeKeyError(msg, apiKey) {
  let s = String(msg || 'unknown error');
  if (apiKey) s = s.split(apiKey).join('[REDACTED]');
  return s.replace(/([?&]key=)[^&\s]+/gi, '$1[REDACTED]');
}

function mapYoutubeComment(item, { vid, accountKey, chan, parentExternalId, kind }) {
  const sn = item?.snippet || {};
  const authorChan = sn.authorChannelId?.value || null;
  return {
    record_type: 'interaction',
    source: 'youtube',
    account_key: accountKey,
    kind,
    external_id: item.id,
    root_external_id: vid,
    parent_external_id: parentExternalId,
    body: sn.textOriginal || sn.textDisplay || '',
    occurred_at: sn.publishedAt || null,
    url: vid ? `https://www.youtube.com/watch?v=${vid}&lc=${item.id}` : null,
    author: {
      external_id: authorChan,
      display_name: sn.authorDisplayName || '',
      ...(chan && authorChan ? { is_me: authorChan === chan } : {}),
    },
    metrics: { like_count: Number(sn.likeCount) || 0 },
  };
}

// YouTube 官方只读 API：按频道抓取全量评论（支持分页、楼中楼补全与本人回复标记）
export async function checkYoutubeComments({ db = storeDb(), accountKey = '', channelId = '', apiKey = '', maxPages = 10, maxExtraReplyThreads = 20, fetchImpl = fetch } = {}) {
  const keyFile = secret('youtube-api-key.txt');
  const resolvedKey = (apiKey || process.env.YOUTUBE_API_KEY || (existsSync(keyFile) ? readFileSync(keyFile, 'utf8').trim() : '')).trim();
  if (!resolvedKey) {
    return { source: 'youtube', status: 'needs_api_key', note: '尚未配置 YouTube 只读 API 钥匙，待连接 Google API 后启用' };
  }
  const identity = resolvePlatformIdentity(db, 'youtube', { fallbackAccount: accountKey || loadProfile({ db })?.account || 'me' });
  const resolvedAccount = accountKey || identity.accountKey;
  const chan = (channelId || identity.myUid || '').trim();
  if (!chan) return { source: 'youtube', status: 'needs_channel_id', note: '缺少 YouTube 频道 ID' };

  const startedAt = new Date().toISOString();
  const pageLimit = Math.max(1, Math.min(50, Number(maxPages) || 10));
  let pageToken = '';
  let pagesFetched = 0;
  let extraReplyCalls = 0;
  let fetched = 0;
  let inserted = 0;
  let truncated = false;
  let errMsg = null;

  try {
    while (pagesFetched < pageLimit) {
      const qs = new URLSearchParams({
        part: 'snippet,replies',
        allThreadsRelatedToChannelId: chan,
        maxResults: '100',
        order: 'time',
        key: resolvedKey,
      });
      if (pageToken) qs.set('pageToken', pageToken);
      const res = await fetchImpl(`https://www.googleapis.com/youtube/v3/commentThreads?${qs}`, { signal: AbortSignal.timeout(20000) });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error?.message || `HTTP ${res.status}`);
      pagesFetched++;

      const recs = [];
      for (const th of data.items || []) {
        const top = th.snippet?.topLevelComment;
        if (!top) continue;
        const vid = th.snippet?.videoId || '';
        const totalReplyCount = Number(th.snippet?.totalReplyCount) || 0;
        const topRec = mapYoutubeComment(top, { vid, accountKey: resolvedAccount, chan, parentExternalId: vid, kind: 'comment' });
        topRec.metrics.reply_count = totalReplyCount;
        recs.push(topRec);

        const inlineReplies = th.replies?.comments || [];
        let replies = inlineReplies;
        let complete = inlineReplies.length >= totalReplyCount;
        if (!complete && extraReplyCalls < maxExtraReplyThreads) {
          extraReplyCalls++;
          const rqs = new URLSearchParams({
            part: 'snippet',
            parentId: top.id,
            maxResults: '100',
            key: resolvedKey,
          });
          const rRes = await fetchImpl(`https://www.googleapis.com/youtube/v3/comments?${rqs}`, { signal: AbortSignal.timeout(20000) });
          const rData = await rRes.json();
          if (rRes.ok && Array.isArray(rData.items)) {
            replies = rData.items;
            complete = !rData.nextPageToken && replies.length >= totalReplyCount;
          }
        }
        for (const rep of replies) {
          recs.push(mapYoutubeComment(rep, { vid, accountKey: resolvedAccount, chan, parentExternalId: top.id, kind: 'reply' }));
        }
        recs.push({
          record_type: 'thread_coverage',
          source: 'youtube',
          account_key: resolvedAccount,
          comment_external_id: top.id,
          is_complete: complete,
          reply_count_at_complete: complete ? totalReplyCount : null,
          fetched_replies: replies.length,
        });
      }

      const interactionCount = recs.filter(x => x.record_type === 'interaction').length;
      fetched += interactionCount;
      if (recs.length) {
        const r = await ingest(recs, { db });
        inserted += r.new || 0;
      }
      pageToken = data.nextPageToken || '';
      if (!pageToken) break;
    }
    if (pageToken) truncated = true;
  } catch (e) {
    errMsg = sanitizeKeyError(e.message, resolvedKey);
  }

  const status = errMsg ? (fetched > 0 ? 'partial' : 'error') : (truncated ? 'budget_reached' : 'success');
  await ingest([{
    record_type: 'source_run',
    source: 'youtube',
    account_key: resolvedAccount,
    stream: 'comments',
    started_at: startedAt,
    finished_at: new Date().toISOString(),
    status,
    planned_count: pageLimit,
    fetched_count: fetched,
    new_count: inserted,
    error_kind: errMsg ? 'api_error' : null,
    error_message: errMsg,
    metadata: { pages: pagesFetched, extra_reply_calls: extraReplyCalls, truncated },
  }], { db });
  return { source: 'youtube', status, pages: pagesFetched, fetched, inserted, ...(truncated ? { truncated: true } : {}), ...(errMsg ? { error: errMsg } : {}) };
}

// 读取待初筛/待判断的评论候选
export function loadUnjudgedComments(db, { limit = 200, ruleVersion = RULE_VERSION } = {}) {
  const d = openRo(db);
  try {
    const rows = d.prepare(`
      SELECT c.id, c.post_id, c.parent_id, c.root_id, c.body, c.like_count, c.reply_count, c.deleted_at, c.occurred_at,
             a.platform AS source, p.title AS post_title, p.work_id,
             u.id AS author_id, u.is_me AS author_is_me, u.external_id AS author_ext, u.name AS author_name,
             parent.body AS parent_body, parent_u.is_me AS parent_is_me,
             (SELECT content_hash FROM work_texts wt WHERE wt.work_id = p.work_id AND wt.kind = 'script' ORDER BY wt.saved_at DESC, wt.id DESC LIMIT 1) AS script_hash,
             (SELECT content FROM work_texts wt WHERE wt.work_id = p.work_id AND wt.kind = 'script' ORDER BY wt.saved_at DESC, wt.id DESC LIMIT 1) AS script_content,
             (SELECT v.input_hash FROM comment_verdicts v WHERE v.comment_id = c.id ORDER BY v.judged_at DESC, v.id DESC LIMIT 1) AS last_verdict_hash,
             (SELECT COUNT(*) FROM comment_replies cr WHERE cr.comment_id = c.id) AS my_reply_cnt,
             (SELECT COUNT(*) FROM comments cr2 JOIN people ru ON ru.id = cr2.author_id
              WHERE (cr2.root_id = COALESCE(c.root_id, c.id) OR cr2.parent_id = c.id) AND ru.is_me = 1 AND cr2.id != c.id
                AND (c.parent_id IS NULL OR cr2.reply_to_external_id = c.external_id OR cr2.parent_id = c.id)) AS platform_my_reply_cnt
      FROM comments c
      JOIN accounts a ON a.id = c.account_id
      LEFT JOIN posts p ON p.id = c.post_id
      LEFT JOIN people u ON u.id = c.author_id
      LEFT JOIN comments parent ON parent.id = c.parent_id
      LEFT JOIN people parent_u ON parent_u.id = parent.author_id
      WHERE c.deleted_at IS NULL
      ORDER BY c.occurred_at DESC, c.id DESC
      LIMIT ?
    `).all(limit * 3);

    const out = [];
    for (const r of rows) {
      const input_hash = computeInputHash({
        body: r.body,
        parentBody: r.parent_body || '',
        postTitle: r.post_title || '',
        scriptHash: r.script_hash || '',
        isMe: r.author_is_me,
        authorExt: r.author_ext || '',
        authorName: r.author_name || '',
        deletedAt: r.deleted_at || '',
        ruleVersion,
      });
      if (r.last_verdict_hash === input_hash) continue;
      out.push({
        ...r,
        has_my_reply: (r.my_reply_cnt || 0) > 0 || (r.platform_my_reply_cnt || 0) > 0,
        is_follow_up: r.parent_is_me === 1,
        script_excerpt: String(r.script_content || '').slice(0, 600),
        input_hash,
      });
      if (out.length >= limit) break;
    }
    return out;
  } finally {
    d.close();
  }
}

export function loadCalibrationExamples(db) {
  const d = openRo(db);
  try {
    return d.prepare(`
      SELECT a.action, c.body
      FROM comment_actions a
      JOIN comments c ON c.id = a.comment_id
      WHERE a.action IN ('engage', 'like', 'ignore', 'self_replied', 'misjudged') AND c.body IS NOT NULL
      ORDER BY a.acted_at DESC LIMIT 20
    `).all();
  } finally {
    d.close();
  }
}

export async function runScreen({ db = storeDb(), limit = 500, ruleVersion = RULE_VERSION } = {}) {
  const candidates = loadUnjudgedComments(db, { limit, ruleVersion });
  const seen = new Set();
  const skipRecs = [];
  const remaining = [];
  for (const c of candidates) {
    const hit = screenComment(c, { seenSameAuthorBody: seen });
    if (hit) {
      skipRecs.push({
        record_type: 'comment_verdict',
        comment_id: c.id,
        verdict: hit.verdict,
        priority: 0,
        reasons: hit.reasons,
        why: hit.why,
        angle: '',
        rule_version: ruleVersion,
        judged_by: 'rule',
        input_hash: c.input_hash,
      });
    } else {
      remaining.push(c);
    }
  }
  if (skipRecs.length) await ingest(skipRecs, { db });
  return { checked: candidates.length, skipped: skipRecs.length, remaining: remaining.length };
}

export async function runJudge({ db = storeDb(), limit = 200, maxMinutes = 10, ruleVersion = RULE_VERSION, runner = null, mainRoot = findMainRoot() } = {}) {
  const deadline = Date.now() + maxMinutes * 60e3;
  const screened = await runScreen({ db, limit: limit * 2, ruleVersion });
  const todo = loadUnjudgedComments(db, { limit, ruleVersion });
  if (!todo.length) return { ...screened, judged: 0, failed: 0 };
  const customRules = await readFile(path.join(mainRoot, '.catbox', 'docs', '互动规则.md'), 'utf8').catch(() => DEFAULT_SCREEN_RULES);
  const examples = loadCalibrationExamples(db);
  let judged = 0, failed = 0;
  for (let i = 0; i < todo.length && Date.now() < deadline; i += 12) {
    const slice = todo.slice(i, i + 12);
    const { results, failures } = await judgeBatchIsolated(slice, { runner, customRules, examples, ruleVersion });
    if (results.length) {
      await ingest(results.map(r => ({ record_type: 'comment_verdict', ...r })), { db });
      judged += results.length;
    }
    failed += failures.length;
  }
  return { ...screened, judged, failed };
}

async function runDraft({ db, limit = 20, force = false } = {}) {
  const mainRoot = findMainRoot();
  const eng = createEngage({ db, ask: p => runIsolatedPrompt(p, { timeoutMs: 120000 }), mainRoot });
  let totalDrafted = 0;
  let remaining = 0;
  let promptVersion = 'v1';
  const batchSize = 10;
  const maxTotal = Math.max(1, Number(limit) || 20);
  while (totalDrafted < maxTotal) {
    const step = Math.min(batchSize, maxTotal - totalDrafted);
    const r = await eng.draftBatch({ limit: step, force });
    totalDrafted += r.drafted || 0;
    remaining = r.remaining || 0;
    if (r.prompt_version) promptVersion = r.prompt_version;
    if (!r.drafted || remaining <= 0 || force) break;
  }
  return { drafted: totalDrafted, remaining, prompt_version: promptVersion };
}

async function runEvolve({ db } = {}) {
  const mainRoot = findMainRoot();
  const eng = createEngage({ db, ask: p => runIsolatedPrompt(p, { timeoutMs: 120000 }), mainRoot });
  return await eng.evolvePrompt();
}

function parseArgs(argv) {
  const flags = {}, pos = [];
  const BOOL = new Set(['dry', 'force']);
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const k = a.slice(2);
      flags[k] = BOOL.has(k) ? true : (argv[++i] ?? '');
    } else pos.push(a);
  }
  return { cmd: pos[0] || '', flags };
}

async function main() {
  const { cmd, flags } = parseArgs(process.argv.slice(2));
  const db = flags.db || storeDb();
  if (!cmd || cmd === 'help') {
    console.log('用法：comments.mjs <fetch|screen|judge|draft|evolve|run> [--source S] [--video ID] [--budget 80] [--limit 200] [--max-minutes 10] [--dry]');
    return;
  }
  const unlock = acquireLock();
  try {
    const profile = loadProfile({ db });
    const rawProfile = readProfile({ db });
    const fallbackAccount = profile?.account || 'me';
    if (cmd === 'fetch' || cmd === 'run') {
      const source = flags.source || null;
      const plan = buildFetchPlan(db, { source, videoId: flags.video || null });
      const results = [];
      if (!source || source === 'bilibili') {
        const bili = resolvePlatformIdentity(db, 'bilibili', { rawProfile, fallbackAccount });
        results.push(await fetchBilibili({ db, plan, budget: Number(flags.budget) || 80, accountKey: bili.accountKey, myUid: bili.myUid, dry: !!flags.dry }));
      }
      if (!source || source === 'douyin') {
        const dy = resolvePlatformIdentity(db, 'douyin', { rawProfile, fallbackAccount });
        results.push(await checkPageReader('douyin', { db, accountKey: dy.accountKey }));
      }
      if (!source || source === 'xiaohongshu') {
        const xhs = resolvePlatformIdentity(db, 'xiaohongshu', { rawProfile, fallbackAccount });
        results.push(await checkPageReader('xiaohongshu', { db, accountKey: xhs.accountKey }));
      }
      if (!source || source === 'youtube') {
        const yt = resolvePlatformIdentity(db, 'youtube', { rawProfile, fallbackAccount });
        results.push(await checkYoutubeComments({ db, accountKey: yt.accountKey, channelId: yt.myUid, maxPages: Number(flags['max-pages']) || 10 }));
      }
      if (cmd === 'fetch') {
        console.log(JSON.stringify({ cmd, results }, null, 2));
        return;
      }
      const judgeOut = await runJudge({ db, limit: Number(flags.limit) || 200, maxMinutes: Number(flags['max-minutes']) || 10 });
      const draftOut = await runDraft({ db, limit: Number(flags['draft-limit']) || 20 }).catch(e => ({ drafted: 0, error: e.message }));
      const authProblems = results.filter(r => r.status === 'auth' || r.status === 'captcha');
      console.log(JSON.stringify({ cmd, fetch: results, judge: judgeOut, draft: draftOut, alerts: authProblems }, null, 2));
      return;
    }
    if (cmd === 'screen') {
      console.log(JSON.stringify(await runScreen({ db, limit: Number(flags.limit) || 500 }), null, 2));
      return;
    }
    if (cmd === 'judge') {
      console.log(JSON.stringify(await runJudge({ db, limit: Number(flags.limit) || 200, maxMinutes: Number(flags['max-minutes']) || 10 }), null, 2));
      return;
    }
    if (cmd === 'draft') {
      console.log(JSON.stringify(await runDraft({ db, limit: Number(flags.limit) || 20, force: !!flags.force }), null, 2));
      return;
    }
    if (cmd === 'evolve') {
      console.log(JSON.stringify(await runEvolve({ db }), null, 2));
      return;
    }
    throw new Error(`未知子命令：${cmd}`);
  } finally {
    unlock();
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(e => { console.error(e.message); process.exitCode = 1; });
}
