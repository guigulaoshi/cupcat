#!/usr/bin/env node
// 剪辑后台功能注册表检查器。任何 Agent 都可以直接运行：
//   node templates/vibecut/features/check.mjs --list            列出全部功能
//   node templates/vibecut/features/check.mjs show ID           打印某功能完整条目（占位符已展开）
//   node templates/vibecut/features/check.mjs [ID ...]          检查依赖与 --check（不给 ID 则全部）
//   选项：--json 机器可读输出；--deep 对所有模型核验 sha256 并运行 deepCommand
// 只读：不安装、不下载、不改工程。退出码 0=全部就绪，1=有缺失或失败，2=用法错误。
import {readFileSync,existsSync,statSync,createReadStream} from 'node:fs';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {delimiter,dirname,join,resolve} from 'node:path';
import {homedir} from 'node:os';
import {command,python,which as findOnPath} from '../engine/tools/portable.mjs';
import {fileURLToPath} from 'node:url';
import { realpathSync } from 'node:fs';
import {catboxRoot,toolPath} from '../engine/tools/tool-dirs.mjs';
import {forMachine} from '../engine/tools/models.mjs';
import {findMainRoot,mediaChat} from '../engine/core/root.mjs';

const here=dirname(fileURLToPath(import.meta.url));
const repo=resolve(here,'../../..');
const registryFile=join(here,'registry.json');
const HASH_LIMIT=300*1024*1024; // 不加 --deep 时只对 300MB 以下模型算哈希，大模型核对大小

function findWorkspace(){
 if(process.env.VIBECUT_WORKSPACE)return resolve(process.env.VIBECUT_WORKSPACE);
 // CatBox 里旧布局的工具在用自媒体模板的那段对话里（跟剪辑后台、插件找的是同一处），不管在哪个目录下跑
 const cb=catboxRoot(),chat=cb&&mediaChat(join(cb,'chats'));
 if(chat&&existsSync(join(chat,'.local/audio-tools')))return chat;
 // 以 .local/audio-tools 为标志（worktree 里只有入库的 .local/ai-cut/preferences.json）
 for(let d=repo;;d=dirname(d)){if(existsSync(join(d,'.local/audio-tools')))return d;if(dirname(d)===d)break;}
 // 找不到就和剪辑后台同一个工作区（CatBox 里是用自媒体模板的那段对话）
 return resolve(findMainRoot());
}
const workspace=findWorkspace();
// git worktree 里 .git 是个文件（主目录里是目录）
const inWorktree=existsSync(join(repo,'.git'))&&statSync(join(repo,'.git')).isFile();
// ${tool:名/路径}：CatBox 里认总目录 tools/<名>/，没有再看工作区的旧目录
const toolWorkspaces=[workspace];
const expand=v=>typeof v==='string'?v.replace(/\$\{tool:([^}]+)\}/g,(_,rel)=>toolPath(rel,{workspaces:toolWorkspaces})).replaceAll('${repo}',repo).replaceAll('${workspace}',workspace).replaceAll('${home}',homedir()):Array.isArray(v)?v.map(expand):v&&typeof v==='object'?Object.fromEntries(Object.entries(v).map(([k,x])=>[k,expand(x)])):v;

export function loadRegistry(){
 const reg=JSON.parse(readFileSync(registryFile,'utf8'));
 const ids=new Set();
 for(const f of reg.features){
  for(const k of ['id','name','category','status','purpose','when','entry'])if(f[k]===undefined)throw new Error(`功能 ${f.id||'?'} 缺少字段 ${k}`);
  if(!reg.statusMeaning[f.status])throw new Error(`功能 ${f.id} 的 status 未定义：${f.status}`);
  if(ids.has(f.id))throw new Error(`功能 id 重复：${f.id}`);ids.add(f.id);
 }
 for(const f of reg.features)for(const d of f.dependencies||[])if(d.kind==='feature'&&!ids.has(d.ref))throw new Error(`功能 ${f.id} 引用了不存在的功能 ${d.ref}`);
 return reg;
}

