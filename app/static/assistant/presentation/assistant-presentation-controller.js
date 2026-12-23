(() => {
"use strict";
const ns=window.KnowcraftAssistantPresentation||(window.KnowcraftAssistantPresentation={});
function create(options={}){
const m=window.KnowcraftAssistantPresentationModules;
if(!m?.createTextAnimation||!m?.createCharacterAnimation)throw new Error("Assistant presentation animation modules are incomplete.");
const text=m.createTextAnimation({element:options.textElement,typingInterval:options.typingInterval,isVisible:options.isVisible});
const character=m.createCharacterAnimation({sprite:options.spriteElement,frameCount:options.frameCount,columns:options.columns,duration:options.duration,isVisible:options.isVisible});
let speech=false,destroyed=false;
function onMessage(e){if(typeof e.detail?.text==="string"){text.setText(e.detail.text);speech=false;character.stop(false);character.setFrame(0);if(e.detail.visible===false){text.clear();character.stop()}}else if(e.detail?.visible===false)stop()}
function onStart(){speech=true;character.start()}
function onProgress(e){const p=Number(e.detail?.progress);if(speech&&Number.isFinite(p))text.setProgress(p)}
function onEnd(e){speech=false;if(e.detail?.cancelled){text.stop();character.stop();return}if(e.detail?.error){character.start();text.startTyping();return}text.finish();character.stop()}
function onToggle(e){if(typeof e.detail?.enabled==="boolean")character.setEnabled(e.detail.enabled)}
function stop(){speech=false;text.stop();character.stop()}
function sync(){text.sync();character.sync()}
function destroy(){if(destroyed)return;destroyed=true;window.removeEventListener("knowcraft:assistant-message",onMessage);window.removeEventListener("knowcraft:assistant-speech-start",onStart);window.removeEventListener("knowcraft:assistant-speech-progress",onProgress);window.removeEventListener("knowcraft:assistant-speech-end",onEnd);window.removeEventListener("knowcraft:assistant-animation",onToggle);stop();character.destroy()}
window.addEventListener("knowcraft:assistant-message",onMessage);window.addEventListener("knowcraft:assistant-speech-start",onStart);window.addEventListener("knowcraft:assistant-speech-progress",onProgress);window.addEventListener("knowcraft:assistant-speech-end",onEnd);window.addEventListener("knowcraft:assistant-animation",onToggle);
return Object.freeze({stop,sync,setFrame:character.setFrame,setAnimationEnabled:character.setEnabled,getText:text.getText,destroy})
}
ns.create=create;
})();