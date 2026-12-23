// usage: node speed-table.mjs <dir>: medians per version, with the lowest and highest run.
import fs from "node:fs"; const d=process.argv[2]; const J=f=>JSON.parse(fs.readFileSync(d+"/"+f,"utf8"));
const med=a=>{const s=[...a].sort((x,y)=>x-y); return s[s.length>>1]}; const files=fs.readdirSync(d);
const vs=[...new Set(files.filter(f=>f.startsWith("grid-")).map(f=>f.replace(/^grid-(.*)-\d+\.json$/,"$1")))].sort();
const of=(k,v)=>files.filter(f=>f.startsWith(`${k}-${v}-`)&&/^\d+\.json$/.test(f.slice(k.length+v.length+2))).map(J);
const G=Object.fromEntries(vs.map(v=>[v,of("grid",v)])), S=Object.fromEntries(vs.map(v=>[v,of("group",v)]));
console.log("".padEnd(30)+"limit".padEnd(7)+vs.map(v=>v.padEnd(18)).join(""));
const row=(n,b,X,f)=>console.log(n.padEnd(30)+String(b).padEnd(7)+vs.map(v=>{const x=X[v].map(j=>{try{return f(j)}catch{return undefined}}).filter(Number.isFinite); return (x.length?`${med(x).toFixed(2)} (${Math.min(...x).toFixed(1)}-${Math.max(...x).toFixed(1)})`:"-").padEnd(18)}).join(""));
for(const [k,b] of [["focusMove",3],["toggleRowSelection",4],["selectAll",4]]) row(k+" script ms",b,G,x=>x.interactions[k].scriptMs);
for(const [k,b] of [["toggleRowSelection",8],["selectAll",8],["focusMove","-"],["sortChange","-"],["filterChange","-"]]) row(k+" to paint",b,G,x=>x.interactions[k].medianMs);
for(const [k,b] of [["vertical 1 row/frame",12],["horizontal 12 px/frame",10]]) {row(k.split(" ")[0]+" p95",b,G,x=>x.scroll[k].p95); row(k.split(" ")[0]+" long tasks",0,G,x=>x.scroll[k].longTasks)}
for(const k of Object.keys(G[vs[0]][0].mountMs)) row("mount "+k,"-",G,x=>x.mountMs[k]);
row("heap MB",40,G,x=>x.memory.heapDeltaMB);
const g=f=>x=>f(x.group??x);
row("groups expand ms",16,S,g(x=>x.groupsOfGroups.expand.workMs)); row("groups collapse ms",16,S,g(x=>x.groupsOfGroups.collapse.workMs));
row("rows expand / floor",2,S,g(x=>x.groupsOfRows.expand.workMs/x.groupsOfRows.floor.workMs)); row("rows collapse / floor",2,S,g(x=>x.groupsOfRows.collapse.workMs/x.groupsOfRows.floor.workMs));
if(fs.existsSync(d+"/load.txt")) console.log("load",fs.readFileSync(d+"/load.txt","utf8").split("\n").filter(Boolean).map(l=>l.split(" ")[3]).join(" "));
