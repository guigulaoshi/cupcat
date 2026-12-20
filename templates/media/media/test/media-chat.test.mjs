// 主目录怎么找：在总仓库 chats/ 下按模板找用自媒体模板的对话，不认目录名
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { findMediaChat } from '../common/media-chat.mjs';

test('在 chats/ 下按模板找自媒体对话：不看目录名，先找浅的，藏起来的（.开头）不算', () => {
  const top = mkdtempSync(path.join(tmpdir(), 'media-chat-'));
  const chat = (rel, template) => { const d = path.join(top, rel, '.catbox'); mkdirSync(d, { recursive: true }); writeFileSync(path.join(d, 'chat.json'), JSON.stringify({ id: path.basename(rel), template })); };
  try {
    assert.equal(findMediaChat(top), '', '没有就给空');
    chat('甲', 'life');
    chat('.catbox/trash/旧的', 'media');
    assert.equal(findMediaChat(top), '', '归档里的不算');
    chat('乙/丙', 'media');
    assert.equal(findMediaChat(top), path.join(top, '乙', '丙'), '下级里的也找得到');
    chat('丁', 'media');
    assert.equal(findMediaChat(top), path.join(top, '丁'), '浅的先');
    assert.equal(findMediaChat(path.join(top, 'nope')), '');
  } finally { rmSync(top, { recursive: true, force: true }); }
});
