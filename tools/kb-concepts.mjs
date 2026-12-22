// 在主题知识图聚类基础上，把同一主题内各脑图的顶层分支按归一化标题合并成「核心概念体系」图，
// 概念节点链接到出现该分支的源节点（双向链接，源节点出现反向链接）。
import fs from 'node:fs';
import path from 'node:path';

const BASE = process.env.MINDLINK_BASE || 'http://127.0.0.1:5178';
const KB_DIR = process.env.MINDLINK_KB || 'E:/学习的思考/mindlink/kb';
const DRY = process.argv.includes('--dry');
const corpus = JSON.parse(fs.readFileSync(path.join(KB_DIR, 'corpus.json'), 'utf8'));
const build = JSON.parse(fs.readFileSync(path.join(KB_DIR, 'build-result.json'), 'utf8'));
const byId = new Map(corpus.maps.filter((m) => m.mapId).map((m) => [m.mapId, m]));
const themeMaps = Object.entries(build.createdMaps).filter(([k]) => k.startsWith('theme:'));

async function api(p, options = {}) {
  const res = await fetch(BASE + p, options);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${options.method || 'GET'} ${p} → ${res.status} ${data.error || ''}`);
  return data;
}
const jsonOpts = (method, body) => ({ method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

function short(s, n) {
  s = String(s ?? '').replace(/\s+/g, ' ').trim();
  return s.length > n ? s.slice(0, n - 1) + '…' : s;
}
function normTopic(t) {
  return String(t || '')
    .replace(/^\s*(?:[0-9０-９]+|[一二三四五六七八九十]+)[、.．)）:：\-—]?\s*/g, '')
    .replace(/^[\s▸•·\-—*※#]+/, '')
    .replace(/\s+/g, ' ')
    .replace(/[。；;，,、]+$/g, '')
    .trim()
    .toLowerCase();
}
function displayTopic(t) {
  return String(t || '')
    .replace(/^\s*(?:[0-9０-９]+|[一二三四五六七八九十]+)[、.．)）:：\-—]?\s*/g, '')
    .replace(/^[\s▸•·\-—*※#]+/, '')
    .replace(/\s+/g, ' ')
    .trim();
}

const NOISE = new Set(['未命名', '分支主题', '主题名', '子主题', '中心主题', '未命名主题', '自由主题', '简介', '概述', '目录', '总结', '备注']);
function validTopic(t) {
  const d = displayTopic(t);
  return d.length >= 2 && d.length <= 60 && !NOISE.has(d);
}

let nodeSeq = 0;
const nid = (p) => `kb_${p}_${(++nodeSeq).toString(36)}`;
function N(prefix, topic, opts = {}) {
  const node = { id: opts.id || nid(prefix), topic: String(topic || '') };
  if (opts.note) node.note = opts.note;
  if (opts.children?.length) node.children = opts.children;
  return node;
}

function conceptize(domain, themeMap, idx) {
  const clNodes = themeMap.data.nodeData.children || [];
  const clusters = [];
  for (const clNode of clNodes) {
    const clTopic = clNode.topic || '';
    // 思维节点 → 源图映射：优先看生成图 links 里 mapNode → 源图根
    const mapNodes = clNode.children || [];
    const members = [];
    const seen = new Set();
    for (const mn of mapNodes) {
      const l = (themeMap.links?.[mn.id] || [])[0];
      const target = l?.to || '';
      const mapId = target.split(':')[0];
      const rec = byId.get(mapId);
      if (rec && !seen.has(rec.mapId)) { seen.add(rec.mapId); members.push(rec); }
    }
    if (!members.length) continue;
    const groups = new Map();
    for (const m of members) {
      const branches = Array.isArray(m.branches) ? m.branches : [];
      for (const b of branches) {
        if (!validTopic(b.topic)) continue;
        const key = normTopic(b.topic);
        if (!key || key.length < 2) continue;
        if (!groups.has(key)) groups.set(key, { variants: new Map(), occ: [] });
        const g = groups.get(key);
        const disp = displayTopic(b.topic);
        g.variants.set(disp, (g.variants.get(disp) || 0) + 1);
        g.occ.push({ m, b, disp });
      }
    }
    const concepts = [...groups.values()].map((g) => {
      const variants = [...g.variants.entries()].sort((a, b) => b[1] - a[1] || a[0].length - b[0].length);
      const title = variants[0][0];
      const sourceMaps = [...new Map(g.occ.map((o) => [o.m.mapId, o.m])).values()];
      return { title, key: normTopic(title), count: g.occ.length, sourceMaps, occ: g.occ };
    }).sort((a, b) => b.count - a.count || b.sourceMaps.length - a.sourceMaps.length || a.title.localeCompare(b.title, 'zh-CN'));
    const MAXC = 36;
    let capped = concepts.slice(0, MAXC);
    // 概念重复再合并（归一化后仍相同则跳过）
    const dedup = [];
    const seenKey = new Set();
    for (const c of capped) { if (seenKey.has(c.key)) continue; seenKey.add(c.key); dedup.push(c); }
    capped = dedup;
    const totalBranches = groups.size;
    const conceptNodes = [];
    const links = [];
    for (const c of capped) {
      // 链接到最多 3 个出现位置（优先有 id 的）
      const occ = [...c.occ].filter((o) => o.b.id).sort((a, b) => (b.b.childCount || 0) - (a.b.childCount || 0)).slice(0, 3);
      const srcList = c.sourceMaps.slice(0, 8).map((m) => `「${short(m.title, 34)}」`).join('、') + (c.sourceMaps.length > 8 ? ` 等 ${c.sourceMaps.length} 张` : '');
      const subTopics = [];
      for (const o of c.occ) for (const ch of o.b.children || []) if (ch && !subTopics.includes(ch)) subTopics.push(ch);
      const note = `合并 ${c.count} 处顶层分支 · 涉及 ${c.sourceMaps.length} 张脑图\n来源：${srcList}\n${subTopics.length ? '子主题：' + subTopics.slice(0, 8).join(' / ') : ''}`;
      const node = N('cnc', short(c.title, 64), { note });
      conceptNodes.push(node);
      for (const o of occ) links.push({ nodeId: node.id, mapId: o.m.mapId, nodeIdTarget: o.b.id, mapTitle: o.m.title, branch: o.disp });
    }
    // 簇说明：合并数量
    const clNote = `${members.length} 张脑图 · ${totalBranches} 个不同顶层分支 → 合并为 ${capped.length} 个核心概念${totalBranches > capped.length ? `（只显示出现较多的前 ${capped.length} 个，其余见主题知识图）` : ''}`;
    clusters.push({ name: clTopic.replace(/^主题\s*\d+\s*[｜|]\s*/, ''), note: clNote, members: members.length, concepts: capped.length, conceptNodes, links });
  }
  return clusters;
}

async function main() {
  const plan = [];
  for (const [key, meta] of themeMaps) {
    const domain = key.slice('theme:'.length);
    const themeMap = await api(`/api/maps/${meta.id}`);
    const clusters = conceptize(domain, themeMap);
    plan.push({ key, domain, meta, clusters });
  }
  console.log('== 核心概念体系预览 ==');
  let totalNodes = 0, totalLinks = 0;
  for (const p of plan) {
    const n = 1 + p.clusters.length + p.clusters.reduce((s, c) => s + c.concepts, 0);
    const l = p.clusters.reduce((s, c) => s + c.links.length, 0);
    totalNodes += n; totalLinks += l;
    console.log(`${p.domain}: ${p.clusters.length} 主题, ${p.clusters.reduce((s, c) => s + c.concepts, 0)} 概念, ${l} 条节点链接, 约 ${n} 节点`);
    for (const c of p.clusters.slice(0, 5)) console.log(`   [${c.members} 图] ${c.name} -> ${c.concepts} 概念`);
  }
  console.log(`TOTAL maps=${plan.length}, nodes≈${totalNodes}, links=${totalLinks}`);
  if (DRY) return;

  const created = {};
  const allLinks = [];
  for (const p of plan) {
    const children = p.clusters.map((c) => N('cnc', c.name, {
      note: c.note,
      children: c.conceptNodes,
    }));
    const rootNode = N('cnc', `${p.domain} · 核心概念体系`, {
      note: `${p.domain}：把同一主题下各脑图的顶层分支按标题归一化后合并成核心概念（自动第一版）。\n每个概念节点上的 🔗 可跳到出现该分支的原脑图节点；原节点也会出现反向链接。\n共 ${p.clusters.reduce((s, c) => s + c.concepts, 0)} 个概念；自动整理结果，建议结合「主题知识图」复核。`,
      children,
    });
    const meta = await api('/api/maps', jsonOpts('POST', { title: `核心概念 · ${p.domain}`, folder: '知识体系/核心概念' }));
    const saved = await api(`/api/maps/${meta.id}`, jsonOpts('PUT', { title: `核心概念 · ${p.domain}`, data: { nodeData: rootNode, direction: 1 }, links: {} }));
    console.log(`created「${saved.title}」id=${saved.id} nodes=${saved.nodeCount}`);
    created[`concept:${p.domain}`] = { id: saved.id, title: saved.title, folder: '知识体系/核心概念', rootId: rootNode.id, nodeCount: saved.nodeCount };
    for (const c of p.clusters) for (const l of c.links) allLinks.push({ fromMapId: saved.id, fromNodeId: l.nodeId, toMapId: l.mapId, toNodeId: l.nodeIdTarget, kind: 'concept', domain: p.domain });
  }

  console.log('== 建立概念→源分支链接 ==');
  let ok = 0, fail = 0;
  const failSamples = [];
  for (let i = 0; i < allLinks.length; i++) {
    const l = allLinks[i];
    try {
      const res = await api('/api/links', jsonOpts('POST', { from: { mapId: l.fromMapId, nodeId: l.fromNodeId }, to: { mapId: l.toMapId, nodeId: l.toNodeId } }));
      if (res?.ok) ok++; else { fail++; if (failSamples.length < 10) failSamples.push({ ...l, err: res?.error }); }
    } catch (err) {
      fail++;
      if (failSamples.length < 10) failSamples.push({ ...l, err: err.message });
    }
    if ((i + 1) % 300 === 0) console.log(`  links ${i + 1}/${allLinks.length} ok=${ok} fail=${fail}`);
  }
  console.log(`链接完成 ok=${ok} fail=${fail}`);

  // 更新总目录：每个领域下加「🧩 打开核心概念体系」并链接
  console.log('== 更新总目录 ==');
  try {
    const catMeta = build.createdMaps.catalog;
    const cat = await api(`/api/maps/${catMeta.id}`);
    let seq = 0;
    const catLinks = [];
    const root = cat.data.nodeData;
    for (const child of root.children || []) {
      const domain = (child.topic || '').split('（')[0].trim();
      const c = created[`concept:${domain}`];
      if (!c) continue;
      const node = { id: `kb_cat_concept_${(++seq).toString(36)}`, topic: '🧩 打开核心概念体系', note: `${domain}：把各脑图的顶层分支合并去重成核心概念，可直接跳转到源节点` };
      child.children = child.children || [];
      if (!child.children.some((x) => x.topic === node.topic)) child.children.push(node);
      catLinks.push({ nodeId: node.id, mapId: c.id, targetNodeId: c.rootId });
    }
    await api(`/api/maps/${catMeta.id}`, jsonOpts('PUT', { title: cat.title, data: cat.data, links: cat.links }));
    for (const l of catLinks) {
      const res = await api('/api/links', jsonOpts('POST', { from: { mapId: catMeta.id, nodeId: l.nodeId }, to: { mapId: l.mapId, nodeId: l.targetNodeId } }));
      if (!res?.ok) throw new Error(res?.error || 'catalog concept link failed');
    }
    console.log(`catalog updated: added ${catLinks.length} concept entries`);
  } catch (err) {
    console.error('更新总目录失败:', err.message);
  }

  const out = { generatedAt: new Date().toISOString(), created, links: { total: allLinks.length, ok, fail, samples: failSamples }, domains: plan.map((p) => ({ domain: p.domain, clusters: p.clusters.length, concepts: p.clusters.reduce((s, c) => s + c.concepts, 0) })) };
  fs.writeFileSync(path.join(KB_DIR, 'concepts-result.json'), JSON.stringify(out, null, 2));
  console.log('wrote kb/concepts-result.json');
}
main().catch((err) => { console.error(err); process.exit(1); });
