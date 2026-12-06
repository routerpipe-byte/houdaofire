(function(){try{
var q=/[?&]lang=([A-Za-z-]+)/.exec(location.search),s=null,l='en',i,x;
try{s=localStorage.getItem('houdao-lang')}catch(e){}
var c=q?[q[1]]:s?[s]:(navigator.languages&&navigator.languages.length?navigator.languages:[navigator.language||'en']);
for(i=0;i<c.length;i++){x=String(c[i]).toLowerCase().slice(0,2);if(x==='zh'||x==='en'||x==='es'){l=x;break}}
if(q){try{localStorage.setItem('houdao-lang',l)}catch(e){}}
window.__LANG=l;document.documentElement.lang=l==='zh'?'zh-CN':l;
window.__setLang=function(v){try{localStorage.setItem('houdao-lang',v)}catch(e){}var u=location.href.replace(/([?&])lang=[A-Za-z-]*&?/,'$1').replace(/[?&]$/,'');if(u===location.href)location.reload();else location.replace(u)};
if(l!=='zh')document.write('<script src="./i18n/'+l+'.js"><\/script>');
}catch(e){}})();
