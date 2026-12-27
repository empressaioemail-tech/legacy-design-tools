/**
 * The hosted card page: the card bundle plus a small in-page host. The card asks it what it would ask a chat host
 * (initialize, tools/call, display mode); tools/call goes to this page's own /call route. Nothing here uses storage,
 * cookies, same-origin access, window.open or top navigation, so the page works in an iframe sandboxed to scripts only.
 */

import { PLACEHOLDER_HTML } from "../property-card-v2/resource.js";
import type { CardV2Payload } from "../property-card-v2-contract.js";

const forScript = (v: unknown) =>
  JSON.stringify(v).replace(/</g, "\\u003c").replace(/>/g, "\\u003e").replace(/&/g, "\\u0026").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");

function hostScript(payload: CardV2Payload, callPath: string): string {
  return `(function(){
var payload=${forScript(payload)},callUrl=new URL(${forScript(callPath)},location.href).href;
window.__ssCardHost={
initialResult:{structuredContent:payload},
request:function(method,params){
if(method==="ui/initialize")return Promise.resolve({protocolVersion:"2026-01-26",hostInfo:{name:"SmartSiteCardPage",version:"1"},hostCapabilities:{},hostContext:{displayMode:"inline",availableDisplayModes:["inline","fullscreen"]}});
if(method==="ui/request-display-mode")return Promise.resolve({mode:params.mode});
if(method==="tools/call")return fetch(callUrl,{method:"POST",credentials:"omit",headers:{"Content-Type":"text/plain"},body:JSON.stringify(params)}).then(function(r){return r.json()});
return Promise.reject(new Error("not_offered"));
}};
})();`;
}

/** Null when the card bundle is not built (the placeholder cannot use the in-page host). */
export function hostedCardPage(cardHtml: string, payload: CardV2Payload, callPath: string): string | null {
  if (cardHtml === PLACEHOLDER_HTML) return null;
  const title = String(payload.parcel.address ?? "Property").replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
  return cardHtml
    .replace("<title>Smart Site property</title>", () => `<title>${title} · Smart Site</title>\n<meta name="robots" content="noindex">\n<style>body{margin:0}#card{max-width:760px;margin:0 auto}</style>`)
    .replace("<body>", () => `<body>\n<script>${hostScript(payload, callPath)}</script>`);
}
