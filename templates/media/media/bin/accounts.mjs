#!/usr/bin/env node
// 打出各平台的公开账号、主页和直播间地址：直接读自媒体数据库（主播资料 settings/profile 的 accounts、rooms），应用没开也能用。在设置「平台」那张表里改。
//   node templates/media/media/bin/accounts.mjs              一个平台一行：名字、显示名、账号、编号、主页、直播间（没填的不打）
//   node templates/media/media/bin/accounts.mjs bilibili     只打这几个平台（平台编号：douyin bilibili xiaohongshu weixin youtube tiktok weibo x instagram reddit itchio github hackernews）
//   node templates/media/media/bin/accounts.mjs --json       JSON：{ 平台: { label, name, handle, uid, home, room } }，脚本用这个
import { ALL, readAccounts, readRooms } from '../common/platforms.mjs';
import { readProfile } from '../common/profile.mjs';

const args = process.argv.slice(2), json = args.includes('--json'), want = args.filter(a => !a.startsWith('--'));
const unknown = want.filter(id => !ALL.some(p => p.id === id));
if (unknown.length) { console.error(`不认得这些平台：${unknown.join('、')}（认得的：${ALL.map(p => p.id).join(' ')}）`); process.exit(2); }
const profile = readProfile() || {}, accounts = readAccounts(profile.accounts), rooms = readRooms(profile.rooms);
const list = ALL.filter(p => !want.length || want.includes(p.id)).map(p => [p, { label: p.name, ...accounts[p.id], ...(rooms[p.id] ? { room: rooms[p.id] } : {}) }]);
if (json) console.log(JSON.stringify(Object.fromEntries(list.map(([p, a]) => [p.id, a])), null, 2));
else {
  const WORDS = [['name', '显示名'], ['handle', '账号'], ['uid', '编号'], ['home', '主页'], ['room', '直播间']];
  for (const [p, a] of list) console.log([`${p.name}（${p.id}）`, ...WORDS.filter(([k]) => a[k]).map(([k, w]) => `${w} ${a[k]}`)].join('  '));
}
