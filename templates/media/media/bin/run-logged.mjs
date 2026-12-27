#!/usr/bin/env node
// 跑一个服务，它的输出一行一条写进自媒体数据库（app_logs，只留 14 天）：node bin/run-logged.mjs <来源> <入口.mjs> [参数…]
// 标准输出记 info、标准错误记 error，攒三秒写一次；同时照原样转给自己的输出（平台的日志文件照常有）。
// 一个进程管写日志（以前是 zsh 加两个写日志的 node）。服务和它在同一个进程组，平台收组就一起收；收到退出信号转给服务，等服务退了写完再走。
import { spawn } from 'node:child_process';
import { ingest } from '../common/db.mjs';

const [source = 'server', entry, ...args] = process.argv.slice(2);
if (!entry) { console.error('用法：run-logged.mjs <来源> <入口.mjs> [参数…]'); process.exit(2); }
const KEEP = 5000;
let queue = [], busy = null;
const rest = { info: '', error: '' };

function take(level, text, at = new Date().toISOString()) {
  const lines = (rest[level] + text).split('\n');
  rest[level] = lines.pop();
  for (const line of lines) if (line.trim()) queue.push({ record_type: 'log', source, level, message: line, logged_at: at });
  if (queue.length > KEEP) queue = queue.slice(-KEEP);
}
function flush() {
  if (busy || !queue.length) return busy;
  const batch = queue; queue = [];
  busy = ingest(batch).catch(() => { queue = [...batch, ...queue].slice(-KEEP); }).finally(() => { busy = null; });
  return busy;
}

const child = spawn(process.execPath, [entry, ...args], { stdio: ['inherit', 'pipe', 'pipe'], windowsHide: true, env: process.env });
child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8');
child.stdout.on('data', t => { process.stdout.write(t); take('info', t); });
child.stderr.on('data', t => { process.stderr.write(t); take('error', t); });
const timer = setInterval(flush, 3000);
for (const sig of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(sig, () => { try { child.kill(sig); } catch { /* 已经退了 */ } });
// 退出时管道里的输出可能还没读完（崩溃报错就在最后）；服务自己起的进程占着管道不放的，最多再等两秒
const drained = new Promise(r => child.once('close', r));
child.on('exit', async (code, signal) => {
  await Promise.race([drained, new Promise(r => setTimeout(r, 2000))]);
  clearInterval(timer);
  for (const level of ['info', 'error']) if (rest[level].trim()) take(level, '\n');
  for (let i = 0; i < 3 && (queue.length || busy); i++) { await busy; await flush(); }
  process.exit(code ?? (signal ? 1 : 0));
});
