// 推荐上屏：Agent 在后台不停地给新来的观众发言打分，找出最适合上屏的；够分的在信息流里轻轻标一下，不用太显眼。
// - tick()：服务的心跳里叫。有还没打过分的发言（最近 WINDOW 内的）就一批（最多 BATCH 条，从新的往前）交给 Agent 打 0–10 分；一次只跑一批。
// - 每条只打一次，分数在内存里（最多留 KEEP 条）。Agent 漏掉的当 0 分，不再重打。
// - Agent 叫不通（没装、超时、回的不是 JSON）就歇一会儿再试，一次比一次久（RETRY_MIN 起，最多 RETRY_MAX），通了就恢复——不会每个心跳都去起一个进程。
// - view(used)：给页面的，MIN_SCORE 分以上、还没上屏（used）的那些发言的编号和理由。
import { jsonFrom } from '../platform/agent/agents.mjs';

export const SUGGEST = { MIN_SCORE: 8, BATCH: 30, WINDOW: 30 * 60e3, KEEP: 3000, RETRY_MIN: 15e3, RETRY_MAX: 5 * 60e3 };

const flat = (text, max) => String(text ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

export function scorePrompt({ topic, said, comments }) {
  return [
    '你在帮一位中文直播主播看观众评论：给下面每一条打 0 到 10 分，分数表示值不值得放到直播画面上当话题、让主播接着聊。',
    '高分：有意思、能引出话题、是真问题或有独到观点、别的观众也会关心。低分：打招呼、刷屏、太短没内容、骂人、广告、和屏上话题重复。大部分评论应该是低分，真正好的才给 8 分以上。',
    '只输出 JSON，不要别的字：{"scores":[{"id":"编号","s":分数,"why":"八个字以内的理由"}]}',
    '',
    `现在屏上的话题：${flat(topic, 200) || '（空）'}`,
    `主播最近说的：${said.map(t => flat(t, 80)).join(' / ') || '（没有）'}`,
    '',
    '观众发言（编号 | 名字 | 说的话）：',
    ...comments.map(c => `${c.ref} | ${flat(c.author, 20)} | ${flat(c.text, 120)}`),
  ].join('\n');
}

// ask(prompt)：叫 Agent；audience()：现在的观众发言 [{ ref, author, text, at }]；context()：{ topic, said: [主播最近说的几句] }；
// session()：现在是哪一场。短编号每场都从头数，分数按「场 + 编号」记，换了场不会认错；
// onChange()：有新分数了（让页面刷新）；enabled：关掉就什么都不做（测试里默认关）；now：取时间（测试用）。
export function createSuggest({ ask, audience, session = () => '', context, onChange = () => {}, enabled = true, now = () => Date.now(), limits = {} }) {
  const L = { ...SUGGEST, ...limits }, scores = new Map(), keyOf = ref => `${session()}|${ref}`;   // 场|发言编号 → { s: 分数, why }
  let running = false, retryAt = 0, wait = 0;

  async function tick() {
    if (!enabled || running || now() < retryAt) return;
    const t = now(), todo = audience().filter(x => x.text && !scores.has(keyOf(x.ref)) && t - x.at < L.WINDOW).slice(-L.BATCH);
    if (!todo.length) return;
    running = true;
    const at = keyOf('');   // 问的这会儿是哪一场：等回答时换了场，分数也记回原来那场
    try {
      const answer = jsonFrom(await ask(scorePrompt({ ...context(), comments: todo }))), known = new Set(todo.map(c => c.ref));
      for (const x of answer.scores || []) if (x && known.has(x.id) && Number.isFinite(Number(x.s))) scores.set(at + x.id, { s: Number(x.s), why: flat(x.why, 30) });
      for (const c of todo) if (!scores.has(at + c.ref)) scores.set(at + c.ref, { s: 0, why: '' });
      while (scores.size > L.KEEP) scores.delete(scores.keys().next().value);
      wait = 0;
      onChange();
    } catch {
      wait = Math.min(L.RETRY_MAX, wait ? wait * 2 : L.RETRY_MIN);
      retryAt = now() + wait;
    } finally { running = false; }
  }

  function view(used = []) {
    const skip = new Set(used.filter(Boolean)), ids = [], why = {};
    for (const x of audience().slice(-600)) {
      const v = scores.get(keyOf(x.ref));
      if (!v || v.s < L.MIN_SCORE || skip.has(x.ref)) continue;
      ids.push(x.ref);
      why[x.ref] = `${v.s} 分${v.why ? `，${v.why}` : ''}`;
    }
    return { ids, why };
  }

  return { tick, view };
}
