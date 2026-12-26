import {readFileSync,existsSync,mkdirSync,writeFileSync,realpathSync,statSync,readdirSync} from 'node:fs';
import {resolve,join,dirname,isAbsolute} from 'node:path';
import {homedir} from 'node:os';
import {fileURLToPath} from 'node:url';

export const appRoot=dirname(dirname(fileURLToPath(import.meta.url)));
export const validProjectFolder=value=>typeof value==='string'&&/^[\p{L}\p{N}][\p{L}\p{N}_-]{0,95}$/u.test(value);
const expand=(value,base)=>resolve(base,value==='~'?homedir():value.startsWith('~/')?join(homedir(),value.slice(2)):value);
export function loadConfig({app=appRoot,path=process.env.AI_CUT_CONFIG}={}) {
 const file=path?resolve(path):join(app,'config','local.json');
 let data={};
 if(existsSync(file))data=JSON.parse(readFileSync(file,'utf8'));
 else if(path)throw new Error('配置文件不存在：'+file);
 if(data.version!==undefined&&data.version!==1)throw new Error('不支持的配置版本');
 const result={file,dataDir:expand(data.data_dir||'~/.ai-cut',app),projectsRoot:data.projects_root?expand(data.projects_root,app):null,reviewSurface:data.review_surface||'sidebar',contextPacks:(data.context_packs||[]).map(p=>expand(p,app))};
 for(const [key,fallback] of Object.entries({sources_dir:'sources',drafts_dir:'drafts',final_dir:'final',project_dir:'project'})){
  const value=data[key]||fallback;
  if(typeof value!=='string'||isAbsolute(value)||value==='.'||value==='..'||/[\\/]/.test(value))throw new Error('项目子目录必须是单个目录名：'+key);
  result[key]=value;
 }
 if(new Set(['sources_dir','drafts_dir','final_dir','project_dir'].map(k=>result[k])).size!==4)throw new Error('项目子目录不能重叠');
 return result;
}
export function configureLayout(root,config){
 if(!config.projectsRoot)return;
 const desired={version:1,projectsRoot:config.projectsRoot,sources_dir:config.sources_dir,drafts_dir:config.drafts_dir,final_dir:config.final_dir,project_dir:config.project_dir};
 const file=join(root,'layout.json');
 if(existsSync(file)){
  const old=JSON.parse(readFileSync(file,'utf8'));
  const samePath=(a,b)=>{if(resolve(a)===resolve(b))return true;if(!existsSync(a)||!existsSync(b))return false;const x=statSync(a),y=statSync(b);return (x.ino!==0&&x.dev===y.dev&&x.ino===y.ino)||realpathSync.native(a)===realpathSync.native(b);};
  if(Object.keys(desired).some(k=>k==='projectsRoot'?!samePath(old[k],desired[k]):old[k]!==desired[k]))throw new Error('工作区已绑定其他项目目录。请先迁移已有文件，或选择新的 data_dir；不会自动搬动媒体。');
  return;
 }
 mkdirSync(root,{recursive:true});writeFileSync(file,JSON.stringify(desired,null,2)+'\n',{mode:0o600});
}
export function projectPaths(root,id){
 const file=join(root,'layout.json');if(!existsSync(file))return null;
 if(!/^[a-zA-Z0-9_-]+$/.test(id))throw new Error('无效项目 ID');
 const layout=JSON.parse(readFileSync(file,'utf8')),base=layout.locations?.[id]||join(layout.projectsRoot,layout.folders?.[id]||id);
 return {base,sources:join(base,layout.sources_dir),drafts:join(base,layout.drafts_dir),final:join(base,layout.final_dir),project:join(base,layout.project_dir)};
}
export const mediaDir=(root,id)=>projectPaths(root,id)?.sources||join(root,'media',id);
export const exportDir=(root,id)=>projectPaths(root,id)?.drafts||join(root,'exports',id);
export const workDir=(root,id,job)=>projectPaths(root,id)?join(projectPaths(root,id).project,'.cache','work',job):join(root,'work',job);
export function initializeProject(root,id,name,folder,{projectsRoot}={}){
 if(folder&&!validProjectFolder(folder))throw new Error('项目目录名只能包含中文、字母、数字、连字符和下划线');
 const file=join(root,'layout.json');let layout;
 if(existsSync(file))layout=JSON.parse(readFileSync(file,'utf8'));
 else if(projectsRoot)layout={version:1,projectsRoot,sources_dir:'sources',drafts_dir:'drafts',final_dir:'final',project_dir:'project'};
 else{if(folder)throw new Error('请先配置视频项目目录');return;}
 // 没给目录名就用项目名（中文命名）；名字当不了目录名才用编号
 if(!folder&&validProjectFolder(String(name||'')))folder=String(name);
 const base=resolve(projectsRoot||layout.projectsRoot,folder||id);
 if(!layout.locations?.[id]){
  const bindings=new Set([...Object.keys(layout.folders||{}),...Object.keys(layout.locations||{})]);
  if([...bindings].some(key=>key!==id&&resolve(layout.locations?.[key]||join(layout.projectsRoot,layout.folders?.[key]||key))===base)||existsSync(join(base,layout.project_dir,'identity.json')))throw new Error('这个项目目录已有绑定，请打开原项目');
  // 和项目同名、还没被哪个工程占用的目录（比如自媒体「新开」建的、素材已经放进去的）：直接用它，只补缺的子目录，已有文件不动
  if(existsSync(base)&&readdirSync(base).length&&folder!==String(name||''))throw new Error('这个项目目录已有文件，请选择未使用的目录，已有素材不会覆盖');
  if(folder)layout.folders={...layout.folders,[id]:folder};
  layout.locations={...layout.locations,[id]:base};mkdirSync(root,{recursive:true});writeFileSync(file,JSON.stringify(layout,null,2)+'\n',{mode:0o600});
 }
 const paths=projectPaths(root,id);
 for(const path of [paths.sources,paths.drafts,paths.final,paths.project])mkdirSync(path,{recursive:true});
 writeFileSync(join(paths.project,'identity.json'),JSON.stringify({id,name},null,2)+'\n');
}
