// 基于 kb/corpus.json 生成：总目录、领域索引、主题知识图（自动聚类）、体检报告，并建立节点级链接
// 用法：node tools/kb-build.mjs --dry 预览；去掉 --dry 写入 Neuron（通过 5178 API）
import fs from 'node:fs';
import path from 'node:path';

const BASE = process.env.MINDLINK_BASE || 'http://127.0.0.1:5178';
const KB_DIR = process.env.MINDLINK_KB || 'E:/学习的思考/mindlink/kb';
const DRY = process.argv.includes('--dry');
const corpus = JSON.parse(fs.readFileSync(path.join(KB_DIR, 'corpus.json'), 'utf8'));
const maps = corpus.maps.filter((m) => m.status === 'ok' && m.mapId);
const byRel = new Map(maps.map((m) => [m.rel, m]));

function domainOf(m) {
  const segs = String(m.folder || '').split('/').filter(Boolean);
  if (segs[0] === '思维导图') return segs[1] || '未分类';
  return segs[0] || '未分类';
}
function short(s, n) {
  s = String(s ?? '').replace(/\s+/g, ' ').trim();
  return s.length > n ? s.slice(0, n - 1) + '…' : s;
}
function relSub(m, domain) {
  const segs = String(m.folder || '').split('/').filter(Boolean);
  // 思维导图 / domain / ...sub
  return segs.slice(2).join('/');
}

// ---------------- 领域分组 ----------------
const domains = new Map();
for (const m of maps) {
  const d = domainOf(m);
  if (!domains.has(d)) domains.set(d, []);
  domains.get(d).push(m);
}
const domainList = [...domains.entries()].map(([name, list]) => ({
  name, list,
  nodes: list.reduce((s, m) => s + (m.nodeCount || 0), 0),
})).sort((a, b) => b.list.length - a.list.length);

