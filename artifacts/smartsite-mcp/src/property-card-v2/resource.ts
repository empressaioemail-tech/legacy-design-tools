/**
 * The card's HTML. The built bundle is dist/card-v2/index.html under the package root; without it a minimal
 * placeholder shows the contract as plain rows, so the server can be tested alone.
 */

import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { sharedMapOn } from "./shared-map.js";

export function packageRoot(from: string = dirname(fileURLToPath(import.meta.url))): string {
  let dir = from;
  for (let i = 0; i < 4; i++) {
    if (existsSync(join(dir, "package.json"))) return dir;
    dir = dirname(dir);
  }
  return from;
}

/**
 * Where the card page is read from. SMARTSITE_CARD_SHARED_MAP (the v2test app only) picks the shared-map test build,
 * dist/card-v2-shared-map/index.html; off, the classic dist/card-v2/index.html as before. SMARTSITE_CARD_V2_HTML
 * still overrides both.
 */
export function cardV2HtmlPath(env: NodeJS.ProcessEnv = process.env, root: string = packageRoot()): string {
  const override = env.SMARTSITE_CARD_V2_HTML?.trim();
  if (override) return override;
  return join(root, "dist", sharedMapOn(env) ? "card-v2-shared-map" : "card-v2", "index.html");
}

export function cardV2Html(env: NodeJS.ProcessEnv = process.env): string {
  const built = cardV2HtmlPath(env);
  return existsSync(built) ? readFileSync(built, "utf8") : PLACEHOLDER_HTML;
}

export const PLACEHOLDER_HTML = `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Smart Site property</title>
<style>body{margin:0;padding:12px;font:14px/1.4 system-ui,sans-serif;background:#111;color:#eee}h2{font-size:16px;margin:0 0 4px}h3{font-size:13px;margin:12px 0 4px;color:#aaa}
.r{display:flex;justify-content:space-between;gap:12px;border-bottom:1px solid #333;padding:2px 0}button{margin:4px 4px 0 0;padding:6px 10px}#note{margin-top:8px;color:#fc6}</style></head>
<body><div id="card">Waiting for the property.</div><div id="note"></div>
<script>
(function(){
var card=document.getElementById('card'),note=document.getElementById('note'),pending={},next=1,data=null;
function post(m){window.parent.postMessage(m,'*');}
function rpc(method,params){var id=next++;return new Promise(function(ok){pending[id]=ok;post({jsonrpc:'2.0',id:id,method:method,params:params});});}
function call(name,args){return rpc('tools/call',{name:name,arguments:args}).then(function(r){return (r&&r.structuredContent)||{};});}
function el(tag,text,parent){var e=document.createElement(tag);if(text!==null)e.textContent=text;(parent||card).appendChild(e);return e;}
function button(text,fn){var b=el('button',text);b.onclick=fn;}
function facts(groups){groups.forEach(function(g){el('h3',g.group);g.rows.forEach(function(x){var d=el('div',null);d.className='r';el('span',x.label,d);el('span',x.value!==null?x.value:(x.state==='not_on_record'?'Not on record':'Not available yet'),d);});});}
function open(kind){var parts=[];function step(off){call('get_report',{parcelId:data.parcel.id,kind:kind,offset:off}).then(function(c){
 if(!c.base64){note.textContent=c.message||'No report yet.';return;}
 var bin=atob(c.base64),a=new Uint8Array(bin.length);for(var i=0;i<bin.length;i++)a[i]=bin.charCodeAt(i);parts.push(a);
 if(c.next!==null){step(c.next);return;}
 note.textContent='';var u=URL.createObjectURL(new Blob(parts,{type:'application/pdf'}));var l=el('a','Open '+c.fileName,note);l.href=u;l.download=c.fileName;});}step(0);}
function render(){card.textContent='';if(!data||data.v!==2){card.textContent='No property in this result.';return;}
 el('h2',data.parcel.address||data.parcel.id);el('div',data.summary+(data.preview?' (PREVIEW: fixture data)':''));
 el('div','Outline: '+(data.parcel.outline?data.parcel.outline.type:'none')+'. Center: '+(data.parcel.center?data.parcel.center.join(', '):'none'));
 facts(data.facts);button('Details',function(){call('property_details',{parcelId:data.parcel.id}).then(function(d){if(d.state==='ok'){data.facts=d.facts;render();}else{note.textContent=d.message||'Not available.';}});});
 el('h3','Studies');data.studies.forEach(function(s){el('div',s.label+': '+s.state);
  if(s.state==='ready')button('View '+s.label,function(){open(s.kind);});
  else if(s.state!=='preparing')button('Run '+s.label,function(){if(s.usesCredits&&!window.confirm('Run '+s.label+'? It uses your credits.'))return;call('run_study',{parcelId:data.parcel.id,kind:s.kind}).then(function(r){note.textContent=r.message||'';refresh();});});});
 button('Check studies',refresh);}
function refresh(){call('study_status',{parcelId:data.parcel.id}).then(function(r){if(r.studies){data.studies=r.studies;render();}});}
window.addEventListener('message',function(e){var m=e.data;if(!m||m.jsonrpc!=='2.0')return;
 if(m.id!==undefined&&pending[m.id]){pending[m.id](m.result);delete pending[m.id];return;}
 if(m.method==='ui/notifications/tool-result'){data=m.params&&m.params.structuredContent;render();}});
rpc('ui/initialize',{protocolVersion:'2026-01-26',appInfo:{name:'smartsite-property-v2-placeholder',version:'0'},appCapabilities:{}}).then(function(){post({jsonrpc:'2.0',method:'ui/notifications/initialized',params:{}});});
if(window.openai&&window.openai.toolOutput){data=window.openai.toolOutput;render();}
})();
</script></body></html>`;

/**
 * The card's address carries a hash of its HTML. Chat hosts keep a copy of a card by its address, so a new
 * build must have a new address or people keep seeing the old card.
 */
export const PROPERTY_CARD_V2_URI = `ui://smartsite/property-v2-${createHash("sha256").update(cardV2Html()).digest("hex").slice(0, 12)}`;
