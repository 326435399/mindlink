import fs from 'node:fs';
import path from 'node:path';
const BASE='http://127.0.0.1:5178';
const KB_DIR='E:/学习的思考/mindlink/kb';
const corpus=JSON.parse(fs.readFileSync(path.join(KB_DIR,'corpus.json'),'utf8'));
const build=JSON.parse(fs.readFileSync(path.join(KB_DIR,'build-result.json'),'utf8'));
const concepts=JSON.parse(fs.readFileSync(path.join(KB_DIR,'concepts-result.json'),'utf8'));
async function api(p,options={}){const res=await fetch(BASE+p,options); if(res.status===204) return null; const data=await res.json().catch(()=>({})); if(!res.ok) throw new Error(`${options.method||'GET'} ${p} → ${res.status} ${data.error||''}`); return data;}
const jsonOpts=(method,body)=>({method,headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
const RECORD_RE=/^思维导图\/(1_计划跟踪|_总结|9\.解决问题存档)(\/|$)/;
const recordMaps=corpus.maps.filter(m=>m.status==='ok'&&m.mapId&&RECORD_RE.test(m.folder));
function groupOf(m){
 const f=m.folder.replace(/^思维导图\//,''); const segs=f.split('/');
 if(segs[0]==='1_计划跟踪'){ const sub=segs[1]||''; if(sub==='0_计划迭代'||!sub) return {key:'iter',title:'年度计划与迭代',folder:'记录汇总/计划跟踪',desc:'年度计划与迭代过程记录'}; const year=(sub.match(/^20\d\d/)||[''])[0]||sub; return {key:'plan-'+year,title:`${year}年度计划跟踪`,folder:'记录汇总/计划跟踪',desc:`${year} 年的月度/周度计划、执行与回顾记录`}; }
 if(segs[0]==='_总结') return {key:'summary',title:'总结与思考',folder:'记录汇总/总结与思考',desc:'个人总结、思考、灵感、作品展示等记录'};
 if(segs[0]==='9.解决问题存档') return {key:'problems',title:'问题解决存档',folder:'记录汇总/问题解决存档',desc:'项目与生活中的问题、方案、实施记录'};
 return {key:'other',title:'其他记录',folder:'记录汇总',desc:'其他记录'};
}
const groups=new Map();
for(const m of recordMaps){ const g=groupOf(m); if(!groups.has(g.key)) groups.set(g.key,{...g,maps:[]}); groups.get(g.key).maps.push(m); }
const groupList=[...groups.values()].sort((a,b)=>a.folder!==b.folder?a.folder.localeCompare(b.folder,'zh-CN'):a.title.localeCompare(b.title,'zh-CN',{numeric:true}));
for(const g of groupList){ g.maps.sort((a,b)=>a.rel.localeCompare(b.rel,'zh-CN',{numeric:true})); g.nodes=g.maps.reduce((s,m)=>s+m.nodeCount,0); }

let all=await api('/api/maps');
let ids=new Set(all.maps.map(m=>m.id));
const oldGenKeys=[...Object.keys(build.createdMaps),...Object.keys(concepts.created)].filter(k=>/(1_计划跟踪|_总结|9\.解决问题存档)/.test(k));
const oldGenIds=[];
for(const k of oldGenKeys){ const rec=build.createdMaps[k]||concepts.created[k]; if(rec?.id && ids.has(rec.id)){ try{ await api(`/api/maps/${rec.id}`,{method:'DELETE'}); oldGenIds.push(rec.id); console.log('删除旧生成图',k); }catch(e){ console.log('删除旧生成图失败',k,e.message);} } }
let delOrig=0;
for(const m of recordMaps){ try{ await api(`/api/maps/${m.mapId}`,{method:'DELETE'}); delOrig++; }catch(e){ if(!/404/.test(e.message)) console.log('删除原图失败',m.title,e.message); } }
console.log('本次删除旧生成图',oldGenIds.length,'原始记录',delOrig);

// 删除旧记录空文件夹
try{
 const {folders}=await api('/api/folders');
 const prefixes=['思维导图/1_计划跟踪','思维导图/_总结','思维导图/9.解决问题存档'];
 const targets=folders.filter(f=>prefixes.some(p=>f===p||f.startsWith(p+'/'))).sort((a,b)=>b.split('/').length-a.split('/').length);
 let removed=0;
 for(const f of targets){ try{ await api('/api/folders?path='+encodeURIComponent(f),{method:'DELETE'}); removed++; }catch(e){ console.log('跳过空文件夹',f,e.message); } }
 console.log('清理旧记录文件夹',removed);
}catch(e){ console.log('清理文件夹异常',e.message); }

// 读取合并后的图与索引
all=await api('/api/maps');
const findMap=(title,folder)=>all.maps.find(m=>m.title===title&&(!folder||m.folder===folder));
const indexMeta=findMap('记录汇总 · 总索引','记录汇总');
if(!indexMeta) throw new Error('找不到记录总索引');
const indexMap=await api('/api/maps/'+indexMeta.id);
const indexRootId=indexMap.data.nodeData.id;
for(const g of groupList){
 const title=`${g.title} · 记录汇总`;
 const meta=findMap(title,g.folder) || findMap(title);
 if(!meta) throw new Error('找不到汇总图 '+title);
 const full=await api('/api/maps/'+meta.id);
 g.merged={id:full.id,title,rootId:full.data.nodeData.id,nodeCount:full.nodeCount,folder:full.folder};
 console.log('汇总图',title,full.nodeCount,'节点');
}

// 更新总目录
const catId=build.createdMaps.catalog.id;
const cat=await api('/api/maps/'+catId);
const root=cat.data.nodeData;
const recordDomains=['1_计划跟踪','_总结','9.解决问题存档'];
root.children=(root.children||[]).filter(c=>!recordDomains.some(d=>String(c.topic||'').startsWith(d+'（')) && !String(c.topic||'').startsWith('🗂️ 记录汇总'));
const subNodes=groupList.map(g=>({id:`kb_cat_rec_${g.key}`,topic:`📘 ${g.title}（${g.maps.length} 份 → ${g.merged.nodeCount} 节点）`,note:g.desc}));
const openIdxNode={id:'kb_cat_rec_idx',topic:'📑 打开记录汇总索引',note:'查看所有记录分组与原始记录清单；分组节点上的 🔗 可打开汇总图'};
root.children.push({id:'kb_cat_records',topic:`🗂️ 记录汇总（${groupList.length} 张汇总图）`,note:`原来分散在「1_计划跟踪」「_总结」「9.解决问题存档」的 ${recordMaps.length} 份记录性脑图已合并成 ${groupList.length} 张汇总脑图：\n${groupList.map(g=>`· ${g.title}（${g.maps.length} 份 / ${g.nodes} 节点）`).join('\n')}\n\n原始 .xmind 仍在原目录未动；每个分组默认折叠，展开查看，点 🔗 打开对应汇总图。`,children:[openIdxNode,...subNodes]});
root.note=`共 15 个领域、740 张知识脑图（另有 ${recordMaps.length} 份记录性脑图已聚合为 ${groupList.length} 张汇总图，见「记录汇总」分支）。全部来自 C://BaiduSyncdisk//思维导图（原文件只读未改动）。/n结构：原目录层级分类文件夹 + 领域索引图 + 主题知识图（自动聚类）+ 核心概念体系 + 记录汇总。\n点击节点上的 🔗 可跳转；自动生成，可重新运行 kb-build 覆盖。`;
const saved=await api('/api/maps/'+catId,jsonOpts('PUT',{title:cat.title,data:cat.data,links:cat.links}));
const pairs=[{fromNodeId:openIdxNode.id,mapId:indexMeta.id,targetNodeId:indexRootId}];
for(const sn of subNodes){ const g=groupList.find(x=>`kb_cat_rec_${x.key}`===sn.id); if(g) pairs.push({fromNodeId:sn.id,mapId:g.merged.id,targetNodeId:g.merged.rootId}); }
for(const l of pairs){ const r=await api('/api/links',jsonOpts('POST',{from:{mapId:catId,nodeId:l.fromNodeId},to:{mapId:l.mapId,nodeId:l.targetNodeId}})); if(!r?.ok) console.log('链接失败',l.fromNodeId,r); }
console.log('总目录已更新，记录入口链接',pairs.length,'条；目录节点数',saved.nodeCount);

const out={generatedAt:new Date().toISOString(),recordCount:recordMaps.length,groups:groupList.map(g=>({key:g.key,title:g.title,folder:g.folder,desc:g.desc,sources:g.maps.map(m=>({title:m.title,rel:m.rel,nodeCount:m.nodeCount})),nodes:g.nodes,merged:g.merged})),index:{id:indexMeta.id,title:indexMeta.title,folder:indexMeta.folder,rootId:indexRootId,nodeCount:indexMap.nodeCount},archiveDir:path.join(KB_DIR,'archive-records')};
fs.writeFileSync(path.join(KB_DIR,'records-consolidate.json'),JSON.stringify(out,null,2));
const fin=await api('/api/maps');
console.log('完成：总脑图数',fin.maps.length,'记录汇总文件夹地图',fin.maps.filter(m=>String(m.folder).startsWith('记录汇总')).map(m=>m.title));
