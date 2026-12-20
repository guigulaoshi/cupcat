// 读写本机的小 JSON 文件：读不了就给默认值；写的时候先写临时文件再改名，写到一半断电不会留下半截文件。
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';

export async function readJson(file, fallback) {
  try { return JSON.parse(await readFile(file, 'utf8')); } catch { return fallback; }
}

export async function writeJson(file, value, { mode = 0o600 } = {}) {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(`${file}.tmp`, JSON.stringify(value), { mode });
  await rename(`${file}.tmp`, file);
}
