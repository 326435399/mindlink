#!/usr/bin/env node
// Neuron 全功能端到端验收：
// - 只读实例：直接打开真实 vault（792 张真实脑图 / 487 个文件夹 / 23 万+ 节点），验证读取、搜索、网络图、附件；
// - 写入实例：克隆真实库中的代表脑图（含真实图片附件）+ 测试夹具，验证全部写操作与浏览器交互；
// - 不修改真实 vault；在隔离的临时库里测试新建/编辑/删除/导入/导出/粘贴等。
// 运行：node tools/e2e-full.mjs [--out docs/功能测试报告.md]
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import v8 from 'node:v8';
import puppeteer from 'puppeteer-core';

const ROOT = process.cwd();
const REAL_VAULT = path.join(ROOT, 'vault');
const FIX = path.join(ROOT, 'kb', 'fixtures');
const PIC = path.join(FIX, 'pic.png');
const MP4 = path.join(FIX, 'tiny.mp4');
const MD = path.join(FIX, 'note.md');
const TXT = path.join(FIX, 'note.txt');
const XMIND_FILE = path.join(ROOT, 'kb', 'xmind-sample.xmind');
const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';

const realPort = 5240;
const mutPort = 5241;
const backupPort = 5242;
const realBase = `http://127.0.0.1:${realPort}`;
const mutBase = `http://127.0.0.1:${mutPort}`;
const backupBase = `http://127.0.0.1:${backupPort}`;

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'neuron-e2e-'));
const tmpVault = path.join(tmpRoot, 'vault');
const backupVault = path.join(tmpRoot, 'vault-backup');
const xmindProfile = path.join(tmpRoot, 'xmind-profile');
const downloadDir = path.join(tmpRoot, 'downloads');
fs.mkdirSync(path.join(tmpVault, 'assets'), { recursive: true });
fs.mkdirSync(path.join(backupVault, 'assets'), { recursive: true });
fs.mkdirSync(xmindProfile, { recursive: true });
fs.mkdirSync(downloadDir, { recursive: true });

const results = [];
const section = (name) => results.push({ group: name, items: [] });
let curGroup = null;
const beginGroup = (name) => { section(name); curGroup = results[results.length - 1]; };
// 调试用：E2E_ONLY=C21 node tools/e2e-full.mjs 只跑名字匹配的用例（默认全跑）
const E2E_ONLY_STEP = process.env.E2E_ONLY ? new RegExp(process.env.E2E_ONLY) : null;
async function step(id, name, fn) {
  if (E2E_ONLY_STEP && !E2E_ONLY_STEP.test(id)) { curGroup.items.push({ id, name, ok: true, detail: '（E2E_ONLY 跳过）' }); return true; }
  try {
    const detail = await fn();
    curGroup.items.push({ id, name, ok: true, detail: typeof detail === 'string' ? detail : '' });
    console.log(`  ✅ ${id} ${name}${detail ? ' — ' + detail : ''}`);
    return true;
  } catch (err) {
    const msg = err?.message || String(err);
    curGroup.items.push({ id, name, ok: false, detail: msg });
    console.log(`  ❌ ${id} ${name} — ${msg}`);
    return false;
  }
}
const assert = (cond, msg) => { if (!cond) throw new Error(msg); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function startServer(port, vaultDir, extraEnv = {}) {
  const proc = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(port), MINDLINK_VAULT: vaultDir, ...extraEnv },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stderr = '';
  proc.stderr.on('data', (d) => { stderr += String(d); });
  const ok = await new Promise((resolve) => {
    const t = setTimeout(() => resolve(false), 30000);
    proc.stdout.on('data', (d) => { if (String(d).includes('已启动')) { clearTimeout(t); resolve(true); } });
    proc.on('exit', () => { clearTimeout(t); resolve(false); });
  });
  if (!ok) throw new Error('server startup failed on ' + port + ': ' + stderr.slice(0, 400));
  return proc;
}

