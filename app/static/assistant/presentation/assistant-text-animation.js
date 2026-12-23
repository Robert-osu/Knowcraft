(() => {
"use strict";
const ns=window.KnowcraftAssistantPresentationModules||(window.KnowcraftAssistantPresentationModules={});
function create({element,typingInterval=36}={}){
if(!element)throw new TypeError("Assistant text animation requires a text element.");
const interval=Math.max(12,Number(typingInterval)||36);let chars=[],raf=0,start=null,typing=false;
function stop(){typing=false;if(raf)cancelAnimationFrame(raf);raf=0;start=null}
function render(n){element.textContent=chars.slice(0,Math.max(0,Math.min(chars.length,n))).join("");element.scrollTop=element.scrollHeight}
function setText(v){stop();chars=Array.from(String(v??""));render(0)}
function setProgress(v){const p=Number(v);if(Number.isFinite(p))render(Math.floor(chars.length*Math.max(0,Math.min(1,p))))}
function finish(){stop();render(chars.length)}
function tick(t){raf=0;if(!typing)return;if(start===null)start=t;const n=Math.floor((t-start)/interval);render(n);if(n>=chars.length){typing=false;start=null;return}raf=requestAnimationFrame(tick)}
function startTyping(){stop();if(!chars.length){render(0);return}typing=true;raf=requestAnimationFrame(tick)}
function clear(){stop();chars=[];element.textContent=""}
return Object.freeze({setText,setProgress,startTyping,finish,stop,clear,getText:()=>chars.join("")})
}
ns.createTextAnimation=create;
})();