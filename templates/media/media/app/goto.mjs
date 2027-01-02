// 页面说「带我去那一页」时，算出是 CatBox 里哪段对话的哪个页签：剪辑去那支视频的对话，直播、直播记录和直播的设置去自媒体下面的「直播」对话，数据和自媒体的设置在自媒体自己这段。
const LIVE = new Set(['desktop']);

// nodes 是 CatBox 的对话树（/api/tree 的 nodes），self 是自媒体对话的编号；去不了的回 null
export function whereTo(nodes, self, message) {
  const mode = message?.mode, item = typeof message?.item === 'string' ? message.item : '';
  if (mode === 'edit' && item.startsWith('p:')) {
    // 下级视频（p:父/子）挂在父视频下面，不直接挂在自媒体下面
    const n = nodes.find(x => x.id.startsWith(`${self}.`) && x.dir.endsWith(`/videos/${item.slice(2)}`));
    if (n) return { id: n.id, tab: '剪辑' };
  }
  const liveNode = nodes.find(x => x.parent === self && x.template === 'live') || null;
  const live = LIVE.has(mode) ? liveNode : null;
  if (message?.open === 'settings' && (mode === 'accounts' || LIVE.has(mode))) return { id: live ? live.id : self, tab: '设置' };
  if (mode === 'accounts') return { id: self, tab: '数据' };
  if (mode === 'lives') {
    if (message?.open === 'settings') return { id: liveNode ? liveNode.id : self, tab: '设置' };
    return liveNode ? { id: liveNode.id, tab: '直播记录' } : null;
  }
  if (live) return { id: live.id, tab: '直播', liveTab: mode };
  return null;
}
