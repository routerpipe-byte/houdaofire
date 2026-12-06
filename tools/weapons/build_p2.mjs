// P2 模型的三把枪（sniper、pistol、glock）出成品：四步一次跑完。原来这些步骤只写在 work/weapons/<代号>-p2/build.sh 里，而 work/ 不进仓库，所以并到这儿。
//   1. fit_weapon.py（Blender）：照规格摆正、缩放、减面、缩贴图 → work/weapons/<代号>-p2/fit/<代号>.fit.glb（整把只有一个 body）
//   2. 分零件 → fit/<代号>.split.glb（带「零件~分组」这类临时节点，给下一步按节点分区用）
//        sniper：p2_finish.py split（按壳分）；pistol：pistol_p2_split.py split；glock：glock_p2_split.py split（这两把按面分）
//   3. tone_glb.py：照规格里的 tone 调贴图、收细、补零件 → fit/<代号>.toned.glb
//   4. p2_finish.py merge：临时节点并回去 → work/weapons/<代号>-p2/<代号>.glb
// 直接拿 tone_glb.py 对着 pretone 的文件跑是不行的：第 3 步要用第 2 步拆出来的临时节点。
//
// 用法（在 pure/ 下）：
//   node tools/weapons/build_p2.mjs <sniper|pistol|glock> [--fit] [--views 1,5] [--install] [--spec <规格.json>] [--out <成品.glb>]
//   --fit      重跑第 1 步（要 Blender，不渲预览图约 20 秒，全渲约 3 分钟）；不带就接着用上次的 fit/<代号>.fit.glb，只跑 2~4 步（十几秒）
//   --views    交给 fit_weapon.py：只渲这几张预览图
//   --install  成品拷进 public/assets/runtime/own/<代号>.glb（拷完记得改 ownWeapons.ts 里的 OWN_WEAPON_VERSION）
// Blender 和 Python 的位置可以用环境变量 BLENDER、PY_ASSETS 改，默认是仓库上一层 tools/ 里的那两份。
import {spawnSync} from 'node:child_process';
import {copyFileSync,existsSync,mkdirSync,statSync,writeFileSync} from 'node:fs';
import {dirname,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const here=dirname(fileURLToPath(import.meta.url)),pure=resolve(here,'../..');
const WEAPONS={
  sniper:{raw:'work/gen3d/sniper-p2/sniper-p2.model.glb',split:'p2_finish.py'},
  pistol:{raw:'work/gen3d/pistol-p2b/pistol-p2b.model.glb',split:'pistol_p2_split.py'},
  glock:{raw:'work/gen3d/glock-p2b/glock-p2b.model.glb',split:'glock_p2_split.py'},
};
const args=process.argv.slice(2),id=args[0],weapon=WEAPONS[id];
if(!weapon){console.log('用法：node tools/weapons/build_p2.mjs <sniper|pistol|glock> [--fit] [--views 1,5] [--install] [--spec <规格.json>] [--out <成品.glb>]');process.exit(2);}
const opt=name=>args.includes(name)?args[args.indexOf(name)+1]:undefined;
const blender=process.env.BLENDER||resolve(pure,'../tools/blender-5.3.0-windows-x64/blender.exe');
const python=process.env.PY_ASSETS||resolve(pure,'../tools/py-assets/Scripts/python.exe');
const dir=resolve(pure,`work/weapons/${id}-p2`),fitDir=resolve(dir,'fit');
const spec=resolve(pure,opt('--spec')??`tools/weapons/specs/${id}-p2.json`);
const out=resolve(pure,opt('--out')??`work/weapons/${id}-p2/${id}.glb`);
mkdirSync(fitDir,{recursive:true});

function run(label,command,parameters,logFile){
  const result=spawnSync(command,parameters,{cwd:pure,encoding:'utf8',maxBuffer:1<<28,env:{...process.env,PYTHONIOENCODING:'utf-8'}});
  const text=(result.stdout??'')+(result.stderr??'');
  if(logFile)writeFileSync(logFile,text);
  // 汇总那一行很长（每个零件的范围都在里面），屏幕上只留开头；提醒和失败原样打印
  for(const line of text.split(/\r?\n/))if(/SUMMARY|提醒|失败|Traceback|Error/.test(line))console.log(line.length>700?line.slice(0,700)+' …':line);
  if(result.status!==0){console.log(`${label} 失败，退出码 ${result.status}${logFile?'，全部输出在 '+logFile:''}`);if(!logFile)console.log(text.slice(-3000));process.exit(1);}
  console.log(`${label} 完成`);
}

const fitted=resolve(fitDir,`${id}.fit.glb`),split=resolve(fitDir,`${id}.split.glb`),toned=resolve(fitDir,`${id}.toned.glb`);
if(args.includes('--fit')){
  const views=opt('--views');
  run('1 fit_weapon.py',blender,['-b','--python-exit-code','1','-P','tools/weapons/fit_weapon.py','--',weapon.raw,spec,fitted,'--preview',resolve(dir,'preview'),'--tex',resolve(fitDir,'tex'),...(views?['--views',views]:[])],resolve(fitDir,'fit.log'));
}else if(!existsSync(fitted)){console.log(`没有 ${fitted}，第一次要带 --fit`);process.exit(1);}
run(`2 ${weapon.split} split`,python,[`tools/weapons/${weapon.split}`,'split',fitted,spec,split]);
run('3 tone_glb.py',python,['tools/weapons/tone_glb.py',split,spec,toned]);
run('4 p2_finish.py merge',python,['tools/weapons/p2_finish.py','merge',toned,out]);
console.log(`成品 ${out}  ${statSync(out).size} 字节`);
if(args.includes('--install')){
  const target=resolve(pure,`public/assets/runtime/own/${id}.glb`);
  copyFileSync(out,target);console.log(`已拷到 ${target}（记得改 OWN_WEAPON_VERSION）`);
}