// ---------------- 向量与聚类 ----------------
const NAME_STOP = new Set(['学习', '教程', '笔记', '总结', '记录', '视频', '课程', '内容', '相关', '问题', '方法', '使用', '操作', '设置', '属性', '功能', '文件', '项目', '工作', '计划', '复习', '资料', '文档', '说明', '基础', '入门', '高级', '进阶', '系列', '汇总', '大全', '部分', '其他', '未命名', '分支主题', '主题名', '素材', '资源', '链接', '网站', '官网', '教程系列', '系列教程', '学习笔记', '学习资料', '网课', '课程笔记', '知识点', '知识', '总结笔记', '第一部分', '第二部分', '第三部分', '目录', '前言', '简介', '介绍', '概述', '小结', '作业', '练习', '案例', '实战', '分享', '会议', '记录', '小结', '自己', '一些', '这个', '那个', '如何', '怎么', '什么', '为什么', '需要', '可以', '可能', '应该', '时候', '开始', '完成', '效果', '方法', '步骤']);
function addTextTerms(text, weight, counter) {
  const t = String(text || '');
  if (!t) return;
  for (const m of t.matchAll(/[A-Za-z][A-Za-z0-9+#._-]{1,24}/g)) {
    const w = m[0].toLowerCase().replace(/^[._-]+|[._-]+$/g, '');
    if (w.length >= 2 && !NAME_STOP.has(w)) counter.set(w, (counter.get(w) || 0) + weight);
  }
  for (const m of t.matchAll(/[\u4e00-\u9fff]{2,}/g)) {
    const run = m[0];
    for (let i = 0; i < run.length - 1; i++) {
      const g = run.slice(i, i + 2);
      if (NAME_STOP.has(g)) continue;
      counter.set(g, (counter.get(g) || 0) + weight);
    }
    if (run.length >= 3) {
      for (let i = 0; i < run.length - 2; i++) {
        const g = run.slice(i, i + 3);
        if (NAME_STOP.has(g)) continue;
        counter.set(g, (counter.get(g) || 0) + weight * 0.6);
      }
    }
  }
}
// 领域内构建 TF-IDF 向量（字符 2/3 gram + 英文词），用于相似度聚类与关联
function buildDomainVectors(list) {
  const raw = list.map((m) => {
    const c = new Map();
    addTextTerms(m.title, 3.5, c);
    addTextTerms(m.rootTopic, 3, c);
    for (const [kw, sc] of (m.keywords || []).slice(0, 20)) {
      const w = Math.log(2 + (Number(sc) || 1));
      addTextTerms(kw, w, c);
    }
    for (const [lab, cnt] of m.labels || []) addTextTerms(lab, 2 + Math.min(3, cnt), c);
    for (const b of (m.branches || []).slice(0, 20)) addTextTerms(b.topic, 1.2, c);
    return c;
  });
  const n = list.length;
  const df = new Map();
  for (const c of raw) for (const term of c.keys()) df.set(term, (df.get(term) || 0) + 1);
  const vecs = raw.map((c) => {
    const vec = new Map();
    for (const [term, tf] of c) {
      const d = df.get(term) || 1;
      // 领域内太常见的词（>60% 文档）降权，但仍保留一点
      const idf = Math.log((n + 1) / (d + 0.5));
      const w = (1 + Math.log(tf)) * Math.max(0.15, idf);
      if (w > 0) vec.set(term, w);
    }
    return normalizeVec(vec);
  });
  return vecs;
}
function cosine(a, b) {
  if (a.size > b.size) { const t = a; a = b; b = t; }
  let s = 0;
  for (const [k, v] of a) { const w = b.get(k); if (w) s += v * w; }
  return s;
}
function addVec(target, vec, w = 1) {
  for (const [k, v] of vec) target.set(k, (target.get(k) || 0) + v * w);
}
function normalizeVec(vec) {
  let norm = 0;
  for (const v of vec.values()) norm += v * v;
  norm = Math.sqrt(norm) || 1;
  for (const [k, v] of vec) vec.set(k, v / norm);
  return vec;
}

function clusterDomain(domain, list, vecs) {
  const n = list.length;
  if (n <= 1) return [{ name: '默认主题', members: list }];
  const k = Math.min(24, Math.max(2, Math.round(Math.sqrt(n) * 1.05)));
  const kk = Math.min(k, n);
  const simCache = new Map();
  const sim = (i, j) => {
    if (i === j) return 1;
    const key = i < j ? i * 100000 + j : j * 100000 + i;
    let v = simCache.get(key);
    if (v === undefined) { v = cosine(vecs[i], vecs[j]); simCache.set(key, v); }
    return v;
  };
  // 第一个种子：与其他节点平均相似度最高的节点（medoid 近似）
  let first = 0, bestSum = -1;
  for (let i = 0; i < n; i++) {
    let s = 0;
    for (let j = 0; j < n; j++) s += sim(i, j);
    if (s > bestSum) { bestSum = s; first = i; }
  }
  const seeds = [first];
  while (seeds.length < kk) {
    let pick = -1, bestDist = -1;
    for (let i = 0; i < n; i++) {
      if (seeds.includes(i)) continue;
      let mx = -1;
      for (const s of seeds) mx = Math.max(mx, sim(i, s));
      const dist = 1 - mx;
      if (dist > bestDist) { bestDist = dist; pick = i; }
    }
    if (pick < 0) break;
    seeds.push(pick);
  }
  let assign = new Array(n).fill(-1);
  let centroids = seeds.map((s) => normalizeVec(new Map(vecs[s])));
  for (let iter = 0; iter < 15; iter++) {
    let changed = false;
    const next = new Array(n);
    for (let i = 0; i < n; i++) {
      let best = 0, bs = -Infinity;
      for (let c = 0; c < centroids.length; c++) {
        const s = cosine(vecs[i], centroids[c]);
        if (s > bs) { bs = s; best = c; }
      }
      next[i] = best;
      if (next[i] !== assign[i]) changed = true;
    }
    assign = next;
    // 空簇：从最大簇里拿最不属于它的点补进来
    for (let c = 0; c < centroids.length; c++) {
      if (assign.includes(c)) continue;
      const members = assign.map((a, i) => (a === 0 ? i : -1)).filter((i) => i >= 0);
      void members;
      let worst = -1, wi = -1;
      for (let i = 0; i < n; i++) {
        const a = assign[i];
        const cnt = assign.filter((x) => x === a).length;
        if (cnt <= 1) continue;
        const s = cosine(vecs[i], centroids[a]);
        const dist = -s;
        if (dist > worst) { worst = dist; wi = i; }
      }
      if (wi >= 0) { assign[wi] = c; changed = true; }
    }
    centroids = centroids.map((_, c) => {
      const v = new Map();
      for (let i = 0; i < n; i++) if (assign[i] === c) addVec(v, vecs[i]);
      if (!v.size) v.set('__empty' + c, 1);
      return normalizeVec(v);
    });
    if (!changed) break;
  }
  // 汇总簇命名
  const df = new Map();
  for (const m of list) for (const [t] of m.keywords || []) df.set(t, (df.get(t) || 0) + 1);
  const groups = [];
  for (let c = 0; c < centroids.length; c++) {
    const idxs = assign.map((a, i) => (a === c ? i : -1)).filter((i) => i >= 0);
    if (!idxs.length) continue;
    const members = idxs.map((i) => list[i]);
    const cf = new Map();
    const scoreSum = new Map();
    for (const m of members) {
      for (const [t, sc] of m.keywords || []) {
        if (NAME_STOP.has(String(t).toLowerCase())) continue;
        cf.set(t, (cf.get(t) || 0) + 1);
        scoreSum.set(t, (scoreSum.get(t) || 0) + (Number(sc) || 1));
      }
    }
    const minCf = members.length >= 4 ? 2 : 1;
    const terms = [...cf.entries()]
      .filter(([t, cnum]) => cnum >= minCf && String(t).length >= 2 && String(t).length <= 20)
      .map(([t, cnum]) => {
        const idf = Math.log((list.length + 1) / ((df.get(t) || 0) + 1)) + 1;
        const spec = cnum / Math.max(1, df.get(t) || 1);
        return { t, score: (scoreSum.get(t) || 0) * idf * (0.4 + spec) };
      })
      .sort((a, b) => b.score - a.score);
    let picked = terms.slice(0, 3).map((x) => x.t);
    if (!picked.length) {
      // 没有跨脑图共有的整词关键词时，用簇质心里区分度最高的 n-gram 去反查成员脑图里的整词关键词来命名
      const cvec = new Map();
      for (const i of idxs) addVec(cvec, vecs[i]);
      const ng = [...cvec.entries()]
        .filter(([t]) => String(t).length >= 2 && !NAME_STOP.has(t))
        .map(([t, v]) => [t, v * Math.log((list.length + 1) / ((df.get(t) || 0) + 1) + 1)])
        .sort((a, b) => b[1] - a[1]);
      for (const [gram] of ng) {
        let bestPhrase = '';
        let bestCnt = 0;
        for (const m of members) {
          for (const [kw] of m.keywords || []) {
            const k = String(kw);
            if (k.includes(gram) && k.length <= 16 && !NAME_STOP.has(k.toLowerCase())) {
              const cnt = members.filter((mm) => (mm.keywords || []).some(([x]) => String(x) === k)).length;
              if (cnt > bestCnt) { bestCnt = cnt; bestPhrase = k; }
            }
          }
        }
        const phrase = bestPhrase || (/^[a-z0-9+#._-]+$/i.test(gram) ? gram : '');
        if (phrase && !picked.includes(phrase)) picked.push(phrase);
        if (picked.length >= 3) break;
      }
      if (!picked.length) picked = ['综合主题'];
    }
    const name = short(picked.join(' · '), 46);
    groups.push({ name, terms: terms.slice(0, 8).map((x) => x.t), members, _score: scoreSum });
  }
  // 去重命名
  const seen = new Map();
  for (const g of groups) {
    const base = g.name;
    let name = base, i = 2;
    while (seen.has(name)) name = short(base, 38) + ' ' + (i++);
    seen.set(name, 1);
    g.name = name;
  }
  groups.sort((a, b) => b.members.length - a.members.length || a.name.localeCompare(b.name, 'zh-CN'));
  return groups;
}

// ---------------- 相似脑图（同领域） ----------------
function relatedPairs(list, vecs) {
  const n = list.length;
  const edges = [];
  for (let i = 0; i < n; i++) {
    const cand = [];
    for (let j = 0; j < n; j++) {
      if (i === j) continue;
      const s = cosine(vecs[i], vecs[j]);
      if (s >= 0.18) cand.push([s, j]);
    }
    cand.sort((a, b) => b[0] - a[0]);
    let added = 0;
    for (const [s, j] of cand) {
      if (added >= 2) break;
      const a = Math.min(i, j), b = Math.max(i, j);
      if (!edges.some((e) => e.a === a && e.b === b)) {
        edges.push({ a, b, sim: s });
        added++;
      }
    }
  }
  // 每个节点度数上限 3
  const deg = new Array(n).fill(0);
  edges.sort((x, y) => y.sim - x.sim);
  const kept = [];
  for (const e of edges) {
    if (deg[e.a] >= 3 || deg[e.b] >= 3) continue;
    deg[e.a]++; deg[e.b]++;
    kept.push(e);
  }
  return kept;
}

// ---------------- 预览统计 ----------------
console.log('domains:', domainList.map((d) => `${d.name}(${d.list.length})`).join(', '));
const clusterPlan = new Map();
for (const d of domainList) {
  const vecs = buildDomainVectors(d.list);
  d.vecs = vecs;
  const groups = clusterDomain(d.name, d.list, vecs);
  const edges = d.list.length >= 3 ? relatedPairs(d.list, vecs) : [];
  clusterPlan.set(d.name, { groups, edges });
  console.log(`\n[${d.name}] ${d.list.length} 张 → ${groups.length} 个主题, 关联边 ${edges.length}`);
  for (const g of groups.slice(0, 30)) console.log(`   ${String(g.members.length).padStart(3)}  ${g.name}`);
}
let totalClusters = 0, totalEdges = 0;
for (const p of clusterPlan.values()) { totalClusters += p.groups.length; totalEdges += p.edges.length; }
console.log(`\nTOTAL clusters=${totalClusters}, relatedEdges=${totalEdges}`);

if (DRY) process.exit(0);

// ---------------- 写入 Neuron ----------------
async function api(p, options = {}) {
  const res = await fetch(BASE + p, options);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${options.method || 'GET'} ${p} → ${res.status} ${data.error || ''}`);
  return data;
}
const jsonOpts = (method, body) => ({ method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

let nodeSeq = 0;
function nid(prefix) { return `kb_${prefix}_${(++nodeSeq).toString(36)}`; }
function N(prefix, topic, opts = {}) {
  const node = { id: opts.id || nid(prefix), topic: String(topic || '') };
  if (opts.note) node.note = opts.note;
  if (opts.tags && opts.tags.length) node.tags = opts.tags;
  if (opts.children && opts.children.length) node.children = opts.children;
  return node;
}
const pendingLinks = [];
function queueLink(fromMapId, fromNodeId, toMapId, toNodeId, kind) {
  if (!fromMapId || !fromNodeId || !toMapId || !toNodeId) return;
  pendingLinks.push({ fromMapId, fromNodeId, toMapId, toNodeId, kind });
}
const createdMaps = {};
async function createGenerated(key, title, folder, rootNode) {
  const meta = await api('/api/maps', jsonOpts('POST', { title, folder }));
  const saved = await api(`/api/maps/${meta.id}`, jsonOpts('PUT', { title, data: { nodeData: rootNode, direction: 1 }, links: {} }));
  const rec = { id: saved.id, title, folder, rootId: rootNode.id, nodeCount: saved.nodeCount };
  createdMaps[key] = rec;
  console.log(`  created map「${title}」id=${saved.id} nodes=${saved.nodeCount} -> ${folder}`);
  return rec;
}
function mapLeaf(prefix, m) {
  const kws = (m.keywords || []).slice(0, 6).map((k) => k[0]).join('、');
  const note = `${m.nodeCount} 个节点${m.labels?.length ? ' · 标签：' + m.labels.slice(0, 4).map((l) => l[0]).join('、') : ''}\n关键词：${kws || '（无）'}\n${short(m.summary, 300)}`;
  return N(prefix, short(m.title, 60), { note });
}

// 1) 领域索引图
console.log('\n== 生成领域索引图 ==');
const indexByDomain = {};
for (const d of domainList) {
  const prefix = 'idx';
  const root = { folders: new Map(), maps: [] };
  for (const m of d.list) {
    let cur = root;
    const sub = relSub(m, d.name);
    for (const seg of sub ? sub.split('/') : []) {
      if (!cur.folders.has(seg)) cur.folders.set(seg, { folders: new Map(), maps: [] });
      cur = cur.folders.get(seg);
    }
    cur.maps.push(m);
  }
  function statsOf(node) {
    let cnt = node.maps.length, nds = node.maps.reduce((s, m) => s + (m.nodeCount || 0), 0);
    for (const f of node.folders.values()) { const st = statsOf(f); cnt += st.cnt; nds += st.nds; }
    return { cnt, nds };
  }
  function subOf(node) {
    const first = node.maps[0] || (() => { for (const f of node.folders.values()) { const x = subOf(f); if (x !== null) return x; } return null; })();
    // 用首张脑图的完整 folder 反推该文件夹路径
    if (!first) return null;
    return first;
  }
  const pendingLeaf = [];
  function buildChildren(node) {
    const out = [];
    const folders = [...node.folders.values()].sort((a, b) => (a.maps[0]?.folder || '').localeCompare(b.maps[0]?.folder || '', 'zh-CN', { numeric: true }));
    for (const f of folders) {
      const sample = f.maps[0] || (() => { let found = null; const w = (x) => { for (const m of x.maps) if (!found) found = m; for (const y of x.folders.values()) w(y); }; w(f); return found; })();
      const segName = sample ? String(sample.folder || '').split('/').pop() : '文件夹';
      const fnode = N(prefix, '📁 ' + segName);
      fnode.children = buildChildren(f);
      const st = statsOf(f);
      fnode.note = `${st.cnt} 张脑图 · ${st.nds.toLocaleString()} 个节点\n文件夹：${d.name}/${sample ? relSub(sample, d.name) : ''}`;
      out.push(fnode);
    }
    const ms = [...node.maps].sort((a, b) => String(a.title).localeCompare(String(b.title), 'zh-CN', { numeric: true }));
    for (const m of ms) {
      const leaf = mapLeaf(prefix, m);
      pendingLeaf.push({ leaf, m });
      out.push(leaf);
    }
    return out;
  }
  const children = buildChildren(root);
  const rootNode = N(prefix, `${d.name} · 领域索引`, {
    note: `${d.list.length} 张脑图 · ${d.nodes.toLocaleString()} 个节点\n按原文件夹层级整理的导航索引；点击节点上的 🔗 可跳转到对应脑图。本图自动生成。`,
    children,
  });
  const created = await createGenerated(`index:${d.name}`, `索引 · ${d.name}`, '知识体系/领域索引', rootNode);
  indexByDomain[d.name] = created;
  for (const { leaf, m } of pendingLeaf) queueLink(created.id, leaf.id, m.mapId, m.rootId, 'index');
}

// 2) 主题知识图（仅领域脑图数量 >= 6）
console.log('\n== 生成主题知识图 ==');
const themeByDomain = {};
for (const d of domainList) {
  if (d.list.length < 6) continue;
  const prefix = 'thm';
  const plan = clusterPlan.get(d.name);
  const clusterNodes = [];
  for (let ci = 0; ci < plan.groups.length; ci++) {
    const g = plan.groups[ci];
    const sorted = [...g.members].sort((a, b) => (b.nodeCount || 0) - (a.nodeCount || 0));
    const mapNodes = [];
    for (const m of sorted) {
      const leaf = mapLeaf(prefix, m);
      leaf.__srcMap = { mapId: m.mapId, nodeId: m.rootId };
      const branchKids = [];
      for (const b of (m.branches || []).slice(0, 3)) {
        if (!b.topic) continue;
        const bnode = N(prefix, '▸ ' + short(b.topic, 60), {
          note: `来自「${m.title}」· 该分支下 ${b.childCount} 个子主题${b.children?.length ? '\n' + b.children.join(' / ') : ''}`,
        });
        if (b.id) bnode.__srcBranch = { mapId: m.mapId, nodeId: b.id };
        branchKids.push(bnode);
      }
      leaf.children = branchKids;
      mapNodes.push(leaf);
    }
    const kws = g.terms.slice(0, 6).join('、');
    clusterNodes.push(N(prefix, `主题 ${ci + 1}｜${g.name}`, {
      note: `${g.members.length} 张脑图 · 自动聚类主题\n关键词：${kws || '—'}\n每张脑图下面列出 3 个顶层分支，节点上的 🔗 可直达原脑图对应位置。`,
      children: mapNodes,
    }));
  }
  const rootNode = N(prefix, `${d.name} · 主题知识图`, {
    note: `${d.list.length} 张脑图按主题自动聚类为 ${plan.groups.length} 个主题；每个脑图列出 3 个顶层分支并链接到原节点（原脑图节点会出现反向链接）。自动整理结果，供你复核后再深度调整。`,
    children: clusterNodes,
  });
  const created = await createGenerated(`theme:${d.name}`, `主题知识图 · ${d.name}`, '知识体系/主题知识图', rootNode);
  themeByDomain[d.name] = created;
  const walk = (node) => {
    if (node.__srcMap) queueLink(created.id, node.id, node.__srcMap.mapId, node.__srcMap.nodeId, 'theme-map');
    if (node.__srcBranch) queueLink(created.id, node.id, node.__srcBranch.mapId, node.__srcBranch.nodeId, 'theme-branch');
    for (const c of node.children || []) walk(c);
  };
  walk(rootNode);
}

// 3) 体检报告
console.log('\n== 生成体检报告 ==');
{
  const prefix = 'rep';
  const children = [];
  const totalNodes = maps.reduce((s, m) => s + (m.nodeCount || 0), 0);
  const totalLegacy = corpus.failed || [];
  children.push(N(prefix, '📊 总体统计', {
    note: `源目录：${corpus.root}`,
    children: [
      N(prefix, `源 .xmind 文件：${corpus.total} 个`),
      N(prefix, `已导入 Neuron：${corpus.importedCount} 张脑图`),
      N(prefix, `节点总数：${totalNodes.toLocaleString()}`),
      N(prefix, `未能导入：${totalLegacy.length} 个（旧版 XMind 8 格式）`, {
        note: totalLegacy.map((f) => f.rel).join('\n'),
        children: totalLegacy.map((f) => N(prefix, '⚠️ ' + path.basename(f.rel), { note: `路径：${f.rel}\n原因：${f.error || f.status}；可在 XMind 中另存为新版后重新导入。` })),
      }),
      ...domainList.slice(0, 15).map((d) => N(prefix, `领域 ${d.name}：${d.list.length} 张 / ${d.nodes.toLocaleString()} 节点`)),
    ],
  }));
  const dupTitle = corpus.duplicates?.byTitle || [];
  children.push(N(prefix, `🔁 同名脑图（${dupTitle.length} 组）`, {
    note: '不同文件夹下文件名相同的脑图，建议人工确认是否为不同版本或重复备份。',
    children: dupTitle.map((g) => N(prefix, `「${short(g.title, 42)}」×${g.rels.length}`, {
      children: g.rels.map((rel) => {
        const m = byRel.get(rel);
        return N(prefix, m ? `📄 ${short(m.title, 40)}` : rel, { note: `文件夹：${m ? m.folder : '?'}\n${m ? `${m.nodeCount} 个节点` : ''}` });
      }),
    })),
  }));
  const dupStruct = corpus.duplicates?.byStructure || [];
  children.push(N(prefix, `🧬 结构完全相同（${dupStruct.length} 组）`, {
    note: '节点主题层级完全一致的脑图（忽略节点 ID），通常是同一份资料的不同副本，可考虑保留一份并删除其余。',
    children: dupStruct.map((g, i) => N(prefix, `副本组 ${i + 1} ×${g.rels.length}`, {
      children: g.rels.map((rel) => {
        const m = byRel.get(rel);
        return N(prefix, m ? `📄 ${short(m.title, 40)}` : rel, { note: `文件夹：${m ? m.folder : '?'}\n${m ? `${m.nodeCount} 个节点` : ''}` });
      }),
    })),
  }));
  const kwCount = new Map();
  for (const m of maps) for (const [k] of (m.keywords || []).slice(0, 10)) kwCount.set(k, (kwCount.get(k) || 0) + 1);
  const topKw = [...kwCount.entries()].sort((a, b) => b[1] - a[1]).slice(0, 40).filter(([k]) => String(k).length >= 2 && !/^[0-9\-.]+$/.test(k));
  children.push(N(prefix, '🏷️ 全局高频关键词（自动提取）', {
    note: '按出现在各脑图的关键词数量排序，用于快速了解整个知识库的主题分布。',
    children: topKw.map(([k, c]) => N(prefix, `${k}（${c} 张脑图）`)),
  }));
  const rootNode = N(prefix, '知识库体检报告', {
    note: `自动生成于 ${new Date().toLocaleString('zh-CN')}；用于快速发现重复脑图、未导入文件和各领域规模。`,
    children,
  });
  createdMaps.report = await createGenerated('report', '知识库体检报告', '知识体系', rootNode);
}

// 4) 总目录（先建树、创建 map 后再补链接）
console.log('\n== 生成总目录 ==');
{
  const prefix = 'cat';
  const totalNodes = maps.reduce((s, m) => s + (m.nodeCount || 0), 0);
  const domainEntries = [];
  const domainNodes = [];
  for (const d of domainList) {
    const topKws = new Map();
    for (const m of d.list) for (const [k, sc] of (m.keywords || []).slice(0, 8)) topKws.set(k, (topKws.get(k) || 0) + (Number(sc) || 1));
    const kws = [...topKws.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10).map((x) => x[0]);
    const idxNode = N(prefix, '📑 打开领域索引', { note: `按文件夹层级查看 ${d.name} 的 ${d.list.length} 张脑图（单击 🔗 跳转）` });
    const kids = [idxNode];
    let thmNode = null;
    if (themeByDomain[d.name]) {
      thmNode = N(prefix, '🧠 打开主题知识图', { note: `按自动聚类主题重组 ${d.name} 的知识结构，可直达原脑图分支` });
      kids.push(thmNode);
    }
    kids.push(N(prefix, `关键词：${kws.join('、') || '—'}`));
    const dnode = N(prefix, `${d.name}（${d.list.length} 张 · ${d.nodes.toLocaleString()} 节点）`, {
      note: `文件夹：思维导图/${d.name}\n节点数：${d.nodes.toLocaleString()}\n自动提取关键词：${kws.join('、')}`,
      children: kids,
    });
    domainNodes.push(dnode);
    domainEntries.push({ d, idxNode, thmNode });
  }
  const reportNode = N(prefix, '🩺 知识库体检报告（重复 / 未导入 / 关键词）', { note: '同名脑图、结构完全相同的副本、旧格式无法导入文件、全局高频关键词。' });
  const rootNode = N(prefix, '思维导图知识库 · 总目录', {
    note: `共 ${maps.length} 张脑图 · ${totalNodes.toLocaleString()} 个节点 · ${domainList.length} 个领域，全部来自 C://BaiduSyncdisk//思维导图（原文件只读未改动）。/n结构：原目录层级分类文件夹 + 领域索引图 + 主题知识图（按主题自动聚类）。\n点击节点上的 🔗 可跳转；自动生成，可重新运行 kb-build 覆盖。`,
    children: [reportNode, ...domainNodes],
  });
  const created = await createGenerated('catalog', '00 知识库总目录', '知识体系', rootNode);
  for (const { d, idxNode, thmNode } of domainEntries) {
    const idx = indexByDomain[d.name];
    if (idx) queueLink(created.id, idxNode.id, idx.id, idx.rootId, 'catalog-index');
    const thm = themeByDomain[d.name];
    if (thm && thmNode) queueLink(created.id, thmNode.id, thm.id, thm.rootId, 'catalog-theme');
  }
  if (createdMaps.report) queueLink(created.id, reportNode.id, createdMaps.report.id, createdMaps.report.rootId, 'catalog-report');
}

// 5) 同领域相似脑图根节点互链（放最后，保证根节点默认链接先指向索引）
console.log('\n== 准备相似脑图互链 ==');
let relatedCount = 0;
for (const d of domainList) {
  const plan = clusterPlan.get(d.name);
  for (const e of plan.edges || []) {
    const a = d.list[e.a], b = d.list[e.b];
    if (!a?.rootId || !b?.rootId) continue;
    queueLink(a.mapId, a.rootId, b.mapId, b.rootId, 'related');
    relatedCount++;
  }
}
const kindCount = {};
for (const l of pendingLinks) kindCount[l.kind] = (kindCount[l.kind] || 0) + 1;
console.log('待建立链接:', JSON.stringify(kindCount), 'total', pendingLinks.length);

// 6) 逐条建立链接
console.log('\n== 建立节点级链接 ==');
let okLinks = 0, failLinks = 0;
const failSamples = [];
const tStart = Date.now();
for (let i = 0; i < pendingLinks.length; i++) {
  const l = pendingLinks[i];
  try {
    const res = await api('/api/links', jsonOpts('POST', { from: { mapId: l.fromMapId, nodeId: l.fromNodeId }, to: { mapId: l.toMapId, nodeId: l.toNodeId } }));
    if (res && res.ok) okLinks++;
    else { failLinks++; if (failSamples.length < 20) failSamples.push({ ...l, err: res?.error || 'not ok' }); }
  } catch (err) {
    failLinks++;
    if (failSamples.length < 20) failSamples.push({ ...l, err: err.message });
  }
  if ((i + 1) % 250 === 0) console.log(`  links ${i + 1}/${pendingLinks.length} ok=${okLinks} fail=${failLinks} elapsed=${Math.round((Date.now() - tStart) / 1000)}s`);
}
console.log(`链接完成：ok=${okLinks} fail=${failLinks} elapsed=${Math.round((Date.now() - tStart) / 1000)}s`);
if (failSamples.length) console.log('失败样例:', JSON.stringify(failSamples.slice(0, 8), null, 1));

// 7) 保存结果
const result = {
  generatedAt: new Date().toISOString(),
  corpusMaps: maps.length,
  margins: { domains: domainList.map((d) => ({ name: d.name, maps: d.list.length, nodes: d.nodes })) },
  clusters: [...clusterPlan.entries()].map(([domain, p]) => ({ domain, count: p.groups.length, groups: p.groups.map((g) => ({ name: g.name, size: g.members.length, terms: g.terms })) })),
  createdMaps,
  links: { total: pendingLinks.length, ok: okLinks, fail: failLinks, byKind: kindCount, failSamples },
};
fs.writeFileSync(path.join(KB_DIR, 'build-result.json'), JSON.stringify(result, null, 2));
console.log('wrote kb/build-result.json');
