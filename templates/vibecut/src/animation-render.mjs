import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {readFile,mkdir,realpath,stat} from 'node:fs/promises';
import {join,resolve,sep} from 'node:path';
import {tmpdir} from 'node:os';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
import {findChrome} from '../engine/tools/chrome.mjs';
import {dropWork,sweep,workDir} from '../engine/tools/plugins.mjs';
const delay=ms=>new Promise(r=>setTimeout(r,ms));
export async function renderAnimation({projectDir,clip,start,duration,fps,width,height,output,signal,progress=()=>{}}){
 const spec=clip.aiCutAnimation;
 if(spec?.version!==1||typeof spec.html!=='string'||typeof spec.scene!=='string')throw Error('动画缺少可重建源文件');
 const root=await realpath(projectDir),html=await realpath(resolve(root,spec.html));
 if(!html.startsWith(root+sep)||!html.endsWith('.html'))throw Error('动画源必须位于本项目内');
 if(createHash('sha256').update(await readFile(html)).digest('hex')!==spec.sha256)throw Error('动画源已改变，请在聊天中更新绑定后重试');
 const frames=Math.round(duration*fps);
 if(frames<1||frames>18000)throw Error('动画长度超出单次重建范围');
 await sweep(tmpdir(),'vibecut-animation-');
 const profile=workDir(join(tmpdir(),'vibecut-animation-'));
 const chrome=process.env.AICUT_CHROME || findChrome() || 'google-chrome';
 let browser,ff,socket,stderr='',browserError;
 const abort=()=>{ff?.kill();browser?.kill();socket?.close();};
 signal?.addEventListener('abort',abort,{once:true});
 try {
  if(signal?.aborted)throw Error('已取消');
  browser=spawn(chrome,['--headless=new','--use-mock-keychain','--remote-debugging-port=0','--remote-debugging-address=127.0.0.1','--user-data-dir='+profile,'--no-first-run','--no-default-browser-check','--disable-background-networking','--allow-file-access-from-files','about:blank'],{stdio:'ignore',windowsHide:true});
  browser.on('error',e=>browserError=e);
  let port;
  for(let n=0;n<450&&!port&&browser.exitCode===null;n++){if(browserError)throw browserError;if(signal?.aborted)throw Error('已取消');try{port=Number((await readFile(join(profile,'DevToolsActivePort'),'utf8')).split('\n')[0]);}catch{await delay(100);}}
  if(!port)throw Error('动画渲染器未启动');
  const pages=await (await fetch(`http://127.0.0.1:${port}/json`,{signal})).json();
  socket=new WebSocket(pages.find(p=>p.type==='page').webSocketDebuggerUrl);
  await new Promise((r,j)=>{socket.addEventListener('open',r,{once:true});socket.addEventListener('error',j,{once:true});});
  const pending=new Map();let id=0;
  socket.addEventListener('message',event=>{const m=JSON.parse(event.data),p=pending.get(m.id);if(p){pending.delete(m.id);clearTimeout(p.timer);m.error?p.reject(Error(m.error.message)):p.resolve(m.result);}});
  socket.addEventListener('close',()=>{for(const p of pending.values()){clearTimeout(p.timer);p.reject(Error('动画渲染连接已关闭'));}pending.clear();});
  const call=(method,params={})=>new Promise((resolve,reject)=>{const n=++id,timer=setTimeout(()=>{pending.delete(n);reject(Error('动画帧渲染超时'));},30000);pending.set(n,{resolve,reject,timer});socket.send(JSON.stringify({id:n,method,params}));});
  const evaluate=async expression=>{const r=await call('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);return r.result.value;};
  await call('Network.enable');await call('Network.setBlockedURLs',{urls:['http://*','https://*']});
  await call('Page.navigate',{url:pathToFileURL(html).href});
  let ready=false;for(let n=0;n<100&&!ready;n++){ready=await evaluate("typeof window.renderAnimationFrame==='function'");if(!ready)await delay(100);}
  if(!ready)throw Error('动画源未提供逐帧重编排接口');
  await mkdir(resolve(output,'..'),{recursive:true});
  ff=spawn(process.env.AICUT_FFMPEG||'ffmpeg',['-v','error','-y','-framerate',String(fps),'-f','image2pipe','-c:v','png','-i','-','-frames:v',String(frames),'-an','-c:v','libvpx-vp9','-pix_fmt','yuva420p','-b:v','0','-crf','25','-deadline','good','-cpu-used','5','-row-mt','1','-auto-alt-ref','0',output],{stdio:['pipe','ignore','pipe']});
  ff.stderr.setEncoding('utf8');ff.stderr.on('data',b=>stderr=(stderr+b).slice(-1500));ff.stdin.on('error',()=>{});
  const done=once(ff,'close');done.catch(()=>{});
  for(let frame=0;frame<frames;frame++){
   if(signal?.aborted)throw Error('已取消');
   const request={scene:spec.scene,start,duration,fps,frame,width,height,originalStart:spec.originalStart,originalDuration:spec.originalDuration};
   const png=await evaluate(`window.renderAnimationFrame(${JSON.stringify(request)})`);
   if(typeof png!=='string'||!png.startsWith('data:image/png;base64,'))throw Error('动画源没有返回有效帧');
   // ffmpeg 中途退了就不会再有 drain：一起等它退出，别永远挂着
   if(!ff.stdin.write(Buffer.from(png.split(',')[1],'base64')))await Promise.race([once(ff.stdin,'drain').catch(()=>{}),done]);
   if(ff.exitCode!==null||ff.stdin.destroyed)break;
   if(frame%30===0)progress(`正在重新编排动画 · ${Math.round(frame/frames*100)}%`);
  }
  ff.stdin.end();if((await done)[0]!==0)throw Error('动画编码失败：'+stderr);
  if(!(await stat(output)).size)throw Error('动画输出为空');
  return output;
 }finally{signal?.removeEventListener('abort',abort);abort();await delay(100);await dropWork(profile);}
}
