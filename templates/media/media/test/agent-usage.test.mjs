// 各家还剩多少额度：三家命令行的输出读成「5 小时、每周还剩百分之几、几点恢复」；按模型挑那一份；几分钟内问过的不再问。
import test from 'node:test';
import assert from 'node:assert/strict';
import { claudeReset, createUsage, parseAgy, parseClaude, parseCodex } from '../platform/agent/usage.mjs';

const CLAUDE = `You are currently using your subscription to power your Claude Code usage

Current session: 39% used · resets Dec 9 at 9:40pm (America/Los_Angeles)
Current week (all models): 35% used · resets Dec 10 at 6pm (America/Los_Angeles)
Current week (Fable): 84% used · resets Dec 10 at 6pm (America/Los_Angeles)

What's contributing to your usage?
  92%  Review sessions active over many hours`;
const AGY = `Gemini Models\tWeekly Limit Remaining\t95%\t2026-12-15T04:27:39Z
Gemini Models\tFive Hour Limit Remaining\t94%\t2026-12-10T07:08:25Z
Claude and GPT models\tWeekly Limit Remaining\t42%\t2026-12-16T02:13:55Z
Claude and GPT models\tFive Hour Limit Remaining\t0%\t2026-12-10T06:55:19Z`;
const now = new Date(2026, 11, 9, 20, 0).getTime();

test('读三家的输出', () => {
  const c = parseClaude(CLAUDE, now);
  assert.deepEqual([c.five.left, c.week.left, c.scoped], [61, 65, [{ name: 'Fable', left: 16, resetAt: new Date(2026, 11, 10, 18, 0).getTime() }]]);
  assert.equal(c.five.resetAt, new Date(2026, 11, 9, 21, 40).getTime());
  assert.equal(claudeReset('9:40pm', new Date(2026, 11, 9, 22, 0).getTime()), new Date(2026, 11, 10, 21, 40).getTime(), '只有钟点、已经过了的是明天');
  assert.equal(claudeReset('Jan 2 at 1am', now), new Date(2027, 0, 2, 1, 0).getTime(), '跨年');
  const a = parseAgy(AGY);
  assert.deepEqual(a['Claude and GPT models'].five, { left: 0, resetAt: Date.parse('2026-12-10T06:55:19Z') });
  assert.deepEqual(parseCodex({ primary: { usedPercent: 12, windowDurationMins: 300, resetsAt: 100 }, secondary: { usedPercent: 34, windowDurationMins: 10080, resetsAt: 200 } }), { five: { left: 88, resetAt: 100000 }, week: { left: 66, resetAt: 200000 } });
});

test('按模型挑：Claude 的模型自己有周额度、剩得更少就看它；Antigravity 分 Gemini 和别的两组；查过的几分钟内不再查', async () => {
  let runs = 0;
  const u = createUsage({ now: () => now, run: async bin => { runs++; return bin === 'claude' ? CLAUDE : AGY; }, codex: async () => ({ primary: { usedPercent: 50, windowDurationMins: 300 } }) });
  const show = ws => ws.map(w => `${w.label}${w.left}`);
  assert.deepEqual(show(await u.forModel('claude', 'fable')), ['5 小时61', '每周16']);
  assert.deepEqual(show(await u.forModel('claude', 'opus')), ['5 小时61', '每周65']);
  assert.deepEqual(show(await u.forModel('antigravity', 'gemini-4-carbon')), ['5 小时94', '每周95']);
  assert.deepEqual(show(await u.forModel('antigravity', 'claude-opus-5-5')), ['5 小时0', '每周42']);
  assert.deepEqual(show(await u.forModel('codex', 'gpt-6')), ['5 小时50']);
  assert.deepEqual(await u.forModel('gemini', 'x'), [], '拿不到的回空');
  assert.equal(runs, 2, 'Claude、agy 各查了一次');
});
