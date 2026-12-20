// 部分之间说话的地方：一个部分把给别人用的事登记成接口（provide），别的部分按名字调（call）；出了事发事件（emit），关心的部分自己听（on）。
// 直播、剪辑、管理三个部分互相不引对方的模块，只经过这里。
export function createBus({ log = text => console.error(text) } = {}) {
  const provided = new Map(), listeners = new Map();
  return {
    provide(name, fn) {
      if (provided.has(name)) throw new Error(`接口重名：${name}`);
      provided.set(name, fn);
    },
    async call(name, ...args) {
      const fn = provided.get(name);
      if (!fn) throw new Error(`没有登记这个接口：${name}`);
      return fn(...args);
    },
    on(event, fn) {
      if (!listeners.has(event)) listeners.set(event, []);
      listeners.get(event).push(fn);
    },
    // 听的那边出错只记一笔，不连累发事件的这边
    emit(event, data) {
      for (const fn of listeners.get(event) || []) {
        try { Promise.resolve(fn(data)).catch(e => log(`${event} 出错：${e.message}`)); }
        catch (e) { log(`${event} 出错：${e.message}`); }
      }
    },
    names: () => [...provided.keys()],
  };
}
