import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,symlink} from 'node:fs/promises';
import {join,dirname} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {execFileSync} from 'node:child_process';

// 独立仓库装进 CatBox 时 templates/vibecut 是符号链接：经链接调用命令行也要照常跑，不能静默什么都不做
test('剪辑命令行经符号链接调用照常执行',async()=>{
 const temp=await mkdtemp(join(tmpdir(),'vibecut-link-')),app=dirname(dirname(fileURLToPath(import.meta.url)));
 try{
  await symlink(app,join(temp,'vibecut'));
  let out='';
  try{out=execFileSync(process.execPath,[join(temp,'vibecut/engine/tools/cli.mjs')],{encoding:'utf8',stdio:'pipe'});}catch(e){out=`${e.stdout||''}${e.stderr||''}`;}
  assert.match(out,/用法/);
  // 功能检查同理：经链接调用要真的列出功能
  out=execFileSync(process.execPath,[join(temp,'vibecut/features/check.mjs'),'--list'],{encoding:'utf8',stdio:'pipe'});
  assert.ok(out.trim().length>0,'功能清单不该是空的');
 }finally{await rm(temp,{recursive:true,force:true});}
});
