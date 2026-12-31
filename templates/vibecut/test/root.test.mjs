import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { mediaChat, pickRoot } from '../engine/core/root.mjs';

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

test('在哪个目录里跑命令，找到的工作区都一样：单条视频的目录里有 project/ 也不当成工作区；总仓库外面的照旧认当前目录', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'vibecut-cwd-')), repo = path.join(top, '总目录'), chat = path.join(repo, 'chats', '自媒体'), video = path.join(chat, 'videos', '一条'), other = path.join(top, '别处');
  try {
    for (const d of [path.join(video, 'project', '.cache'), path.join(video, 'sources'), path.join(repo, 'project'), path.join(other, 'project'), path.join(video, '.catbox'), path.join(chat, '.catbox')]) await mkdir(d, { recursive: true });
    await writeFile(path.join(chat, '.catbox', 'chat.json'), JSON.stringify({ template: 'media' })); await writeFile(path.join(video, '.catbox', 'chat.json'), JSON.stringify({ template: 'vibecut' }));
    for (const cwd of [repo, chat, path.dirname(video), video, path.join(video, 'project'), path.join(video, 'project', '.cache')]) assert.equal(pickRoot(cwd, repo), chat, cwd);
    assert.equal(pickRoot(other, repo), other); assert.equal(pickRoot(top, repo), chat, '外面不像工作区的，用总仓库的');
    assert.equal(pickRoot(video, ''), video, '不在 CatBox 里：照旧认当前目录');
    // 有两段自媒体对话的，认自己所在的那段
    const second = path.join(repo, 'chats', '自媒体二'); await mkdir(path.join(second, '.catbox'), { recursive: true }); await mkdir(path.join(second, 'videos', '甲', 'project'), { recursive: true }); await writeFile(path.join(second, '.catbox', 'chat.json'), JSON.stringify({ template: 'media' }));
    assert.equal(pickRoot(path.join(second, 'videos', '甲'), repo), second);
  } finally { await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
});
