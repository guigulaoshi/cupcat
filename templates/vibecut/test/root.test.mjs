import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { mediaChat } from '../engine/core/root.mjs';

test('在 CatBox 总仓库里找工作区：认用自媒体模板的那段对话，不认目录名', async () => {
  const chats = await mkdtemp(path.join(tmpdir(), 'vibecut-root-'));
  try {
    const chat = async (name, json) => { await mkdir(path.join(chats, name, '.catbox'), { recursive: true }); if (json) await writeFile(path.join(chats, name, '.catbox', 'chat.json'), JSON.stringify(json)); };
    await chat('a-旅行', { id: 'trip', template: 'trip-planner' });
    await chat('b-随便', null);
    assert.equal(mediaChat(chats), '', '没有用自媒体模板的对话');
    await chat('c-我的视频', { id: 'media', template: 'media' });
    assert.equal(mediaChat(chats), path.join(chats, 'c-我的视频'));
    assert.equal(mediaChat(path.join(chats, '没有这个目录')), '');
  } finally { await rm(chats, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
});
