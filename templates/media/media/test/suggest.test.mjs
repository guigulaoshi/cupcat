import test from 'node:test';
import assert from 'node:assert/strict';
import { createSuggest, scorePrompt, SUGGEST } from '../live/suggest.mjs';

// 一个假的 Agent：照 answer(发言编号) 给分；记下被问了几次
function setup({ answer = ids => ({ scores: ids.map((id, k) => ({ id, s: k === 0 ? 9 : 3, why: k === 0 ? '能聊' : '' })) }), enabled = true } = {}) {
  const t = { now: 1_000_000 }, audience = [], asked = [], changed = { n: 0 };
  const ask = async prompt => {
    asked.push(prompt);
    const ids = [...prompt.matchAll(/^(a\d+) \|/gm)].map(m => m[1]), reply = answer(ids);
    if (reply instanceof Error) throw reply;
    return typeof reply === 'string' ? reply : `好的：${JSON.stringify(reply)}`;
  };
  const suggest = createSuggest({ ask, audience: () => audience, context: () => ({ topic: '今晚聊点什么', said: ['大家好'] }), onChange: () => changed.n++, enabled, now: () => t.now });
  const say = (ref, text, ago = 0) => audience.push({ ref, author: `观众${ref}`, text, at: t.now - ago });
  return { t, audience, asked, changed, suggest, say };
}

test('推荐上屏：给新发言打分，够分的标出来；每条只打一次；已经上屏的不标', async () => {
  const { suggest, say, asked, changed } = setup();
  say('a1', '你觉得 AI 会取代程序员吗'); say('a2', '哈哈哈哈');
  await suggest.tick();
  assert.deepEqual(suggest.view().ids, ['a1']);
  assert.equal(suggest.view().why.a1, '9 分，能聊');
  assert.equal(changed.n, 1, '有新分数了叫页面刷新');
  assert.deepEqual(suggest.view(['a1']).ids, [], '已经上屏的不标');

  await suggest.tick();
  assert.equal(asked.length, 1, '没有新发言就不再叫 Agent');
  say('a3', '主播怎么看美股');
  await suggest.tick();
  assert.equal(asked.length, 2);
  assert.ok(!asked[1].includes('a1 |') && asked[1].includes('a3 |'), '第二次只交没打过分的');
});

test('推荐上屏：太早的发言不打；一批最多 BATCH 条；Agent 漏掉的当 0 分、不重打', async () => {
  const { suggest, say, asked } = setup({ answer: ids => ({ scores: ids.slice(0, 1).map(id => ({ id, s: 10 })) }) });
  say('a1', '半小时以前的', SUGGEST.WINDOW + 1000);
  for (let i = 2; i < 2 + SUGGEST.BATCH + 5; i++) say(`a${i}`, `第 ${i} 条`);
  await suggest.tick();
  assert.ok(!asked[0].includes('a1 |'), '过了时间窗的不交');
  assert.equal(asked[0].match(/^a\d+ \|/gm).length, SUGGEST.BATCH, '一批最多 BATCH 条，从新的往前');
  await suggest.tick();
  assert.equal(asked[1].match(/^a\d+ \|/gm).length, 5, '剩下的下一轮接着打');
  await suggest.tick();
  assert.equal(asked.length, 2, '漏掉的当 0 分，不再重打');
});

test('推荐上屏：Agent 叫不通就歇一会儿再试，一次比一次久，通了就恢复', async () => {
  let broken = true;
  const { suggest, say, asked, t } = setup({ answer: ids => (broken ? new Error('找不到命令 claude') : { scores: ids.map(id => ({ id, s: 9 })) }) });
  say('a1', '一个好问题');
  await suggest.tick();
  await suggest.tick();
  assert.equal(asked.length, 1, '失败以后不马上重试（不会每个心跳起一个进程）');
  t.now += SUGGEST.RETRY_MIN;
  await suggest.tick();
  assert.equal(asked.length, 2);
  t.now += SUGGEST.RETRY_MIN;
  await suggest.tick();
  assert.equal(asked.length, 2, '第二次失败以后等得更久');
  t.now += SUGGEST.RETRY_MIN;
  broken = false;
  await suggest.tick();
  assert.equal(asked.length, 3);
  assert.deepEqual(suggest.view().ids, ['a1']);
});

test('推荐上屏：回的不是 JSON 也算失败；关掉就什么都不做', async () => {
  const bad = setup({ answer: () => '我不知道' });
  bad.say('a1', '问题');
  await bad.suggest.tick();
  assert.deepEqual(bad.suggest.view().ids, []);
  await bad.suggest.tick();
  assert.equal(bad.asked.length, 1);

  const off = setup({ enabled: false });
  off.say('a1', '问题');
  await off.suggest.tick();
  assert.equal(off.asked.length, 0);
});

test('推荐上屏：交给 Agent 的提示里发言压成一行、有长度上限', () => {
  const prompt = scorePrompt({ topic: '话题', said: ['第一句'], comments: [{ ref: 'a1', author: '名字\n换行', text: `说${'很长'.repeat(200)}` }] });
  const line = prompt.split('\n').find(l => l.startsWith('a1 |'));
  assert.ok(line.startsWith('a1 | 名字 换行 | 说'));
  assert.ok(line.length < 160);
});

test('推荐上屏：换了一场，编号从头数也重新打分，不拿上一场的分', async () => {
  let session = '一', audience = [{ ref: 'a1', author: '甲', text: '你怎么看 AI', at: 1000 }]; const asked = [];
  const suggest = createSuggest({ session: () => session, audience: () => audience, context: () => ({ topic: '', said: [] }), now: () => 1000,
    ask: async p => { asked.push(p); return JSON.stringify({ scores: [{ id: 'a1', s: asked.length === 1 ? 9 : 2, why: '' }] }); } });
  await suggest.tick();
  assert.deepEqual(suggest.view().ids, ['a1']);
  session = '二'; audience = [{ ref: 'a1', author: '乙', text: '111', at: 1000 }];
  assert.deepEqual(suggest.view().ids, []);
  await suggest.tick();
  assert.equal(asked.length, 2); assert.deepEqual(suggest.view().ids, []);
});
