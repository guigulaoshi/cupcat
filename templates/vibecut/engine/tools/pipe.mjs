// 预读的子进程可能在轮到它之前退出。先挂上读取端，避免 Node 收进程时把尚未读取的输出排空。
export function readPipe(stdout) {
  const chunks = stdout[Symbol.asyncIterator]();
  let first = chunks.next();
  first.catch(() => {});
  return () => {
    if (!first) return chunks.next();
    const pending = first;
    first = null;
    return pending;
  };
}
