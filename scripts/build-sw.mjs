import {readdir,readFile,writeFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
async function walk(dir){const files=[];for(const e of await readdir(dir,{withFileTypes:true})){const p=dir+'/'+e.name;if(e.isDirectory())files.push(...await walk(p));else if(e.name!=='sw.js')files.push(p);}return files;}
// 给哪个打包结果生成清单：默认 dist；单机上线版是 dist-solo（npm run build:solo）
const DIR=process.argv[2]??'dist',CUT=DIR.length+1;
const all=await walk(DIR);
// 包里除了声音和地图（用到时才缓存）都进离线缓存；说明文字（.txt / .md）不进
const required=path=>!path.startsWith('assets/audio/')&&!path.startsWith('assets/maps/')&&!path.endsWith('.txt')&&!path.endsWith('.md');
const files=all.filter(f=>required(f.slice(CUT)));
const hash=createHash('sha256');hash.update('houdao-runtime-cache-v1');let bytes=0;
for(const f of files){const b=await readFile(f);hash.update(f);hash.update(b);bytes+=b.byteLength;}
// Maps load on demand, but their contents still invalidate the runtime cache.
for(const f of all.filter(f=>f.startsWith(DIR+'/assets/maps/')).sort()){hash.update(f);hash.update(await readFile(f));}
const version='houdao-'+hash.digest('hex').slice(0,12),urls=files.map(f=>'./'+f.slice(CUT));
await writeFile(DIR+'/sw.js',`const CACHE=${JSON.stringify(version)};const FILES=${JSON.stringify(urls)};
self.addEventListener('install',event=>event.waitUntil(caches.open(CACHE).then(c=>c.addAll(FILES.map(url=>new Request(new URL(url,self.registration.scope),{cache:'reload'})))).then(()=>self.skipWaiting())));
self.addEventListener('activate',event=>event.waitUntil(Promise.all([caches.keys().then(keys=>Promise.all(keys.filter(k=>k.startsWith('houdao-')&&k!==CACHE).map(k=>caches.delete(k)))),self.clients.claim()])));
self.addEventListener('message',event=>{if(event.data==='CACHE_STATUS')event.ports[0]?.postMessage({ready:true,version:CACHE});});
self.addEventListener('fetch',event=>{
 const url=new URL(event.request.url);if(event.request.method!=='GET'||url.origin!==self.location.origin||!url.href.startsWith(self.registration.scope))return;
 const path=url.pathname.slice(new URL(self.registration.scope).pathname.length);
 // Requests outside the runtime asset list (including APIs) bypass this cache.
 if(!FILES.includes('./'+path)&&!path.startsWith('assets/audio/')&&!path.startsWith('assets/maps/')&&event.request.mode!=='navigate')return;
 event.respondWith(caches.open(CACHE).then(async c=>{
  if(event.request.mode==='navigate'){
   // Online entrypoints revalidate. Keep the cached release graph intact for
   // offline use until the next worker has downloaded its entire release.
   try{const response=await fetch(event.request,{cache:'no-cache'});if(response.ok)return response;}catch{}
   return await c.match('./index.html',{ignoreVary:true})||Response.error();
  }
  // Version queries bypass a previous worker's exact-URL cache while this
  // release resolves them against its own fully downloaded asset graph.
  const hit=await c.match(event.request,{ignoreVary:true,ignoreSearch:true});
  if(hit)return hit;const response=await fetch(event.request);
  if(response.ok&&(path.startsWith('assets/audio/')||path.startsWith('assets/maps/')))try{await c.put(event.request,response.clone());}catch{}
  return response;
 }));
});
`);
console.log('Offline runtime cache:',version,files.length,'files',bytes,'bytes');