const sha256=file=>new Promise((ok,fail)=>{const h=createHash('sha256');createReadStream(file).on('data',b=>h.update(b)).on('end',()=>ok(h.digest('hex'))).on('error',fail);});
// 清单里写的 python3 / python 照这台机器换成兼容层给的 Python（Windows 上没有 python3），npm 这类 .cmd 经兼容层起
const program=argv=>/^python3?$/.test(argv[0])?[...python(),...argv.slice(1)]:argv;
export function which(cmd){if(cmd.includes('/')||cmd.includes('\\'))return existsSync(cmd)?cmd:null;return findOnPath(program([cmd])[0])||null;}
function run(argv,cwd,timeoutSeconds=60){
 const [p0,...rest]=program(argv),[file,args]=command(p0,rest);
 const r=spawnSync(file,args,{cwd,encoding:'utf8',timeout:timeoutSeconds*1000,maxBuffer:4*1024*1024,env:{...process.env,PYTHONDONTWRITEBYTECODE:'1'}});
 const out=((r.stdout||'')+(r.stderr||'')).trim();
 return {ok:r.status===0,code:r.status,error:r.error?.message,tail:out.split('\n').slice(-4).join('\n')};
}

// 依赖写 model 的：位置、大小、sha256 照模型清单里这台电脑那一份（各系统的文件不一样）
const modelList=JSON.parse(readFileSync(join(here,'../engine/models.json'),'utf8'));
function fromModels(d){
 if(!d.model)return d;
 const m=modelList.find(x=>x.id===d.model),b=m&&forMachine(m);
 if(!b)return {...d,none:`模型清单里没有 ${d.model}`};
 if(b.unsupported)return {...d,none:`没有这台电脑（${b.unsupported}）能用的版本`};
 return {...d,path:toolPath(b.tool,{workspaces:toolWorkspaces}),sha256:b.sha256,sizeBytes:b.size};
}
// 一个功能靠的东西，只看在不在（不算哈希、不跑 --check，设置页列功能用）：[{ name, en, license, licenseEn, size, sha256, model, here }]，here 是 null 表示看不出来。
// 依赖别的功能的换成那个功能靠的；optional 的是这个功能的别的用法才要的、with 的是跟着别的一起装的，不算
export function depsOf(id,seen=new Set()){
 const raw=registryOnce().features.find(f=>f.id===id);if(!raw)throw new Error(`功能清单里没有 ${id}`);
 seen.add(id);
 return (raw.dependencies||[]).filter(d=>!d.optional&&!d.with).flatMap(d=>{
  if(d.kind==='feature')return seen.has(d.ref)?[]:depsOf(d.ref,seen);
  const x=fromModels(expand(d));
  const here=x.none?false:x.kind==='command'?!!which(x.command):x.path?existsSync(x.path)&&(!x.sizeBytes||statSync(x.path).size===x.sizeBytes):null;
  return [{name:x.name,en:x.en||'',license:x.license||'',licenseEn:x.licenseEn||'',size:x.sizeBytes||x.aboutBytes||0,sha256:x.sha256||'',model:x.model||'',here}];
 });
}
let registry;const registryOnce=()=>registry||=loadRegistry();
async function checkFeature(raw,{deep}){
 const f=expand(raw),items=[];
 for(const d of (f.dependencies||[]).map(fromModels)){
  if(d.none){items.push({dep:d.name,ok:false,detail:d.none});continue;}
  if(d.kind==='command'){
   const p=which(d.command);
   if(!p){items.push({dep:d.name,ok:false,detail:`找不到命令 ${d.command}`});continue;}
   let detail=p;
   if(d.versionArgs){const r=run([p,...d.versionArgs],repo,20);detail+=' · '+(r.tail.split('\n').find(Boolean)||'').slice(0,80);}
   items.push({dep:d.name,ok:true,detail});
  }else if(d.path&&['model','python-venv','path'].includes(d.kind)){
   if(!existsSync(d.path)){items.push({dep:d.name,ok:false,detail:`缺少 ${d.path}`});continue;}
   const st=statSync(d.path);
   if(d.sizeBytes&&st.size!==d.sizeBytes){items.push({dep:d.name,ok:false,detail:`大小不符：${st.size} ≠ ${d.sizeBytes}`});continue;}
   if(d.sha256&&(deep||st.size<=HASH_LIMIT)){const h=await sha256(d.path);items.push({dep:d.name,ok:h===d.sha256,detail:h===d.sha256?'sha256 一致':`sha256 不符：${h}`});continue;}
   items.push({dep:d.name,ok:true,detail:d.sha256?'存在，大小一致（大文件未算哈希，--deep 核验）':'存在'});
  }
 }
 const cmds=[];
 if(f.check?.command)cmds.push(f.check);
 if(deep&&f.check?.deepCommand)cmds.push({command:f.check.deepCommand,timeoutSeconds:600});
 for(const c of cmds){
  const r=run(c.command,c.cwd?resolve(repo,c.cwd):repo,c.timeoutSeconds||60);
  items.push({dep:'check: '+c.command.join(' ').replace(workspace,'${workspace}'),ok:r.ok,detail:r.ok?(r.tail.split('\n').pop()||'退出码 0').slice(0,160):`退出码 ${r.code}${r.error?' '+r.error:''}\n${r.tail}`});
 }
 if(inWorktree&&items.some(i=>!i.ok&&/node_modules|ERR_MODULE_NOT_FOUND/.test(i.detail)))items.push({dep:'提示',ok:false,detail:`当前在 git worktree（${repo}）里运行，npm 依赖只装在主目录；服务类功能请在 ${workspace} 下检查，或在本目录 npm ci`});
 const ok=items.every(i=>i.ok);
 return {id:f.id,name:f.name,status:f.status,ok,checked:items.length>0,items};
}

