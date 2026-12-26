/** A minimal MCP Apps host for the preview, so the card can be used in a plain browser. */
export const PREVIEW_HOST_HTML = `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Smart Site card PREVIEW</title>
<style>body{margin:0;padding:8px;font:14px system-ui,sans-serif;background:#222;color:#eee}input{width:260px;padding:6px}button{padding:6px 10px}
iframe{display:block;width:100%;max-width:760px;height:720px;border:1px solid #555;margin-top:8px;background:#111}</style></head>
<body><b>PREVIEW: fixture data</b><br>
<input id="q" value="1305 Fayette St, Bastrop"> <button id="go">Open</button> <span id="msg"></span>
<iframe id="f" sandbox="allow-scripts allow-same-origin allow-popups allow-downloads allow-modals"></iframe>
<script>
var f=document.getElementById('f'),msg=document.getElementById('msg'),n=1,result=null;
function mcp(method,params){return fetch('/mcp',{method:'POST',headers:{'content-type':'application/json','accept':'application/json, text/event-stream'},body:JSON.stringify({jsonrpc:'2.0',id:n++,method:method,params:params})}).then(function(r){return r.json();});}
function send(m){f.contentWindow.postMessage(m,'*');}
window.addEventListener('message',function(e){if(e.source!==f.contentWindow)return;var m=e.data;if(!m||m.jsonrpc!=='2.0')return;
 if(m.method==='ui/initialize'){send({jsonrpc:'2.0',id:m.id,result:{protocolVersion:'2026-01-26',hostInfo:{name:'smartsite-preview',version:'0'},hostCapabilities:{openLinks:{},serverTools:{}},hostContext:{theme:'dark',displayMode:'inline'}}});}
 else if(m.method==='ui/notifications/initialized'){send({jsonrpc:'2.0',method:'ui/notifications/tool-input',params:{arguments:{query:document.getElementById('q').value}}});send({jsonrpc:'2.0',method:'ui/notifications/tool-result',params:result});}
 else if(m.method==='tools/call'){mcp('tools/call',m.params).then(function(r){send(r.error?{jsonrpc:'2.0',id:m.id,error:r.error}:{jsonrpc:'2.0',id:m.id,result:r.result});});}
 else if(m.method==='ui/open-link'){window.open(m.params.url,'_blank','noopener');send({jsonrpc:'2.0',id:m.id,result:{}});}
 else if(m.method==='ui/notifications/size-changed'&&m.params.height){f.style.height=Math.max(400,m.params.height)+'px';}
 else if(m.id!==undefined){send({jsonrpc:'2.0',id:m.id,result:{}});}
});
function open(){msg.textContent='';Promise.all([mcp('tools/call',{name:'open_property',arguments:{query:document.getElementById('q').value}}),mcp('resources/read',{uri:'ui://smartsite/property-v2'})]).then(function(a){
 result=a[0].result;if(!result||!result.structuredContent){msg.textContent=result&&result.content?result.content[0].text:JSON.stringify(a[0].error);return;}
 f.srcdoc=a[1].result.contents[0].text;});}
document.getElementById('go').onclick=open;open();
</script></body></html>`;
