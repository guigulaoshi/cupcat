// 防休眠开关：want 为真时挂一个 prevent-app-suspension，变假时摘掉；同一个状态重复给不重复挂
// psb 是 Electron 的 powerSaveBlocker（测试里换成假的）；off() 为真时只记状态不真挂（跑测试时）
export function createAwake(psb, off = () => false) {
  let id = null;
  return want => {
    if (want && id == null && !off()) id = psb.start('prevent-app-suspension');
    else if (!want && id != null) { psb.stop(id); id = null; }
    return id != null;
  };
}
