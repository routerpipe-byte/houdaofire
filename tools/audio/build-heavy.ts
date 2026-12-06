// 重的那几个声音（狙击枪、手雷、炸弹、狙击命中）是用仓库里别的干净声音加工出来的，这个脚本就是全部做法。
// 原料：rifle-shot / shotgun-shot / grenade-explosion（Michel Baradari，OpenGameArt，CC BY 3.0，见 CREDITS.md）
//       和 body-hit-1-v1（本项目自己合成的）。没有用任何别的录音。
// 用法（在仓库根目录）：npx tsx tools/audio/build-heavy.ts      会重写 public/assets/audio 下的 7 个文件和 manifest.json 里对应的条目。
// 结果是确定的：同样的原料跑出来字节相同。改了以后跑 npx tsx --test tests/combatAudio.test.ts。
import {readFileSync,writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {enhanceSniperShot} from '../../src/render/combatSoundDesign';

const RATE=32000,ROOT='public/assets/audio',TAU=Math.PI*2;
function read(name:string):Float32Array {
 const b=readFileSync(`${ROOT}/${name}.wav`),from=b.readUInt32LE(24);
 if(b.readUInt16LE(22)!==1||b.readUInt16LE(34)!==16)throw Error(name+': 要单声道 16 位');
 const data=Float32Array.from({length:(b.length-44)>>1},(_,i)=>b.readInt16LE(44+i*2)/32768);
 return from===RATE?data:stretch(data,RATE/from);
}
/** 线性插值改时长：factor>1 变长（同时音调变低）。 */
function stretch(data:Float32Array,factor:number):Float32Array {
 const out=new Float32Array(Math.floor(data.length*factor));
 for(let i=0;i<out.length;i++){const p=i/factor,k=Math.floor(p),f=p-k;out[i]=data[k]*(1-f)+(data[Math.min(k+1,data.length-1)])*f;}
 return out;
}
function lowpass(data:Float32Array,hz:number):Float32Array {let y=0;const a=1-Math.exp(-TAU*hz/RATE);return Float32Array.from(data,x=>y+=a*(x-y));}
function highpass(data:Float32Array,hz:number):Float32Array {const low=lowpass(data,hz);return Float32Array.from(data,(x,i)=>x-low[i]);}
function randomStream(seed:number){let s=seed>>>0;return()=>{s=(Math.imul(s,1664525)+1013904223)>>>0;return s/2147483648-1;};}
function mix(seconds:number){
 const data=new Float32Array(Math.ceil(RATE*seconds));
 return {data,add(source:Float32Array,gain:number,delay=0){const o=Math.round(delay*RATE);for(let i=0;i<source.length&&i+o<data.length;i++)data[i+o]+=source[i]*gain;}};
}
/** 定峰值、头尾淡入淡出、首尾样本归零。 */
function master(data:Float32Array,peak:number,fadeIn:number,fadeOut:number):Float32Array {
 let top=0;for(const x of data)top=Math.max(top,Math.abs(x));
 const n=data.length,a=Math.max(1,Math.round(fadeIn*RATE)),b=Math.max(1,Math.round(fadeOut*RATE));
 const out=Float32Array.from(data,(x,i)=>x/top*peak*Math.min(1,i/a)*Math.min(1,(n-1-i)/b));
 out[0]=0;out[n-1]=0;return out;
}
/** 低频压力波：频率从 from 落到 to。 */
function pressure(m:ReturnType<typeof mix>,gain:number,from:number,to:number,fall:number,decay:number){
 let phase=0;for(let i=0;i<m.data.length;i++){const t=i/RATE;phase+=TAU*(to+(from-to)*Math.exp(-t/fall))/RATE;m.data[i]+=gain*(Math.sin(phase)+.35*Math.sin(phase*2))*Math.min(1,t/.003)*Math.exp(-t/decay);}
}
/** 远处的低沉余响：低通过的噪声。 */
function rumble(m:ReturnType<typeof mix>,gain:number,hz:number,rise:number,decay:number,seed:number){
 const random=randomStream(seed),a=1-Math.exp(-TAU*hz/RATE);let y=0;
 for(let i=0;i<m.data.length;i++){const t=i/RATE;y+=a*(random()-y);m.data[i]+=gain*y*Math.min(1,t/rise)*Math.exp(-t/decay);}
}
const saturate=(data:Float32Array,drive:number)=>{for(let i=0;i<data.length;i++)data[i]=Math.tanh(data[i]*drive);};

const rifle=read('rifle-shot'),shotgun=read('shotgun-shot'),blast=read('grenade-explosion'),bodyHit=read('body-hit-1-v1');

// 狙击枪干声：步枪声放慢成更低更长的一响，垫上霰弹枪的低频和一小段高频爆裂
function sniperDry(){
 const m=mix(.95);m.add(stretch(rifle,1.38),1);m.add(lowpass(stretch(shotgun,1.5),700),.55);m.add(highpass(rifle,2600),.35);
 pressure(m,.30,190,72,.05,.12);saturate(m.data,1.2);return master(m.data,.60,.0008,.06);
}
// 加了几次回声的版本（v4 的对照）
function sniperRoom(dry:Float32Array){
 const m=mix(2.4);m.add(dry,1);m.add(lowpass(dry,300),.14);
 for(const [delay,gain,hz] of [[.12,.20,3000],[.31,.14,2200],[.62,.09,1500],[1.05,.05,1100]])m.add(lowpass(dry,hz),gain,delay);
 rumble(m,.08,380,.02,.45,311);saturate(m.data,1.3);return master(m.data,.67,.0008,.12);
}
// 手雷：原来的爆炸声加一层压力波和碎屑
function grenade(){
 const m=mix(1.9);m.add(blast,1);m.add(lowpass(blast,260),.45);pressure(m,.28,150,55,.06,.16);
 const random=randomStream(77);for(let i=0;i<m.data.length;i++){const t=i/RATE;if(t>.08)m.data[i]+=.05*random()*Math.exp(-(t-.08)/.35);}
 saturate(m.data,1.3);return master(m.data,.80,.0008,.14);
}
// 炸弹干声：爆炸声放慢，更沉
function bombDry(){
 const m=mix(2.3);m.add(stretch(blast,1.3),1);m.add(lowpass(stretch(blast,1.6),220),.6);pressure(m,.34,120,42,.09,.24);
 saturate(m.data,1.2);return master(m.data,.66,.0008,.16);
}
// 炸弹成品：再加回声和长余响
function bombRoom(dry:Float32Array){
 const m=mix(4.2);m.add(dry,1);m.add(lowpass(dry,240),.42);
 for(const [delay,gain,hz] of [[.19,.30,2400],[.47,.24,1700],[.88,.18,1200],[1.45,.12,850],[2.1,.07,600]])m.add(lowpass(dry,hz),gain,delay);
 rumble(m,.55,300,.03,1.05,907);saturate(m.data,1.45);return master(m.data,.72,.0008,.25);
}
// 狙击命中：身体命中声加一记低沉的闷响
function sniperHit(){
 const m=mix(.24);m.add(bodyHit,1);m.add(lowpass(bodyHit,400),.8);pressure(m,.5,140,60,.03,.06);
 saturate(m.data,1.3);return master(m.data,.80,.0006,.03);
}

function wav(data:Float32Array):Buffer {
 const b=Buffer.alloc(44+data.length*2);b.write('RIFF');b.writeUInt32LE(b.length-8,4);b.write('WAVEfmt ',8);b.writeUInt32LE(16,16);b.writeUInt16LE(1,20);b.writeUInt16LE(1,22);
 b.writeUInt32LE(RATE,24);b.writeUInt32LE(RATE*2,28);b.writeUInt16LE(2,32);b.writeUInt16LE(16,34);b.write('data',36);b.writeUInt32LE(data.length*2,40);
 for(let i=0;i<data.length;i++)b.writeInt16LE(Math.round(Math.max(-1,Math.min(1,data[i]))*32767),44+i*2);return b;
}
const BARADARI='Michel Baradari (apollo-music.de), OpenGameArt, CC BY 3.0 + original project sound design';
const manifest=JSON.parse(readFileSync(`${ROOT}/manifest.json`,'utf8'));
function save(id:string,data:Float32Array,source:string,processing:string){
 const bytes=wav(data);writeFileSync(`${ROOT}/${id}.wav`,bytes);
 let peak=0,power=0;for(const x of data){peak=Math.max(peak,Math.abs(x));power+=x*x;}
 manifest.assets=manifest.assets.filter((a:{id:string})=>a.id!==id);
 manifest.assets.push({id,file:id+'.wav',source,processing:processing+' (tools/audio/build-heavy.ts)',format:'mono PCM16 WAV',sampleRate:RATE,seconds:data.length/RATE,bytes:bytes.length,peak,rms:Math.sqrt(power/data.length),clippedSamples:0,loop:false,sha256:createHash('sha256').update(bytes).digest('hex')});
 console.log(id.padEnd(24),(data.length/RATE).toFixed(2)+'s','peak',peak.toFixed(3),'rms',Math.sqrt(power/data.length).toFixed(3));
}
const dry=sniperDry(),bomb=bombDry();
save('sniper-shot-v2',dry,BARADARI,'rifle-shot.wav slowed 1.38x + low-passed shotgun-shot.wav body + high-passed rifle crack + 190→72 Hz pressure sweep');
save('sniper-shot-v3',sniperRoom(dry),BARADARI,'sniper-shot-v2 + four darkening reflections + short rumble');
save('sniper-shot-v4',enhanceSniperShot(dry,RATE).map(x=>x*.94),BARADARI,'sniper-shot-v2 through enhanceSniperShot (src/render/combatSoundDesign.ts), then -0.5 dB for mix headroom: low-mid body, pressure sweep, five outdoor reflections');
save('grenade-explosion-v2',grenade(),BARADARI,'grenade-explosion.wav + low-passed body + 150→55 Hz pressure sweep + debris noise');
save('bomb-explosion-v2',bomb,BARADARI,'grenade-explosion.wav slowed 1.3x / 1.6x + 120→42 Hz pressure sweep');
save('bomb-explosion-v3',bombRoom(bomb),BARADARI,'bomb-explosion-v2 + five darkening reflections + long low rumble');
save('sniper-hit-v2',sniperHit(),'Original deterministic offline sound design for Houdao; project-owned','body-hit-1-v1.wav resampled to 32 kHz + low-passed body + 140→60 Hz thump');
manifest.assetCount=manifest.assets.length;manifest.totalBytes=manifest.assets.reduce((n:number,a:{bytes:number})=>n+a.bytes,0);
writeFileSync(`${ROOT}/manifest.json`,JSON.stringify(manifest,null,2)+'\n');
