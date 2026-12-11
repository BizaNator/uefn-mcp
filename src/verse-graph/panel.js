// Copyright (c) 2026 Biloxi Studios Inc. Licensed under the MIT License.
//
// MCP Apps panel (Claude / Codex / ChatGPT native panels) for the Verse graph.
// One self-contained HTML resource: no network, no external scripts. It
// renders only the tool result it is handed (graph + audit). Source text is
// never in the payload; the "Open source" button asks the host to call
// verse_graph_symbol with include_source=true, which only happens on a click.

import { audit, CAVEAT, graphStats, traverse } from './graph.js';

export function verseGraphPanelData(graph, { view, seeds, depth, nodeBudget, policy } = {}) {
  const startSeeds = seeds?.length ? seeds
    : graph.nodes.filter(node => ['class', 'struct', 'interface', 'enum', 'module'].includes(node.kind)
      && graph.byId.get(node.parent)?.kind === 'file').map(node => node.id).slice(0, 60);
  return {
    verse_graph: true,
    view: view || 'graph',
    stats: graphStats(graph),
    graph: traverse(graph, { seeds: startSeeds, direction: 'both', depth: depth || 2, nodeBudget: nodeBudget || 300 }),
    audit: audit(graph, { policy, limit: 200 }),
    caveat: CAVEAT,
  };
}

export const PANEL_URI = 'ui://uefn-mcp/verse-graph.html';
export const PANEL_MIME = 'text/html;profile=mcp-app';

export function panelToolMeta() {
  return { ui: { resourceUri: PANEL_URI, visibility: ['model', 'app'] }, 'openai/outputTemplate': PANEL_URI };
}
export function panelResourceMeta() {
  return { ui: { prefersBorder: true, csp: { resourceDomains: [] } } };
}

/** Plain-text fallback for hosts without MCP UI. */
export function panelText(payload) {
  const L = [];
  const s = payload.stats || {};
  const r = s.edges_by_resolution || {};
  L.push(`Verse graph: ${s.files ?? '?'} files, ${s.declarations ?? '?'} declarations, ${s.edges ?? '?'} edges (resolved ${r.resolved ?? 0}, guessed ${r.guessed ?? 0}, ambiguous ${r.ambiguous ?? 0}, unknown ${r.unknown ?? 0}).`);
  if (payload.graph) {
    L.push(`Graph view: ${payload.graph.nodes.length} nodes, ${payload.graph.edges.length} edges${payload.graph.truncated ? ' (truncated; expand the frontier)' : ''}.`);
    for (const e of payload.graph.edges.slice(0, 25)) L.push(`  ${short(e.src)} -${e.relation}-> ${e.dst ? short(e.dst) : e.dst_name} [${e.resolution}]`);
  }
  const a = payload.audit;
  if (a) {
    L.push(`Audit: ${a.cycle_count} cycle(s), ${a.rule_violation_count} rule violation(s), ${a.ambiguous_count} ambiguous edge(s), ${a.unreachable_under_policy_count} unreachable under policy (not "unused").`);
    for (const c of (a.cycles || []).slice(0, 10)) L.push(`  cycle [${c.level}, weakest ${c.weakest_link}]: ${c.path.map(short).join(' -> ')}`);
    for (const u of (a.unreachable_under_policy || []).slice(0, 10)) L.push(`  unreachable under policy: ${u.name} (${u.file}:${u.line})`);
  }
  L.push(payload.caveat || '');
  return L.join('\n');
}
function short(id) { return String(id || '').split('::').pop().replace(/^file:/, ''); }