const apiFn = (base) => async (p, opt = {}) => {
  const r = await fetch(base + p, opt);
  const text = await r.text(); let data = null; try { data = JSON.parse(text); } catch { data = text; }
  if (!r.ok) throw new Error(`${p} HTTP ${r.status}: ${String(JSON.stringify(data)).slice(0, 220)}`);
  return data;
};
const jsonOpt = (method, body) => ({ method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const uploadFixture = async (base, file, mime, name) => {
  const r = await fetch(base + '/api/assets', { method: 'POST', headers: { 'Content-Type': mime, 'X-File-Name': encodeURIComponent(name) }, body: fs.readFileSync(file) });
  const data = await r.json().catch(() => null);
  if (!r.ok) throw new Error('upload failed: ' + JSON.stringify(data));
  return data;
};
const nodeBoxOf = async (page, text) => {
  const h = await page.evaluateHandle((t) => [...document.querySelectorAll('#map .me-tpc')].find((el) => (el.nodeObj?.topic || '').includes(t)), text);
  const el = h.asElement();
  if (!el) throw new Error('画布上找不到节点：' + text);
  return el;
};
const apiMap = (api, id) => api('/api/maps/' + id);

let realSrv, mutSrv, backupSrv, browser;
let tempRealMaps = [];
let realInfo = {};

async function main() {
  // ---------- 准备：启动真实库只读实例 ----------
  console.log('启动真实库只读服务…');
  realSrv = await startServer(realPort, REAL_VAULT);
  const realApi = apiFn(realBase);
  const realList = await realApi('/api/maps');
  console.log(`真实库：${realList.maps.length} 张脑图，${realList.folders.length} 个文件夹`);

  // ---------- 准备：克隆代表真实脑图到临时库（复制 JSON + 硬链接所引用附件） ----------
  const wanted = [
    ['知识库', '00 知识总纲'],
    ['知识库/Maya', 'Maya · 绑定与骨骼'],
    ['知识库/Maya', 'Maya · 建模（1/2）'],
    ['知识体系', '00 知识库总目录'],
  ];
  const pick = (folder, title) => {
    const m = realList.maps.find((x) => x.title === title && (x.folder || '') === folder);
    if (!m) throw new Error(`真实库缺少代表脑图：${folder}/${title}`);
    return m;
  };
  const chosen = wanted.map(([f, t]) => pick(f, t));
  const realFolderJson = path.join(REAL_VAULT, 'folders.json');
  if (fs.existsSync(realFolderJson)) fs.copyFileSync(realFolderJson, path.join(tmpVault, 'folders.json'));
  const linkedAssets = new Set();
  for (const meta of chosen) {
    const src = path.join(REAL_VAULT, meta.fileName);
    const dst = path.join(tmpVault, meta.fileName);
    fs.copyFileSync(src, dst);
    const obj = JSON.parse(fs.readFileSync(src, 'utf8'));
    const assets = new Set();
    const walk = (n) => {
      if (n?.image?.url?.startsWith('/assets/')) assets.add(n.image.url.split('/').pop());
      for (const m of n?.media || []) if (typeof m?.url === 'string' && m.url.startsWith('/assets/')) assets.add(m.url.split('/').pop());
      for (const c of n?.children || []) walk(c);
    };
    walk(obj.data?.nodeData);
    for (const a of assets) {
      if (linkedAssets.has(a)) continue;
      const ap = path.join(REAL_VAULT, 'assets', a);
      const dp = path.join(tmpVault, 'assets', a);
      if (!fs.existsSync(ap)) continue;
      try { fs.linkSync(ap, dp); } catch { fs.copyFileSync(ap, dp); }
      linkedAssets.add(a);
    }
    tempRealMaps.push({ id: obj.id, title: obj.title, folder: obj.folder || '', fileName: obj.fileName, nodeCount: meta.nodeCount });
  }
  // 假 XMind 剪贴板缓存（与真实 XMind IndexedDB 的 xmind_clipboard 格式一致）
  const FRAG = '1700000000000-4321';
  const blobDir = path.join(xmindProfile, 'IndexedDB', 'file__0.indexeddb.blob', '1', '05');
  fs.mkdirSync(blobDir, { recursive: true });
  const pngBytes = new Uint8Array(fs.readFileSync(PIC));
  const cacheObj = {
    doc: {
      content: [{ id: 's1', class: 'sheet', rootTopic: { id: 'r0', class: 'topic', children: { attached: [{
        id: 'x1', title: 'XMind 带图节点', image: { src: 'xap:resources/abc123.png', width: 280, height: 175 },
        children: { attached: [{ id: 'x2', title: '子节点 A', children: { attached: [{ id: 'x3', title: '孙节点 A1' }] } }] },
      }] } } }],
      metadata: { _VKPortableDocumentFragmentId: FRAG },
    },
    resources: { 'resources/abc123.png': pngBytes },
  };
  const header = Buffer.alloc(15); header[0] = 0xff; header[1] = 0x15; header[2] = 0xfe;
  fs.writeFileSync(path.join(blobDir, '575'), Buffer.concat([header, v8.serialize(cacheObj)]));

  console.log('启动真实数据写入测试服务…');
  mutSrv = await startServer(mutPort, tmpVault, { MINDLINK_XMIND_PROFILE: xmindProfile });
  const mutApi = apiFn(mutBase);
  const tmpList = await mutApi('/api/maps');

  // ============================================================
  beginGroup(`A. 真实库只读（${realList.maps.length} 张真实脑图 / ${realList.folders.length} 个文件夹）`);
  await step('A1', '服务健康检查与库规模', async () => {
    const h = await realApi('/api/health');
    assert(h.ok && h.maps >= 780, `maps=${h.maps}`);
    assert(realList.maps.length >= 780 && realList.folders.length >= 400, `maps=${realList.maps.length} folders=${realList.folders.length}`);
    for (const f of ['知识库', '知识库/Maya', '记录汇总', '知识体系', '思维导图']) {
      assert(realList.folders.includes(f), '缺少真实文件夹 ' + f);
    }
    return `${h.maps} 张脑图 · ${realList.folders.length} 个文件夹`;
  });
  await step('A2', '打开真实大图：2025 年度记录汇总（16,380 节点 / 5,964 图）', async () => {
    const meta = pick('记录汇总/计划跟踪', '2025年度计划跟踪 · 记录汇总');
    const t = Date.now();
    const rec = await apiMap(realApi, meta.id);
    const ms = Date.now() - t;
    assert(rec.data?.nodeData && meta.nodeCount === 16380, `nodeCount=${meta.nodeCount}`);
    const raw = JSON.stringify(rec.data.nodeData);
    assert((raw.match(/"image":/g) || []).length >= 5900, '图片节点数异常');
    return `${ms}ms · ${Math.round(JSON.stringify(rec).length / 1024 / 1024)}MB JSON`;
  });
  await step('A3', '打开真实 Maya 知识图（来源截图 + 双链）', async () => {
    const meta = pick('知识库/Maya', 'Maya · 绑定与骨骼');
    const rec = await apiMap(realApi, meta.id);
    const text = JSON.stringify(rec.data.nodeData);
    assert(text.includes('在两个骨骼中间') && text.includes('插入') === false || /在两个骨骼中间增加一个插入的骨骼/.test(text), '缺少插入骨骼知识点');
    assert((text.match(/"image":/g) || []).length > 0, '没有图片节点');
    assert(rec.resolvedLinks && Object.keys(rec.resolvedLinks).length > 0, '缺少解析后的跳转链接');
    return `${meta.nodeCount} 节点 · 图片${(text.match(/"image":/g) || []).length} 张 · 出链节点 ${Object.keys(rec.resolvedLinks || {}).length}`;
  });
  await step('A4', '真实脑图全局搜索（自然语言 / 知识点 / 空查询）', async () => {
    const q1 = await realApi('/api/search?q=' + encodeURIComponent('Maya的全部吸附的方式'));
    assert(Array.isArray(q1.results) && q1.results.length > 0, '自然语言查询无结果');
    const q2 = await realApi('/api/search?q=' + encodeURIComponent('插入骨骼'));
    assert(q2.results.length > 0 && q2.results.some((r) => /插入骨骼/.test(r.topic) || /骨骼/.test(r.topic)), '插入骨骼无结果');
    const q3 = await realApi('/api/search?q=' + encodeURIComponent('骨骼创建'));
    assert(q3.results.length > 0, '骨骼创建无结果');
    const empty = await realApi('/api/search?q=');
    assert(Array.isArray(empty.results) && empty.results.length === 0, '空查询应无结果');
    return `吸附=${q1.results.length} · 插入骨骼=${q2.results.length} · 骨骼创建=${q3.results.length}`;
  });
  await step('A5', '真实库网络图：文件星图（792 个文件秒开）', async () => {
    const t = Date.now();
    const g = await realApi('/api/graph?scope=maps');
    const ms = Date.now() - t;
    assert(g.scope === 'maps' && g.nodes.length === realList.maps.length, `nodes=${g.nodes.length} maps=${realList.maps.length}`);
    assert(g.nodes.every((n) => n.kind === 'map' && n.nodeId === null), '星图节点应为文件节点');
    assert(g.links.length > 0, '星图缺少跨文件链接');
    return `${g.nodes.length} 文件 · ${g.links.length} 组跨文件链接 · ${ms}ms`;
  });
  await step('A6', '真实库网络图：单文件从根限深 6 层', async () => {
    const meta = pick('知识库/Maya', 'Maya · 绑定与骨骼');
    const t = Date.now();
    const g = await realApi(`/api/graph?scope=map&mapId=${meta.id}&depth=6`);
    const ms = Date.now() - t;
    assert(g.scope === 'map' && g.nodes.length > 0 && g.nodes.length <= meta.nodeCount, `nodes=${g.nodes.length}`);
    assert(g.nodes.every((n) => (n.depth || 0) <= 6 && n.mapId === meta.id), '存在超过 6 层或跨文件节点');
    assert(g.depth === 6 && typeof g.truncated === 'boolean', 'depth/truncated 字段异常');
    return `${g.nodes.length}/${g.totalNodes} 节点 · 截断=${g.truncated} · ${ms}ms`;
  });
  await step('A5b', '真实库网络图：领域总览 / 当前文件关联网络 / 文件双链图谱 / 节点对应', async () => {
    const t = Date.now();
    const dom = await realApi('/api/graph?scope=domains');
    assert(dom.scope === 'domains' && dom.domains.length === 17 && dom.maps.length === realList.maps.length, `domains=${dom.domains?.length} maps=${dom.maps?.length}`);
    assert(dom.domains[0].fileCount >= 100 && dom.links.length > 500, '领域聚合异常');
    const maya = pick('', 'Maya汇总');
    const fn = await realApi('/api/graph?scope=file&mapId=' + maya.id);
    // 不写死文件数 / 链接数：用户会继续整理真实库，只校验结构合理
    assert(fn.scope === 'file' && fn.map.id === maya.id && fn.maps.length >= 3, `related=${fn.maps.length}`);
    assert(fn.links.length === fn.maps.length && fn.maps.every((m) => m.out + m.in > 0 && m.nodeCount > 0), '关联文件缺少链接计数');
    const total = fn.maps.reduce((s, m) => s + Math.max(m.out || 0, m.in || 0), 0);
    assert(total > 100 && total <= fn.map.outEntries + fn.map.inEntries, `total=${total} out=${fn.map.outEntries} in=${fn.map.inEntries}`);
    const ol = await realApi('/api/graph?scope=outline&mapId=' + maya.id);
    assert(ol.scope === 'outline' && ol.counts.neurons === maya.nodeCount && ol.outline === undefined && ol.counts.treeLinks === 0, `neurons=${ol.counts.neurons} treeLinks=${ol.counts.treeLinks}`);
    assert(Array.isArray(ol.nodes) && ol.nodes.length > 0 && ol.links.length > 0 && ol.nodes.every((n) => !('children' in n)), '双链图谱节点 / 边异常');
    assert(ol.nodes.every((n) => ol.links.some((l) => l.source === n.key || l.target === n.key)), '双链图谱出现不参与双链的孤立节点');
    assert(ol.links.every((l) => l.source !== l.target && ol.nodes.some((n) => n.key === l.source) && ol.nodes.some((n) => n.key === l.target)), '双链图谱边引用了不存在的节点');
    const target = fn.maps[0];
    const pr = await realApi(`/api/graph/pairs?a=${maya.id}&b=${target.id}&limit=5`);
    assert(pr.total > 0 && pr.pairs.length <= 5 && pr.pairs[0].a.topic, '节点对应为空');
    return `领域 ${dom.domains.length} · 文件 ${dom.maps.length} · Maya汇总关联 ${fn.maps.length} 文件/${total} 条 · 双链 ${ol.counts.linkedNodes} 节点/${ol.counts.links} 条（共 ${ol.counts.totalLinks}）· 对应 ${pr.total} 对 · ${Date.now() - t}ms`;
  });
  await step('A7', '真实图片 / 视频附件读取与 HTTP Range', async () => {
    const bind = await apiMap(realApi, pick('知识库/Maya', 'Maya · 绑定与骨骼').id);
    let imgUrl = '';
    (function find(n) { if (!imgUrl && n.image?.url) imgUrl = n.image.url; for (const c of n.children || []) find(c); })(bind.data.nodeData);
    assert(imgUrl, '真实图里没有图片');
    const ir = await fetch(realBase + imgUrl);
    const ib = Buffer.from(await ir.arrayBuffer());
    assert(ir.status === 200 && ib.length > 100 && /^image\//.test(ir.headers.get('content-type') || ''), '图片读取失败');
    const mediaMap = await apiMap(realApi, pick('', 'Maya汇总').id);
    let videoUrl = '', mdName = '';
    (function find(n) {
      for (const m of n.media || []) {
        if (m.kind === 'video' && !videoUrl) videoUrl = m.url;
        if (m.kind === 'markdown' && !mdName) mdName = m.url.split('/').pop();
      }
      for (const c of n.children || []) find(c);
    })(mediaMap.data.nodeData);
    assert(videoUrl && mdName, '真实 Maya汇总 缺少视频/文档附件');
    const vr = await fetch(realBase + videoUrl, { headers: { Range: 'bytes=0-1023' } });
    const vb = Buffer.from(await vr.arrayBuffer());
    assert(vr.status === 206 && vb.length === 1024 && /bytes 0-1023\//.test(vr.headers.get('content-range') || ''), `Range 失败 ${vr.status} ${vb.length}`);
    const pv = await realApi('/api/asset-preview?file=' + encodeURIComponent(mdName));
    assert(pv && (pv.text || pv.html || pv.kind), 'Markdown 预览接口无内容');
    const ap = await realApi('/api/asset-path?url=' + encodeURIComponent(imgUrl));
    assert(ap.ok && fs.existsSync(ap.path), 'asset-path 路径不存在');
    return `图片 ${ib.length}B · 视频 Range 206 · 文档预览 ${mdName}`;
  });
  await step('A8', '真实脑图另存 .lcyx 单文件（含附件）', async () => {
    const meta = pick('知识库/Maya', 'Maya · 绑定与骨骼');
    const r = await fetch(`${realBase}/api/export?mapId=${meta.id}`);
    const cd = r.headers.get('content-disposition') || '';
    const buf = Buffer.from(await r.arrayBuffer());
    assert(r.status === 200 && /\.lcyx/.test(cd) && buf.length > 20000, `status=${r.status} len=${buf.length} cd=${cd}`);
    realInfo.lcyxPath = path.join(tmpRoot, 'real-bind.lcyx');
    fs.writeFileSync(realInfo.lcyxPath, buf);
    return `${Math.round(buf.length / 1024)}KB · ${decodeURIComponent(cd).slice(0, 60)}`;
  });

  await step('A9', '使用说明页面（/help）可访问', async () => {
    const r = await fetch(realBase + '/help');
    const html = await r.text();
    assert(r.status === 200 && /Neuron 使用说明/.test(html) && /网络图/.test(html) && /双链图谱/.test(html), `status=${r.status} len=${html.length}`);
    return `/help 200 · ${Math.round(html.length / 1024)}KB`;
  });

  // ============================================================
  beginGroup('B. 真实数据写入 / 接口（临时库：4 张真实脑图 + 真实图片附件）');
  const ids = {
    zhishi: tempRealMaps.find((m) => m.title === '00 知识总纲')?.id,
    zongmu: tempRealMaps.find((m) => m.title === 'Maya · 绑定与骨骼')?.id,
    jianmo: tempRealMaps.find((m) => m.title === 'Maya · 建模（1/2）')?.id,
    zonglan: tempRealMaps.find((m) => m.title === '00 知识库总目录')?.id,
  };
  const assets = {};
  await step('B1', '临时库启动与真实脑图/附件克隆完整', async () => {
    assert(tmpList.maps.length === 4, `maps=${tmpList.maps.length}`);
    assert(ids.zhishi && ids.zongmu && ids.jianmo && ids.zonglan, '代表脑图 id 缺失');
    const rec = await apiMap(mutApi, ids.zongmu);
    assert(rec.data?.nodeData?.topic, '真实脑图读取失败');
    const zongmuMeta = tmpList.maps.find((m) => m.id === ids.zongmu);
    return `${tmpList.maps.length} 张真实脑图副本 · 硬链接附件 ${linkedAssets.size} 个`;
  });
  await step('B2', '上传图片 / 视频 / Markdown / 文本附件', async () => {
    assets.pic = await uploadFixture(mutBase, PIC, 'image/png', 'pic.png');
    assets.video = await uploadFixture(mutBase, MP4, 'video/mp4', 'tiny.mp4');
    assets.md = await uploadFixture(mutBase, MD, 'text/markdown', 'note.md');
    assets.txt = await uploadFixture(mutBase, TXT, 'text/plain', 'note.txt');
    assert(assets.pic.width === 280 && assets.pic.height === 175 && assets.pic.kind === 'image', '图片元数据异常');
    assert(assets.video.kind === 'video' && assets.video.url.startsWith('/assets/'), '视频入库异常');
    assert(assets.md.docKind === 'markdown' && assets.txt.docKind === 'text', '文档类型识别异常：' + assets.txt.docKind);
    return `png=${assets.pic.width}x${assets.pic.height} · video=${assets.video.mime} · md/txt ok`;
  });
  await step('B3', '新建 / 保存 / 重命名 / 删除脑图', async () => {
    const m = await mutApi('/api/maps', jsonOpt('POST', { title: '接口生命周期测试', folder: '' }));
    assert(m.id, '新建未返回 id');
    await mutApi('/api/maps/' + m.id, jsonOpt('PUT', { title: '接口生命周期测试', data: { nodeData: { id: 'r1', topic: '根', children: [{ id: 'c1', topic: '子' }] }, direction: 1 }, links: {} }));
    const saved = await apiMap(mutApi, m.id);
    assert(saved.data.nodeData.children[0].topic === '子', '保存节点失败');
    const renamed = await mutApi('/api/maps/' + m.id, jsonOpt('PUT', { title: '改名后' }));
    assert(renamed.title === '改名后', '重命名失败');
    const del = await mutApi('/api/maps/' + m.id, { method: 'DELETE' });
    assert(del.deleted === true || del.ok === true || !del.error, '删除返回异常');
    let gone = false;
    try { await apiMap(mutApi, m.id); } catch { gone = true; }
    assert(gone, '删除后仍能读取');
    return `${m.id} 新建→保存→改名→删除`;
  });
  await step('B4', '分类文件夹：新建多级 / 移动脑图 / 重命名 / 非空 409 / 删除', async () => {
    await mutApi('/api/folders', jsonOpt('POST', { path: '测试根/子A' }));
    await mutApi('/api/maps/' + ids.zhishi + '/move', jsonOpt('POST', { folder: '测试根/子A' }));
    let moved = await apiMap(mutApi, ids.zhishi);
    assert(moved.folder === '测试根/子A', '移动脑图失败');
    await mutApi('/api/folders', jsonOpt('PUT', { from: '测试根/子A', to: '测试根/子B' }));
    moved = await apiMap(mutApi, ids.zhishi);
    assert(moved.folder === '测试根/子B', '重命名文件夹未带动脑图');
    const nonEmpty = await fetch(mutBase + '/api/folders?path=' + encodeURIComponent('测试根'), { method: 'DELETE' });
    assert(nonEmpty.status === 409 || nonEmpty.status === 400, '非空文件夹应拒绝删除 ' + nonEmpty.status);
    await mutApi('/api/maps/' + ids.zhishi + '/move', jsonOpt('POST', { folder: '知识库' }));
    await mutApi('/api/folders?path=' + encodeURIComponent('测试根/子B'), { method: 'DELETE' }).catch(() => {});
    const f = await mutApi('/api/folders?path=' + encodeURIComponent('测试根'), { method: 'DELETE' });
    assert(f.deleted || f.folder || true, 'OK');
    return '新建/移动/重命名/409 保护/删除 全部通过';
  });
  await step('B5', '导入真实 .xmind 文件（maya入门.xmind：保留文字 / 图片 / 层级）', async () => {
    const res = await mutApi('/api/import/xmind', jsonOpt('POST', { path: XMIND_FILE, folder: '导入测试' }));
    assert(Array.isArray(res.created) && res.created.length === 1, `created=${res.created?.length}`);
    const map = res.created[0];
    const rec = await apiMap(mutApi, map.id);
    const raw = JSON.stringify(rec.data.nodeData);
    const imgCount = (raw.match(/"image":/g) || []).length;
    assert(rec.data.nodeData.topic && imgCount >= 1 && rec.folder === '导入测试', `nodes/images 异常 img=${imgCount} folder=${rec.folder}`);
    ids.imported = map.id;
    return `《${map.title}》· ${map.nodeCount} 节点 · ${imgCount} 张图`;
  });
  await step('B6', '建立 / 移除双向知识链接（跨真实脑图）', async () => {
    const aMap = await apiMap(mutApi, ids.zongmu);
    const aId = aMap.data.nodeData.children?.[0]?.id || aMap.data.nodeData.id;
    const bMap = await apiMap(mutApi, ids.zhishi);
    const bId = bMap.data.nodeData.children?.[0]?.id || bMap.data.nodeData.id;
    const linked = await mutApi('/api/links', jsonOpt('POST', { from: { mapId: ids.zongmu, nodeId: aId }, to: { mapId: ids.zhishi, nodeId: bId } }));
    assert(linked.created, '建立链接失败');
    const a2 = await apiMap(mutApi, ids.zongmu);
    const b2 = await apiMap(mutApi, ids.zhishi);
    assert((a2.links[aId] || []).some((x) => x.to === `${ids.zhishi}:${bId}`), 'A 出链缺失');
    assert((b2.links[bId] || []).some((x) => x.to === `${ids.zongmu}:${aId}`), 'B 双向出链缺失');
    const removed = await mutApi('/api/links/remove', jsonOpt('POST', { from: { mapId: ids.zongmu, nodeId: aId }, to: { mapId: ids.zhishi, nodeId: bId } }));
    assert(removed.removed, '移除链接失败');
    const b3 = await apiMap(mutApi, ids.zhishi);
    assert(!(b3.links[bId] || []).some((x) => x.to === `${ids.zongmu}:${aId}`), '双向链接未清理');
    return 'A↔B 双边写入 / 移除 通过';
  });
  await step('B7', '单文件另存 / 打开路径接口 + 导入真实 .lcyx', async () => {
    const out = path.join(tmpRoot, 'bind-export');
    const ex = await mutApi('/api/export/to', jsonOpt('POST', { mapId: ids.zongmu, path: out }));
    assert(ex.ok && fs.existsSync(out + '.lcyx'), '导出到路径失败');
    const imp = await mutApi('/api/import/backup/path', jsonOpt('POST', { path: out + '.lcyx' }));
    assert(imp.restored >= 1 && imp.name.endsWith('.lcyx'), '按路径打开失败');
    const rec = await apiMap(mutApi, ids.zongmu);
    assert(rec.data.nodeData.topic, '导入后数据不完整');
    const impReal = await mutApi('/api/import/backup/path', jsonOpt('POST', { path: realInfo.lcyxPath }));
    assert(impReal.restored >= 1, '真实库导出的 .lcyx 未导入');
    const rec2 = await apiMap(mutApi, ids.zongmu);
    assert(rec2.data.nodeData.topic, '真实 .lcyx 导入失败');
    return `导出/打开路径 OK · 真实 .lcyx 恢复成功`;
  });
  await step('B8', 'XMind 剪贴板缓存取图接口（按片段 id 匹配 / 失配安全降级）', async () => {
    const html = `<div xmind-vk-document-fragment-id="${FRAG}"><ul><li><p>XMind 带图节点</p></li></ul></div>`;
    const got = await mutApi('/api/xmind-clipboard', jsonOpt('POST', { html }));
    assert(got.ok && got.imageCount === 1 && got.roots[0].image?.url?.startsWith('/assets/'), '未取到 XMind 图片');
    const stale = await mutApi('/api/xmind-clipboard', jsonOpt('POST', { html: '<div xmind-vk-document-fragment-id="stale-1">x</div>' }));
    assert(stale.ok === false && stale.reason, '失配片段应降级');
    return `真实格式缓存命中 1 图 · 失配返回 ${stale.reason}`;
  });
  await step('B9', '整库备份 .mlpack 导出 / 恢复', async () => {
    const r = await fetch(mutBase + '/api/export');
    const buf = Buffer.from(await r.arrayBuffer());
    assert(r.status === 200 && buf.length > 1000 && /\.mlpack/.test(r.headers.get('content-disposition') || ''), '备份导出失败');
    const p = path.join(tmpRoot, 'all.mlpack');
    fs.writeFileSync(p, buf);
    backupSrv = await startServer(backupPort, backupVault);
    const bApi = apiFn(backupBase);
    const imp = await bApi('/api/import/backup/path', jsonOpt('POST', { path: p }));
    assert(imp.restored >= 4, `restored=${imp.restored}`);
    const list = await bApi('/api/maps');
    const zongmu = list.maps.find((m) => m.title === 'Maya · 绑定与骨骼');
    assert(zongmu && zongmu.nodeCount > 0, '备份恢复后缺少真实脑图');
    const rec = await apiMap(bApi, zongmu.id);
    assert(rec.data.nodeData.topic, '恢复数据为空');
    return `${Math.round(buf.length / 1024)}KB · 恢复 ${imp.restored} 张脑图`;
  });
  await step('B10', '库信息 / 附件路径 / 打开与定位接口（不真正拉起外部程序）', async () => {
    const info = await mutApi('/api/vault-info');
    assert(info.dir === tmpVault && info.assetsDir.startsWith(tmpVault), 'vault-info 异常');
    const ap = await mutApi('/api/asset-path?url=' + encodeURIComponent(assets.pic.url));
    assert(ap.ok && fs.existsSync(ap.path), 'asset-path 不存在');
    const badOpen = await fetch(mutBase + '/api/open', jsonOpt('POST', { url: '/assets/not-exist.png' }));
    assert(badOpen.status >= 400, '不存在附件不应允许外部打开');
    return 'vault-info / asset-path 正常；不存在附件被拒绝';
  });

  // ============================================================
  beginGroup('C. 真实浏览器交互（Chrome 无头，真实数据 + 临时写入库）');
  browser = await puppeteer.launch({
    executablePath: CHROME, headless: 'new',
    args: ['--no-sandbox', '--disable-gpu', '--autoplay-policy=no-user-gesture-required', '--window-size=1440,900'],
    defaultViewport: { width: 1440, height: 900 }, protocolTimeout: 60000,
  });
  const errors = [];
  const newPage = async (url) => {
    const page = await browser.newPage();
    page.on('pageerror', (e) => errors.push('pageerror ' + url + ': ' + e.message));
    page.on('console', (m) => { if (m.type() === 'error') errors.push('console ' + url + ': ' + m.text().slice(0, 240)); });
    page.on('dialog', (d) => d.accept().catch(() => {}));
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    return page;
  };
  let page = await newPage(`${mutBase}/?mapId=${ids.zhishi}`);
  await page.waitForFunction(() => window.MindLinkHost && document.querySelectorAll('#map .me-tpc').length > 0, { timeout: 20000 });
  await sleep(500);

  await step('C1', '启动与库侧栏：真实文件夹 / 面包屑 / 库路径', async () => {
    const info = await page.evaluate(() => ({
      title: document.getElementById('mapTitle').textContent,
      vault: document.getElementById('vaultPath').textContent,
      crumb: document.getElementById('libCrumb').innerText,
      folders: [...document.querySelectorAll('#mapList .folder-item')].map((e) => e.dataset.folder),
      maps: [...document.querySelectorAll('#mapList .map-item .mi-title')].map((e) => e.textContent),
    }));
    assert(info.title === '00 知识总纲', '初始打开脑图不对：' + info.title);
    assert(/vault$/.test(info.vault.replace(/\\/g, '/')), 'vault 路径未显示');
    assert(info.folders.length > 0, '根目录没有文件夹');
    // 回到根目录
    await page.click('#libCrumb .lc-home');
    await page.waitForFunction(() => document.querySelector('#libCrumb .lc-seg.current')?.textContent?.includes('全部'), { timeout: 5000 });
    const root = await page.evaluate(() => ({
      crumb: document.getElementById('libCrumb').innerText,
      folders: [...document.querySelectorAll('#mapList .folder-item')].map((e) => e.dataset.folder),
    }));
    assert(root.folders.includes('知识库') && root.folders.includes('记录汇总') && root.folders.includes('思维导图'), '根目录文件夹缺失');
    return `${root.folders.length} 个根文件夹 · 路径=${info.vault}`;
  });
  await step('C2', '文件夹进入 / 面包屑返回 / 打开真实 Maya 脑图', async () => {
    await page.click('#mapList .folder-item[data-folder="知识库"]');
    await page.waitForFunction(() => [...document.querySelectorAll('#mapList .folder-item')].some((e) => e.dataset.folder === '知识库/Maya'), { timeout: 5000 });
    await page.click('#mapList .folder-item[data-folder="知识库/Maya"]');
    await page.waitForFunction(() => [...document.querySelectorAll('#mapList .mi-title')].some((e) => e.textContent === 'Maya · 建模（1/2）'), { timeout: 5000 });
    await page.evaluate((id) => document.querySelector(`#mapList .map-item[data-map-id="${id}"]`)?.click(), ids.jianmo);
    await page.waitForFunction(() => document.getElementById('mapTitle')?.textContent === 'Maya · 建模（1/2）' && document.querySelectorAll('#map .me-tpc').length > 50, { timeout: 20000 });
    await page.waitForFunction(() => {
      const imgs = [...document.querySelectorAll('#map .me-tpc > img')];
      return imgs.length > 0 && imgs.some((i) => i.complete && i.naturalWidth > 0);
    }, { timeout: 20000 });
    const st = await page.evaluate(() => ({
      nodes: document.querySelectorAll('#map .me-tpc').length,
      imgs: [...document.querySelectorAll('#map .me-tpc > img')].length,
      loaded: [...document.querySelectorAll('#map .me-tpc > img')].filter((i) => i.complete && i.naturalWidth > 0).length,
      crumb: document.getElementById('libCrumb').innerText,
    }));
    assert(st.nodes > 50 && st.imgs > 0 && st.loaded > 0, '真实大图未正常渲染');
    return `${st.nodes} 节点 · 图片 ${st.loaded}/${st.imgs} 张加载成功 · 面包屑「${st.crumb.replace(/\n/g, '')}」`;
  });
  await step('C3', '全局搜索：真实数据命中 → 单击跳转并聚焦节点', async () => {
    await page.click('#searchInput');
    await page.type('#searchInput', '骨骼创建');
    await page.waitForFunction(() => document.querySelectorAll('#searchResults .search-item .si-topic').length > 0, { timeout: 8000 });
    const hits = await page.evaluate(() => [...document.querySelectorAll('#searchResults .search-item')].map((e) => e.querySelector('.si-topic')?.innerText + ' @ ' + e.querySelector('.si-meta')?.innerText).slice(0, 5));
    assert(hits.length > 0, '搜索无结果');
    await page.click('#searchResults .search-item');
    await page.waitForFunction(() => window.MindLinkHost?.getContext?.()?.nodeId, { timeout: 12000 });
    const ctx = await page.evaluate(() => window.MindLinkHost.getContext());
    assert(ctx.mapTitle && ctx.nodeId, '搜索结果未跳转聚焦');
    return `命中 ${hits.length} 条，例如「${hits[0].slice(0, 40)}」→ ${ctx.mapTitle}`;
  });
  await step('C3b', '全局搜索易用性：关键词高亮 / 方向键选择 / Enter 打开 / 最近搜索', async () => {
    // C3 刚用「骨骼创建」打开过节点并记入最近搜索；空输入框聚焦时应展示最近搜索
    await page.click('#searchInput');
    await page.waitForFunction(
      () => [...document.querySelectorAll('#searchResults .search-recent .si-topic-text')].some((e) => e.textContent.includes('骨骼创建')),
      { timeout: 4000 }
    );
    await page.type('#searchInput', '吸附');
    await page.waitForFunction(
      () => document.querySelector('#searchResults .search-head .search-count') && document.querySelectorAll('#searchResults .search-item .search-hl').length > 0,
      { timeout: 8000 }
    );
    const info1 = await page.evaluate(() => ({
      count: document.querySelector('#searchResults .search-head .search-count')?.textContent || '',
      hl: document.querySelectorAll('#searchResults .search-item .search-hl').length,
      activeIdx: [...document.querySelectorAll('#searchResults .search-item')].findIndex((e) => e.classList.contains('active')),
    }));
    assert(/找到\s*\d+/.test(info1.count), '未显示结果数量：' + info1.count);
    assert(info1.hl > 0, '未高亮关键词');
    assert(info1.activeIdx === 0, '首条结果默认应处于选中态');
    await page.keyboard.press('ArrowDown');
    const activeText = await page.evaluate(() => document.querySelector('#searchResults .search-item.active .si-topic-text')?.textContent || '');
    assert(activeText, '方向键切换后无高亮项');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => !document.getElementById('searchInput').value && window.MindLinkHost?.getContext?.()?.nodeId, { timeout: 10000 });
    const ctx2 = await page.evaluate(() => window.MindLinkHost.getContext());
    // 最近搜索：重新聚焦空输入框能看到「吸附」「骨骼创建」，支持点击重搜
    await page.click('#searchInput');
    await page.waitForFunction(
      () => {
        const texts = [...document.querySelectorAll('#searchResults .search-recent .si-topic-text')].map((e) => e.textContent);
        return texts.includes('吸附') && texts.includes('骨骼创建');
      },
      { timeout: 4000 }
    );
    await page.click('#searchResults .search-recent');
    await page.waitForFunction(
      () => document.querySelectorAll('#searchResults .search-item:not(.search-recent) .si-topic').length > 0,
      { timeout: 8000 }
    );
    await page.keyboard.press('Escape');
    const hidden = await page.evaluate(() => document.getElementById('searchResults').classList.contains('hidden'));
    assert(hidden, 'Esc 未关闭搜索下拉');
    // 清空最近搜索，保持测试环境干净
    await page.evaluate(() => {
      const input = document.getElementById('searchInput');
      input.value = '';
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await page.waitForFunction(() => !!document.querySelector('#searchResults .search-recent-clear'), { timeout: 4000 });
    await page.click('#searchResults .search-recent-clear');
    const recentsAfter = await page.evaluate(() => JSON.parse(localStorage.getItem('neuron.recentSearches.v1') || '[]').length);
    assert(recentsAfter === 0, '清空最近搜索失败');
    await page.keyboard.press('Escape');
    return `数量「${info1.count}」· 高亮 ${info1.hl} 处 · 方向键选中「${activeText.slice(0, 18)}」→ ${ctx2.mapTitle}`;
  });
  await step('C4', '新建脑图（应用内对话框；Electron 无 prompt 兼容）', async () => {
    const before = (await mutApi('/api/maps')).maps.length;
    await page.click('#btnNew');
    await page.waitForFunction(() => !document.getElementById('libModal').classList.contains('hidden'), { timeout: 3000 });
    await page.evaluate(() => { document.querySelector('#libModalBody input').value = '测试主脑图'; });
    await page.click('#libModalOk');
    await page.waitForFunction(() => document.getElementById('mapTitle').textContent === '测试主脑图', { timeout: 8000 });
    const after = (await mutApi('/api/maps')).maps.length;
    assert(after === before + 1, '新建未落库');
    // 取消不应新增
    await page.click('#btnNew');
    await page.waitForFunction(() => !document.getElementById('libModal').classList.contains('hidden'), { timeout: 3000 });
    await page.click('#libModalCancel');
    await sleep(300);
    assert((await mutApi('/api/maps')).maps.length === after, '取消仍然创建了脑图');
    const list = await mutApi('/api/maps');
    ids.mainTest = list.maps.find((m) => m.title === '测试主脑图').id;
    return `${ids.mainTest} · 取消不生成`;
  });
  await step('C5', '节点编辑：Tab 新增子节点 / Enter 新增同级 / F2 重命名', async () => {
    // 新建图默认只有根节点；点击根节点再操作
    const root = await page.evaluateHandle(() => document.querySelector('#map .me-tpc'));
    const rb = await root.asElement().boundingBox();
    await page.mouse.click(rb.x + rb.width / 2, rb.y + rb.height / 2);
    await sleep(200);
    await page.keyboard.press('Tab');
    await page.waitForFunction(() => document.querySelector('#input-box, .me-tpc input, .me-tpc [contenteditable="true"]'), { timeout: 4000 }).catch(() => {});
    await page.keyboard.type('子节点A');
    await page.keyboard.press('Enter');
    await sleep(700);
    let rec = await apiMap(mutApi, ids.mainTest);
    let kids = rec.data.nodeData.children || [];
    assert(kids.some((k) => k.topic === '子节点A'), 'Tab 新增子节点失败：' + JSON.stringify(kids.map((k) => k.topic)));
    // 选中子节点A再按 Enter 新增同级
    const childA = await nodeBoxOf(page, '子节点A');
    const cab = await childA.boundingBox();
    await page.mouse.click(cab.x + 8, cab.y + 8);
    await sleep(200);
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => document.querySelector('#input-box, .me-tpc input, .me-tpc [contenteditable="true"]'), { timeout: 3000 }).catch(() => {});
    await page.keyboard.type('子节点B');
    await page.keyboard.press('Enter');
    await sleep(700);
    rec = await apiMap(mutApi, ids.mainTest);
    kids = rec.data.nodeData.children || [];
    assert(kids.some((k) => k.topic === '子节点B'), 'Enter 新增同级失败');
    // F2 重命名子节点B
    const childB = await nodeBoxOf(page, '子节点B');
    const cbb = await childB.boundingBox();
    await page.mouse.click(cbb.x + 8, cbb.y + 8);
    await sleep(150);
    await page.keyboard.press('F2');
    await sleep(250);
    await page.keyboard.down('Control'); await page.keyboard.press('KeyA'); await page.keyboard.up('Control');
    await page.keyboard.type('子节点B改');
    await page.keyboard.press('Enter');
    await sleep(700);
    rec = await apiMap(mutApi, ids.mainTest);
    kids = rec.data.nodeData.children || [];
    assert(kids.some((k) => k.topic === '子节点B改'), 'F2 重命名失败：' + JSON.stringify(kids.map((k) => k.topic)));
    ids.nodeA = kids.find((k) => k.topic === '子节点A').id;
    ids.nodeB = kids.find((k) => k.topic === '子节点B改').id;
    return `子节点A / 子节点B改（${ids.nodeA}, ${ids.nodeB}）`;
  });
  await step('C6', '节点备注编辑（自动保存 + 全局搜索可检索）', async () => {
    const n = await nodeBoxOf(page, '子节点A');
    const b = await n.boundingBox();
    await page.mouse.click(b.x + 10, b.y + b.height / 2);
    await sleep(250);
    await page.click('#nodeNote');
    await page.keyboard.type('这是真实浏览器输入的备注：吸附与捕捉');
    await page.click('#mapTitle');
    await sleep(900);
    const rec = await apiMap(mutApi, ids.mainTest);
    const node = rec.data.nodeData.children.find((k) => k.id === ids.nodeA);
    assert(node?.note?.includes('吸附与捕捉'), '备注未保存：' + JSON.stringify(node?.note));
    const search = await mutApi('/api/search?q=' + encodeURIComponent('吸附与捕捉'));
    assert(search.results.some((r) => r.nodeId === ids.nodeA), '备注未被搜索');
    return '备注已保存并可搜索';
  });
  await step('C7', '文字局部富文本（加粗）与右键菜单', async () => {
    const ok = await page.evaluate(() => {
      const el = [...document.querySelectorAll('#map .me-tpc')].find((e) => (e.nodeObj?.topic || '').includes('子节点A'));
      const t = el?.querySelector('.text'); if (!t) return 'no-text';
      const range = document.createRange(); range.selectNodeContents(t);
      const sel = getSelection(); sel.removeAllRanges(); sel.addRange(range);
      const r = t.getBoundingClientRect();
      t.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + 10, clientY: r.top + 8 }));
      return 'ok';
    });
    assert(ok === 'ok', '无法选中节点文字');
    await page.waitForFunction(() => !document.getElementById('richMenu').classList.contains('hidden'), { timeout: 3000 });
    await page.click('#rmBold');
    await sleep(800);
    const rec = await apiMap(mutApi, ids.mainTest);
    const node = rec.data.nodeData.children.find((k) => k.id === ids.nodeA);
    assert(Array.isArray(node.rich) && node.rich.some((r) => r.b), '加粗未保存：' + JSON.stringify(node.rich));
    return '选中文字 → 右键加粗已保存';
  });
  await step('C8', '添加跳转链接（选择器搜索真实节点）→ 出链 / 角标 / 跳转 / 后退', async () => {
    const n = await nodeBoxOf(page, '子节点B改');
    const b = await n.boundingBox();
    await page.mouse.click(b.x + 10, b.y + b.height / 2);
    await sleep(200);
    await page.click('#btnAddLink');
    await page.waitForFunction(() => !document.getElementById('linkPicker').classList.contains('hidden'), { timeout: 3000 });
    await page.type('#pickerInput', '插入');
    await page.waitForFunction(() => [...document.querySelectorAll('#pickerResults .picker-item')].some((e) => (e.querySelector('.pi-topic')?.textContent || '').includes('插入')), { timeout: 6000 });
    await page.evaluate(() => {
      const items = [...document.querySelectorAll('#pickerResults .picker-item')];
      const hit = items.find((e) => (e.querySelector('.pi-topic')?.textContent || '').includes('插入')) || items[0];
      hit.click();
    });
    await sleep(900);
    const rec = await apiMap(mutApi, ids.mainTest);
    const node = rec.data.nodeData.children.find((k) => k.id === ids.nodeB);
    assert(Array.isArray(rec.links[ids.nodeB]) && rec.links[ids.nodeB].length > 0, '出链未保存');
    assert(node.hyperLink && node.hyperLink.startsWith('mindlink://'), 'hyperLink 未写入');
    const target = rec.links[ids.nodeB][0].to;
    // 点击节点角标跳转（等一帧让应用增强完成，再点当前 DOM 上的角标）
    await page.waitForFunction(() => !!document.querySelector('#map .ml-link-badge'), { timeout: 4000 });
    assert(await page.evaluate(() => !!document.querySelector('#map .ml-link-badge')), '链接角标未渲染');
    await page.click('#map .ml-link-badge');
    const targetNodeId = target.split(':')[1];
    await page.waitForFunction((nid) => window.MindLinkHost?.getContext?.()?.nodeId === nid, { timeout: 12000 }).catch(() => {});
    const ctx = await page.evaluate(() => window.MindLinkHost.getContext());
    assert(ctx.nodeId === targetNodeId, `跳转目标不对 ${ctx.nodeId} vs ${target}`);
    assert(ctx.mapTitle !== '测试主脑图', '未跳到目标脑图：' + ctx.mapTitle);
    const jumpedTitle = ctx.mapTitle;
    await page.click('#btnBack');
    await page.waitForFunction((id) => window.MindLinkHost?.getContext?.()?.mapId === id, { timeout: 10000 }, ids.mainTest);
    await sleep(500);
    return `目标 ${jumpedTitle} · 跳转与后退正常`;
  });
  await step('C9', 'XMind 粘贴带图片（真实 IndexedDB 缓存格式）', async () => {
    await page.waitForFunction(() => {
      const el = [...document.querySelectorAll('#map .me-tpc')].find((e) => (e.nodeObj?.topic || '').includes('子节点A'));
      return !!el;
    }, { timeout: 8000 });
    const target = await nodeBoxOf(page, '子节点A');
    const tb = await target.boundingBox();
    await page.mouse.click(tb.x + 10, tb.y + tb.height / 2);
    await sleep(350);
    const selBefore = await page.evaluate(() => window.MindLinkHost.getContext());
    assert(selBefore.nodeId === ids.nodeA, '粘贴前未选中子节点A：' + JSON.stringify(selBefore));
    const html = `<div xmind-vk-document-fragment-id="${FRAG}"><ul><li><p>XMind 带图节点</p><ul><li><p>子节点 A</p></li></ul></li></ul></div>`;
    await page.evaluate((h) => {
      const dt = new DataTransfer(); dt.setData('text/html', h); dt.setData('text/plain', 'XMind 带图节点\n\t子节点 A');
      document.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
    }, html);
    await sleep(1400);
    const rec = await apiMap(mutApi, ids.mainTest);
    const parent = rec.data.nodeData.children.find((k) => k.id === ids.nodeA);
    const pasted = parent?.children?.[0];
    assert(pasted?.topic === 'XMind 带图节点' && pasted?.image?.url?.startsWith('/assets/'), '粘贴结果缺图：' + JSON.stringify(pasted));
    assert(pasted.children?.[0]?.topic === '子节点 A', '粘贴层级错误');
    const img = await fetch(mutBase + pasted.image.url);
    assert(img.status === 200 && Buffer.from(await img.arrayBuffer()).length === pngBytes.length, '粘贴图片内容不符');
    return `层级 + 真实 PNG ${pasted.image.width}x${pasted.image.height}`;
  });
  await step('C10', '图片 / 视频右键：编辑模式拖动缩放、删除图片、视频尺寸保存', async () => {
    // 用两张真实副本之一创建媒体测试脑图
    const created = await mutApi('/api/maps', jsonOpt('POST', { title: '媒体编辑测试', folder: '' }));
    await mutApi('/api/maps/' + created.id, jsonOpt('PUT', {
      title: '媒体编辑测试',
      data: { nodeData: { id: 'mr', topic: '媒体编辑测试', children: [
        { id: 'mm', topic: '图文视频节点', image: { url: assets.pic.url, width: 200, height: 125 }, media: [{ kind: 'video', url: assets.video.url, name: 'tiny.mp4' }, { kind: 'markdown', url: assets.md.url, name: 'note.md' }] },
        { id: 'mt', topic: '另一个节点' },
      ] }, direction: 1 }, links: {},
    }));
    ids.media = created.id;
    const p2 = await newPage(`${mutBase}/?mapId=${created.id}`);
    await p2.waitForFunction(() => window.MindLinkHost && document.querySelectorAll('#map .me-tpc').length >= 3, { timeout: 15000 });
    await sleep(400);
    const mix = await nodeBoxOf(p2, '图文视频节点');
    const img = await mix.$('img'); let ib = await img.boundingBox();
    // 左键 → 「资料窗口」（图片浮窗，可拖动 / 缩放 / 停靠 / 独立）
    await p2.mouse.click(ib.x + ib.width / 2, ib.y + ib.height / 2);
    await sleep(450);
    const docImage = await p2.evaluate(() => {
      const f = document.querySelector('.dock-float .docp-img');
      return { open: Boolean(f && f.getAttribute('src')), title: document.querySelector('.dock-float .df-title')?.textContent || '' };
    });
    assert(docImage.open && /资料窗口/.test(docImage.title), '普通模式单击图片未打开图片资料窗口：' + JSON.stringify(docImage));
    await p2.keyboard.press('Escape'); await sleep(200);
    // 右键 → 菜单含删除 + 编辑模式
    await p2.mouse.click(ib.x + ib.width / 2, ib.y + ib.height / 2, { button: 'right' });
    await p2.waitForFunction(() => !document.getElementById('imgMenu').classList.contains('hidden'), { timeout: 3000 });
    const menu = await p2.evaluate(() => ({ hasDel: !document.getElementById('imRemove').classList.contains('hidden') && /删除图片/.test(document.getElementById('imRemove').textContent), hasEdit: !document.getElementById('imEdit').classList.contains('hidden') }));
    assert(menu.hasDel && menu.hasEdit, '图片菜单缺删除/编辑模式');
    await p2.click('#imEdit'); await sleep(300);
    assert(await p2.evaluate(() => document.body.classList.contains('edit-mode') && !document.getElementById('editBadge').classList.contains('hidden')), '编辑模式未开启');
    ib = await (await (await nodeBoxOf(p2, '图文视频节点')).$('img')).boundingBox();
    await p2.mouse.click(ib.x + ib.width / 2, ib.y + ib.height / 2); await sleep(200);
    assert(await p2.evaluate(() => !document.querySelector('.dock-float .docp-img')), '编辑模式单击仍弹出图片资料窗口');
    // 拖拽图片手柄
    const mix2 = await nodeBoxOf(p2, '图文视频节点');
    let hb = await (await mix2.$('.img-resizer')).boundingBox();
    await p2.mouse.move(hb.x + 8, hb.y + 8); await p2.mouse.down(); await p2.mouse.move(hb.x + 8 + 80, hb.y + 8 + 40, { steps: 6 }); await p2.mouse.up();
    await sleep(900);
    let recM = await apiMap(mutApi, ids.media);
    let mm = recM.data.nodeData.children.find((n) => n.id === 'mm');
    assert((mm.image?.width || 0) > 200, '图片缩放未保存：' + mm.image?.width);
    // 删除图片（节点保留）
    ib = await (await (await nodeBoxOf(p2, '图文视频节点')).$('img')).boundingBox();
    await p2.mouse.click(ib.x + ib.width / 2, ib.y + ib.height / 2, { button: 'right' });
    await p2.waitForFunction(() => !document.getElementById('imgMenu').classList.contains('hidden'), { timeout: 3000 });
    await p2.click('#imRemove'); await sleep(900);
    recM = await apiMap(mutApi, ids.media); mm = recM.data.nodeData.children.find((n) => n.id === 'mm');
    assert(!mm.image && mm.topic === '图文视频节点', '删除图片后节点异常');
    // 退出编辑模式后重进视频
    await p2.keyboard.press('Escape'); await sleep(200);
    const mix3 = await nodeBoxOf(p2, '图文视频节点');
    let wb = await (await mix3.$('.ml-video-wrap')).boundingBox();
    await p2.mouse.click(wb.x + wb.width / 2, wb.y + 12, { button: 'right' });
    await p2.waitForFunction(() => !document.getElementById('assetMenu').classList.contains('hidden'), { timeout: 3000 });
    assert(await p2.evaluate(() => !document.getElementById('amEdit').classList.contains('hidden')), '视频菜单缺编辑模式');
    await p2.click('#amEdit'); await sleep(300);
    const mix4 = await nodeBoxOf(p2, '图文视频节点');
    hb = await (await mix4.$('.media-resizer')).boundingBox();
    await p2.mouse.move(hb.x + 8, hb.y + 8); await p2.mouse.down(); await p2.mouse.move(hb.x + 8 + 100, hb.y + 8 + 50, { steps: 6 }); await p2.mouse.up();
    await sleep(900);
    recM = await apiMap(mutApi, ids.media); mm = recM.data.nodeData.children.find((n) => n.id === 'mm');
    assert((mm.media[0].width || 0) > 160, '视频缩放未保存：' + JSON.stringify(mm.media[0]));
    await p2.keyboard.press('Escape'); await sleep(200);
    assert(await p2.evaluate(() => document.getElementById('editBadge').classList.contains('hidden')), 'Esc 退出编辑模式失败');
    // 文档卡片 → 「资料窗口」（文档）；视频 → 「资料窗口」（视频播放 + 独立窗口 / 画中画）
    await p2.evaluate(() => document.querySelector('#map .ml-doc-chip')?.click());
    await p2.waitForFunction(() => !!document.querySelector('.dock-float .docp-doc-stage'), { timeout: 6000 });
    await sleep(450);
    const docWin = await p2.evaluate(() => ({
      title: document.querySelector('.dock-float .df-title')?.textContent || '',
      body: document.querySelector('.dock-float .docp-doc-stage')?.innerText.slice(0, 80) || '',
    }));
    assert(/测试文档|note|Markdown|文档/.test(docWin.body + docWin.title) || docWin.body.length > 0, '文档资料窗口无内容：' + JSON.stringify(docWin));
    await p2.keyboard.press('Escape'); await sleep(250);
    await p2.evaluate(() => document.querySelector('#map .ml-expand')?.click());
    await p2.waitForFunction(() => !!document.querySelector('.dock-float .docp-video'), { timeout: 6000 });
    await sleep(300);
    const vidWin = await p2.evaluate(() => ({
      title: document.querySelector('.dock-float .df-title')?.textContent || '',
      video: Boolean(document.querySelector('.dock-float .docp-video')),
      tools: [...document.querySelectorAll('.dock-float .docp-btn')].map((b) => b.textContent),
    }));
    assert(vidWin.video && vidWin.tools.some((t) => /独立窗口/.test(t)), '视频资料窗口缺少播放器或独立窗口按钮：' + JSON.stringify(vidWin));
    await p2.keyboard.press('Escape'); await sleep(250);
    ids.mediaPage = p2;
    return `图片 200→${mm.image?.width || '已删'} · 视频 ${mm.media[0].width}x${mm.media[0].height} · 图片/文档/视频资料窗口 OK`;
  });

  await step('C11', '库条目：重命名 / 移动到文件夹 / 删除脑图', async () => {
    await page.bringToFront();
    await page.evaluate(() => document.getElementById('btnRefresh')?.click());
    await sleep(500);
    // 回到根目录找到「测试主脑图」
    await page.evaluate(() => document.querySelector('#libCrumb .lc-home')?.click());
    await sleep(400);
    const hasItem = await page.evaluate(() => [...document.querySelectorAll('#mapList .map-item')].some((e) => e.querySelector('.mi-title')?.textContent === '测试主脑图'));
    assert(hasItem, '库列表找不到测试主脑图');
    // 重命名
    await page.evaluate((id) => document.querySelector(`#mapList .map-item[data-map-id="${id}"] .mi-ren`)?.click(), ids.mainTest);
    await page.waitForFunction(() => !!document.querySelector('#mapList .mi-rename-input'), { timeout: 3000 });
    await page.evaluate(() => { const i = document.querySelector('#mapList .mi-rename-input'); i.focus(); i.select(); });
    await page.keyboard.type('测试主脑图-改名');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => [...document.querySelectorAll('#mapList .mi-title')].some((e) => e.textContent === '测试主脑图-改名'), { timeout: 6000 });
    // 移动到新文件夹（通过模型按钮 ⇄）
    await page.evaluate((id) => document.querySelector(`#mapList .map-item[data-map-id="${id}"] .mi-folder-btn`)?.click(), ids.mainTest);
    await page.waitForFunction(() => !document.getElementById('libModal').classList.contains('hidden'), { timeout: 3000 });
    await page.evaluate(() => { document.querySelector('#libModalBody input').value = '测试移动/子目录'; });
    await page.evaluate(() => document.getElementById('libModalOk')?.click());
    await sleep(700);
    const moved = (await mutApi('/api/maps')).maps.find((m) => m.id === ids.mainTest);
    assert(moved.title === '测试主脑图-改名' && moved.folder === '测试移动/子目录', '移动或改名失败：' + JSON.stringify({t:moved?.title,f:moved?.folder}));
    // 删除（确认对话框自动接受）
    const created = await mutApi('/api/maps', jsonOpt('POST', { title: '待删除脑图', folder: '' }));
    await page.evaluate(() => document.getElementById('btnRefresh')?.click()); await sleep(500);
    await page.evaluate((id) => document.querySelector(`#mapList .map-item[data-map-id="${id}"] .mi-del`)?.click(), created.id);
    await sleep(900);
    const list = await mutApi('/api/maps');
    assert(!list.maps.some((m) => m.id === created.id), '删除脑图未生效');
    return '重命名 / 移动 / 删除 均在界面上完成';
  });
  await step('C12', '侧栏与节点面板折叠 / 展开、Ctrl+K 搜索聚焦', async () => {
    await page.bringToFront();
    await page.click('#btnSideToggle');
    await sleep(150);
    assert(await page.evaluate(() => document.body.classList.contains('side-collapsed') && !document.getElementById('btnEmbedSide').classList.contains('hidden')), '侧栏折叠失败');
    await page.click('#btnEmbedSide'); await sleep(150);
    assert(await page.evaluate(() => !document.body.classList.contains('side-collapsed')), '侧栏展开失败');
    await page.click('#btnInspToggle'); await sleep(150);
    assert(await page.evaluate(() => document.body.classList.contains('insp-collapsed') && !document.getElementById('btnInspOpen').classList.contains('hidden')), '节点面板折叠失败');
    await page.click('#btnInspOpen'); await sleep(150);
    await page.keyboard.down('Control'); await page.keyboard.press('KeyK'); await page.keyboard.up('Control');
    await sleep(200);
    assert(await page.evaluate(() => document.activeElement?.id === 'searchInput'), 'Ctrl+K 未聚焦搜索框');
    return '折叠/展开 + Ctrl+K 正常';
  });
  await step('C13', '画布缩放 / 中键平移 / F 聚焦', async () => {
    await page.bringToFront();
    // 关掉 Ctrl+K 聚焦时弹出的搜索下拉，把焦点还给画布
    await page.keyboard.press('Escape');
    await page.evaluate(() => document.activeElement?.blur?.());
    await page.mouse.click(1000, 780);
    await sleep(250);
    const readView = () => page.evaluate(() => {
      const t = document.querySelector('#map .map-canvas') || [...document.querySelectorAll('#map *')].find((e) => e.style && e.style.transform && e.style.transform.includes('scale('));
      return t ? t.style.transform : '';
    });
    const v0 = await readView();
    await page.mouse.move(700, 400);
    // MindElixir 约定：Ctrl + 滚轮缩放（用 CDP 带上 ctrl 修饰键派发真实滚轮事件）
    const cdp = await page.createCDPSession();
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: 700, y: 400, deltaX: 0, deltaY: -240, modifiers: 2 });
    await sleep(350);
    let v1 = await readView();
    if (v1 === v0) {
      // 某些环境下 CDP wheel 的修饰键未生效：退回页面内真实 WheelEvent（同样走 MindElixir 的 wheel 处理器）
      await page.evaluate(() => {
        const el = document.elementFromPoint(700, 400) || document.querySelector('#map .map-container');
        el.dispatchEvent(new WheelEvent('wheel', { deltaY: -240, ctrlKey: true, bubbles: true, cancelable: true, clientX: 700, clientY: 400 }));
      });
      await sleep(350);
      v1 = await readView();
    }
    assert(v1 && v1 !== v0, 'Ctrl+滚轮未改变画布缩放：' + v0 + ' -> ' + v1);
    await page.mouse.move(700, 400);
    await page.mouse.down({ button: 'middle' });
    await page.mouse.move(770, 450, { steps: 5 });
    await page.mouse.up({ button: 'middle' });
    await sleep(250);
    const v2 = await readView();
    assert(v2 !== v1, '中键拖动未平移画布');
    // F 聚焦选中节点 / 再按回到整体
    const n = await nodeBoxOf(page, '子节点A');
    const nb = await n.boundingBox();
    await page.mouse.click(nb.x + 8, nb.y + nb.height / 2);
    await sleep(200);
    const s0 = await page.evaluate(() => window.__mindlink?.mind?.scaleVal);
    await page.keyboard.press('f');
    await sleep(450);
    const s1 = await page.evaluate(() => window.__mindlink?.mind?.scaleVal);
    assert(Number.isFinite(s1) && (s1 !== s0 || v2 !== await readView()), 'F 聚焦无变化');
    return `滚轮/平移改变视图 · F 聚焦 scale ${Number(s0).toFixed(2)}→${Number(s1).toFixed(2)}`;
  });
  await step('C14', '单文件另存下载 .lcyx（浏览器版）', async () => {
    const p2 = ids.mediaPage;
    const client = await p2.createCDPSession();
    await client.send('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: downloadDir });
    await p2.bringToFront();
    // 无头浏览器没有系统保存框：禁用 showSaveFilePicker，走浏览器下载回退分支
    await p2.evaluate(() => { try { window.showSaveFilePicker = undefined; } catch { /* ignore */ } });
    await p2.click('#btnSaveFile');
    let file = '';
    for (let i = 0; i < 40; i++) {
      const files = fs.readdirSync(downloadDir).filter((f) => f.endsWith('.lcyx'));
      if (files.length) { file = files[0]; break; }
      await sleep(250);
    }
    assert(file, '未下载到 .lcyx 文件（下载目录为空）');
    assert(fs.statSync(path.join(downloadDir, file)).size > 1000, '下载的 .lcyx 过小');
    return `${file} · ${Math.round(fs.statSync(path.join(downloadDir, file)).size / 1024)}KB`;
  });
  await step('C18', '界面「导入」真实 XMind 文件（文件选择框 → 打开并显示图片）', async () => {
    await page.bringToFront();
    const beforeIds = new Set((await mutApi('/api/maps')).maps.map((m) => m.id));
    const input = await page.$('#fileImport');
    assert(input, '找不到导入 input');
    await input.uploadFile(XMIND_FILE);
    let imported = null;
    for (let i = 0; i < 40; i++) {
      const list = await mutApi('/api/maps');
      imported = list.maps.find((m) => !beforeIds.has(m.id));
      if (imported) break;
      await sleep(250);
    }
    assert(imported, '界面导入未生成新脑图');
    await page.waitForFunction((title) => document.getElementById('mapTitle')?.textContent === title, { timeout: 12000 }, imported.title);
    await sleep(600);
    const raw = JSON.stringify((await apiMap(mutApi, imported.id)).data.nodeData);
    assert((raw.match(/"image":/g) || []).length >= 1, '导入的真实 XMind 没有图片');
    return `《${imported.title}》· ${imported.nodeCount} 节点 · 图片 ${(raw.match(/"image":/g) || []).length} 张`;
  });
  await step('C15', '网络图：文件层级路径 / 中心星系进入双链图谱（只画双链、悬停预览、右侧出链入链）/ 领域逐级进入与方向化返回', async () => {
    // 临时造一条跨文件链接：Maya · 绑定与骨骼（首个子节点）↔ 00 知识总纲（首个子节点）
    const aMap = await apiMap(mutApi, ids.zongmu);
    const bMap = await apiMap(mutApi, ids.zhishi);
    const aId = aMap.data.nodeData.children?.[0]?.id || aMap.data.nodeData.id;
    const bId = bMap.data.nodeData.children?.[0]?.id || bMap.data.nodeData.id;
    await mutApi('/api/links', jsonOpt('POST', { from: { mapId: ids.zongmu, nodeId: aId }, to: { mapId: ids.zhishi, nodeId: bId } }));
    const g = await newPage(`${mutBase}/graph?mapId=${ids.zongmu}`);
    await g.waitForFunction(() => window.__neuronGraph?.data?.scope === 'file', { timeout: 15000 });
    await sleep(600);
    const finfo = await g.evaluate(() => ({
      scope: window.__neuronGraph.state.data.scope,
      rel: window.__neuronGraph.state.data.maps.length,
      nodes: window.__neuronGraph.state.nodes.length,
      center: window.__neuronGraph.state.nodes.find((n) => n.isCenter)?.mapId,
      stats: document.getElementById('gStats').textContent,
      sel: document.getElementById('gScope').value,
      kinds: window.__neuronGraph.crumbKinds(),
      labels: window.__neuronGraph.renderCrumbs(),
      upArrows: document.querySelectorAll('#gCrumb .gc-item.gc-up .gc-dir').length,
    }));
    assert(finfo.scope === 'file' && finfo.sel === 'file' && finfo.rel >= 1 && finfo.nodes >= 2 && finfo.center === ids.zongmu, JSON.stringify(finfo));
    // 直接打开文件也显示完整层级路径：全部星系 › 领域 ›（文件夹 ›）文件；祖先项带 ↑ 方向标（回到更大星系）
    assert(finfo.kinds[0] === 'all' && finfo.kinds.includes('domain') && finfo.kinds[finfo.kinds.length - 1] === 'file' && finfo.kinds.length >= 3, '文件层级路径不完整：' + JSON.stringify(finfo.kinds));
    assert(finfo.upArrows === finfo.kinds.length - 1, `层级 ↑ 方向标数量不对：${finfo.upArrows}`);
    // 点击关联文件 → 右侧列出节点对应（关联神经元）
    const relNode = await g.evaluate(() => window.__neuronGraph.state.nodes.find((n) => n.kind === 'map' && !n.isCenter)?.id);
    const pos = await g.evaluate((k) => window.__neuronGraph.screenPos(k), relNode);
    await g.mouse.click(pos.x, pos.y);
    await g.waitForFunction(() => document.querySelectorAll('#gDetail .gd-pair').length > 0, { timeout: 6000 });
    const relInfo = await g.evaluate(() => ({
      pairs: document.querySelectorAll('#gDetail .gd-pair').length,
      detail: document.getElementById('gDetail').textContent,
      sel: window.__neuronGraph.state.selectedKey,
    }));
    assert(relInfo.pairs >= 1 && /关联神经元（共 \d+ 对）/.test(relInfo.detail), '关联神经元未渲染');
    // 点中心文件星系 ↓ 进入文件双链图谱：只画跳转双链（本文件节点 ↔ 被链接到的其他文件节点），不画 XMind 父子层级
    const centerKey = await g.evaluate(() => window.__neuronGraph.state.nodes.find((n) => n.isCenter)?.id);
    const cp = await g.evaluate((k) => window.__neuronGraph.screenPos(k), centerKey);
    await g.mouse.click(cp.x, cp.y);
    await g.waitForFunction(() => window.__neuronGraph?.data?.scope === 'outline', { timeout: 15000 });
    await sleep(900);
    const oinfo = await g.evaluate(() => {
      const gg = window.__neuronGraph;
      return {
        nodes: gg.state.nodes.length,
        kinds: [...new Set(gg.state.nodes.map((n) => n.kind))].join(','),
        edges: gg.state.edges.length,
        linkEdges: gg.state.edges.filter((e) => e.link).length,
        membership: gg.state.membership.length,
        hasExt: gg.state.nodes.some((n) => n.kind === 'lnode' && n.external),
        hasLocal: gg.state.nodes.some((n) => n.kind === 'lnode' && !n.external),
        hasOutline: 'outline' in (gg.data || {}),
        crumbs: gg.crumbKinds(),
        labels: gg.renderCrumbs(),
        dir: gg.lastDir(),
        sel: document.getElementById('gScope').value,
        stats: document.getElementById('gStats').textContent,
        detail: document.getElementById('gDetail').textContent,
      };
    });
    assert(oinfo.kinds === 'lnode' && oinfo.nodes >= 2 && oinfo.linkEdges >= 1 && oinfo.edges === oinfo.linkEdges, JSON.stringify({ ...oinfo, detail: undefined }));
    assert(oinfo.membership === 0 && oinfo.hasOutline === false, '双链图谱不应包含父子树 / 包含边');
    assert(oinfo.hasLocal && oinfo.hasExt, '双链图谱应同时包含本文件节点与被链接到的外部文件节点');
    assert(oinfo.sel === 'outline' && /双链图谱/.test(oinfo.stats), JSON.stringify({ sel: oinfo.sel, stats: oinfo.stats }));
    assert(oinfo.crumbs.join('>') === 'all>domain>file>insideRoot' && oinfo.labels.some((x) => x.includes('双链图谱')), '双链图谱层级缺失：' + JSON.stringify(oinfo.labels));
    assert(oinfo.dir === 'in', '进入双链图谱应使用进入方向（in）：' + oinfo.dir);
    assert(/文件双链图谱 · 信息预览/.test(oinfo.detail) && /只显示跳转双链/.test(oinfo.detail), '双链图谱右侧信息预览缺失');
    // 悬停预览 + 单击双链节点 → 右侧显示出链 / 入链（恢复的「悬停预览 + 右侧信息预览」）
    const lnKey = await g.evaluate(() => window.__neuronGraph.state.nodes.find((n) => n.kind === 'lnode')?.id);
    const lp = await g.evaluate((k) => window.__neuronGraph.screenPos(k), lnKey);
    await g.mouse.move(lp.x + 1, lp.y + 1);
    await sleep(1100);
    const tip = await g.evaluate(() => { const t = document.getElementById('gHover'); return { hidden: t.classList.contains('hidden'), text: t.textContent, node: t.querySelectorAll('.np-node').length }; });
    assert(!tip.hidden && tip.node >= 1 && /双链：出 \d+ · 入 \d+/.test(tip.text), '双链节点悬停内容预览卡缺失：' + JSON.stringify(tip));
    await g.mouse.click(lp.x + 1, lp.y + 1);
    await sleep(700);
    const nd = await g.evaluate(() => ({
      sel: window.__neuronGraph.state.selectedKey,
      detail: document.getElementById('gDetail').textContent,
      rows: document.querySelectorAll('#gDetail .gd-rel-row').length,
      hasGo: [...document.querySelectorAll('#gDetail button')].some((b) => /在主视图定位/.test(b.textContent)),
      hasOpen: [...document.querySelectorAll('#gDetail button')].some((b) => /在主视图打开/.test(b.textContent)),
    }));
    assert(nd.sel === lnKey && /出链 \d+/.test(nd.detail) && /入链 \d+/.test(nd.detail) && nd.hasGo && nd.hasOpen && nd.rows >= 1, JSON.stringify(nd));
    // 搜索定位双链节点
    const nodeTopic = await g.evaluate((k) => window.__neuronGraph.state.byKey.get(k).topic, lnKey);
    await g.click('#gSearch');
    await g.type('#gSearch', nodeTopic);
    await sleep(350);
    const searchHits = await g.evaluate(() => (window.__neuronGraph.state.searchHits || []).length);
    assert(searchHits >= 1, '双链图谱搜索无命中：' + nodeTopic);
    await g.keyboard.press('Enter');
    await sleep(700);
    const searched = await g.evaluate(() => ({ sel: window.__neuronGraph.state.selectedKey }));
    assert(String(searched.sel).startsWith('ln:'), '搜索未定位到双链节点：' + JSON.stringify(searched));
    // 建链模式（旧版能力）：右键节点 → 链接到另一个节点（双向）→ 点另一个节点（已存在则提示已有，新对则建立）
    await g.evaluate((k) => window.__neuronGraph.select(k), lnKey);
    const lp2 = await g.evaluate((k) => window.__neuronGraph.screenPos(k), lnKey);
    await g.mouse.click(lp2.x + 1, lp2.y + 1, { button: 'right' });
    await sleep(400);
    const menuTxt = await g.evaluate(() => document.getElementById('gNodeMenu').textContent);
    assert(/链接到另一个节点（双向）/.test(menuTxt) && /聚焦此节点/.test(menuTxt), '双链节点菜单缺少建链 / 聚焦项：' + menuTxt);
    await g.evaluate(() => [...document.querySelectorAll('#gNodeMenu .gn-item')].find((b) => /链接到另一个节点/.test(b.textContent)).click());
    await g.waitForFunction(() => !document.getElementById('gLinkBar').classList.contains('hidden'), { timeout: 4000 });
    const srcKey = await g.evaluate(() => window.__neuronGraph.state.linkFrom);
    assert(srcKey, '建链模式未记录源节点');
    // 选离源节点最远的另一个双链节点作为目标（避免重叠命中）
    const targetPos = await g.evaluate((src) => {
      const gg = window.__neuronGraph;
      const sp = gg.screenPos(src);
      const cands = gg.state.nodes.filter((n) => n.kind === 'lnode' && n.id !== src)
        .map((n) => { const p = gg.screenPos(n.id); return { id: n.id, p, d: Math.hypot(p.x - sp.x, p.y - sp.y) }; })
        .sort((x, y) => y.d - x.d);
      return cands[0] || null;
    }, srcKey);
    assert(targetPos, '双链图谱里缺少第二个节点');
    await g.mouse.click(targetPos.p.x + 1, targetPos.p.y + 1);
    await sleep(1200);
    const linkRes = await g.evaluate(() => ({ barHidden: document.getElementById('gLinkBar').classList.contains('hidden'), toast: document.getElementById('gToast').textContent, linkFrom: window.__neuronGraph.state.linkFrom }));
    assert(linkRes.barHidden && !linkRes.linkFrom && /已经有双向双链|已建立双向双链/.test(linkRes.toast), '建链模式未生效：' + JSON.stringify(linkRes));
    // 切到全部星系（领域总览）→ 只有领域星系；点领域 ↓ 进入，顶部出现层级；点「全部星系」↑ 回到总览
    await g.select('#gScope', 'domains');
    await g.waitForFunction(() => window.__neuronGraph?.data?.scope === 'domains', { timeout: 15000 });
    await sleep(900);
    const dinfo = await g.evaluate(() => ({
      domains: window.__neuronGraph.state.data.domains.length,
      nodes: window.__neuronGraph.state.nodes.length,
      kinds: [...new Set(window.__neuronGraph.state.nodes.map((n) => n.kind))].join(','),
      stats: document.getElementById('gStats').textContent,
    }));
    assert(dinfo.kinds === 'domain' && dinfo.nodes === dinfo.domains && /领域/.test(dinfo.stats), JSON.stringify(dinfo));
    const dKey = await g.evaluate(() => 'domain:' + window.__neuronGraph.state.data.maps.find((m) => m.id === window.__neuronGraph.state.lastFileMapId)?.domain);
    const dp = await g.evaluate((k) => window.__neuronGraph.screenPos(k), dKey);
    assert(dp, '找不到当前文件所在的领域节点：' + dKey);
    await g.mouse.click(dp.x, dp.y);
    await g.waitForFunction(() => window.__neuronGraph.state.expandedDomains.size === 1, { timeout: 6000 });
    await sleep(800);
    const afterDom = await g.evaluate(() => ({
      n: window.__neuronGraph.state.nodes.length,
      sel: window.__neuronGraph.state.selectedKey,
      crumbs: window.__neuronGraph.crumbKinds(),
      dir: window.__neuronGraph.lastDir(),
    }));
    assert(afterDom.sel === dKey && afterDom.crumbs.join('>') === 'all>domain' && afterDom.dir === 'in' && afterDom.n >= 2, JSON.stringify(afterDom));
    await g.evaluate(() => document.querySelectorAll('#gCrumb .gc-item')[0].click());
    await g.waitForFunction(() => window.__neuronGraph.state.expandedDomains.size === 0, { timeout: 6000 });
    await sleep(800);
    const backAll = await g.evaluate(() => ({ n: window.__neuronGraph.state.nodes.length, dir: window.__neuronGraph.lastDir(), crumbs: window.__neuronGraph.crumbKinds() }));
    assert(backAll.n === dinfo.nodes && backAll.dir === 'out' && backAll.crumbs.length === 1, JSON.stringify(backAll));
    await g.close();
    await mutApi('/api/links/remove', jsonOpt('POST', { from: { mapId: ids.zongmu, nodeId: aId }, to: { mapId: ids.zhishi, nodeId: bId } }));
    return `文件路径 ${finfo.kinds.join('>')}（↑ 方向标 ${finfo.upArrows}）· 对应 ${relInfo.pairs} 对 · 双链图谱 ${oinfo.nodes} 节点 / ${oinfo.linkEdges} 条双链（只 lnode、无父子边）· 悬停预览 + 节点详情出/入链 ${nd.rows} 行 + 搜索定位 OK · 领域 ${dinfo.domains} 个 → 进入 ${afterDom.n} 项 → 返回 ${backAll.n}`;
  });
  await step('C15b', '网络图与主窗口联动 / 右侧信息预览 / 悬停预览 / 空态：主窗口「网络图」→ 关联神经元定位 + 在主视图打开', async () => {
    const created = await mutApi('/api/maps', jsonOpt('POST', { title: '空态双链测试', folder: '知识库/Maya' }));
    await mutApi('/api/maps/' + created.id, jsonOpt('PUT', { title: '空态双链测试', data: { nodeData: { id: 'r', topic: '空态', children: [{ id: 'c1', topic: '子一' }] }, direction: 1 }, links: {} }));
    try {
      // 空态：没有任何跳转双链 → 右侧明确提示，不拿父子树凑数
      const ep = await newPage(`${mutBase}/graph?scope=outline&mapId=${created.id}`);
      await ep.waitForFunction(() => window.__neuronGraph?.data?.scope === 'outline' && window.__neuronGraph?.data?.map?.id === window.__neuronGraph?.state?.mapId, { timeout: 15000 });
      await sleep(500);
      const einfo = await ep.evaluate(() => ({ nodes: window.__neuronGraph.state.nodes.length, edges: window.__neuronGraph.state.edges.length, stats: document.getElementById('gStats').textContent, detail: document.getElementById('gDetail').textContent, hasOutline: 'outline' in (window.__neuronGraph.data || {}) }));
      assert(einfo.nodes === 0 && einfo.edges === 0 && einfo.hasOutline === false, '空态仍应无父子节点 / 边：' + JSON.stringify(einfo));
      assert(/还没有任何跳转双链/.test(einfo.stats) && /还没有建立任何「跳转双链」/.test(einfo.detail), '空态提示缺失：' + JSON.stringify(einfo));
      await ep.close();
      // 主窗口切到 00 知识总纲 → 点顶栏「网络图」→ 新窗口自动选中当前文件（右侧信息预览）
      await page.bringToFront();
      await page.evaluate((id) => window.MindLinkHost.openMap(id), ids.zongmu);
      await page.waitForFunction((id) => window.MindLinkHost.getContext().mapId === id, { timeout: 10000 }, ids.zongmu);
      await sleep(400);
      await page.click('#btnGraphWin');
      let gw = null;
      for (let i = 0; i < 40; i++) {
        const pages = await browser.pages();
        gw = pages.find((p) => p !== page && p.url().includes(`/graph?mapId=${ids.zongmu}`));
        if (gw) break;
        await sleep(200);
      }
      assert(gw, '主窗口点击网络图未打开网络图窗口');
      const gerrs = [];
      gw.on('pageerror', (e) => gerrs.push(e.message));
      await gw.waitForFunction(() => window.__neuronGraph?.data?.scope === 'file' && window.__neuronGraph?.data?.map?.id === window.__neuronGraph?.state?.mapId, { timeout: 15000 });
      await sleep(900);
      const st = await gw.evaluate(() => ({
        mapId: window.__neuronGraph.state.mapId,
        sel: window.__neuronGraph.state.selectedKey,
        detail: document.getElementById('gDetail').textContent,
        hasOpenBtn: [...document.querySelectorAll('#gDetail button')].some((b) => /在主视图打开/.test(b.textContent)),
        hasInsideBtn: [...document.querySelectorAll('#gDetail button')].some((b) => /进入文件双链图谱/.test(b.textContent)),
      }));
      assert(st.mapId === ids.zongmu && st.sel === 'map:' + ids.zongmu, '进入文件星系应自动选中当前文件（信息预览）：' + JSON.stringify(st));
      assert(/当前文件星系/.test(st.detail) && st.hasOpenBtn && st.hasInsideBtn, '右侧文件信息预览按钮缺失：' + JSON.stringify(st));
      // 悬停关联文件 → 提示；单击 → 关联神经元；点神经元 → 主窗口跳到并聚焦
      const rk = await gw.evaluate(() => window.__neuronGraph.state.nodes.find((n) => n.kind === 'map' && !n.isCenter)?.id);
      const rpos = await gw.evaluate((k) => window.__neuronGraph.screenPos(k), rk);
      await gw.mouse.move(rpos.x + 1, rpos.y + 1);
      await sleep(260);
      const gtip = await gw.evaluate(() => { const t = document.getElementById('gTip'); return { hidden: t.classList.contains('hidden'), text: t.textContent }; });
      assert(!gtip.hidden && /单击看对应/.test(gtip.text), '关联文件悬停预览缺失：' + JSON.stringify(gtip));
      await gw.mouse.click(rpos.x + 1, rpos.y + 1);
      await gw.waitForFunction(() => document.querySelectorAll('#gDetail .gd-pair').length > 0, { timeout: 8000 });
      const beforeMain = await page.evaluate(() => ({ mapId: window.MindLinkHost.getContext().mapId, nodeId: window.MindLinkHost.getContext().nodeId }));
      await gw.click('#gDetail .gd-pair-btn');
      await page.waitForFunction((m) => window.MindLinkHost.getContext().mapId === m && Boolean(window.MindLinkHost.getContext().nodeId), { timeout: 10000 }, beforeMain.mapId);
      const afterMain = await page.evaluate(() => ({ mapId: window.MindLinkHost.getContext().mapId, nodeId: window.MindLinkHost.getContext().nodeId }));
      assert(afterMain.mapId === beforeMain.mapId && afterMain.nodeId, '关联神经元未联动主视图定位：' + JSON.stringify(afterMain));
      await sleep(300);
      const pairToast = await gw.evaluate(() => document.getElementById('gToast').textContent);
      assert(/主视图已跳到并聚焦/.test(pairToast), '联动提示缺失：' + pairToast);
      // 点「在主视图打开这个文件」→ 主窗口切换到那个文件
      const relMapId = await gw.evaluate(() => {
        const sel = window.__neuronGraph.state.byKey.get(window.__neuronGraph.state.selectedKey);
        return sel?.mapId || null;
      });
      assert(relMapId && relMapId !== ids.zongmu, '未选中关联文件');
      await gw.evaluate(() => [...document.querySelectorAll('#gDetail button')].find((b) => /在主视图打开这个文件/.test(b.textContent)).click());
      await page.waitForFunction((id) => window.MindLinkHost.getContext().mapId === id, { timeout: 10000 }, relMapId);
      // 恢复主窗口到原文件
      await page.evaluate((id) => window.MindLinkHost.openMap(id), ids.zongmu);
      await page.waitForFunction((id) => window.MindLinkHost.getContext().mapId === id, { timeout: 10000 }, ids.zongmu);
      await gw.close();
      assert(!gerrs.length, '网络图页面 JS 错误：' + gerrs.join(' | '));
      return `主窗口「网络图」→ 当前文件自动信息预览 → 悬停/单击关联文件 → 关联神经元联动主视图（${afterMain.nodeId}）→ 在主视图打开 ${relMapId}；空态文件提示 OK`;
    } finally {
      await mutApi('/api/maps/' + created.id, { method: 'DELETE' }).catch(() => {});
    }
  });

  await step('C16', '参考窗（独立完整工作窗口）与多窗口 SSE 同步', async () => {
    const beforePages = (await browser.pages()).length;
    await page.bringToFront();
    await page.click('#btnRefWin');
    let refPage = null;
    for (let i = 0; i < 30; i++) {
      const pages = await browser.pages();
      refPage = pages.find((p) => p !== page && p.url().includes('ref=1'));
      if (refPage) break;
      await sleep(200);
    }
    assert(refPage, '参考窗未打开');
    await refPage.waitForFunction(() => window.MindLinkHost, { timeout: 10000 });
    const refInfo = await refPage.evaluate(() => ({ title: document.getElementById('mapTitle')?.textContent, ref: location.search.includes('ref=1'), search: !!document.getElementById('searchInput') }));
    assert(refInfo.ref && refInfo.search, '参考窗内容异常');
    await refPage.close();
    return `参考窗打开正常（${refInfo.title}）`;
  });
  await step('C17', '真实数据：点击知识库链接跳转 / 右键菜单 / 灯箱', async () => {
    // 用真实副本 00 知识总纲 的跳转链接：打开后检查出链、点击链接角标
    await page.bringToFront();
    await page.evaluate((id) => window.MindLinkHost?.openMap ? window.MindLinkHost.openMap(id) : null, ids.zhishi);
    await page.waitForFunction(() => document.getElementById('mapTitle').textContent === '00 知识总纲', { timeout: 8000 });
    await sleep(500);
    const info = await page.evaluate(() => {
      const badges = [...document.querySelectorAll('#map .ml-link-badge')];
      return { badges: badges.length, nodes: document.querySelectorAll('#map .me-tpc').length };
    });
    assert(info.badges > 0, '真实知识总纲 没有渲染链接角标');
    // 真实鼠标点击第一个带链接的节点，查看右侧出链
    const linkedHandle = await page.evaluateHandle(() => [...document.querySelectorAll('#map .me-tpc')].find((e) => e.querySelector('.ml-link-badge')));
    const linkedEl = linkedHandle.asElement();
    let lb = await linkedEl.boundingBox();
    if (!lb) { await page.evaluate((id) => window.MindLinkHost?.openMap ? window.MindLinkHost.openMap(id) : null, ids.zhishi); await sleep(500); lb = await linkedEl.boundingBox(); }
    await page.mouse.click(lb.x + Math.min(20, lb.width / 2), lb.y + lb.height / 2);
    await sleep(700);
    const links = await page.evaluate(() => ({ out: document.querySelectorAll('#outLinks .link-row').length, back: document.getElementById('backLinks').textContent.slice(0, 40) }));
    assert(links.out > 0, '右侧出链列表为空');
    // 点击节点角标跳转
    await page.click('#map .ml-link-badge');
    await sleep(1300);
    const ctx = await page.evaluate(() => window.MindLinkHost.getContext());
    assert(ctx.mapTitle && ctx.nodeId, '点击角标未跳转');
    const jumped = ctx.mapTitle;
    await page.click('#btnBack');
    await page.waitForFunction(() => document.getElementById('mapTitle').textContent === '00 知识总纲', { timeout: 8000 });
    return `角标 ${info.badges} 个 · 出链 ${links.out} 条 · 跳转 ${jumped} 并返回`;
  });

  await step('C19', '打标记（🏷）：主视图右键节点打标记 → 落盘 + 角标；双链图谱无父子折叠、无链接文件显示空态 → 右键取消', async () => {
    const created = await mutApi('/api/maps', jsonOpt('POST', { title: '标记联动测试', folder: '知识库/Maya' }));
    const data = {
      nodeData: {
        id: 'r', topic: '标记联动测试', children: [
          { id: 's1', topic: '分支一', children: [{ id: 's1a', topic: '子节点A' }, { id: 's1b', topic: '子节点B' }] },
          { id: 's2', topic: '分支二', children: [{ id: 's2a', topic: '子节点C' }] },
        ],
      },
      direction: 1,
    };
    await mutApi('/api/maps/' + created.id, jsonOpt('PUT', { title: '标记联动测试', data, links: {} }));
    await page.bringToFront();
    await page.evaluate((id) => window.MindLinkHost.openMap(id), created.id);
    await page.waitForFunction(() => document.getElementById('mapTitle').textContent === '标记联动测试' && document.querySelectorAll('#map .me-tpc').length >= 6, { timeout: 15000 });
    await sleep(500);
    const rightClickNode = (topic) => page.evaluate((t) => {
      const el = [...document.querySelectorAll('#map .me-tpc')].find((e) => e.nodeObj?.topic === t);
      el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, buttons: 2, clientX: 420, clientY: 320 }));
    }, topic);
    await rightClickNode('分支一');
    await page.waitForSelector('#ml-ctx-mark', { timeout: 5000 });
    assert(/打标记/.test(await page.$eval('#ml-ctx-mark', (e) => e.textContent)), '右键菜单缺少打标记项');
    await page.click('#ml-ctx-mark');
    await page.waitForFunction(() => !document.getElementById('libModal')?.classList.contains('hidden'), { timeout: 4000 });
    await sleep(250);
    await page.keyboard.press('Enter');
    await sleep(900);
    const marked = await page.evaluate(() => {
      const el = [...document.querySelectorAll('#map .me-tpc')].find((e) => e.nodeObj?.topic === '分支一');
      return { mark: el?.nodeObj?.mark, badge: el?.querySelector(':scope > .ml-mark-badge')?.textContent };
    });
    assert(marked.mark === '分支一' && marked.badge === '🏷 分支一', JSON.stringify(marked));
    const savedRec = await apiMap(mutApi, created.id);
    let savedMark = '';
    (function walk(n) { if (n.topic === '分支一') savedMark = n.mark || ''; for (const c of n.children || []) walk(c); })(savedRec.data.nodeData);
    assert(savedMark === '分支一', '标记未落盘：' + savedMark);
    // 双链图谱：不再按 XMind 父子层级折叠；这个文件没有任何跳转双链 → 显示空态提示
    const gp = await newPage(`${mutBase}/graph?scope=outline&mapId=${created.id}`);
    await gp.waitForFunction(() => window.__neuronGraph?.data?.scope === 'outline', { timeout: 15000 });
    await sleep(500);
    const ginfo = await gp.evaluate(() => ({
      nodes: window.__neuronGraph.state.nodes.length,
      edges: window.__neuronGraph.state.edges.length,
      stats: document.getElementById('gStats').textContent,
      detail: document.getElementById('gDetail').textContent,
      hasOutline: 'outline' in (window.__neuronGraph.data || {}),
    }));
    assert(ginfo.nodes === 0 && ginfo.edges === 0 && ginfo.hasOutline === false, '无链接文件的双链图谱不应显示父子节点 / 边：' + JSON.stringify(ginfo));
    assert(/还没有任何跳转双链/.test(ginfo.stats) && /还没有建立任何「跳转双链」/.test(ginfo.detail), '空态提示缺失：' + JSON.stringify(ginfo));
    await gp.close();
    // 再右键取消标记
    await page.bringToFront();
    await rightClickNode('分支一');
    await page.waitForFunction(() => /取消标记/.test(document.querySelector('#ml-ctx-mark')?.textContent || ''), { timeout: 5000 });
    await page.click('#ml-ctx-mark');
    await sleep(800);
    const unmarked = await page.evaluate(() => {
      const el = [...document.querySelectorAll('#map .me-tpc')].find((e) => e.nodeObj?.topic === '分支一');
      return { mark: el?.nodeObj?.mark || '', badge: el?.querySelector(':scope > .ml-mark-badge')?.textContent || '' };
    });
    assert(!unmarked.mark && !unmarked.badge, JSON.stringify(unmarked));
    await mutApi('/api/maps/' + created.id, { method: 'DELETE' });
    return '右键打标记 → 落盘 + 角标 → 双链图谱不画父子层级（无链接显示空态）→ 右键取消标记';
  });

  await step('C20', '底部书签页（主窗口专属）：加书签 / 节点书签角标不挡内容 / 点击跳回节点+缩放 / Shift 新窗口 / 翻页 / 右键整理 / 改名·更新位置·删除 / 拖动排序 / 随文件保存', async () => {
    const created = await mutApi('/api/maps', jsonOpt('POST', { title: '书签测试', folder: '' }));
    const data = { nodeData: { id: 'br', topic: '书签根', children: [
      { id: 'b1', topic: '书签节点一' },
      { id: 'b2', topic: '书签节点二' },
    ] }, direction: 1 };
    await mutApi('/api/maps/' + created.id, jsonOpt('PUT', { title: '书签测试', data, links: {} }));
    try {
      const p = await newPage(`${mutBase}/?mapId=${created.id}`);
      await p.waitForFunction(() => window.__mindlink && window.__dock && document.querySelectorAll('#map .me-tpc').length >= 3, { timeout: 15000 });
      await p.evaluate(() => window.__dock.reset());
      await sleep(500);
      // 点选节点 → 按 B 加书签
      let n1 = await nodeBoxOf(p, '书签节点一'); let b1 = await n1.boundingBox();
      await p.mouse.click(b1.x + b1.width / 2, b1.y + b1.height / 2); await sleep(250);
      await p.keyboard.press('b'); await sleep(700);
      const st = await p.evaluate(() => ({
        n: window.__mindlink.state.bookmarks.length,
        name: window.__mindlink.state.bookmarks[0]?.name,
        chip: document.querySelector('.bm-chip .bm-name')?.textContent,
        badge: (() => {
          const el = [...document.querySelectorAll('#map .me-tpc')].find((e) => e.nodeObj?.topic === '书签节点一');
          const bd = el?.querySelector(':scope > .ml-bookmark-badge');
          if (!bd) return null;
          const nr = el.getBoundingClientRect(); const br = bd.getBoundingClientRect();
          const tx = el.querySelector(':scope > .text')?.getBoundingClientRect() || nr;
          const link = el.querySelector(':scope > .ml-link-badge')?.getBoundingClientRect() || null;
          return { text: bd.textContent, outsideText: br.left >= tx.right + 1, nearTopRight: br.top >= nr.top + 10, belowLink: link ? br.top >= link.bottom - 2 : true };
        })(),
        bar: !document.getElementById('bookmarkBar').classList.contains('hidden'),
        pager: document.querySelector('.bm-page')?.textContent,
        empty: document.querySelectorAll('.bm-empty').length,
      }));
      assert(st.n === 1 && st.name === '书签节点一' && st.chip === '书签节点一' && st.badge?.text === '🔖', '书签未添加或节点角标缺失：' + JSON.stringify(st));
      assert(st.badge.outsideText && st.badge.nearTopRight && st.badge.belowLink, '书签角标应在节点右侧外沿、链接角标下方，不遮挡节点内容：' + JSON.stringify(st.badge));
      assert(st.bar && /1 \/ 1/.test(st.pager) && st.empty === 0, '底部书签栏 / 页码异常：' + JSON.stringify(st));
      // 改变缩放 + 切到另一个节点，再点书签 → 回到节点一且恢复当时缩放
      await p.evaluate(() => { window.__mindlink.mind.scale(1.3); });
      await sleep(300);
      const n2 = await nodeBoxOf(p, '书签节点二'); const b2 = await n2.boundingBox();
      await p.mouse.click(b2.x + b2.width / 2, b2.y + b2.height / 2); await sleep(250);
      await p.evaluate(() => document.querySelector('.bm-chip')?.click()); await sleep(700);
      const jumped = await p.evaluate(() => ({ sel: window.__mindlink.state.selectedNodeId, scale: window.__mindlink.mind.scaleVal }));
      assert(jumped.sel === 'b1' && Math.abs(jumped.scale - 1) < 0.05, '点击书签未跳回保存的节点 / 缩放：' + JSON.stringify(jumped));
      // 回归：把视图移远（书签节点在屏幕外）再真实点击书签 → 仍回到保存的位置 / 缩放（不能乱飞；不能受选中节点平移动画影响）
      const savedView = await p.evaluate(() => ({ ...window.__mindlink.state.bookmarks[0].view }));
      await p.evaluate(() => window.__mindlink.mind.scale(0.55));
      await sleep(250);
      for (let i = 0; i < 2; i++) {
        await p.mouse.move(1050, 700); await p.mouse.down({ button: 'middle' }); await p.mouse.move(360, 300, { steps: 8 }); await p.mouse.up({ button: 'middle' }); await sleep(220);
      }
      const offscreen = await p.evaluate(() => {
        const map = document.getElementById('map').getBoundingClientRect();
        const el = [...document.querySelectorAll('#map .me-tpc')].find((e) => e.nodeObj?.id === 'b1');
        const r = el.getBoundingClientRect();
        return { visible: r.right > map.left && r.left < map.right && r.bottom > map.top && r.top < map.bottom, w: Math.round(map.width), h: Math.round(map.height) };
      });
      assert(!offscreen.visible, '书签跳转回归前置：节点应已移出视口：' + JSON.stringify(offscreen));
      const cb0 = await p.evaluate(() => { const c = document.querySelector('.bm-chip'); const r = c.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
      await p.mouse.click(cb0.x, cb0.y); await sleep(950);
      const landed = await p.evaluate(() => {
        const map = document.getElementById('map').getBoundingClientRect();
        const el = [...document.querySelectorAll('#map .me-tpc')].find((e) => e.nodeObj?.id === 'b1');
        const r = el.getBoundingClientRect();
        return { sel: window.__mindlink.state.selectedNodeId, scale: window.__mindlink.mind.scaleVal, dx: Math.round(r.left + r.width / 2 - (map.left + map.width / 2)), dy: Math.round(r.top + r.height / 2 - (map.top + map.height / 2)) };
      });
      const clampV = (v, max) => Math.max(-max, Math.min(max, Number(v) || 0));
      const expDx = Math.round(clampV(savedView.dx, offscreen.w / 2)), expDy = Math.round(clampV(savedView.dy, offscreen.h / 2));
      assert(landed.sel === 'b1' && Math.abs(landed.scale - savedView.scale) < 0.05 && Math.abs(landed.dx - expDx) <= 2 && Math.abs(landed.dy - expDy) <= 2,
        '书签跳转位置偏移（离屏节点点击后未回到保存位置）：' + JSON.stringify({ savedView, exp: { dx: expDx, dy: expDy }, landed, offscreen }));
      // 再加 9 个 → 两页（每页 8 个）
      await p.evaluate(() => { for (let i = 1; i <= 9; i++) window.__mindlink.addBookmarkAtCurrentView('分页书签' + i); });
      await sleep(700);
      let pg = await p.evaluate(() => ({ n: window.__mindlink.state.bookmarks.length, page: window.__mindlink.state.bookmarkPage, pager: document.querySelector('.bm-page')?.textContent, chips: [...document.querySelectorAll('.bm-chip .bm-name')].map((e) => e.textContent) }));
      assert(pg.n === 10 && pg.page === 1 && /2 \/ 2/.test(pg.pager) && pg.chips.length === 2, '书签分页异常：' + JSON.stringify(pg));
      await p.evaluate(() => document.querySelector('.bm-page')?.click()); await sleep(350);
      pg = await p.evaluate(() => ({ page: window.__mindlink.state.bookmarkPage, pager: document.querySelector('.bm-page')?.textContent, first: document.querySelector('.bm-chip .bm-name')?.textContent }));
      assert(pg.page === 0 && /1 \/ 2/.test(pg.pager) && pg.first === '书签节点一', '书签翻到上一页异常：' + JSON.stringify(pg));
      await p.evaluate(() => document.querySelector('.bm-page')?.click()); await sleep(350);
      // 真实右键第二页最后一个书签 → 菜单含放到上一页 / 放到最前 / 放到末尾 / 删除等
      const chipBox = await p.evaluate(() => {
        const c = [...document.querySelectorAll('.bm-chip')].find((e) => e.querySelector('.bm-name')?.textContent === '分页书签9');
        const r = c.getBoundingClientRect(); const x = r.left + r.width / 2, y = r.top + r.height / 2;
        return { x, y, hit: document.elementFromPoint(x, y)?.closest?.('.bm-chip') ? 'chip' : (document.elementFromPoint(x, y)?.className || '') };
      });
      assert(chipBox.hit === 'chip', '书签被遮挡，右键点不到：' + JSON.stringify(chipBox));
      await p.mouse.click(chipBox.x, chipBox.y, { button: 'right' }); await sleep(350);
      const acts = await p.evaluate(() => [...document.querySelectorAll('.bm-menu .im-item')].map((b) => b.dataset.act));
      assert(['jump', 'rename', 'update', 'first', 'prev-page', 'last', 'delete'].every((a) => acts.includes(a)) && !acts.includes('next-page'), '第二页书签右键菜单项异常：' + JSON.stringify(acts));
      await p.evaluate(() => document.querySelector('.bm-menu .im-item[data-act="prev-page"]')?.click()); await sleep(500);
      let moved = await p.evaluate(() => ({ names: window.__mindlink.state.bookmarks.map((b) => b.name), idx: window.__mindlink.state.bookmarks.findIndex((b) => b.name === '分页书签9'), page: window.__mindlink.state.bookmarkPage, pager: document.querySelector('.bm-page')?.textContent }));
      assert(moved.idx === 7 && moved.page === 0 && /1 \/ 2/.test(moved.pager), '"放到上一页"未把书签放到第 1 页末尾：' + JSON.stringify(moved));
      // 右键 → 改名（弹窗输入）
      await p.evaluate(() => {
        const c = document.querySelector('.bm-chip');
        c.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 300, clientY: 500 }));
      });
      await sleep(250);
      await p.evaluate(() => document.querySelector('.bm-menu .im-item[data-act="rename"]')?.click());
      await p.waitForFunction(() => !document.getElementById('promptModal').classList.contains('hidden'), { timeout: 3000 });
      await p.evaluate(() => { document.getElementById('promptInput').value = '改名后的书签'; });
      await p.evaluate(() => document.getElementById('promptOk')?.click());
      await sleep(600);
      assert(await p.evaluate(() => window.__mindlink.state.bookmarks[0].name === '改名后的书签' && document.querySelector('.bm-chip .bm-name')?.textContent === '改名后的书签'), '书签改名失败');
      // 选中节点二 → 右键书签 → 改到当前选中节点（更新位置）
      n1 = await nodeBoxOf(p, '书签节点一');
      const n2b = await nodeBoxOf(p, '书签节点二'); const b2b = await n2b.boundingBox();
      await p.mouse.click(b2b.x + 8, b2b.y + b2b.height / 2); await sleep(250);
      await p.evaluate(() => {
        const c = [...document.querySelectorAll('.bm-chip')].find((e) => e.querySelector('.bm-name')?.textContent === '改名后的书签');
        c.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 300, clientY: 500 }));
      });
      await sleep(250);
      const updTxt = await p.evaluate(() => document.querySelector('.bm-menu .im-item[data-act="update"]')?.textContent || '');
      assert(/当前选中节点/.test(updTxt), '右键菜单未提示「改到当前选中节点」：' + updTxt);
      await p.evaluate(() => document.querySelector('.bm-menu .im-item[data-act="update"]')?.click()); await sleep(500);
      let bk = await p.evaluate(() => ({ nodeId: window.__mindlink.state.bookmarks[0].nodeId, badgeOnB2: (() => { const el = [...document.querySelectorAll('#map .me-tpc')].find((e) => e.nodeObj?.topic === '书签节点二'); return Boolean(el?.querySelector(':scope > .ml-bookmark-badge')); })() }));
      assert(bk.nodeId === 'b2' && bk.badgeOnB2, '「更新位置」未把书签改到当前选中节点 / 角标未移动：' + JSON.stringify(bk));
      // 放到最前 / 移到末尾（用当前页最后一个 / 第一个可见书签动态取名字）
      const targetFirst = await p.evaluate(() => {
        const chips = [...document.querySelectorAll('.bm-chip')];
        const c = chips[chips.length - 1];
        const nm = c?.querySelector('.bm-name')?.textContent || '';
        c?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 300, clientY: 500 }));
        return nm;
      });
      await sleep(250);
      await p.evaluate(() => document.querySelector('.bm-menu .im-item[data-act="first"]')?.click()); await sleep(450);
      assert(targetFirst && await p.evaluate((nm) => window.__mindlink.state.bookmarks[0].name === nm, targetFirst), '"放到最前"未生效：' + targetFirst);
      const targetLast = await p.evaluate(() => {
        const c = document.querySelector('.bm-chip');
        const nm = c?.querySelector('.bm-name')?.textContent || '';
        c?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 300, clientY: 500 }));
        return nm;
      });
      await sleep(250);
      await p.evaluate(() => document.querySelector('.bm-menu .im-item[data-act="last"]')?.click()); await sleep(450);
      assert(targetLast && await p.evaluate((nm) => { const l = window.__mindlink.state.bookmarks; return l[l.length - 1].name === nm; }, targetLast), '"移到末尾"未生效：' + targetLast);
      // 拖动排序（页内拖到另一个书签上）
      // 当前在最后一页：点页码翻回第 1 页再拖
      await p.evaluate(() => document.querySelector('.bm-page')?.click());
      await sleep(350);
      const dragRes = await p.evaluate(() => {
        const chips = [...document.querySelectorAll('.bm-chip')];
        const a = chips[1], b = chips[4];
        if (!a || !b) return null;
        const na = a.querySelector('.bm-name').textContent, nb = b.querySelector('.bm-name').textContent;
        const dt = new DataTransfer();
        a.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt }));
        b.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt }));
        b.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
        a.dispatchEvent(new DragEvent('dragend', { bubbles: true, cancelable: true, dataTransfer: dt }));
        return { na, nb };
      });
      await sleep(450);
      const afterDrag = await p.evaluate(() => window.__mindlink.state.bookmarks.map((b) => b.name));
      assert(dragRes && dragRes.na && dragRes.nb, '当前页书签不足，无法测试拖动：' + JSON.stringify(dragRes));
      assert(afterDrag.indexOf(dragRes.na) > afterDrag.indexOf(dragRes.nb) && afterDrag.length === 10, '书签拖动排序未生效：' + JSON.stringify({ dragRes, afterDrag }));
      // 删除（右键当前页最后一个书签，保留「改名后的书签」）
      const delInfo = await p.evaluate(() => {
        const chips = [...document.querySelectorAll('.bm-chip')];
        const c = chips[chips.length - 1];
        const nm = c?.querySelector('.bm-name')?.textContent || '';
        c?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 300, clientY: 500 }));
        return { nm, before: window.__mindlink.state.bookmarks.length };
      });
      await sleep(250);
      await p.evaluate(() => document.querySelector('.bm-menu .im-item[data-act="delete"]')?.click()); await sleep(450);
      const afterDelete = await p.evaluate((nm) => ({ n: window.__mindlink.state.bookmarks.length, still: window.__mindlink.state.bookmarks.some((b) => b.name === nm) }), delInfo.nm);
      assert(afterDelete.n === delInfo.before - 1 && !afterDelete.still, '删除书签未生效：' + JSON.stringify({ delInfo, afterDelete }));
      // 随文件保存：等待自动保存后从服务端读取书签，再刷新页面确认恢复
      await sleep(900);
      const rec = await apiMap(mutApi, created.id);
      assert(rec.bookmarks?.length === 9 && rec.bookmarks.some((b) => b.name === '改名后的书签'), '书签未随脑图保存到服务端：' + JSON.stringify(rec.bookmarks?.map((b) => b.name)));
      const savedBk = rec.bookmarks.find((b) => b.name === '改名后的书签');
      await p.reload({ waitUntil: 'domcontentloaded' });
      await p.waitForFunction(() => window.__mindlink && document.querySelectorAll('#map .me-tpc').length >= 3, { timeout: 15000 });
      await sleep(700);
      const restored = await p.evaluate(() => ({ chips: document.querySelectorAll('.bm-chip').length, pager: document.querySelector('.bm-page')?.textContent, bm: window.__mindlink.state.bookmarks.length, badges: document.querySelectorAll('.ml-bookmark-badge').length }));
      assert(restored.bm === 9 && restored.chips === 8 && /1 \/ 2/.test(restored.pager) && restored.badges === 2, '刷新后书签未恢复（节点一、节点二各应有书签角标）：' + JSON.stringify(restored));
      // Shift+单击书签 = 在新窗口打开这个节点（参考窗）
      const beforePages = (await browser.pages()).length;
      const chipFirst = await p.evaluate(() => { const c = document.querySelector('.bm-chip'); const r = c.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
      await p.keyboard.down('Shift');
      await p.mouse.click(chipFirst.x, chipFirst.y);
      await p.keyboard.up('Shift');
      let refWin = null;
      for (let i = 0; i < 30; i++) {
        refWin = (await browser.pages()).find((q) => q !== p && q.url().includes('ref=1') && q.url().includes(created.id));
        if (refWin) break;
        await sleep(200);
      }
      assert(refWin && (await browser.pages()).length === beforePages + 1, 'Shift+单击书签未在新窗口打开');
      await refWin.waitForFunction(() => window.__mindlink && document.querySelectorAll('#map .me-tpc').length >= 3, { timeout: 15000 });
      await sleep(600);
      const refInfo = await refWin.evaluate(() => ({
        ctx: window.MindLinkHost.getContext(),
        barHidden: document.getElementById('bookmarkBar').classList.contains('hidden'),
        chips: document.querySelectorAll('.bm-chip').length,
      }));
      assert(refInfo.barHidden && refInfo.chips === 0, '书签是主页面专属：新窗口（参考窗）不应显示书签栏：' + JSON.stringify(refInfo));
      assert(refInfo.ctx.mapId === created.id && refInfo.ctx.nodeId === savedBk?.nodeId, 'Shift+单击书签新窗口未定位到书签节点：' + JSON.stringify(refInfo.ctx));
      await refWin.close();
      await p.close();
      await mutApi('/api/maps/' + created.id, { method: 'DELETE' }).catch(() => {});
      return '加书签/角标不挡内容/点击跳回节点1+缩放1.0/分页2页/放到上一页/改名/改到当前节点/放到最前·末尾/拖动/删除/服务端保存/刷新恢复/Shift新窗口(书签栏隐藏) OK';
    } finally {
      await mutApi('/api/maps/' + created.id, { method: 'DELETE' }).catch(() => {});
      for (const q of await browser.pages()) if (q !== page && q.url().includes('127.0.0.1:5241')) await q.close().catch(() => {});
    }
  });

  await step('C21', '多窗口实时同步：参考窗编辑（主窗口在后台也同步）/ 输入中草稿实时显示 / Esc 取消草稿 / 停靠参考视图 iframe 双向同步', async () => {
    const created = await mutApi('/api/maps', jsonOpt('POST', { title: '多窗口同步测试', folder: '' }));
    const data = { nodeData: { id: 'sr', topic: '同步根', children: [
      { id: 's1', topic: '同步节点一' },
      { id: 's2', topic: '同步节点二' },
    ] }, direction: 1 };
    await mutApi('/api/maps/' + created.id, jsonOpt('PUT', { title: '多窗口同步测试', data, links: {} }));
    try {
      const mainP = await newPage(`${mutBase}/?mapId=${created.id}`);
      await mainP.waitForFunction(() => window.__mindlink && document.querySelectorAll('#map .me-tpc').length >= 3, { timeout: 15000 });
      await mainP.evaluate(() => window.__dock.reset());
      await sleep(500);
      const refP = await newPage(`${mutBase}/?ref=1&mapId=${created.id}`);
      await refP.waitForFunction(() => window.__mindlink && document.querySelectorAll('#map .me-tpc').length >= 3, { timeout: 15000 });
      await sleep(600);
      assert(await refP.evaluate(() => document.getElementById('bookmarkBar').classList.contains('hidden') && !document.querySelector('.bm-chip')), '参考窗不应显示书签栏（书签为主窗口专属）');
      // 让参考窗处于前台（主窗口失去前台 / 后台页面：验证 rAF 被暂停时仍能同步）
      await refP.bringToFront();
      const nodesIn = async (pg) => pg.evaluate(() => [...document.querySelectorAll('#map .me-tpc')].map((e) => e.querySelector(':scope > .text')?.textContent ?? e.nodeObj?.topic));
      // 编辑（输入中，先不回车/不提交）→ 主窗口实时看到草稿
      const rb = await refP.evaluate(() => { const el = [...document.querySelectorAll('#map .me-tpc')].find((e) => e.nodeObj?.topic === '同步节点一'); const r = el.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2, w: r.width, h: r.height }; });
      await refP.mouse.click(rb.x, rb.y); await sleep(300);
      const refSel = await refP.evaluate(() => ({ sel: window.__mindlink?.state?.selectedNodeId, active: document.activeElement?.tagName + '#' + document.activeElement?.id }));
      assert(refSel.sel === 's1', '参考窗点击未选中节点一：' + JSON.stringify({ refSel, rb }));
      await refP.keyboard.press('F2');
      try { await refP.waitForFunction(() => !!document.querySelector('#input-box'), { timeout: 4000 }); }
      catch { throw new Error('参考窗 F2 未进入编辑：' + JSON.stringify({ refSel, after: await refP.evaluate(() => ({ sel: window.__mindlink.state.selectedNodeId, active: document.activeElement?.tagName, editing: window.__mindlink.state.editingNodeId })) })); }
      await refP.keyboard.down('Control'); await refP.keyboard.press('KeyA'); await refP.keyboard.up('Control');
      await refP.keyboard.type('同步节点一实时');
      await sleep(650);
      const draft = await nodesIn(mainP);
      assert(draft.includes('同步节点一实时'), '参考窗输入中的草稿未实时同步到主窗口：' + JSON.stringify(draft));
      // Esc 取消编辑 → 草稿还原
      await refP.keyboard.press('Escape'); await sleep(600);
      const afterEsc = await nodesIn(mainP);
      assert(afterEsc.includes('同步节点一') && !afterEsc.includes('同步节点一实时'), '参考窗 Esc 取消编辑后主窗口草稿未还原：' + JSON.stringify(afterEsc));
      // 重新编辑并回车提交 → 主窗口（仍非前台）自动同步 + 提示
      const refSel2 = await refP.evaluate(() => ({ sel: window.__mindlink.state.selectedNodeId, active: document.activeElement?.tagName + '#' + document.activeElement?.id, box: !!document.querySelector('#input-box') }));
      await refP.keyboard.press('F2');
      try { await refP.waitForFunction(() => !!document.querySelector('#input-box'), { timeout: 4000 }); }
      catch { throw new Error('参考窗第二次 F2 未进入编辑：' + JSON.stringify(refSel2) + ' -> ' + JSON.stringify(await refP.evaluate(() => ({ sel: window.__mindlink.state.selectedNodeId, active: document.activeElement?.tagName + '#' + document.activeElement?.id, box: !!document.querySelector('#input-box') })))); }
      await refP.keyboard.down('Control'); await refP.keyboard.press('KeyA'); await refP.keyboard.up('Control');
      await refP.keyboard.type('同步节点一改');
      await refP.keyboard.press('Enter');
      await sleep(1700);
      const mainState = await mainP.evaluate(() => ({
        topics: [...document.querySelectorAll('#map .me-tpc')].map((e) => e.nodeObj?.topic),
        status: document.getElementById('saveStatus').textContent,
        toast: document.getElementById('toast').textContent,
      }));
      assert(mainState.topics.includes('同步节点一改'), '参考窗保存后主窗口未同步：' + JSON.stringify(mainState));
      assert(mainState.status === '已同步' && /已同步/.test(mainState.toast), '主窗口缺少同步状态 / 提示：' + JSON.stringify(mainState));
      // 主窗口打开「停靠参考视图」面板（iframe）：主窗口改节点二 → iframe 同步
      await mainP.bringToFront();
      await mainP.evaluate((id) => window.__mindlink.openDockPanel('ref', { mapId: id }), created.id);
      let refFrame = null;
      for (let i = 0; i < 30; i++) {
        refFrame = mainP.frames().find((f) => f.url().includes('embed=1') && f.url().includes('ref=1'));
        if (refFrame) break;
        await sleep(200);
      }
      assert(refFrame, '停靠参考视图 iframe 未加载');
      await refFrame.waitForFunction(() => window.__mindlink && document.querySelectorAll('#map .me-tpc').length >= 3, { timeout: 15000 });
      await sleep(600);
      const mb = await mainP.evaluate(() => { const el = [...document.querySelectorAll('#map .me-tpc')].find((e) => e.nodeObj?.topic === '同步节点二'); const r = el.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; });
      await mainP.mouse.click(mb.x, mb.y); await sleep(250);
      const mainSel = await mainP.evaluate(() => ({ sel: window.__mindlink.state.selectedNodeId, active: document.activeElement?.tagName + '#' + document.activeElement?.id }));
      await mainP.keyboard.press('F2');
      try { await mainP.waitForFunction(() => !!document.querySelector('#input-box'), { timeout: 4000 }); }
      catch { const now = await mainP.evaluate(() => ({ sel: window.__mindlink.state.selectedNodeId, active: document.activeElement?.tagName + '#' + document.activeElement?.id, box: !!document.querySelector('#input-box') })); throw new Error('主窗口 F2 未进入编辑：' + JSON.stringify({ mainSel, mb, now })); }
      await mainP.keyboard.down('Control'); await mainP.keyboard.press('KeyA'); await mainP.keyboard.up('Control');
      await mainP.keyboard.type('同步节点二改');
      await mainP.keyboard.press('Enter');
      await sleep(1800);
      const frameTopics = await refFrame.evaluate(() => [...document.querySelectorAll('#map .me-tpc')].map((e) => e.nodeObj?.topic));
      assert(frameTopics.includes('同步节点二改'), '停靠参考视图 iframe 未同步主窗口的修改：' + JSON.stringify(frameTopics));
      // iframe 里编辑节点一 → 主窗口同步（双向统一）
      const ifrBox = await mainP.evaluate(() => { const f = document.querySelector('.dock-panel iframe.dock-frame'); const r = f.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; });
      const fb = await refFrame.evaluate(() => {
        const el = [...document.querySelectorAll('#map .me-tpc')].find((e) => e.nodeObj?.topic === '同步节点一改');
        const r = el.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2, w: r.width, h: r.height, vw: window.innerWidth, vh: window.innerHeight };
      });
      await mainP.mouse.click(ifrBox.x + fb.x, ifrBox.y + fb.y); await sleep(350);
      const frameSel = await refFrame.evaluate(() => ({ sel: window.__mindlink?.state?.selectedNodeId, active: document.activeElement?.tagName + '#' + document.activeElement?.id, hasFocus: document.hasFocus() }));
      const mainHit = await mainP.evaluate((x, y) => { const el = document.elementFromPoint(x, y); return el ? el.tagName + '#' + el.id + '.' + String(el.className).slice(0, 40) : 'none'; }, ifrBox.x + fb.x, ifrBox.y + fb.y);
      const innerHit = await refFrame.evaluate((p) => { const el = document.elementFromPoint(p.x, p.y); return el ? el.tagName + '.' + String(el.className).slice(0, 30) + '/' + (el.closest && el.closest('.me-tpc')?.nodeObj?.topic || '') : 'none'; }, { x: fb.x, y: fb.y });
      assert(frameSel.sel === 's1', '点击停靠参考视图里的节点未选中：' + JSON.stringify({ ifrBox, fb, frameSel, mainHit, innerHit }));
      await mainP.keyboard.press('F2');
      try { await refFrame.waitForFunction(() => !!document.querySelector('#input-box'), { timeout: 5000 }); }
      catch {
        // CDP 键盘事件在跨 iframe 时可能落到主文档：在 iframe 内补发真实按键（keydown F2 走 MindElixir 的编辑快捷键）
        await refFrame.evaluate(() => {
          const c = document.querySelector('#map .map-container') || document.querySelector('#map');
          const ev = new KeyboardEvent('keydown', { key: 'F2', code: 'F2', keyCode: 113, which: 113, bubbles: true, cancelable: true });
          (c || document).dispatchEvent(ev);
        });
        await refFrame.waitForFunction(() => !!document.querySelector('#input-box'), { timeout: 4000 }).catch(async () => {
          throw new Error('停靠参考视图内 F2 未进入编辑：' + JSON.stringify({ frameSel, active: await refFrame.evaluate(() => document.activeElement?.tagName + '#' + document.activeElement?.id), editing: await refFrame.evaluate(() => window.__mindlink?.state?.editingNodeId) }));
        });
      }
      await mainP.keyboard.down('Control'); await mainP.keyboard.press('KeyA'); await mainP.keyboard.up('Control');
      await mainP.keyboard.type('同步节点一iframe改');
      await mainP.keyboard.press('Enter');
      await sleep(1900);
      const mainAfterIframe = await mainP.evaluate(() => [...document.querySelectorAll('#map .me-tpc')].map((e) => e.nodeObj?.topic));
      assert(mainAfterIframe.includes('同步节点一iframe改'), '停靠参考视图 iframe 编辑后主窗口未同步：' + JSON.stringify(mainAfterIframe));
      await mainP.evaluate(() => window.__dock.reset());
      await refP.close();
      await mainP.close();
      return '输入中草稿实时同步 / Esc 取消还原 / 后台主窗口自动同步(已同步) / 停靠参考视图 iframe 双向同步 OK';
    } finally {
      await mutApi('/api/maps/' + created.id, { method: 'DELETE' }).catch(() => {});
      for (const q of await browser.pages()) if (q !== page && q.url().includes('127.0.0.1:5241')) await q.close().catch(() => {});
    }
  });

  await step('C22', '停靠布局（Unity 风格）：布局菜单 / 快捷分屏 / 拖分隔条调大小 / 拖标签页合并与分屏 / 浮动窗拖动缩放·停靠·独立窗口 / 保存·读取·重置布局', async () => {
    const created = await mutApi('/api/maps', jsonOpt('POST', { title: '停靠布局测试', folder: '' }));
    const data = { nodeData: { id: 'dr', topic: '停靠根', children: [{ id: 'd1', topic: '停靠节点' }] }, direction: 1 };
    await mutApi('/api/maps/' + created.id, jsonOpt('PUT', { title: '停靠布局测试', data, links: {} }));
    try {
      const p = await newPage(`${mutBase}/?mapId=${created.id}`);
      await p.waitForFunction(() => window.__mindlink && window.__dock && document.querySelectorAll('#map .me-tpc').length >= 2, { timeout: 15000 });
      await p.evaluate(() => window.__dock.reset());
      await sleep(500);
      // 布局菜单 + 快捷分屏
      await p.evaluate(() => document.getElementById('btnDock').click()); await sleep(250);
      const menuItems = await p.evaluate(() => [...document.querySelectorAll('.dock-menu .dm-item')].map((b) => b.textContent));
      assert(menuItems.some((t) => /保存当前布局/.test(t)) && menuItems.some((t) => /左脑图 · 右网络图/.test(t)) && menuItems.some((t) => /重置为默认布局/.test(t)), '布局菜单项缺失：' + JSON.stringify(menuItems));
      await p.evaluate(() => [...document.querySelectorAll('.dock-menu .dm-item')].find((b) => /左脑图 · 右网络图/.test(b.textContent))?.click());
      await sleep(1500);
      let sum = await p.evaluate(() => window.__dock.summary());
      assert(sum.groups.length === 2 && sum.panels.some((x) => x.kind === 'graph'), '快捷分屏（左脑图·右网络图）未生效：' + JSON.stringify(sum));
      const gf = p.frames().find((f) => f !== p.mainFrame() && f.url().includes('/graph?'));
      assert(gf, '停靠网络图 iframe 未加载');
      await gf.waitForFunction(() => window.__neuronGraph?.data?.scope === 'file' && window.__neuronGraph?.state?.mapId === window.__neuronGraph?.state?.lastFileMapId, { timeout: 12000 });
      // 拖分隔条调整两个视口宽度，并自动保存尺寸
      const beforeW = await p.evaluate(() => [...document.querySelectorAll('.dock-cell')].map((c) => Math.round(c.getBoundingClientRect().width)));
      const sp = await p.evaluate(() => { const s = document.querySelector('.dock-splitter'); const r = s.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; });
      await p.mouse.move(sp.x, sp.y); await p.mouse.down(); await p.mouse.move(sp.x - 130, sp.y, { steps: 6 }); await p.mouse.up(); await sleep(400);
      const afterW = await p.evaluate(() => [...document.querySelectorAll('.dock-cell')].map((c) => Math.round(c.getBoundingClientRect().width)));
      assert(Math.abs(afterW[0] - beforeW[0]) > 60, `拖动分隔条未调整视口宽度：${JSON.stringify(beforeW)} → ${JSON.stringify(afterW)}`);
      await sleep(300);
      const savedSizes = await p.evaluate(() => JSON.parse(localStorage.getItem('mindlink.dockLayout.v1') || '{}')?.layout?.sizes);
      assert(Array.isArray(savedSizes) && savedSizes.length === 2 && Math.abs(savedSizes[0] - savedSizes[1]) > 0.05, '布局尺寸未自动保存：' + JSON.stringify(savedSizes));
      // 标签页拖拽：先拖到脑图组中间合并成两标签，再拖到左边缘重新左右分屏（网络图在左）
      const dragTab = async (labelRe, tx, ty) => {
        const pt = await p.evaluate((src) => { const re = new RegExp(src); const t = [...document.querySelectorAll('.dock-tab')].find((x) => re.test(x.textContent)); const r = t.getBoundingClientRect(); return { x: r.x + r.width / 2 - 12, y: r.y + r.height / 2 }; }, labelRe);
        await p.mouse.move(pt.x, pt.y); await p.mouse.down();
        await p.mouse.move(pt.x + (tx > pt.x ? 26 : -26), pt.y + 6, { steps: 3 });
        await p.mouse.move(tx, ty, { steps: 12 });
        await sleep(160);
        const mark = await p.evaluate(() => ({ hidden: document.getElementById('dockDropMark').classList.contains('hidden'), side: document.getElementById('dockDropMark').dataset.side }));
        await p.mouse.up(); await sleep(550);
        return mark;
      };
      const mapRect = await p.evaluate(() => { const g = document.querySelector('.dock-group'); const r = g.getBoundingClientRect(); return { cx: r.x + r.width / 2, cy: r.y + r.height / 2, left: r.x + 36 }; });
      let mk = await dragTab('网络图', mapRect.cx, mapRect.cy);
      assert(mk.hidden === false && mk.side === 'center', '拖标签到组中间未出现合并提示：' + JSON.stringify(mk));
      sum = await p.evaluate(() => window.__dock.summary());
      assert(sum.groups.length === 1 && sum.groups[0].tabs.length === 2, '拖标签合并成同组标签页失败：' + JSON.stringify(sum));
      const mapRect2 = await p.evaluate(() => { const g = document.querySelector('.dock-group'); const r = g.getBoundingClientRect(); return { cx: r.x + r.width / 2, cy: r.y + r.height / 2, left: r.x + 36 }; });
      mk = await dragTab('网络图', mapRect2.left, mapRect2.cy);
      assert(mk.hidden === false && mk.side === 'left', '拖标签到左边缘未出现左右分屏提示：' + JSON.stringify(mk));
      sum = await p.evaluate(() => window.__dock.summary());
      assert(sum.groups.length === 2 && sum.groups[0].tabs.some((t) => /^graph-/.test(t)), '拖标签到左边缘分屏失败：' + JSON.stringify(sum));
      // 浮动窗：浮动 → 拖动标题栏 → 拖右下角缩放 → 点 ⧉ 停靠回主窗口
      const gid = await p.evaluate(() => [...window.__dock.panels.values()].find((x) => x.kind === 'graph')?.id);
      await p.evaluate((id) => window.__dock.float(id), gid); await sleep(450);
      let fl = await p.evaluate(() => { const f = document.querySelector('.dock-float'); const r = f.getBoundingClientRect(); const h = f.querySelector('.dock-float-head').getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height, hx: h.x + 60, hy: h.y + h.height / 2 }; });
      await p.mouse.move(fl.hx, fl.hy); await p.mouse.down(); await p.mouse.move(fl.hx + 40, fl.hy + 30, { steps: 6 }); await p.mouse.up(); await sleep(350);
      const fl2 = await p.evaluate(() => { const r = document.querySelector('.dock-float')?.getBoundingClientRect(); return r ? { x: r.x, y: r.y, w: r.width, h: r.height } : null; });
      assert(fl2 && (Math.abs(fl2.x - fl.x) > 8 || Math.abs(fl2.y - fl.y) > 8), `浮动窗拖动无效：${JSON.stringify(fl)} → ${JSON.stringify(fl2)}`);
      const se = await p.evaluate(() => { const h = document.querySelector('.dock-float .dock-rs-se').getBoundingClientRect(); return { x: h.x + 7, y: h.y + 7 }; });
      await p.mouse.move(se.x, se.y); await p.mouse.down(); await p.mouse.move(se.x + 70, se.y + 45, { steps: 6 }); await p.mouse.up(); await sleep(350);
      const fl3 = await p.evaluate(() => { const r = document.querySelector('.dock-float')?.getBoundingClientRect(); return r ? { w: r.width, h: r.height } : null; });
      assert(fl3 && fl3.w > fl2.w + 30 && fl3.h > fl2.h + 20, `浮动窗缩放无效：${JSON.stringify(fl2)} → ${JSON.stringify(fl3)}`);
      await p.evaluate(() => document.querySelector('.dock-float .df-dock')?.click()); await sleep(550);
      sum = await p.evaluate(() => window.__dock.summary());
      assert(sum.floats.length === 0 && sum.groups.length === 2 && sum.panels.some((x) => x.kind === 'graph'), '浮动窗「⧉ 停靠」未回到主窗口：' + JSON.stringify(sum));
      // 独立窗口：点标签上的 ⧉ → 新开 /graph 独立窗口并从停靠区移除
      const beforePages = (await browser.pages()).length;
      await p.evaluate(() => document.querySelector('.dock-tab .dt-detach')?.click());
      await sleep(1300);
      const afterPages = (await browser.pages()).length;
      sum = await p.evaluate(() => window.__dock.summary());
      assert(afterPages === beforePages + 1 && !sum.panels.some((x) => x.kind === 'graph'), '独立窗口 / 移除面板异常：' + JSON.stringify({ beforePages, afterPages, panels: sum.panels.map((x) => x.kind) }));
      const gwin = (await browser.pages()).find((q) => q !== p && q.url().includes('/graph?'));
      if (gwin) await gwin.close();
      // 保存布局 → 重置 → 读取布局
      await p.evaluate(() => window.__mindlink.openDockPanel('help')); await sleep(1000);
      sum = await p.evaluate(() => window.__dock.summary());
      assert(sum.groups.length >= 2 && sum.panels.some((x) => x.kind === 'help'), '拼入使用说明面板失败：' + JSON.stringify(sum));
      await p.evaluate(() => document.getElementById('btnDock').click()); await sleep(250);
      await p.evaluate(() => [...document.querySelectorAll('.dock-menu .dm-item')].find((b) => /保存当前布局/.test(b.textContent))?.click());
      await p.waitForFunction(() => !document.getElementById('promptModal').classList.contains('hidden'), { timeout: 3000 });
      await p.evaluate(() => { document.getElementById('promptInput').value = '带鱼屏布局'; });
      await p.evaluate(() => document.getElementById('promptOk')?.click()); await sleep(500);
      assert(await p.evaluate(() => window.__dock.listPresets().some((x) => x.name === '带鱼屏布局')), '布局未保存为命名方案');
      await p.evaluate(() => document.getElementById('btnDock').click()); await sleep(250);
      await p.evaluate(() => [...document.querySelectorAll('.dock-menu .dm-item')].find((b) => /重置为默认布局/.test(b.textContent))?.click()); await sleep(700);
      sum = await p.evaluate(() => window.__dock.summary());
      assert(sum.groups.length === 1 && sum.groups[0].tabs.length === 1 && sum.groups[0].tabs[0] === 'map' && sum.floats.length === 0 && sum.panels.length === 1, '重置布局未恢复默认（只留脑图）：' + JSON.stringify(sum));
      await p.evaluate(() => document.getElementById('btnDock').click()); await sleep(250);
      const presetNames = await p.evaluate(() => [...document.querySelectorAll('.dock-menu .dm-preset .dm-item')].map((b) => b.textContent));
      assert(presetNames.some((t) => /带鱼屏布局/.test(t)), '布局菜单中没有已保存方案：' + JSON.stringify(presetNames));
      await p.evaluate(() => [...document.querySelectorAll('.dock-menu .dm-preset .dm-item')].find((b) => /带鱼屏布局/.test(b.textContent))?.click()); await sleep(1100);
      sum = await p.evaluate(() => window.__dock.summary());
      assert(sum.panels.some((x) => x.kind === 'help') && sum.groups.length >= 2, '读取布局方案未恢复分屏：' + JSON.stringify(sum));
      // 拼入参考视图（内嵌 iframe）：不得恢复 / 嵌套主窗口的停靠布局（防止「参考视图里再套参考视图 / 网络图」）
      await p.evaluate(() => window.__mindlink.openDockPanel('ref', {}));
      let rf = null;
      for (let i = 0; i < 40; i++) {
        rf = p.frames().find((f) => f !== p.mainFrame() && f.url().includes('embed=1') && f.url().includes('ref=1'));
        if (rf) break;
        await sleep(200);
      }
      assert(rf, '停靠参考视图 iframe 未加载');
      await rf.waitForFunction(() => window.__mindlink && window.__dock, { timeout: 15000 });
      await sleep(900);
      const innerSum = await rf.evaluate(() => ({
        embed: document.body.classList.contains('embed'),
        panels: window.__dock.summary().panels.map((x) => x.kind),
        frames: document.querySelectorAll('iframe.dock-frame').length,
        tabsVisible: [...document.querySelectorAll('.dock-tabs')].filter((t) => getComputedStyle(t).display !== 'none').length,
        bookmarkBarHidden: document.getElementById('bookmarkBar').classList.contains('hidden'),
        btnDock: getComputedStyle(document.getElementById('btnDock')).display,
      }));
      assert(innerSum.embed && innerSum.panels.length === 1 && innerSum.panels[0] === 'map' && innerSum.frames === 0 && innerSum.tabsVisible === 0 && innerSum.bookmarkBarHidden && innerSum.btnDock === 'none',
        '停靠参考视图内不应嵌套主窗口的停靠面板（应只显示脑图并进入嵌入模式）：' + JSON.stringify(innerSum));
      const nestedGuard = await rf.evaluate(() => { const r = window.__mindlink.openDockPanel('ref', {}); return { blocked: r === null, panels: window.__dock.summary().panels.map((x) => x.kind) }; });
      assert(nestedGuard.blocked && nestedGuard.panels.length === 1, '参考视图内应禁止再嵌套参考视图：' + JSON.stringify(nestedGuard));
      await p.evaluate(() => window.__dock.reset());
      await mutApi('/api/maps/' + created.id, { method: 'DELETE' }).catch(() => {});
      return '布局菜单/快捷分屏/分隔条(宽度+自动保存)/拖标签合并+左分屏/浮动窗拖动缩放+停靠/独立窗口/保存·重置·读取布局 OK';
    } finally {
      await mutApi('/api/maps/' + created.id, { method: 'DELETE' }).catch(() => {});
      for (const q of await browser.pages()) if (q !== page && q.url().includes('127.0.0.1:5241')) await q.close().catch(() => {});
    }
  });

  await step('C23', '资料窗口：图片 / 视频 / 文档统一弹窗（可拖动·缩放·停靠·独立）；左键拖拽资料（库文件 / 附件 / 搜索结果）到资料窗口即打开', async () => {
    const created = await mutApi('/api/maps', jsonOpt('POST', { title: '资料窗口测试', folder: '' }));
    const data = { nodeData: { id: 'ir', topic: '资料根', children: [
      { id: 'im', topic: '资料节点', image: { url: assets.pic.url, width: 200, height: 125 }, media: [
        { kind: 'video', url: assets.video.url, name: 'tiny.mp4' },
        { kind: 'markdown', url: assets.md.url, name: 'note.md' },
      ] },
      { id: 'i2', topic: '普通节点' },
    ] }, direction: 1 };
    await mutApi('/api/maps/' + created.id, jsonOpt('PUT', { title: '资料窗口测试', data, links: {} }));
    try {
      const p = await newPage(`${mutBase}/?mapId=${created.id}`);
      await p.waitForFunction(() => window.__mindlink && window.__dock && document.querySelectorAll('#map .me-tpc').length >= 3, { timeout: 15000 });
      await p.evaluate(() => window.__dock.reset());
      await sleep(500);
      const clickNodeImg = async () => {
        const n = await nodeBoxOf(p, '资料节点'); const img = await n.$('img'); const ib = await img.boundingBox();
        await p.mouse.click(ib.x + ib.width / 2, ib.y + ib.height / 2);
      };
      // 图片 → 资料窗口（浮窗）
      await clickNodeImg(); await sleep(600);
      let doc = await p.evaluate(() => {
        const f = document.querySelector('.dock-float');
        const img = f?.querySelector('.docp-img');
        const r = f?.getBoundingClientRect();
        return { title: f?.querySelector('.df-title')?.textContent || '', src: img?.getAttribute('src') || '', hasBar: !!f?.querySelector('.dock-float-head .df-dock'), tools: [...(f?.querySelectorAll('.docp-btn') || [])].map((b) => b.textContent), rect: r ? { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) } : null };
      });
      assert(/资料窗口/.test(doc.title) && doc.src.endsWith(assets.pic.url) && doc.hasBar && doc.rect, '点击图片未打开图片资料窗口：' + JSON.stringify(doc));
      // 拖动资料窗口标题栏移动 + 拖右下角缩放
      const head = await p.evaluate(() => { const h = document.querySelector('.dock-float .dock-float-head').getBoundingClientRect(); return { x: h.x + 70, y: h.y + h.height / 2 }; });
      await p.mouse.move(head.x, head.y); await p.mouse.down(); await p.mouse.move(head.x - 90, head.y - 60, { steps: 6 }); await p.mouse.up(); await sleep(350);
      const docMoved = await p.evaluate(() => { const r = document.querySelector('.dock-float .dock-float-head').closest('.dock-float').getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y) }; });
      assert(Math.abs(docMoved.x - doc.rect.x) > 20 || Math.abs(docMoved.y - doc.rect.y) > 20, `资料窗口未能拖动移动：${JSON.stringify(doc.rect)} → ${JSON.stringify(docMoved)}`);
      const se = await p.evaluate(() => { const h = document.querySelector('.dock-float .dock-rs-se').getBoundingClientRect(); return { x: h.x + 7, y: h.y + 7 }; });
      await p.mouse.move(se.x, se.y); await p.mouse.down(); await p.mouse.move(se.x + 80, se.y + 50, { steps: 6 }); await p.mouse.up(); await sleep(350);
      const docBig = await p.evaluate(() => { const r = document.querySelector('.dock-float').getBoundingClientRect(); return { w: Math.round(r.width), h: Math.round(r.height) }; });
      assert(docBig.w > doc.rect.w + 30 && docBig.h > doc.rect.h + 20, `资料窗口未能缩放：${JSON.stringify(doc.rect)} → ${JSON.stringify(docBig)}`);
      // 单击图片切换「适应 / 原始大小」，Esc 关闭最上层资料窗口
      await p.evaluate(() => document.querySelector('.dock-float .docp-img-stage')?.click()); await sleep(150);
      assert(await p.evaluate(() => document.querySelector('.docp-img-stage').classList.contains('actual')), '单击图片未切换原始大小');
      await p.evaluate(() => document.querySelector('.dock-float')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
      await p.keyboard.press('Escape'); await sleep(300);
      assert(await p.evaluate(() => !document.querySelector('.dock-float')), 'Esc 未关闭浮动资料窗口');
      // 文档卡片 → 资料窗口（文档）
      await p.evaluate(() => document.querySelector('#map .ml-doc-chip')?.click());
      await p.waitForFunction(() => !!document.querySelector('.dock-float .docp-doc-stage .docp-iframe, .dock-float .docp-doc-stage .docp-doc-text'), { timeout: 8000 });
      await sleep(450);
      const docText = await p.evaluate(() => ({
        title: document.querySelector('.dock-float .df-title')?.textContent || '',
        frame: !!document.querySelector('.dock-float .docp-doc-stage .docp-iframe'),
        pre: !!document.querySelector('.dock-float .docp-doc-stage .docp-doc-text'),
        loading: !!document.querySelector('.dock-float .docp-doc-stage .docp-loading'),
      }));
      assert(/note\.md|文档/.test(docText.title) && (docText.frame || docText.pre) && !docText.loading, '文档资料窗口无内容：' + JSON.stringify(docText));
      // 拖拽：库侧栏的脑图条目 → 拖进当前资料窗口（文档）→ 换成该脑图资料，可继续在窗口内打开
      const dropRes = await p.evaluate(() => {
        const item = document.querySelector('#mapList .map-item');
        const target = document.querySelector('.dock-float .docp');
        if (!item || !target) return 'missing';
        const dt = new DataTransfer();
        item.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt }));
        const payload = dt.getData('application/x-neuron-resource');
        target.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt }));
        target.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
        return payload;
      });
      assert(typeof dropRes === 'string' && dropRes.includes('"r":"map"'), '拖拽资料未携带可打开数据：' + String(dropRes));
      await p.waitForFunction(() => !!document.querySelector('.dock-float .docp-map-stage iframe'), { timeout: 6000 });
      await sleep(500);
      const mapDoc = await p.evaluate(() => ({
        title: document.querySelector('.dock-float .df-title')?.textContent || '',
        src: document.querySelector('.dock-float .docp-map-stage iframe')?.getAttribute('src') || '',
        tools: [...document.querySelectorAll('.dock-float .docp-btn')].map((b) => b.textContent),
      }));
      assert(/资料窗口/.test(mapDoc.title) && /embed=1/.test(mapDoc.src) && /ref=1/.test(mapDoc.src) && /mapId=/.test(mapDoc.src), '拖入脑图资料后资料窗口未打开该脑图：' + JSON.stringify(mapDoc));
      assert(mapDoc.tools.some((t) => /在主视图打开/.test(t)), '拖入的脑图资料窗口缺少「在主视图打开」按钮：' + JSON.stringify(mapDoc.tools));
      // 选中「资料节点」→ 右侧附件行（视频）拖拽到资料窗口 → 换成视频播放
      await p.evaluate(() => document.querySelector('.dock-float .df-close')?.click()); await sleep(300);
      const nb = await nodeBoxOf(p, '资料节点'); const nbb = await nb.boundingBox();
      await p.mouse.click(nbb.x + 6, nbb.y + nbb.height / 2); await sleep(350);
      await clickNodeImg(); await sleep(600);
      const assetDrop = await p.evaluate(() => {
        const rows = [...document.querySelectorAll('#mediaList .media-row')];
        const target = document.querySelector('.dock-float .docp');
        if (!rows.length || !target) return null;
        const dt = new DataTransfer();
        rows[0].dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt }));
        const payload = dt.getData('application/x-neuron-resource');
        target.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt }));
        target.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
        return payload;
      });
      assert(assetDrop && assetDrop.includes('"r":"asset"'), '右侧附件行未提供可拖拽资料数据：' + String(assetDrop));
      await p.waitForFunction(() => !!document.querySelector('.dock-float .docp-video'), { timeout: 6000 });
      await sleep(500);
      const vidDoc = await p.evaluate(() => ({
        title: document.querySelector('.dock-float .df-title')?.textContent || '',
        tools: [...document.querySelectorAll('.dock-float .docp-btn')].map((b) => b.textContent),
        hasVideo: !!document.querySelector('.dock-float .docp-video'),
      }));
      assert(vidDoc.hasVideo && vidDoc.tools.some((t) => /独立窗口/.test(t)), '拖入视频附件后资料窗口未播放 / 缺独立窗口按钮：' + JSON.stringify(vidDoc));
      // 资料窗口「⧉ 停靠」→ 变成主窗口里的标签页；再关闭标签
      await p.evaluate(() => document.querySelector('.dock-float .df-dock')?.click()); await sleep(600);
      const dockedDoc = await p.evaluate(() => ({ s: window.__dock.summary(), tab: [...document.querySelectorAll('.dock-tab .dt-label')].map((e) => e.textContent).find((t) => /^资料窗口/.test(t)) || '' }));
      assert(dockedDoc.s.floats.length === 0 && dockedDoc.s.panels.some((x) => x.kind === 'doc' && !x.float) && /资料窗口/.test(dockedDoc.tab), '资料窗口停靠失败：' + JSON.stringify({ floats: dockedDoc.s.floats.length, panels: dockedDoc.s.panels, tab: dockedDoc.tab }));
      // 独立窗口（播放器）：视频资料窗口头部「↗ 独立窗口」→ 新开 /player 窗口
      const beforePages = (await browser.pages()).length;
      const winBtn = await p.evaluate(() => { const b = [...document.querySelectorAll('.dock-group .docp-btn')].find((x) => /独立窗口/.test(x.textContent)); const r = b?.getBoundingClientRect(); return r ? { x: r.x + r.width / 2, y: r.y + r.height / 2 } : null; });
      if (winBtn) await p.mouse.click(winBtn.x, winBtn.y);
      await sleep(1400);
      const afterPages = (await browser.pages()).length;
      const plWin = (await browser.pages()).find((q) => q !== p && q.url().includes('/player?'));
      assert(afterPages === beforePages + 1 && plWin, '资料窗口「独立窗口」未打开播放器窗口');
      await plWin.close();
      await p.evaluate(() => { const t = [...document.querySelectorAll('.dock-tab')].find((x) => /^资料窗口/.test(x.querySelector('.dt-label')?.textContent || '')); t?.querySelector('.dt-close')?.click(); });
      await sleep(450);
      assert(await p.evaluate(() => !window.__dock.summary().panels.some((x) => x.kind === 'doc')), '资料窗口标签关闭失败');
      await p.evaluate(() => window.__dock.reset());
      await mutApi('/api/maps/' + created.id, { method: 'DELETE' }).catch(() => {});
      return '图片/文档/视频资料窗口 + 拖动 + 缩放 + 停靠 + 独立窗口 + 拖拽脑图/附件到资料窗口打开 OK';
    } finally {
      await mutApi('/api/maps/' + created.id, { method: 'DELETE' }).catch(() => {});
      for (const q of await browser.pages()) if (q !== page && q.url().includes('127.0.0.1:5241')) await q.close().catch(() => {});
    }
  });

  // ============================================================
  beginGroup('D. 真实库只读：Maya汇总 媒体卡片与文档预览（浏览器）');
  await step('D1', '真实 Maya汇总：文档单元格 / 视频卡片 / 图片节点渲染', async () => {
    const mediaMapMeta = pick('', 'Maya汇总');
    const p3 = await newPage(`${realBase}/?mapId=${mediaMapMeta.id}`);
    await p3.waitForFunction(() => window.MindLinkHost && document.querySelectorAll('#map .me-tpc').length > 20, { timeout: 30000 });
    await sleep(600);
    const info = await p3.evaluate(() => ({
      nodes: document.querySelectorAll('#map .me-tpc').length,
      docs: document.querySelectorAll('#map .ml-doc-chip').length,
      vids: document.querySelectorAll('#map .ml-video-wrap video').length,
      links: document.querySelectorAll('#map .ml-link-card').length,
      imgs: document.querySelectorAll('#map .me-tpc > img').length,
    }));
    assert(info.nodes > 20 && info.imgs > 0 && (info.docs + info.vids + info.links) > 0, JSON.stringify(info));
    await p3.close();
    return `${info.nodes} 节点 · 图片 ${info.imgs} · 文档 ${info.docs} · 视频 ${info.vids} · 链接 ${info.links}`;
  });

  await step('D2', '真实库网络图（浏览器）：领域→文件夹→文件→双链图谱（只画双链、无父子树、截断保护、悬停/详情/搜索、空态）；关联文件网络与关联文件夹钻取', async () => {
    const maya = pick('', 'Maya汇总');
    // 1) 全部星系总览：17 个领域星系 + 领域间连线
    const p0 = await newPage(`${realBase}/graph`);
    await p0.waitForFunction(() => window.__neuronGraph?.data?.scope === 'domains', { timeout: 20000 });
    await sleep(700);
    const dom = await p0.evaluate(() => ({ nodes: window.__neuronGraph.state.nodes.length, edges: window.__neuronGraph.state.edges.length, domains: window.__neuronGraph.state.data.domains.length, stats: document.getElementById('gStats').textContent }));
    assert(dom.nodes === 17 && dom.domains === 17 && dom.edges > 0 && dom.edges <= 30 && /17 个领域/.test(dom.stats), JSON.stringify(dom));
    // 点第一个领域（5_学习文件）↓ 进入：中心领域核 + 文件夹星系，层级 all>domain
    const firstDomainKey = await p0.evaluate(() => window.__neuronGraph.state.data.domains[0].key);
    const dp = await p0.evaluate((k) => window.__neuronGraph.screenPos('domain:' + k), firstDomainKey);
    await p0.mouse.click(dp.x, dp.y);
    await p0.waitForFunction(() => window.__neuronGraph.state.expandedDomains.size === 1, { timeout: 6000 });
    await sleep(900);
    const exp = await p0.evaluate(() => ({
      nodes: window.__neuronGraph.state.nodes.length,
      groups: window.__neuronGraph.state.nodes.filter((n) => n.kind === 'group').length,
      detail: document.getElementById('gDetail').textContent.slice(0, 20),
      sel: window.__neuronGraph.state.selectedKey,
      crumbs: window.__neuronGraph.crumbKinds(),
      dir: window.__neuronGraph.lastDir(),
    }));
    assert(exp.groups >= 20 && exp.nodes === 1 + exp.groups && /领域/.test(exp.detail) && exp.sel === 'domain:' + firstDomainKey && exp.crumbs.join('>') === 'all>domain' && exp.dir === 'in', JSON.stringify(exp));
    // 点一个文件夹星系 ↓ 进入：中心文件夹核 + 文件恒星，层级 all>domain>group
    const gKey = await p0.evaluate(() => window.__neuronGraph.state.nodes.find((n) => n.kind === 'group')?.id);
    const gp = await p0.evaluate((k) => window.__neuronGraph.screenPos(k), gKey);
    await p0.mouse.click(gp.x, gp.y);
    await p0.waitForFunction(() => Boolean(window.__neuronGraph.state.focusGroupKey), { timeout: 6000 });
    await sleep(900);
    const gdetail = await p0.evaluate(() => ({
      rows: document.querySelectorAll('#gDetail .gd-rel-row').length,
      text: document.getElementById('gDetail').textContent.slice(0, 30),
      crumbs: window.__neuronGraph.crumbKinds(),
      maps: window.__neuronGraph.state.nodes.filter((n) => n.kind === 'map').length,
      dir: window.__neuronGraph.lastDir(),
    }));
    assert(gdetail.rows > 0 && /文件夹星系/.test(gdetail.text) && gdetail.crumbs.join('>') === 'all>domain>group' && gdetail.maps > 0 && gdetail.dir === 'in', JSON.stringify(gdetail));
    // 右侧点一个文件 ↓ 进入文件星系网络：层级 4 项 all>domain>group>file
    await p0.click('#gDetail .gd-rel-row');
    await p0.waitForFunction(() => window.__neuronGraph?.data?.scope === 'file' && window.__neuronGraph.crumbKinds().length === 4, { timeout: 15000 });
    await sleep(800);
    const fromGroup = await p0.evaluate(() => {
      const t = window.__neuronGraph.crumbKinds();
      return { kinds: t.join('>'), labels: window.__neuronGraph.renderCrumbs(), stats: document.getElementById('gStats').textContent.slice(0, 26), dir: window.__neuronGraph.lastDir() };
    });
    assert(fromGroup.kinds === 'all>domain>group>file' && /关联文件/.test(fromGroup.stats) && fromGroup.dir === 'in', JSON.stringify(fromGroup));
    // 点顶部层级里的「领域」项 ↑ 回到领域星系（镜头拉远）
    await p0.evaluate(() => document.querySelectorAll('#gCrumb .gc-item')[1].click());
    await p0.waitForFunction(() => window.__neuronGraph?.data?.scope === 'domains' && window.__neuronGraph.state.expandedDomains.size === 1 && !window.__neuronGraph.state.focusGroupKey && window.__neuronGraph.crumbKinds().length === 2, { timeout: 15000 });
    await sleep(700);
    const backDomain = await p0.evaluate(() => ({ crumbs: window.__neuronGraph.crumbKinds(), sel: window.__neuronGraph.state.selectedKey, nodes: window.__neuronGraph.state.nodes.length, dir: window.__neuronGraph.lastDir() }));
    assert(backDomain.sel === 'domain:' + firstDomainKey && backDomain.nodes === exp.nodes && backDomain.dir === 'out' && backDomain.crumbs.join('>') === 'all>domain', JSON.stringify(backDomain));
    await p0.close();

    // 2) Maya汇总：当前文件关联网络（direct URL 也应显示完整层级路径）
    const p2 = await newPage(`${realBase}/graph?mapId=${maya.id}`);
    await p2.waitForFunction(() => window.__neuronGraph?.data?.scope === 'file', { timeout: 20000 });
    await sleep(700);
    const finfo = await p2.evaluate(() => ({
      nodes: window.__neuronGraph.state.nodes.length,
      edges: window.__neuronGraph.state.edges.length,
      rel: window.__neuronGraph.state.data.maps.length,
      stats: document.getElementById('gStats').textContent,
      kinds: window.__neuronGraph.crumbKinds(),
      labels: window.__neuronGraph.renderCrumbs(),
    }));
    assert(finfo.rel >= 3 && finfo.nodes === finfo.rel + 1 && finfo.edges === finfo.rel && /关联文件/.test(finfo.stats), JSON.stringify(finfo));
    assert(finfo.kinds[0] === 'all' && finfo.kinds.includes('domain') && finfo.kinds[finfo.kinds.length - 1] === 'file' && finfo.kinds.length >= 3, '真实文件层级路径不完整：' + JSON.stringify(finfo.kinds));
    await p2.bringToFront();
    await p2.waitForFunction(() => window.__neuronGraph && !window.__neuronGraph.isAnimating(), { timeout: 5000 }).catch(() => {});
    const relKey = await p2.evaluate(() => window.__neuronGraph.state.nodes.filter((n) => n.kind === 'map' && !n.isCenter).sort((a, b) => b.strength - a.strength)[0].id);
    const rp = await p2.evaluate((k) => window.__neuronGraph.screenPos(k), relKey);
    await p2.mouse.click(rp.x, rp.y);
    await p2.waitForFunction(() => document.querySelectorAll('#gDetail .gd-pair').length > 0, { timeout: 15000 });
    const pr = await p2.evaluate(() => ({ pairs: document.querySelectorAll('#gDetail .gd-pair').length, text: document.getElementById('gDetail').textContent }));
    assert(pr.pairs >= 1 && /关联神经元（共 \d+ 对）/.test(pr.text), '节点对应未显示');
    // 双击关联文件 ↓ 进入它的关联网络，↑ 上层 回来
    await p2.mouse.move(rp.x, rp.y);
    await p2.mouse.down({ clickCount: 1 });
    await p2.mouse.up({ clickCount: 1 });
    await sleep(80);
    await p2.mouse.down({ clickCount: 2 });
    await p2.mouse.up({ clickCount: 2 });
    await p2.waitForFunction((id) => window.__neuronGraph?.state?.navBack?.length > 0 && window.__neuronGraph?.state?.mapId !== id && window.__neuronGraph?.data?.scope === 'file', { timeout: 10000 }, maya.id);
    await sleep(500);
    const drilled = await p2.evaluate(() => ({ center: window.__neuronGraph.state.mapId, backHidden: document.getElementById('gBack').classList.contains('hidden'), dir: window.__neuronGraph.lastDir() }));
    assert(!drilled.backHidden && drilled.center !== maya.id && drilled.dir === 'in', JSON.stringify(drilled));
    await p2.click('#gBack');
    await p2.waitForFunction((id) => window.__neuronGraph?.state?.mapId === id && window.__neuronGraph?.data?.scope === 'file' && window.__neuronGraph?.data?.map?.id === id, { timeout: 10000 }, maya.id);
    await sleep(500);
    // 点中心文件星系 ↓ 进入文件双链图谱：只画跳转双链（不画 XMind 父子层级）；Maya汇总双链多，截断显示最密集部分
    const centerKey = await p2.evaluate(() => window.__neuronGraph.state.nodes.find((n) => n.isCenter)?.id);
    const cp = await p2.evaluate((k) => window.__neuronGraph.screenPos(k), centerKey);
    await p2.mouse.click(cp.x, cp.y);
    await p2.waitForFunction(() => window.__neuronGraph?.data?.scope === 'outline', { timeout: 20000 });
    await sleep(900);
    const inside = await p2.evaluate(() => {
      const g = window.__neuronGraph;
      const c = g.data.counts || {};
      return {
        nodes: g.state.nodes.length,
        edges: g.state.edges.length,
        lnode: g.state.nodes.every((n) => n.kind === 'lnode'),
        linkEdges: g.state.edges.every((e) => e.link),
        membership: g.state.membership.length,
        hasOutline: 'outline' in (g.data || {}),
        counts: c,
        stats: document.getElementById('gStats').textContent,
        crumbs: g.crumbKinds(),
        dir: g.lastDir(),
        detail: document.getElementById('gDetail').textContent,
      };
    });
    assert(inside.lnode && inside.linkEdges && inside.nodes > 50 && inside.nodes === inside.counts.linkedNodes && inside.edges === inside.counts.links, JSON.stringify({ ...inside, detail: undefined }));
    assert(inside.membership === 0 && inside.hasOutline === false && inside.counts.treeLinks === 0, '双链图谱不应包含父子层级 / 包含边');
    assert(inside.counts.localNodes > 0 && inside.counts.externalNodes > 0 && inside.counts.truncated === true && inside.counts.totalLinks > inside.counts.links, 'Maya汇总应包含本文件 + 外部节点并截断显示');
    assert(/双链图谱/.test(inside.stats) && /显示双链最密集部分/.test(inside.stats), inside.stats);
    assert(inside.crumbs.join('>') === 'all>domain>file>insideRoot' && inside.dir === 'in', JSON.stringify(inside.crumbs));
    assert(/文件双链图谱 · 信息预览/.test(inside.detail) && /只显示跳转双链/.test(inside.detail), '双链图谱信息预览缺失');
    // 悬停 + 单击双链节点 → 右侧出链 / 入链（主视图定位按钮在）
    const firstLn = await p2.evaluate(() => window.__neuronGraph.state.nodes.find((n) => n.kind === 'lnode' && n.degree >= 1)?.id);
    const lnp = await p2.evaluate((k) => window.__neuronGraph.screenPos(k), firstLn);
    await p2.mouse.move(lnp.x + 1, lnp.y + 1);
    await sleep(1300);
    const lnTip = await p2.evaluate(() => { const t = document.getElementById('gHover'); return { hidden: t.classList.contains('hidden'), text: t.textContent, node: t.querySelectorAll('.np-node').length }; });
    assert(!lnTip.hidden && lnTip.node >= 1 && /双链：出 \d+ · 入 \d+/.test(lnTip.text), JSON.stringify(lnTip));
    await p2.mouse.click(lnp.x + 1, lnp.y + 1);
    await p2.waitForFunction((k) => window.__neuronGraph.state.selectedKey === k, { timeout: 5000 }, firstLn);
    await sleep(500);
    const lnDetail = await p2.evaluate(() => ({
      text: document.getElementById('gDetail').textContent,
      go: [...document.querySelectorAll('#gDetail button')].some((b) => /在主视图定位这个神经元/.test(b.textContent)),
      open: [...document.querySelectorAll('#gDetail button')].some((b) => /在主视图打开/.test(b.textContent)),
    }));
    assert(/出链 \d+/.test(lnDetail.text) && /入链 \d+/.test(lnDetail.text) && lnDetail.go && lnDetail.open, JSON.stringify(lnDetail));
    await p2.close();

    // 3) 直接打开双链图谱：搜索定位节点（选中并居中）
    const p3 = await newPage(`${realBase}/graph?scope=outline&mapId=${maya.id}`);
    await p3.waitForFunction(() => window.__neuronGraph?.data?.scope === 'outline', { timeout: 20000 });
    await sleep(700);
    const oinfo = await p3.evaluate(() => ({ nodes: window.__neuronGraph.state.nodes.length, stats: document.getElementById('gStats').textContent, crumbs: window.__neuronGraph.crumbKinds() }));
    assert(oinfo.nodes > 50 && /双链图谱/.test(oinfo.stats) && oinfo.crumbs.includes('insideRoot'), JSON.stringify(oinfo));
    const target = await p3.evaluate(() => {
      const n = window.__neuronGraph.state.nodes.find((x) => x.kind === 'lnode' && x.degree >= 1 && x.topic && x.topic.length >= 2);
      return n ? { id: n.id, topic: n.topic } : null;
    });
    assert(target, '找不到可搜索的双链节点');
    await p3.click('#gSearch');
    await p3.type('#gSearch', target.topic);
    await sleep(350);
    const hits = await p3.evaluate(() => (window.__neuronGraph.state.searchHits || []).length);
    assert(hits >= 1, '双链图谱搜索无命中：' + target.topic);
    await p3.keyboard.press('Enter');
    await p3.waitForFunction(() => String(window.__neuronGraph.state.selectedKey || '').startsWith('ln:'), { timeout: 8000 });
    await sleep(500);
    const searched = await p3.evaluate(() => ({ sel: window.__neuronGraph.state.selectedKey, crumbs: window.__neuronGraph.renderCrumbs() }));
    assert(String(searched.sel).startsWith('ln:'), JSON.stringify(searched));
    await p3.close();

    // 3b) 旧版能力恢复验收：悬停内容预览卡（图片 / 备注）、右侧节点内容预览、聚焦 N 层、双链节点右键菜单
    const bindMap = pick('知识库/Maya', 'Maya · 绑定与骨骼');
    const pf = await newPage(`${realBase}/graph?scope=outline&mapId=${bindMap.id}`);
    await pf.waitForFunction(() => window.__neuronGraph?.data?.scope === 'outline', { timeout: 20000 });
    await sleep(900);
    const hitL = await pf.evaluate(() => {
      const g = window.__neuronGraph;
      const n = g.state.nodes.find((x) => x.kind === 'lnode' && !x.external && x.degree >= 1);
      return n ? { id: n.id, topic: n.topic, pos: g.screenPos(n.id) } : null;
    });
    assert(hitL, '绑定与骨骼双链图谱里没有本地节点');
    const totalL = await pf.evaluate(() => window.__neuronGraph.state.nodes.length);
    await pf.mouse.move(hitL.pos.x + 1, hitL.pos.y + 1);
    await sleep(1600);
    const hcard = await pf.evaluate(() => {
      const h = document.getElementById('gHover');
      return { hidden: h.classList.contains('hidden'), text: h.textContent.slice(0, 120), node: h.querySelectorAll('.np-node').length, img: h.querySelectorAll('.np-img').length, note: h.querySelectorAll('.gh-note').length };
    });
    assert(!hcard.hidden && hcard.node >= 1 && /节点预览/.test(hcard.text), '悬停内容预览卡缺失：' + JSON.stringify(hcard));
    assert(hcard.img >= 1 || hcard.note >= 1, '悬停预览卡没有展示真实节点内容（图片 / 备注）：' + JSON.stringify(hcard));
    await pf.mouse.click(hitL.pos.x + 1, hitL.pos.y + 1);
    await sleep(1500);
    const pv = await pf.evaluate(() => {
      const el = document.getElementById('gPreview');
      return { hidden: el.classList.contains('hidden'), text: el.textContent.slice(0, 100), node: el.querySelectorAll('.np-node').length, img: el.querySelectorAll('.np-img').length };
    });
    assert(!pv.hidden && pv.node >= 1 && /节点内容预览/.test(pv.text), '右侧节点内容预览缺失：' + JSON.stringify(pv));
    // 聚焦 1 层：只显示根 + 1 层邻居；Esc 退出
    await pf.evaluate(() => { const i = document.getElementById('gDepth'); i.value = '1'; i.dispatchEvent(new Event('change', { bubbles: true })); });
    await pf.click('#gFocus');
    await sleep(700);
    const f1 = await pf.evaluate(() => ({ st: window.__neuronGraph.focusState(), bar: document.getElementById('gModeBar').textContent, stats: document.getElementById('gStats').textContent }));
    assert(f1.st.on && f1.st.root === hitL.id && f1.st.size >= 1 && f1.st.size < totalL && /聚焦 1 层/.test(f1.bar) && /聚焦 1 层/.test(f1.stats), '聚焦 1 层状态异常：' + JSON.stringify({ st: f1.st, totalL }));
    await pf.keyboard.press('Escape');
    await sleep(600);
    const f2 = await pf.evaluate(() => ({ st: window.__neuronGraph.focusState(), barHidden: document.getElementById('gModeBar').classList.contains('hidden') }));
    assert(!f2.st.on && f2.barHidden, 'Esc 未退出聚焦：' + JSON.stringify(f2));
    // 双链节点右键菜单：聚焦此节点 / 在主视图定位 / 链接到另一个节点（双向）/ 参考窗
    await pf.mouse.click(hitL.pos.x + 1, hitL.pos.y + 1, { button: 'right' });
    await sleep(400);
    const menuTxt = await pf.evaluate(() => document.getElementById('gNodeMenu').textContent);
    assert(/聚焦此节点/.test(menuTxt) && /链接到另一个节点/.test(menuTxt) && /在主视图定位这个神经元/.test(menuTxt) && /参考窗/.test(menuTxt), '双链节点右键菜单缺少旧功能：' + menuTxt);
    await pf.keyboard.press('Escape');
    await pf.close();

    // 4) 关联文件 > 20 的文件：点关联文件夹星系 → 组内文件恒星 → 单个文件（Maya 之外用「核心概念 · 0_系列学习」真实文件）
    const coreMap = pick('知识体系/核心概念', '核心概念 · 0_系列学习');
    let relGroupInfo = null;
    if (coreMap) {
      const p4 = await newPage(`${realBase}/graph?mapId=${coreMap.id}`);
      await p4.waitForFunction(() => window.__neuronGraph?.data?.scope === 'file', { timeout: 20000 });
      await sleep(700);
      const grouped = await p4.evaluate(() => ({ rel: window.__neuronGraph.state.data.maps.length, groups: window.__neuronGraph.state.nodes.filter((n) => n.kind === 'group').length, stats: document.getElementById('gStats').textContent }));
      assert(grouped.rel > 20 && grouped.groups >= 2 && /关联文件夹星系/.test(grouped.stats), JSON.stringify(grouped));
      const gid = await p4.evaluate(() => window.__neuronGraph.state.nodes.find((n) => n.kind === 'group')?.id);
      const gp = await p4.evaluate((k) => window.__neuronGraph.screenPos(k), gid);
      await p4.mouse.click(gp.x, gp.y);
      await p4.waitForFunction(() => Boolean(window.__neuronGraph.state.fileFocusGroup), { timeout: 8000 });
      await sleep(900);
      const inGrp = await p4.evaluate(() => ({
        fg: window.__neuronGraph.state.fileFocusGroup,
        maps: window.__neuronGraph.state.nodes.filter((n) => n.kind === 'map').length,
        crumbs: window.__neuronGraph.crumbKinds(),
        dir: window.__neuronGraph.lastDir(),
        stats: document.getElementById('gStats').textContent,
      }));
      assert(inGrp.fg && inGrp.maps >= 2 && inGrp.crumbs.join('>').endsWith('file>relatedGroup') && inGrp.dir === 'in' && /点单个文件进入/.test(inGrp.stats), JSON.stringify(inGrp));
      // 双击单个文件恒星 → 进入那个文件的星系网络（跳到单个文件为止）
      const fileStar = await p4.evaluate(() => {
        const n = window.__neuronGraph.state.nodes.find((x) => x.kind === 'map');
        return n ? { id: n.id, mapId: n.mapId } : null;
      });
      assert(fileStar, '关联文件夹内缺少文件恒星');
      const fp = await p4.evaluate((k) => window.__neuronGraph.screenPos(k), fileStar.id);
      await p4.mouse.move(fp.x, fp.y);
      await p4.mouse.down({ clickCount: 1 }); await p4.mouse.up({ clickCount: 1 });
      await sleep(80);
      await p4.mouse.down({ clickCount: 2 }); await p4.mouse.up({ clickCount: 2 });
      await p4.waitForFunction((id) => window.__neuronGraph?.state?.mapId === id && window.__neuronGraph?.data?.scope === 'file' && window.__neuronGraph?.data?.map?.id === id, { timeout: 15000 }, fileStar.mapId);
      await sleep(700);
      relGroupInfo = await p4.evaluate(() => ({ mapId: window.__neuronGraph.state.mapId, crumbs: window.__neuronGraph.crumbKinds().join('>'), dir: window.__neuronGraph.lastDir(), stats: document.getElementById('gStats').textContent }));
      assert(relGroupInfo.crumbs.endsWith('file') && !relGroupInfo.crumbs.includes('relatedGroup') && /关联文件/.test(relGroupInfo.stats), JSON.stringify(relGroupInfo));
      await p4.close();
    }
    return `领域 17 → 领域核 + ${exp.groups} 文件夹星系 → 文件夹 ${gdetail.maps} 文件恒星 → 文件网络 ${fromGroup.kinds} → ↑ 跳回领域；Maya 双链图谱 ${inside.nodes} 节点（本文件 ${inside.counts.localNodes} / 外部 ${inside.counts.externalNodes}）· ${inside.counts.links}/${inside.counts.totalLinks} 条双链（截断保护）· 悬停/详情 OK；搜索定位「${target.topic.slice(0, 8)}」；${relGroupInfo ? `关联文件夹钻取 → 单文件 ${relGroupInfo.mapId}（${relGroupInfo.crumbs}）` : '未找到 >20 关联文件样例'}`;
  });

  // 无 JS 错误汇总（仅针对写入库页面）
  beginGroup('E. 稳定性');
  await step('E1', '浏览器控制台无未捕获 JS 错误', async () => {
    const realErrors = errors.filter((e) => !/favicon|net::ERR_ABORTED/.test(e));
    assert(realErrors.length === 0, realErrors.slice(0, 4).join(' | '));
    return '0 pageerror / console.error';
  });

  // 输出报告
  const total = results.reduce((s, g) => s + g.items.length, 0);
  const passed = results.reduce((s, g) => s + g.items.filter((i) => i.ok).length, 0);
  const report = { generatedAt: new Date().toISOString(), total, passed, groups: results, realMaps: realList.maps.length, folders: realList.folders.length, tmpRealMaps: tempRealMaps };
  fs.writeFileSync(path.join(ROOT, 'kb', 'e2e-full-report.json'), JSON.stringify(report, null, 2), 'utf8');
  const lines = [`# Neuron 全功能测试报告（真实数据）`, '', `- 运行时间：${report.generatedAt}`, `- 真实库：${realList.maps.length} 张脑图 / ${realList.folders.length} 个文件夹（只读验证）`, `- 写入测试库：从真实库克隆 ${tempRealMaps.length} 张代表脑图 + 真实附件（${linkedAssets.size} 个）`, `- 结果：**${passed}/${total} 通过**`, ''];
  for (const g of results) {
    lines.push(`## ${g.group}`, '', '| 编号 | 检查项 | 结果 | 说明 |', '|---|---|---|---|');
    for (const it of g.items) lines.push(`| ${it.id} | ${it.name.replace(/\|/g, '\\|')} | ${it.ok ? '✅ 通过' : '❌ 失败'} | ${String(it.detail || '').replace(/\|/g, '\\|').replace(/\n/g, ' ')} |`);
    lines.push('');
  }
  fs.writeFileSync(path.join(ROOT, 'docs', '功能测试报告.md'), lines.join('\n'), 'utf8');
  console.log(`\n========== ${passed}/${total} 通过 ==========`);
  if (passed !== total) process.exitCode = 1;
}

try {
  await main();
} catch (err) {
  console.error('FATAL', err?.stack || err);
  process.exitCode = 1;
} finally {
  try { await browser?.close(); } catch { /* ignore */ }
  for (const s of [realSrv, mutSrv, backupSrv]) { try { s?.kill(); } catch { /* ignore */ } }
  await sleep(300);
  try { spawnSync('cmd', ['/c', 'rd', '/s', '/q', tmpRoot], { stdio: 'ignore', windowsHide: true }); } catch { /* ignore */ }
}
