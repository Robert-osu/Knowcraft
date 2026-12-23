(() => {
"use strict";
const ns=window.KnowcraftAssistantPresentationModules||(window.KnowcraftAssistantPresentationModules={});
function create({sprite,frameCount=60,columns=6,duration=5000,isVisible=()=>true}={}){
if(!sprite)throw new TypeError("Assistant character animation requires a sprite element.");
const count=Math.max(1,Number(frameCount)||60),cols=Math.max(1,Number(columns)||6),cycle=Math.max(100,Number(duration)||5000);
let enabled=false,raf=0,last=null,elapsed=0;
function setFrame(frame){const f=Math.max(0,Math.min(count-1,Math.floor(Number(frame)||0))),col=f%cols,row=Math.floor(f/cols);sprite.style.backgroundPosition=`${col/Math.max(1,cols-1)*100}% ${row/Math.max(1,Math.ceil(count/cols)-1)*100}%`}
function stop(idle=true){enabled=false;if(raf)cancelAnimationFrame(raf);raf=0;last=null;elapsed=0;if(idle){setFrame(count-1);sprite.classList.add("is-paused")}}
function tick(t){raf=0;if(!enabled||!isVisible()){last=null;sprite.classList.add("is-paused");return}if(last===null)last=t;elapsed+=Math.max(0,t-last);last=t;setFrame(Math.floor(elapsed%cycle/cycle*count));sprite.classList.remove("is-paused");raf=requestAnimationFrame(tick)}
function sync(){const run=enabled&&isVisible();sprite.classList.toggle("is-paused",!run);if(!run){if(raf)cancelAnimationFrame(raf);raf=0;last=null;return}if(!raf)raf=requestAnimationFrame(tick)}
function start(){enabled=true;sync()}function setEnabled(v){if(v)start();else stop()}
setFrame(count-1);
return Object.freeze({start,stop,sync,setEnabled,setFrame,destroy:()=>stop(false)})
}
ns.createCharacterAnimation=create;
})();