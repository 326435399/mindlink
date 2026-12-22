// 把「记录性质」的 XMind（1_计划跟踪 / _总结 / 9.解决问题存档）合并成少数几张汇总脑图，
// 原始 Neuron 文件归档到 kb/archive-records/ 后从库中移除（原目录 .xmind 只读不动），并更新总目录。
import fs from 'node:fs';
import path from 'node:path';

const BASE = process.env.MINDLINK_BASE || 'http://127.0.0.1:5178';
const VAULT_DIR = process.env.MINDLINK_VAULT || 'E:/学习的思考/mindlink/vault';
const KB_DIR = process.env.MINDLINK_KB || 'E:/学习的思考/mindlink/kb';
const DRY = process.argv.includes('--dry');
const corpus = JSON.parse(fs.readFileSync(path.join(KB_DIR, 'corpus.json'), 'utf8'));
const build = JSON.parse(fs.readFileSync(path.join(KB_DIR, 'build-result.json'), 'utf8'));
const concepts = JSON.parse(fs.readFileSync(path.join(KB_DIR, 'concepts-result.json'), 'utf8'));

async function api(p, options = {}) {
  const res = await fetch(BASE + p, options);
  if (res.status === 204) return null;
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${options.method || 'GET'} ${p} → ${res.status} ${data.error || ''}`);
  return data;
}
const jsonOpts = (method, body) => ({ method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

const RECORD_RE = /^思维导图\/(1_计划跟踪|_总结|9\.解决问题存档)(\/|$)/;
const recordMaps = corpus.maps.filter((m) => m.status === 'ok' && m.mapId && RECORD_RE.test(m.folder));

// 分组规则
function groupOf(m) {
  const f = m.folder.replace(/^思维导图\//, '');
  const segs = f.split('/');
  if (segs[0] === '1_计划跟踪') {
    const sub = segs[1] || '';
    if (sub === '0_计划迭代' || !sub) return { key: 'iter', title: '年度计划与迭代', folder: '记录汇总/计划跟踪', desc: '年度计划与迭代过程记录' };
    const year = (sub.match(/^20\d\d/) || [''])[0] || sub;
    return { key: 'plan-' + year, title: `${year}年度计划跟踪`, folder: '记录汇总/计划跟踪', desc: `${year} 年的月度/周度计划、执行与回顾记录` };
  }
  if (segs[0] === '_总结') return { key: 'summary', title: '总结与思考', folder: '记录汇总/总结与思考', desc: '个人总结、思考、灵感、作品展示等记录' };
  if (segs[0] === '9.解决问题存档') return { key: 'problems', title: '问题解决存档', folder: '记录汇总/问题解决存档', desc: '项目与生活中的问题、方案、实施记录' };
  return { key: 'other', title: '其他记录', folder: '记录汇总', desc: '其他记录' };
}

const groups = new Map();
for (const m of recordMaps) {
  const g = groupOf(m);
  if (!groups.has(g.key)) groups.set(g.key, { ...g, maps: [] });
  groups.get(g.key).maps.push(m);
}
const groupList = [...groups.values()].sort((a, b) => {
  if (a.folder !== b.folder) return a.folder.localeCompare(b.folder, 'zh-CN');
  return a.title.localeCompare(b.title, 'zh-CN', { numeric: true });
});
for (const g of groupList) {
  g.maps.sort((a, b) => a.rel.localeCompare(b.rel, 'zh-CN', { numeric: true }));
  g.nodes = g.maps.reduce((s, m) => s + (m.nodeCount || 0), 0);
}
console.log('== 记录分组 ==');
for (const g of groupList) console.log(`${g.title} -> ${g.folder} | ${g.maps.length} 份 / ${g.nodes} 节点`);
console.log(`共 ${recordMaps.length} 份记录 -> ${groupList.length} 张汇总图`);
if (DRY) process.exit(0);

// ---------- 克隆节点并重映射 id ----------
function cloneTree(node, prefix, counter) {
  const out = { ...node, id: `${prefix}${++counter.n}` };
  if (Array.isArray(node.children) && node.children.length) {
    out.children = node.children.map((c) => cloneTree(c, prefix, counter));
  } else {
    delete out.children;
  }
  return out;
}

// ---------- 创建合并后的脑图 ----------
const created = [];
for (let gi = 0; gi < groupList.length; gi++) {
  const g = groupList[gi];
  const branchNodes = [];
  const usedTopics = new Map();
  let ni = 0;
  for (const m of g.maps) {
    const full = path.join(VAULT_DIR, m.fileName);
    const rec = JSON.parse(fs.readFileSync(full, 'utf8'));
    const srcRoot = rec.data.nodeData;
    const counter = { n: 0 };
    const prefix = `rc${gi}_${(++ni).toString(36)}_`;
    const branch = cloneTree(srcRoot, prefix, counter);
    let topic = String(srcRoot.topic || m.title || '记录').trim() || m.title || '记录';
    if (usedTopics.has(topic)) topic = `${topic}（${m.title}）`;
    usedTopics.set(topic, 1);
    branch.topic = topic;
    const origNote = srcRoot.note ? String(srcRoot.note) : '';
    branch.note = `来源：原记录「${m.title}」\n原文件夹：${m.folder}\n${m.nodeCount} 个节点` + (origNote ? `\n\n原备注：${origNote}` : '');
    if (branch.children?.length) branch.expanded = false;
    branchNodes.push(branch);
  }
  const rootNode = {
    id: `rec_root_${g.key}`,
    topic: `${g.title} · 记录汇总`,
    note: `合并了 ${g.maps.length} 份记录脑图（合计 ${g.nodes} 个节点）。\n${g.desc}。\n原始 .xmind 文件仍在原目录未改动；每条记录是一个分支，默认折叠，点分支左侧的 + 展开。`,
    children: branchNodes,
  };
  const title = `${g.title} · 记录汇总`;
  const meta = await api('/api/maps', jsonOpts('POST', { title, folder: g.folder }));
  const saved = await api(`/api/maps/${meta.id}`, jsonOpts('PUT', { title, data: { nodeData: rootNode, direction: 1 }, links: {} }));
  g.merged = { id: saved.id, title, folder: g.folder, rootId: rootNode.id, nodeCount: saved.nodeCount };
  created.push(g);
  console.log(`创建汇总图「${title}」id=${saved.id} nodes=${saved.nodeCount} -> ${g.folder}`);
}

// ---------- 记录总索引图（在记录汇总文件夹根下） ----------
const indexRootId = 'rec_index_root';
const indexChildren = [];
const indexLinkSpecs = [];
for (const g of groupList) {
  const mapNodes = g.maps.map((m) => ({
    id: `recl_${g.key}_${m.mapId.slice(-4)}`,
    topic: `${m.title}`,
    note: `原文件夹：${m.folder}\n${m.nodeCount} 个节点\n（已合并进「${g.title} · 记录汇总」）`,
  }));
  const gnode = {
    id: `recidx_${g.key}`,
    topic: `📘 ${g.title} · 记录汇总（${g.maps.length} 份 · ${g.nodes} 节点）`,
    note: `${g.desc}\n共 ${g.maps.length} 份记录合并为一张汇总脑图（${g.nodes} 个节点）。点 🔗 打开汇总图。`,
    children: mapNodes,
  };
  indexChildren.push(gnode);
  indexLinkSpecs.push({ nodeId: gnode.id, mapId: g.merged.id, targetNodeId: g.merged.rootId });
}
const indexRoot = {
  id: indexRootId,
  topic: '记录汇总 · 总索引',
  note: `原「1_计划跟踪」「_总结」「9.解决问题存档」里的 ${recordMaps.length} 份记录性脑图已按主题合并成 ${groupList.length} 张汇总脑图，不再分散成单个 Neuron 文件。\n原始 .xmind 未动；原始 Neuron 副本归档在 kb/archive-records/。\n下方每个分组节点上的 🔗 可打开对应汇总图。`,
  children: indexChildren,
};
const idxMeta = await api('/api/maps', jsonOpts('POST', { title: '记录汇总 · 总索引', folder: '记录汇总' }));
const idxSaved = await api(`/api/maps/${idxMeta.id}`, jsonOpts('PUT', { title: '记录汇总 · 总索引', data: { nodeData: indexRoot, direction: 1 }, links: {} }));
for (const l of indexLinkSpecs) {
  await api('/api/links', jsonOpts('POST', { from: { mapId: idxSaved.id, nodeId: l.nodeId }, to: { mapId: l.mapId, nodeId: l.targetNodeId } }));
}
console.log(`创建记录总索引 id=${idxSaved.id} nodes=${idxSaved.nodeCount}`);

// ---------- 归档原始 Neuron 文件并删除 ----------
const archiveDir = path.join(KB_DIR, 'archive-records');
fs.mkdirSync(archiveDir, { recursive: true });
for (const m of recordMaps) fs.copyFileSync(path.join(VAULT_DIR, m.fileName), path.join(archiveDir, m.fileName));
fs.writeFileSync(path.join(archiveDir, 'manifest.json'), JSON.stringify(recordMaps.map((m) => ({ rel: m.rel, mapId: m.mapId, fileName: m.fileName, title: m.title, nodeCount: m.nodeCount })), null, 2));
console.log(`已归档原始副本 ${recordMaps.length} 个到 ${archiveDir}`);

// 先删旧的生成图（索引/主题/概念里涉及记录领域的）
const oldGenKeys = [...Object.keys(build.createdMaps), ...Object.keys(concepts.created)].filter((k) => /(1_计划跟踪|_总结|9\.解决问题存档)/.test(k));
const oldGenIds = [];
for (const k of oldGenKeys) {
  const rec = build.createdMaps[k] || concepts.created[k];
  if (!rec?.id) continue;
  try { await api(`/api/maps/${rec.id}`, { method: 'DELETE' }); oldGenIds.push(rec.id); console.log(`删除旧生成图 ${k} (${rec.id})`); } catch (e) { console.log(`删除旧生成图失败 ${k}: ${e.message}`); }
}
for (const m of recordMaps) {
  try { await api(`/api/maps/${m.mapId}`, { method: 'DELETE' }); } catch (e) { console.log(`删除原图失败 ${m.title}: ${e.message}`); }
}
console.log(`已从库中移除 ${recordMaps.length} 份原始记录 Neuron 文件`);

// ---------- 清理空的旧记录文件夹 ----------
try {
  const { folders } = await api('/api/folders');
  const prefixes = ['思维导图/1_计划跟踪', '思维导图/_总结', '思维导图/9.解决问题存档'];
  const targets = folders.filter((f) => prefixes.some((p) => f === p || f.startsWith(p + '/'))).sort((a, b) => b.split('/').length - a.split('/').length);
  let removedFolders = 0;
  for (const f of targets) {
    try { await api('/api/folders?path=' + encodeURIComponent(f), { method: 'DELETE' }); removedFolders++; }
    catch (e) { console.log(`删除空文件夹跳过 ${f}: ${e.message}`); }
  }
  console.log(`清理旧记录文件夹 ${removedFolders} 个`);
} catch (e) { console.log('清理文件夹失败', e.message); }

// ---------- 更新总目录 ----------
try {
  const catId = build.createdMaps.catalog.id;
  const cat = await api(`/api/maps/${catId}`);
  const root = cat.data.nodeData;
  const recordDomains = ['1_计划跟踪', '_总结', '9.解决问题存档'];
  const before = root.children.length;
  root.children = (root.children || []).filter((c) => !recordDomains.some((d) => String(c.topic || '').startsWith(d + '（')));
  const recordIndexNodeId = 'kb_cat_records';
  const subNodes = groupList.map((g, i) => ({ id: `kb_cat_rec_${g.key}`, topic: `📘 ${g.title}（${g.maps.length} 份 → ${g.merged.nodeCount} 节点）`, note: g.desc }));
  const openIdxNode = { id: 'kb_cat_rec_idx', topic: '📑 打开记录汇总索引', note: '查看所有记录分组与原始记录清单；分组节点上的 🔗 可打开汇总图' };
  root.children.push({
    id: recordIndexNodeId,
    topic: `🗂️ 记录汇总（${groupList.length} 张汇总图）`,
    note: `原来分散在「1_计划跟踪」「_总结」「9.解决问题存档」的 ${recordMaps.length} 份记录性脑图已合并成 ${groupList.length} 张汇总脑图：\n${groupList.map((g) => `· ${g.title}（${g.maps.length} 份 / ${g.nodes} 节点）`).join('\n')}\n\n原始 .xmind 仍在原目录未动；每个分组默认折叠，展开查看，点 🔗 打开对应汇总图。`,
    children: [openIdxNode, ...subNodes],
  });
  root.note = `共 15 个领域、740 张知识脑图（另有 ${recordMaps.length} 份记录性脑图已聚合为 ${groupList.length} 张汇总图，见「记录汇总」分支）。全部来自 C:\\BaiduSyncdisk\\思维导图（原文件只读未改动）。\n结构：原目录层级分类文件夹 + 领域索引图 + 主题知识图（自动聚类）+ 核心概念体系 + 记录汇总。\n点击节点上的 🔗 可跳转；自动生成，可重新运行 kb-build 覆盖。`;
  await api(`/api/maps/${catId}`, jsonOpts('PUT', { title: cat.title, data: cat.data, links: cat.links }));
  // 链接：总目录记录分支 → 记录索引 / 汇总图
  const linkPairs = [{ fromNodeId: openIdxNode.id, mapId: idxSaved.id, targetNodeId: idxRootId }];
  for (const sn of subNodes) {
    const g = groupList.find((x) => `kb_cat_rec_${x.key}` === sn.id);
    if (g) linkPairs.push({ fromNodeId: sn.id, mapId: g.merged.id, targetNodeId: g.merged.rootId });
  }
  for (const l of linkPairs) {
    await api('/api/links', jsonOpts('POST', { from: { mapId: catId, nodeId: l.fromNodeId }, to: { mapId: l.mapId, nodeId: l.targetNodeId } }));
  }
  console.log(`总目录已更新：移除 ${before - (root.children.length - 1)} 个记录领域分支，新增记录汇总入口与 ${linkPairs.length} 条链接`);
} catch (e) { console.log('更新总目录失败:', e.message); }

const out = {
  generatedAt: new Date().toISOString(),
  recordCount: recordMaps.length,
  groups: groupList.map((g) => ({ key: g.key, title: g.title, folder: g.folder, sources: g.maps.map((m) => ({ title: m.title, rel: m.rel, nodeCount: m.nodeCount })), nodes: g.nodes, merged: g.merged })),
  index: { id: idxSaved.id, title: idxSaved.title, folder: idxSaved.folder, rootId: idxRootId, nodeCount: idxSaved.nodeCount },
  removedGeneratedMaps: oldGenIds,
  archiveDir,
};
fs.writeFileSync(path.join(KB_DIR, 'records-consolidate.json'), JSON.stringify(out, null, 2));
console.log('wrote kb/records-consolidate.json');