async function main(){
 const args=process.argv.slice(2),flags=new Set(args.filter(a=>a.startsWith('--'))),rest=args.filter(a=>!a.startsWith('--'));
 for(const x of flags)if(!['--list','--json','--deep','--help'].includes(x)){console.error('未知选项 '+x);return 2;}
 if(flags.has('--help')){console.log(readFileSync(fileURLToPath(import.meta.url),'utf8').split('\n').slice(1,7).map(l=>l.replace(/^\/\/ ?/,'')).join('\n'));return 0;}
 const reg=loadRegistry();
 if(flags.has('--list')){
  if(flags.has('--json')){console.log(JSON.stringify(reg.features.map(f=>({id:f.id,name:f.name,category:f.category,status:f.status,when:f.when})),null,2));return 0;}
  for(const f of reg.features)console.log(`${f.id.padEnd(30)} ${f.status.padEnd(12)} ${f.name}`);
  console.log(`\n共 ${reg.features.length} 个功能。workspace=${workspace}`);return 0;
 }
 if(rest[0]==='show'){
  const f=reg.features.find(x=>x.id===rest[1]);if(!f){console.error('没有这个功能：'+rest[1]);return 2;}
  console.log(JSON.stringify(expand(f),null,2));return 0;
 }
 const unknown=rest.filter(id=>!reg.features.some(f=>f.id===id));if(unknown.length){console.error('没有这些功能：'+unknown.join(', '));return 2;}
 const targets=rest.length?reg.features.filter(f=>rest.includes(f.id)):reg.features;
 const results=[];for(const f of targets)results.push(await checkFeature(f,{deep:flags.has('--deep')}));
 if(flags.has('--json'))console.log(JSON.stringify({workspace,repo,results},null,2));
 else{
  for(const r of results){
   console.log(`${r.ok?(r.checked?'✓':'·'):'✗'} ${r.id}（${r.name}，${r.status}）${r.checked?'':'— 无可自动检查的依赖，按 docs 使用'}`);
   for(const i of r.items)console.log(`    ${i.ok?'ok ':'ERR'} ${i.dep}：${i.detail.replaceAll('\n','\n        ')}`);
  }
  const bad=results.filter(r=>!r.ok);console.log(bad.length?`\n${bad.length} 个功能未就绪：${bad.map(r=>r.id).join(', ')}`:`\n全部 ${results.length} 个功能检查通过。`);
 }
 return results.every(r=>r.ok)?0:1;
}

if(process.argv[1]&&realpathSync(process.argv[1]) ===fileURLToPath(import.meta.url))process.exitCode=await main().catch(e=>{console.error(e.message);return 2;});
