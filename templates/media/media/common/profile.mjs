// 主播自己的资料：直播间地址、默认名牌、默认标题、旧报纸的报头、数字雨里掺的汉字。
// 代码里只放通用的默认值；某个主播自己的存在自媒体数据库 app_state（namespace settings，key profile）。
// 库里还没有时（新装）从 config/profile.json 导一次（样板是 config/profile.example.json，环境变量 CUPCAT_PROFILE 可另指）。缺了、坏了就用默认值，不影响开播。
import { readFileSync } from 'node:fs';
import { ingest, readState, stateRecord, storeDb } from './db.mjs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
export const profileFile = process.env.CUPCAT_PROFILE || path.join(root, 'config', 'profile.json');

export const PLATFORMS = ['douyin', 'bilibili', 'xiaohongshu', 'weixin', 'youtube', 'tiktok'];
export const DEFAULT_PROFILE = Object.freeze({
  plate: '',        // 名牌（前景下方那一块）的默认字，写空就不显示
  title: '',        // 直播画面顶上那行标题的默认字
  glyphs: '直播间观众弹幕互动频道',   // 数字雨和乱码边缘里掺的汉字
  rooms: {          // 直播台应用里每个平台默认打开的网页（自己的直播间）
    douyin: 'https://live.douyin.com/',
    bilibili: 'https://live.bilibili.com/',
    xiaohongshu: 'https://www.xiaohongshu.com/',
    weixin: 'https://channels.weixin.qq.com/platform',
    youtube: 'https://www.youtube.com/',
    tiktok: 'https://www.tiktok.com/',
  },
  paper: { head: '直播日报' },   // 「旧报纸」特效顶上的报名
  account: '',      // 发布记录在自媒体数据库里用的账号名；不写就用名牌，名牌也没有就是 me
  matchHints: '',   // 给 Agent 认“同一个视频”时的线索：这位创作者发视频的习惯（比如哪个平台先发、隔多久），可以不写
});

const text = (v, max, fallback) => typeof v === 'string' ? v.slice(0, max) : fallback;
const url = v => typeof v === 'string' && /^https:\/\/[^\s]+$/.test(v) ? v : '';

// 只认得认识的字段，长度有上限；认不得的、格式不对的照默认。
export function normalizeProfile(raw = {}) {
  const d = DEFAULT_PROFILE, p = raw && typeof raw === 'object' ? raw : {}, paper = p.paper && typeof p.paper === 'object' ? p.paper : {};
  const han = [...new Set([...text(p.glyphs, 60, '')].filter(ch => /[㐀-鿿豈-﫿]/u.test(ch)))].join('');
  return {
    plate: text(p.plate, 60, d.plate),
    title: text(p.title, 60, d.title),
    glyphs: han.length >= 4 ? han : d.glyphs,
    rooms: Object.fromEntries(PLATFORMS.map(k => [k, url(p.rooms?.[k]) || d.rooms[k]])),
    paper: { head: text(paper.head, 12, d.paper.head) },
    account: text(p.account, 60, '').trim() || text(p.plate, 60, '').trim() || 'me',
    matchHints: text(p.matchHints, 600, d.matchHints),
  };
}

// 库里存的原样（带 platforms 这些 normalizeProfile 不管的字段）；没有就是 null
export const readProfile = ({ db = storeDb() } = {}) => readState({ db, namespace: 'settings', key: 'profile' });
export const loadProfile = ({ db = storeDb() } = {}) => normalizeProfile(readProfile({ db }) || {});
// 样板里「你的名字」这类占位的值没填就不算数，不能当成真的导进去
function filled(raw, sample = (() => { try { return JSON.parse(readFileSync(path.join(root, 'config', 'profile.example.json'), 'utf8')); } catch { return {}; } })()) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return raw;
  return Object.fromEntries(Object.entries(raw).flatMap(([k, v]) => {
    if (typeof v === 'string' && v === sample?.[k] && /你|（可以不写）/.test(v)) return [];
    return [[k, v && typeof v === 'object' && !Array.isArray(v) ? filled(v, sample?.[k] || {}) : v]];
  }));
}
export async function importProfile({ db = storeDb(), file = profileFile } = {}) {
  if (readProfile({ db })) return false;
  let raw; try { raw = JSON.parse(readFileSync(file, 'utf8')); } catch { return false; }
  await ingest([stateRecord('settings', 'profile', filled(raw))], { db });
  return true;
}
