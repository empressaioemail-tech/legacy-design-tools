/**
 * The hosted card page: the card bundle plus a small in-page host. The card asks it what it would ask a chat host
 * (initialize, tools/call, display mode); tools/call goes to this page's own /call route, or with ?bridge=parent to the
 * framing page (below). Links and display mode go up to
 * the page that frames the card (the public parcel page, a Naevus envelope), as do size notifications (host.ts). Nothing here uses storage,
 * cookies, same-origin access, window.open or top navigation, so the page works in an iframe sandboxed to scripts only.
 */

import { PLACEHOLDER_HTML } from "../property-card-v2/resource.js";
import type { CardV2BrowsePayload, CardV2Payload } from "../property-card-v2-contract.js";

const forScript = (v: unknown) =>
  JSON.stringify(v).replace(/</g, "\\u003c").replace(/>/g, "\\u003e").replace(/&/g, "\\u0026").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");

/** How long a bridged call waits on a parent that has never answered before it takes the public /call route instead. */
export const BRIDGE_FALLBACK_MS = 2000;
/** How long a bridged call waits on a parent that has answered before. */
export const BRIDGE_TIMEOUT_MS = 60_000;
/** How long the card's first render waits for the parent's smartsite:session. */
export const BRIDGE_SESSION_WAIT_MS = 1000;
export const BRIDGE_TIMEOUT_MESSAGE = "The page did not answer in 60 seconds. Try again.";

/**
 * ?bridge=parent (card-host routes): tools/call goes to the page that frames the card, not to /call. The card posts
 * {type:"smartsite:call", id, name, arguments} up and takes {type:"smartsite:result", id, result} or
 * {type:"smartsite:error", id, message} back, only from an origin on the frame-ancestors list. On start it posts
 * {type:"smartsite:hello"}; the parent may answer {type:"smartsite:session", signedIn:true}, and the card is then the
 * signed-in card (no sign-in prompts: channel web, account signed in), its first render waiting up to
 * BRIDGE_SESSION_WAIT_MS for that answer, a later one re-drawing the open lot. A parent that never answers (a partner
 * embed with no bridge) costs one BRIDGE_FALLBACK_MS wait, then every call takes the public route, signed out.
 */
