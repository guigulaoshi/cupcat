// 给功能包用的公共接口（cards.mjs 的 shared）：功能包在自己的进程里经 ctx.shared 调。只导出读数据的函数，数据库只读打开。
// 加一样先想清楚：这里的名字和返回的样子定了就不改，别人的功能包照它写。
import { readFollowers, readViews } from '../common/db.mjs';

// 库在哪由服务交代（环境变量，part.mjs 写）；没交代的（平台定时直接跑的）用默认的
const where = () => (process.env.CUPCAT_PACK_DB ? { db: process.env.CUPCAT_PACK_DB } : {});
// 粉丝历史：{ 平台: [{ from, to, value }] }，从早到晚，数没变的一段算一条，时间是毫秒
export const followers = () => readFollowers(where());
// 每条视频的播放历史：{ 平台: [{ at 发布时间, rows: [{ from, to, value }] }] }
export const views = () => readViews(where());
