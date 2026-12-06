import test from 'node:test';
import assert from 'node:assert/strict';
import {chooseConsoleLang,systemLang,sayIn} from '../server/lang';

// 黑窗口里用哪种语言（server/lang.ts）。2026-11-27 有人打开服务器，黑窗口里的中文全是乱码：拿不准能不能显示的时候必须用英文。
const base={system:'zh' as const,platform:'win32',tty:true,codePage:936,charset:''};

test('系统语言：环境变量指定的优先，其次是 LANG 这类，再次是系统区域，认不出来的算英文',()=>{
 assert.equal(systemLang({HOUDAO_LANG:'es'},'zh-CN'),'es');
 assert.equal(systemLang({LANG:'zh_CN.UTF-8'},'en-US'),'zh');
 assert.equal(systemLang({LC_ALL:'es_MX.UTF-8',LANG:'zh_CN.UTF-8'},'en-US'),'es');
 assert.equal(systemLang({},'zh-Hans-CN'),'zh');assert.equal(systemLang({},'es-419'),'es');assert.equal(systemLang({},'en-GB'),'en');
 assert.equal(systemLang({},'fr-FR'),'en');assert.equal(systemLang({LANG:'C'},'ja-JP'),'en');
});

test('Windows 黑窗口：中文只在代码页是 936 / 950 时用；65001、437、1252 这些一律英文',()=>{
 assert.equal(chooseConsoleLang({...base,codePage:936}),'zh');assert.equal(chooseConsoleLang({...base,codePage:950}),'zh');
 for(const codePage of [65001,437,850,1252,0])assert.equal(chooseConsoleLang({...base,codePage}),'en','代码页 '+codePage);
});

test('Windows 黑窗口：西班牙文系统用西班牙文（特意只用 ASCII，不挑代码页）；英文系统用英文',()=>{
 for(const codePage of [437,850,1252,65001])assert.equal(chooseConsoleLang({...base,system:'es',codePage}),'es');
 assert.equal(chooseConsoleLang({...base,system:'en',codePage:936}),'en');
});

test('输出接到文件里（不是黑窗口）时按系统语言；明说了语言的照说的办',()=>{
 assert.equal(chooseConsoleLang({...base,tty:false,codePage:0}),'zh');
 assert.equal(chooseConsoleLang({...base,forced:'zh',codePage:65001}),'zh');
 assert.equal(chooseConsoleLang({...base,forced:'en',codePage:936}),'en');
 assert.equal(chooseConsoleLang({...base,forced:'klingon',codePage:936}),'zh','认不出来的指定当没说');
});

test('Linux / macOS：按系统语言；语言变量写明了不是 UTF-8 的用英文',()=>{
 const unix={...base,platform:'linux',codePage:0};
 assert.equal(chooseConsoleLang({...unix,charset:'UTF-8'}),'zh');assert.equal(chooseConsoleLang({...unix,charset:'utf8'}),'zh');
 assert.equal(chooseConsoleLang({...unix,charset:''}),'zh','没写字符集（macOS 常见）按 UTF-8 算');
 assert.equal(chooseConsoleLang({...unix,charset:'GBK'}),'en');assert.equal(chooseConsoleLang({...unix,charset:'ascii'}),'en');
 assert.equal(chooseConsoleLang({...unix,system:'es',platform:'darwin',charset:'UTF-8'}),'es');
});

test('三种语言挑一句；黑窗口里的英文和西班牙文只有 ASCII',()=>{
 assert.equal(sayIn('zh')('中','en','es'),'中');assert.equal(sayIn('en')('中','en','es'),'en');assert.equal(sayIn('es')('中','en','es'),'es');
});