export const PANEL_HTML = `<!doctype html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Verse graph</title>
<style>
:root{--bg:#fff;--fg:#1d1f23;--muted:#6b7280;--line:#d6d9de;--card:#f5f6f8;--accent:#2563eb;--bad:#dc2626;--warn:#d97706}
[data-theme=dark]{--bg:#16181c;--fg:#e6e8eb;--muted:#9aa1ab;--line:#30343b;--card:#1f2228;--accent:#60a5fa;--bad:#f87171;--warn:#fbbf24}
@media (prefers-color-scheme:dark){:root:not([data-theme=light]){--bg:#16181c;--fg:#e6e8eb;--muted:#9aa1ab;--line:#30343b;--card:#1f2228;--accent:#60a5fa;--bad:#f87171;--warn:#fbbf24}}
body{margin:0;font:13px/1.4 system-ui,sans-serif;background:var(--bg);color:var(--fg)}
.tabs{display:flex;gap:4px;border-bottom:1px solid var(--line);padding:6px 8px}
.tabs button,.btn{background:none;border:1px solid var(--line);color:var(--fg);border-radius:6px;padding:3px 9px;cursor:pointer;font:inherit}
.tabs button.on{border-color:var(--accent);color:var(--accent)}
.wrap{padding:8px}
.banner{background:var(--card);border-left:3px solid var(--warn);padding:6px 8px;margin-bottom:8px;color:var(--muted)}
.cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(110px,1fr));gap:6px;margin-bottom:8px}
.card{background:var(--card);border-radius:6px;padding:6px 8px}.card b{display:block;font-size:18px}
.row{display:flex;gap:8px}.grow{flex:1;min-width:0}
svg{width:100%;height:440px;background:var(--card);border-radius:6px}
.drawer{width:270px;background:var(--card);border-radius:6px;padding:8px;overflow:auto;max-height:440px}
.legend span{margin-right:10px;color:var(--muted)}
.chips label{margin-right:8px;color:var(--muted)}
table{border-collapse:collapse;width:100%;margin:6px 0 12px}td,th{border-bottom:1px solid var(--line);padding:3px 5px;text-align:left;vertical-align:top}
th{color:var(--muted);font-weight:500}code,pre{font:12px ui-monospace,monospace}pre{white-space:pre-wrap;background:var(--bg);padding:6px;border-radius:4px;max-height:220px;overflow:auto}
.res-resolved{color:var(--fg)}.res-guessed{color:var(--accent)}.res-ambiguous{color:var(--bad)}.res-unknown{color:var(--muted)}
.bar{display:flex;height:10px;border-radius:5px;overflow:hidden;margin:4px 0 10px}
h3{margin:10px 0 4px;font-size:13px}
</style></head><body>
<div class="tabs"><button id="t-graph" class="on">Graph</button><button id="t-audit">Dependency audit</button></div>
<div class="wrap" id="app"><div class="banner">Waiting for a verse_graph tool result…</div></div>
<script>
(function(){
var M={init:"ui/initialize",inited:"ui/notifications/initialized",result:"ui/notifications/tool-result",input:"ui/notifications/tool-input",ctx:"ui/notifications/host-context-changed",size:"ui/notifications/size-changed",call:"tools/call"};
var nid=1,pend={},state={tab:"graph",data:null,sel:null,source:null,rel:{},res:{resolved:1,guessed:1,ambiguous:1,unknown:1}};
function post(m){try{window.parent.postMessage(m,"*")}catch(e){}}
function rpc(method,params){var id=nid++;return new Promise(function(ok,no){pend[id]={ok:ok,no:no};post({jsonrpc:"2.0",id:id,method:method,params:params})})}
function note(method,params){post({jsonrpc:"2.0",method:method,params:params})}
function theme(v){var t=v&&(v.theme||(v.hostContext&&v.hostContext.theme));if(t==="light"||t==="dark")document.documentElement.dataset.theme=t}
function el(t,a){var n=document.createElement(t);a=a||{};for(var k in a){if(a[k]==null)continue;if(k==="text")n.textContent=a[k];else if(k==="on")n.onclick=a[k];else n.setAttribute(k,a[k])}for(var i=2;i<arguments.length;i++){var c=arguments[i];if(c==null)continue;n.append(c)}return n}
function svgEl(t,a){var n=document.createElementNS("http://www.w3.org/2000/svg",t);for(var k in a)n.setAttribute(k,a[k]);return n}
function parseResult(p){if(!p)return null;if(p.structuredContent)return p.structuredContent;var c=(p.content||[]).find(function(x){return x.type==="text"});if(c){try{return JSON.parse(c.text)}catch(e){}}return p.verse_graph?p:null}
function short(id){return String(id||"").split("::").pop().replace(/^file:/,"")}
function accept(d){if(!d||typeof d!=="object")return;
  if(d.symbol&&d.ok!==undefined&&!d.graph){state.sel=d;state.source=d.source||null;render();return}
  if(!d.graph&&d.nodes&&d.edges)d={graph:d,stats:state.data&&state.data.stats,audit:state.data&&state.data.audit};
  if(state.data&&d.graph&&state.data.graph&&d.merge){mergeGraph(d.graph)}else{state.data=Object.assign({},state.data||{},d)}
  if(d.view)state.tab=d.view;render()}
function mergeGraph(g){var G=state.data.graph,have={};G.nodes.forEach(function(n){have[n.id]=1});g.nodes.forEach(function(n){if(!have[n.id])G.nodes.push(n)});G.edges=G.edges.concat(g.edges);G.truncated=g.truncated;G.truncation_frontier=g.truncation_frontier}
function callTool(name,args){return rpc(M.call,{name:name,arguments:args}).then(function(r){var d=parseResult(r);if(d&&args.__merge)d.merge=true;return d})}
window.addEventListener("message",function(ev){if(ev.source!==window.parent)return;var d=ev.data;if(!d||d.jsonrpc!=="2.0")return;
  if(d.id!=null&&pend[d.id]){var w=pend[d.id];delete pend[d.id];d.error?w.no(d.error):w.ok(d.result);return}
  if(d.method===M.result)accept(parseResult(d.params));if(d.method===M.ctx)theme(d.params)});
if(window.openai&&window.openai.toolOutput)setTimeout(function(){accept(window.openai.toolOutput)},0);
window.addEventListener("openai:set_globals",function(){if(window.openai&&window.openai.toolOutput)accept(window.openai.toolOutput)});
new ResizeObserver(function(){note(M.size,{width:document.documentElement.clientWidth,height:document.body.scrollHeight})}).observe(document.body);
Promise.race([rpc(M.init,{appInfo:{name:"uefn-mcp-verse-graph",version:"1.0.0"},appCapabilities:{},protocolVersion:"2026-01-26"}).then(function(r){theme(r&&(r.hostContext||r))}).catch(function(){}),new Promise(function(r){setTimeout(r,1200)})]).then(function(){note(M.inited)});
document.getElementById("t-graph").onclick=function(){state.tab="graph";render()};
document.getElementById("t-audit").onclick=function(){state.tab="audit";render()};
var STYLE={resolved:{dash:"",color:"var(--fg)",w:1.6},guessed:{dash:"6 4",color:"var(--accent)",w:1.3},ambiguous:{dash:"2 3",color:"var(--bad)",w:1.3},unknown:{dash:"1 4",color:"var(--muted)",w:1}};
var KIND={class:"#7c3aed",struct:"#0891b2",interface:"#059669",enum:"#ca8a04",module:"#64748b",function:"#2563eb",field:"#db2777",file:"#94a3b8",folder:"#94a3b8",unknown:"#9ca3af"};
function caveat(){var d=state.data||{};return el("div",{class:"banner",text:(d.caveat||"Heuristic graph.")+" Solid = resolved, dashed = guessed, red dotted = ambiguous, grey stub = unknown."})}
function render(){var app=document.getElementById("app");app.innerHTML="";
  document.getElementById("t-graph").className=state.tab==="graph"?"on":"";document.getElementById("t-audit").className=state.tab==="audit"?"on":"";
  if(!state.data){app.append(el("div",{class:"banner",text:"Waiting for a verse_graph tool result…"}));return}
  app.append(caveat());state.tab==="audit"?renderAudit(app):renderGraph(app)}
function layout(nodes,edges,W,H){var pos={},n=nodes.length,i,j,k=Math.sqrt(W*H/Math.max(n,1))*0.45;
  nodes.forEach(function(v,q){var a=2.399963*q,r=Math.sqrt(q+0.5)/Math.sqrt(n)*Math.min(W,H)*0.45;pos[v.id]={x:W/2+Math.cos(a)*r,y:H/2+Math.sin(a)*r,dx:0,dy:0}});
  var E=(state.data.graph.edges||[]).filter(function(e){return e.dst&&pos[e.src]&&pos[e.dst]&&e.src!==e.dst});
  var t=W/8,iters=n>200?80:200;
  for(var it=0;it<iters;it++){for(i=0;i<n;i++){pos[nodes[i].id].dx=0;pos[nodes[i].id].dy=0}
    for(i=0;i<n;i++)for(j=i+1;j<n;j++){var a=pos[nodes[i].id],b=pos[nodes[j].id],dx=a.x-b.x,dy=a.y-b.y,d=Math.sqrt(dx*dx+dy*dy)||0.01,f=k*k/d;a.dx+=dx/d*f;a.dy+=dy/d*f;b.dx-=dx/d*f;b.dy-=dy/d*f}
    E.forEach(function(e){var a=pos[e.src],b=pos[e.dst],dx=a.x-b.x,dy=a.y-b.y,d=Math.sqrt(dx*dx+dy*dy)||0.01,f=d*d/k;a.dx-=dx/d*f;a.dy-=dy/d*f;b.dx+=dx/d*f;b.dy+=dy/d*f});
    for(var id in pos){var p=pos[id];p.dx+=(W/2-p.x)*k*0.02;p.dy+=(H/2-p.y)*k*0.02;var m=Math.sqrt(p.dx*p.dx+p.dy*p.dy)||1;p.x+=p.dx/m*Math.min(m,t);p.y+=p.dy/m*Math.min(m,t);p.x=Math.max(20,Math.min(W-90,p.x));p.y=Math.max(14,Math.min(H-14,p.y))}
    t*=0.97}
  return pos}
function renderGraph(app){var G=state.data.graph;if(!G){app.append(el("div",{class:"banner",text:"No graph in this result. Call verse_graph_open_panel with seeds."}));return}
  var rels={};G.edges.forEach(function(e){rels[e.relation]=1});var chips=el("div",{class:"chips"});
  Object.keys(rels).sort().forEach(function(r){if(state.rel[r]===undefined)state.rel[r]=r!=="contains";var cb=el("input",{type:"checkbox"});cb.checked=state.rel[r];cb.onchange=function(){state.rel[r]=cb.checked;render()};chips.append(el("label",{},cb," "+r))});
  ["resolved","guessed","ambiguous","unknown"].forEach(function(r){var cb=el("input",{type:"checkbox"});cb.checked=state.res[r];cb.onchange=function(){state.res[r]=cb.checked;render()};chips.append(el("label",{class:"res-"+r},cb," "+r))});
  app.append(chips);
  if(G.truncated)app.append(el("div",{class:"banner"},"Truncated at the node budget. ",el("button",{class:"btn",text:"Expand frontier",on:function(){callTool("verse_graph_traverse",{seeds:(G.truncation_frontier||[]).slice(0,25),depth:1,__merge:1}).then(accept)}})));
  var edges=G.edges.filter(function(e){return state.rel[e.relation]!==false&&state.res[e.resolution]});
  var W=Math.max(320,(app.clientWidth||700)-290),H=440,nodes=G.nodes,pos=layout(nodes,edges,W,H);
  var svg=svgEl("svg",{viewBox:"0 0 "+W+" "+H});
  edges.forEach(function(e){var a=pos[e.src];if(!a)return;var s=STYLE[e.resolution]||STYLE.unknown;var targets=e.dst?[e.dst]:(e.candidates||[]);
    targets.forEach(function(t){var b=pos[t];if(!b)return;svg.append(svgEl("line",{x1:a.x,y1:a.y,x2:b.x,y2:b.y,stroke:s.color,"stroke-width":s.w,"stroke-dasharray":s.dash,opacity:0.75}))})});
  if(state.res.unknown){var stub={};(G.unknown_frontier||[]).forEach(function(e){var a=pos[e.src];if(!a||state.rel[e.relation]===false)return;var q=stub[e.src]=(stub[e.src]||0)+1;if(q>4)return;var ang=-0.6-q*0.5;var l=svgEl("line",{x1:a.x,y1:a.y,x2:a.x+Math.cos(ang)*16,y2:a.y+Math.sin(ang)*16,stroke:"var(--muted)","stroke-width":1,"stroke-dasharray":"1 3"});var tt=svgEl("title",{});tt.textContent=e.relation+" "+e.dst_name+" [unknown]";l.append(tt);svg.append(l)})}
  nodes.forEach(function(n){var p=pos[n.id];var g=svgEl("g",{style:"cursor:pointer"});g.append(svgEl("circle",{cx:p.x,cy:p.y,r:state.sel&&state.sel.symbol&&state.sel.symbol.id===n.id?8:6,fill:KIND[n.kind]||KIND.unknown}));
    var t=svgEl("text",{x:p.x+8,y:p.y+4,"font-size":"11",fill:"currentColor"});t.textContent=n.name;g.append(t);g.onclick=function(){state.source=null;callTool("verse_graph_symbol",{symbol:n.id}).then(accept)};svg.append(g)});
  var drawer=el("div",{class:"drawer"});fillDrawer(drawer);
  app.append(el("div",{class:"row"},el("div",{class:"grow"},svg),drawer));
  var leg=el("div",{class:"legend"});Object.keys(KIND).slice(0,8).forEach(function(k){leg.append(el("span",{text:"● "+k,style:"color:"+KIND[k]}))});app.append(leg)}
function fillDrawer(d){var s=state.sel;if(!s||!s.symbol){d.append(el("div",{class:"res-unknown",text:"Click a node to see its signature, location and edges. Source is only loaded if you press Open source."}));return}
  var y=s.symbol;d.append(el("b",{text:y.name}),el("div",{class:"res-unknown",text:y.kind+" · "+(y.file||"")+":"+(y.line||"")}),el("pre",{text:y.signature||""}));
  var b=el("div");[["Expand",function(){callTool("verse_graph_traverse",{seeds:[y.id],depth:1,direction:"both",__merge:1}).then(accept)}],["Impact",function(){callTool("verse_graph_impact",{symbol:y.id}).then(function(r){state.impact=r;render()})}],["Open source",function(){callTool("verse_graph_symbol",{symbol:y.id,include_source:true}).then(accept)}]].forEach(function(x){b.append(el("button",{class:"btn",text:x[0],on:x[1]})," ")});d.append(b);
  if(state.source)d.append(el("h3",{text:"Source ("+state.source.file+":"+state.source.start_line+")"}),el("pre",{text:state.source.text}));
  if(state.impact&&state.impact.symbol&&state.impact.symbol.id===y.id){d.append(el("h3",{text:"Impact"}));Object.keys(state.impact.totals||{}).forEach(function(k){d.append(el("div",{text:k+": "+state.impact.totals[k]}))})}
  d.append(el("h3",{text:"Outgoing"}));(s.outgoing||[]).slice(0,40).forEach(function(e){d.append(el("div",{class:"res-"+e.resolution,text:e.relation+" → "+(e.dst?short(e.dst):e.dst_name)+" ["+e.resolution+"]"}))});
  d.append(el("h3",{text:"Incoming"}));(s.incoming||[]).slice(0,40).forEach(function(e){d.append(el("div",{class:"res-"+e.resolution,text:short(e.src)+" → "+e.relation+" ["+e.resolution+"]"}))})}
function table(head,rows){var t=el("table");var tr=el("tr");head.forEach(function(h){tr.append(el("th",{text:h}))});t.append(tr);rows.forEach(function(r){var x=el("tr");r.forEach(function(c){x.append(el("td",{},c instanceof Node?c:String(c==null?"":c)))});t.append(x)});if(!rows.length){var e=el("tr");e.append(el("td",{text:"none",colspan:head.length,class:"res-unknown"}));t.append(e)}return t}
function renderAudit(app){var a=state.data.audit,s=state.data.stats||(a&&a.stats)||{};if(!a){app.append(el("div",{class:"banner",text:"No audit in this result."}),el("button",{class:"btn",text:"Run audit",on:function(){callTool("verse_graph_audit",{}).then(function(r){state.data.audit=r;render()})}}));return}
  var r=s.edges_by_resolution||{};var cards=el("div",{class:"cards"});[["Files",s.files],["Declarations",s.declarations],["Edges",s.edges],["Ambiguous",a.ambiguous_count],["Unknown names",a.unknown_frontier_count],["Cycles",a.cycle_count],["Rule violations",a.rule_violation_count],["Unreachable under policy",a.unreachable_under_policy_count]].forEach(function(c){cards.append(el("div",{class:"card"},el("b",{text:c[1]==null?"–":c[1]}),c[0]))});app.append(cards);
  var tot=(r.resolved||0)+(r.guessed||0)+(r.ambiguous||0)+(r.unknown||0)||1;var bar=el("div",{class:"bar",title:"Edge resolution coverage"});[["resolved","var(--fg)"],["guessed","var(--accent)"],["ambiguous","var(--bad)"],["unknown","var(--muted)"]].forEach(function(x){bar.append(el("div",{style:"width:"+(100*(r[x[0]]||0)/tot)+"%;background:"+x[1],title:x[0]+" "+(r[x[0]]||0)}))});
  app.append(el("div",{class:"res-unknown",text:"Edge resolution (all evidence is lexical; nothing is compiler-verified)"}),bar);
  app.append(el("h3",{text:"Cycles"}),table(["level","path","weakest link"],(a.cycles||[]).map(function(c){return[c.level,c.path.map(short).join(" → "),el("span",{class:"res-"+c.weakest_link,text:c.weakest_link})]})));
  app.append(el("h3",{text:"Rule violations"}),table(["rule","from","to","edge"],(a.rule_violations||[]).map(function(v){return[v.rule,v.from.name,v.to.name,el("span",{class:"res-"+v.resolution,text:v.relation+" ["+v.resolution+"]"})]})));
  app.append(el("h3",{text:"Unreachable under policy (not \\"unused\\")"}),el("div",{class:"res-unknown",text:a.unreachable_note||""}),table(["symbol","kind","where"],(a.unreachable_under_policy||[]).map(function(u){return[u.name,u.kind,u.file+":"+u.line]})));
  app.append(el("h3",{text:"Ambiguous references"}),table(["name","from","candidates"],(a.ambiguous||[]).map(function(x){return[x.name,short(x.from),(x.candidates||[]).map(short).join(", ")]})));
  app.append(el("h3",{text:"Unknown frontier (often Epic / Verse API; check with get_symbol)"}),table(["name","relations","count"],(a.unknown_frontier||[]).slice(0,40).map(function(u){return[u.name,(u.relations||[]).join(", "),u.count]})))}
})();
</script></body></html>`;