function hostScript(payload: CardV2Payload | CardV2BrowsePayload, callPath: string, bridgeOrigins: readonly string[] | null): string {
  return `(function(){
var payload=${forScript(payload)},callUrl=new URL(${forScript(callPath)},location.href).href;
var bridge=${forScript(bridgeOrigins ? { origins: bridgeOrigins } : null)};
var pid=1,pend={},framed=window.parent!==window;
var B={alive:false,dead:!bridge||!framed,signedIn:false,n:1,waits:{},subs:[],last:payload.parcel?payload:null,hello:null};
function allowed(o){if(!bridge||typeof o!=="string"||o==="null")return false;var u;try{u=new URL(o);}catch(x){return false;}if(u.origin!==o)return false;
for(var i=0;i<bridge.origins.length;i++){var a=bridge.origins[i];if(a===o)return true;var m=/^(https?):\\/\\/\\*\\.([a-z0-9.-]+?)(?::(\\d{1,5}))?$/i.exec(a);
if(!m||u.protocol!==m[1].toLowerCase()+":"||u.port!==(m[3]||""))continue;var h=m[2].toLowerCase(),host=u.hostname.toLowerCase();
if(host.length>h.length+1&&host.slice(-(h.length+1))==="."+h)return true;}return false;}
function targets(){var ao=location.ancestorOrigins,a=ao&&ao.length?ao[0]:null;if(a)return allowed(a)?[a]:[];return bridge?bridge.origins.filter(function(o){return o.indexOf("*")<0;}):[];}
function up(msg){var t=targets();for(var i=0;i<t.length;i++)window.parent.postMessage(msg,t[i]);return t.length>0;}
function signed(sc){if(!B.signedIn||!sc||sc.v!==2||!sc.parcel)return sc;var c={};for(var k in sc)if(k!=="hostPage")c[k]=sc[k];c.channel="web";c.account={signedIn:true,canRun:true,creditsUrl:null};return c;}
function lot(r){var sc=r&&r.structuredContent;if(!sc||sc.v!==2||!sc.parcel)return r;B.last=sc;var o={};for(var k in r)o[k]=r[k];o.structuredContent=signed(sc);return o;}
function viaFetch(p){return fetch(callUrl,{method:"POST",credentials:"omit",headers:{"Content-Type":"text/plain"},body:JSON.stringify(p)}).then(function(r){return r.json();}).then(lot);}
function viaParent(p){var id="b"+(B.n++);return new Promise(function(res,rej){var w={res:res,rej:rej,p:p};B.waits[id]=w;
up({type:"smartsite:call",id:id,name:p&&p.name,arguments:(p&&p.arguments)||{}});
if(!B.alive)w.f=setTimeout(function(){if(B.waits[id]&&!B.alive){delete B.waits[id];clearTimeout(w.t);B.dead=true;viaFetch(p).then(res,rej);}},${BRIDGE_FALLBACK_MS});
w.t=setTimeout(function(){if(B.waits[id]){delete B.waits[id];rej(new Error(${forScript(BRIDGE_TIMEOUT_MESSAGE)}));}},${BRIDGE_TIMEOUT_MS});});}
window.addEventListener("message",function(e){if(e.source!==window.parent)return;var d=e.data;if(d&&typeof d.id==="string"&&pend[d.id]){pend[d.id](d.result||{});delete pend[d.id];return;}
if(!bridge||!d||typeof d.type!=="string"||!allowed(e.origin))return;
if(d.type==="smartsite:session"){B.alive=true;var was=B.signedIn;B.signedIn=d.signedIn===true;if(B.hello)B.hello.done();
if(B.signedIn&&!was&&B.last)for(var i=0;i<B.subs.length;i++)B.subs[i]({structuredContent:signed(B.last)});return;}
if((d.type==="smartsite:result"||d.type==="smartsite:error")&&typeof d.id==="string"&&B.waits[d.id]){B.alive=true;var w=B.waits[d.id];delete B.waits[d.id];clearTimeout(w.t);clearTimeout(w.f);
if(d.type==="smartsite:result")w.res(lot(d.result||{}));else w.rej(new Error(typeof d.message==="string"&&d.message?d.message:"The page could not do that."));}});
var sessionWait=Promise.resolve();
if(!B.dead){if(!up({type:"smartsite:hello"}))B.dead=true;else sessionWait=new Promise(function(r){var t=setTimeout(r,${BRIDGE_SESSION_WAIT_MS});B.hello={done:function(){clearTimeout(t);r();}};});}
function ask(method,params,fallback){if(!framed)return Promise.resolve(fallback);var id="h"+(pid++);return new Promise(function(res){pend[id]=res;window.parent.postMessage({jsonrpc:"2.0",id:id,method:method,params:params},"*");setTimeout(function(){if(pend[id]){delete pend[id];res(fallback);}},3000);});}
var init={protocolVersion:"2026-01-26",hostInfo:{name:"SmartSiteCardPage",version:"1"},hostCapabilities:{},hostContext:{displayMode:"inline",availableDisplayModes:["inline","fullscreen"]}};
window.__ssCardHost={
get initialResult(){return {structuredContent:signed(payload)};},
subscribe:function(fn){B.subs.push(fn);},
request:function(method,params){
if(method==="ui/initialize")return sessionWait.then(function(){return init;});
if(method==="ui/request-display-mode")return ask(method,params,{mode:params.mode});
if(method==="ui/open-link")return ask(method,params,{});
if(method==="tools/call")return B.dead?viaFetch(params):viaParent(params);
return Promise.reject(new Error("not_offered"));
}};
})();`;
}

/** Null when the card bundle is not built (the placeholder cannot use the in-page host). */
export function hostedCardPage(
  cardHtml: string,
  payload: CardV2Payload | CardV2BrowsePayload,
  callPath: string,
  opts: { bridgeOrigins?: readonly string[] | null } = {},
): string | null {
  if (cardHtml === PLACEHOLDER_HTML) return null;
  // GET /card/browse with no lot yet has no parcel to name.
  const name = "parcel" in payload ? (payload.parcel.address ?? "Property") : "Find a lot";
  const title = String(name).replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
  return cardHtml
    .replace("<title>Smart Site property</title>", () => `<title>${title} · Smart Site</title>\n<meta name="robots" content="noindex">\n<style>html:root{overflow-x:hidden;overflow-y:auto}html body{margin:0;overflow:visible}#card{max-width:760px;margin:0 auto}</style>`)
    .replace("<body>", () => `<body>\n<script>${hostScript(payload, callPath, opts.bridgeOrigins ?? null)}</script>`);
}
