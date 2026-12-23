(() => {
"use strict";
const ns=window.KnowcraftAssistantPresentationModules||(window.KnowcraftAssistantPresentationModules={});
function create({element,typingInterval=36,isVisible=()=>true}={}){
if(!element)throw new TypeError("Assistant text animation requires a text element.");
const interval=Math.max(12,Number(typingInterval)||36);let chars=[],raf=0,last=null,elapsed=0,typing=false;
function stop(){typing=false;if(raf)cancelAnimationFrame(raf);raf=0;last=null;elapsed=0}
function render(n){element.textContent=chars.slice(0,Math.max(0,Math.min(chars.length,n))).join("");element.scrollTop=element.scrollHeight}
function setText(v){stop();chars=Array.from(String(v??""));render(0)}
function setProgress(v){const p=Number(v);if(Number.isFinite(p))render(Math.floor(chars.length*Math.max(0,Math.min(1,p))))}
function finish(){stop();render(chars.length)}
function tick(t){raf=0;if(!typing)return;if(!isVisible()){last=null;return}if(last===null)last=t;else{elapsed+=Math.max(0,t-last);last=t}const n=Math.floor(elapsed/interval);render(n);if(n>=chars.length){typing=false;last=null;return}raf=requestAnimationFrame(tick)}
function sync(){if(!typing)return;if(!isVisible()){if(raf)cancelAnimationFrame(raf);raf=0;last=null;return}if(!raf)raf=requestAnimationFrame(tick)}
function startTyping(){stop();if(!chars.length){render(0);return}typing=true;sync()}
function clear(){stop();chars=[];element.textContent=""}
return Object.freeze({setText,setProgress,startTyping,finish,stop,sync,clear,getText:()=>chars.join("")})
}
ns.createTextAnimation=create;
})();