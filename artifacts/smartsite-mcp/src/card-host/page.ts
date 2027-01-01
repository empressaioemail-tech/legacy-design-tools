/**
 * The hosted card page: the card bundle plus a small in-page host. The card asks it what it would ask a chat host
 * (initialize, tools/call, display mode); tools/call goes to this page's own /call route. Links and display mode go up to
 * the page that frames the card (the public parcel page, a Naevus envelope), as do size notifications (host.ts). Nothing here uses storage,
 * cookies, same-origin access, window.open or top navigation, so the page works in an iframe sandboxed to scripts only.
 */

import { PLACEHOLDER_HTML } from "../property-card-v2/resource.js";
import type { CardV2BrowsePayload, CardV2Payload } from "../property-card-v2-contract.js";

const forScript = (v: unknown) =>
  JSON.stringify(v).replace(/</g, "\\u003c").replace(/>/g, "\\u003e").replace(/&/g, "\\u0026").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");

function hostScript(payload: CardV2Payload | CardV2BrowsePayload, callPath: string): string {
  return `(function(){
var payload=${forScript(payload)},callUrl=new URL(${forScript(callPath)},location.href).href;
var pid=1,pend={},framed=window.parent!==window;
window.addEventListener("message",function(e){if(e.source!==window.parent)return;var d=e.data;if(d&&typeof d.id==="string"&&pend[d.id]){pend[d.id](d.result||{});delete pend[d.id];}});
function ask(method,params,fallback){if(!framed)return Promise.resolve(fallback);var id="h"+(pid++);return new Promise(function(res){pend[id]=res;window.parent.postMessage({jsonrpc:"2.0",id:id,method:method,params:params},"*");setTimeout(function(){if(pend[id]){delete pend[id];res(fallback);}},3000);});}
window.__ssCardHost={
initialResult:{structuredContent:payload},
request:function(method,params){
if(method==="ui/initialize")return Promise.resolve({protocolVersion:"2026-01-26",hostInfo:{name:"SmartSiteCardPage",version:"1"},hostCapabilities:{},hostContext:{displayMode:"inline",availableDisplayModes:["inline","fullscreen"]}});
if(method==="ui/request-display-mode")return ask(method,params,{mode:params.mode});
if(method==="ui/open-link")return ask(method,params,{});
if(method==="tools/call")return fetch(callUrl,{method:"POST",credentials:"omit",headers:{"Content-Type":"text/plain"},body:JSON.stringify(params)}).then(function(r){return r.json()});
return Promise.reject(new Error("not_offered"));
}};
})();`;
}

/** Null when the card bundle is not built (the placeholder cannot use the in-page host). */
export function hostedCardPage(cardHtml: string, payload: CardV2Payload | CardV2BrowsePayload, callPath: string): string | null {
  if (cardHtml === PLACEHOLDER_HTML) return null;
  // GET /card/browse with no lot yet has no parcel to name.
  const name = "parcel" in payload ? (payload.parcel.address ?? "Property") : "Find a lot";
  const title = String(name).replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
  return cardHtml
    .replace("<title>Smart Site property</title>", () => `<title>${title} · Smart Site</title>\n<meta name="robots" content="noindex">\n<style>html:root{overflow-x:hidden;overflow-y:auto}html body{margin:0;overflow:visible}#card{max-width:760px;margin:0 auto}</style>`)
    .replace("<body>", () => `<body>\n<script>${hostScript(payload, callPath)}</script>`);
}
