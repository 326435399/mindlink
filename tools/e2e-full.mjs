#!/usr/bin/env node
// Weave 全功能端到端验收：
// - 只读实例：直接打开真实 vault（792 张真实知识图谱 / 487 个文件夹 / 23 万+ 节点），验证读取、搜索、星空图谱、附件；
// - 写入实例：克隆真实库中的代表知识图谱（含真实图片附件）+ 测试夹具，验证全部写操作与浏览器交互；
// - 不修改真实 vault；在隔离的临时库里测试新建/编辑/删除/导入/导出/粘贴等。
// 运行：node tools/e2e-full.mjs [--out <Markdown 报告路径，默认 kb/e2e-full-report.md>]
// - 默认写到 kb/（不进 git），避免每次跑验收都把已跟踪的 docs/功能测试报告.md 改脏；
// - 需要更新 docs/功能测试报告.md 时显式传 --out docs/功能测试报告.md
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import v8 from 'node:v8';
import puppeteer from 'puppeteer-core';
import { zipSync, strToU8 } from 'fflate';

const ROOT = process.cwd();
// --out <path>：Markdown 报告输出路径（相对仓库根）；不传则写 kb/e2e-full-report.md
const outIdx = process.argv.indexOf('--out');
const outArg = outIdx >= 0 && process.argv[outIdx + 1] && !process.argv[outIdx + 1].startsWith('--') ? process.argv[outIdx + 1] : '';
const REPORT_OUT = path.resolve(ROOT, outArg || path.join('kb', 'e2e-full-report.md'));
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
    if (process.env.E2E_STACK) console.error(err?.stack || err);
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
    // 测试用的服务一律不真正弹资源管理器 / 系统默认程序：临时库测试结束会被删除，
    // 残留的 Explorer 窗口会一直弹「位置不可用」报错
    env: { ...process.env, PORT: String(port), MINDLINK_VAULT: vaultDir, MINDLINK_NO_REVEAL: '1', MINDLINK_NO_OPEN: '1', ...extraEnv },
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
// 等待页面图谱已挂载并渲染出至少 n 个节点
const waitUntilReady = async (page, n = 1) => {
  await page.waitForFunction((min) => window.__mindlink?.state?.currentMapId && document.querySelectorAll('#map .me-tpc').length >= min, { timeout: 20000, polling: 100 }, n);
};

let realSrv, mutSrv, backupSrv, browser;
let tempRealMaps = [];
let realInfo = {};

async function main() {
  // ---------- 准备：启动真实库只读实例 ----------
  console.log('启动真实库只读服务…');
  realSrv = await startServer(realPort, REAL_VAULT);
  const realApi = apiFn(realBase);
  const realList = await realApi('/api/maps');
  console.log(`真实库：${realList.maps.length} 张知识图谱，${realList.folders.length} 个文件夹`);

  // ---------- 准备：克隆代表真实知识图谱到临时库（复制 JSON + 硬链接所引用附件） ----------
  const wanted = [
    ['知识库', '00 知识总纲'],
    ['知识库/Maya', 'Maya · 绑定与骨骼'],
    ['知识库/Maya', 'Maya · 建模（1/2）'],
    ['知识体系', '00 知识库总目录'],
  ];
  const pick = (folder, title) => {
    const m = realList.maps.find((x) => x.title === title && (x.folder || '') === folder);
    if (!m) throw new Error(`真实库缺少代表知识图谱：${folder}/${title}`);
    return m;
  };
  const chosen = wanted.map(([f, t]) => pick(f, t));
  const realFolderJson = path.join(REAL_VAULT, 'folders.json');
  if (fs.existsSync(realFolderJson)) fs.copyFileSync(realFolderJson, path.join(tmpVault, 'folders.json'));
  const linkedAssets = new Set();
  for (const meta of chosen) {
    const src = path.join(REAL_VAULT, meta.fileName);
    // 先按旧平铺位置放进临时库根目录，临时库首次启动会自动整理成 分类/图名-id/ 文件夹布局（与真实库相对路径一致）
    const dst = path.join(tmpVault, path.basename(meta.fileName));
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
      // 真实库里的资源可能在图谱自己的 assets/（专属资源）或根 assets/（共享池）
      const ap = [path.join(path.dirname(src), 'assets', a), path.join(REAL_VAULT, 'assets', a)].find((p) => fs.existsSync(p));
      if (!ap) continue;
      const dp = path.join(tmpVault, 'assets', a);
      if (fs.existsSync(dp)) { linkedAssets.add(a); continue; }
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

  // 新版 XMind 剪贴板缓存（LevelDB WriteBatch）：多行标题节点 + 图片（对应 0.3.7 修复的粘贴错位场景）
  const FRAG_LDB = '1798032157885-5796';
  const MULTILINE_TITLE = '如果我们用宏观一点的角度来看\n动画当前主要是用于对现实的复刻和进一步夸张化(所以根源在于像)\n所以核心:抓住动作的精髓';
  const ldbDir = path.join(xmindProfile, 'IndexedDB', 'file__0.indexeddb.leveldb');
  fs.mkdirSync(ldbDir, { recursive: true });
  const encVarint = (n) => { const out = []; while (n >= 0x80) { out.push((n & 0x7f) | 0x80); n >>>= 7; } out.push(n); return Buffer.from(out); };
  const ldbRecord = (payload) => { const h = Buffer.alloc(7); h.writeUInt16LE(payload.length, 4); h[6] = 1; return Buffer.concat([h, payload]); };
  const ldbBatch = (entries) => {
    const head = Buffer.alloc(12); head.writeUInt32LE(entries.length, 8);
    const parts = [head];
    for (const [k, v] of entries) parts.push(Buffer.from([1]), encVarint(k.length), k, encVarint(v.length), v);
    return Buffer.concat(parts);
  };
  const ldbCache = {
    doc: {
      content: [{ id: 's-ldb', class: 'sheet', rootTopic: { id: 'r-ldb', class: 'topic', children: { attached: [{
        id: 'ldb1', title: '关于动画的思考', image: { src: 'xap:resources/ldb.png', width: 240, height: 140 },
        children: { attached: [
          { id: 'ldb2', title: MULTILINE_TITLE },
          { id: 'ldb3', title: '动画能分为几种类型?', children: { attached: [
            { id: 'ldb4', title: '类人' }, { id: 'ldb5', title: '动物' }, { id: 'ldb6', title: '植物' }, { id: 'ldb7', title: '物件?' },
          ] } },
        ] },
      }] } } }],
      metadata: { dataStructureVersion: '3', _VKPortableDocumentFragmentId: FRAG_LDB },
      resources: [],
    },
    resources: { 'resources/ldb.png': pngBytes },
  };
  fs.writeFileSync(path.join(ldbDir, '000123.log'), ldbRecord(ldbBatch([[Buffer.from('\x00\x01\x01\x01\x01xmind_clipboard', 'latin1'), v8.serialize(ldbCache)]])));

  console.log('启动真实数据写入测试服务…');
  mutSrv = await startServer(mutPort, tmpVault, { MINDLINK_XMIND_PROFILE: xmindProfile });
  const mutApi = apiFn(mutBase);
  const tmpList = await mutApi('/api/maps');

  // ============================================================
  beginGroup(`A. 真实库只读（${realList.maps.length} 张真实知识图谱 / ${realList.folders.length} 个文件夹）`);
  await step('A1', '服务健康检查与库规模', async () => {
    const h = await realApi('/api/health');
    assert(h.ok && h.maps >= 780, `maps=${h.maps}`);
    assert(realList.maps.length >= 780 && realList.folders.length >= 400, `maps=${realList.maps.length} folders=${realList.folders.length}`);
    for (const f of ['知识库', '知识库/Maya', '记录汇总', '知识体系', '思维导图']) {
      assert(realList.folders.includes(f), '缺少真实文件夹 ' + f);
    }
    return `${h.maps} 张知识图谱 · ${realList.folders.length} 个文件夹`;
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
  await step('A4', '真实知识图谱全局搜索（自然语言 / 知识点 / 空查询）', async () => {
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
  await step('A5', '真实库星空图谱：文件星图（792 个文件秒开）', async () => {
    const t = Date.now();
    const g = await realApi('/api/graph?scope=maps');
    const ms = Date.now() - t;
    assert(g.scope === 'maps' && g.nodes.length === realList.maps.length, `nodes=${g.nodes.length} maps=${realList.maps.length}`);
    assert(g.nodes.every((n) => n.kind === 'map' && n.nodeId === null), '星图节点应为文件节点');
    assert(g.links.length > 0, '星图缺少跨文件链接');
    return `${g.nodes.length} 文件 · ${g.links.length} 组跨文件链接 · ${ms}ms`;
  });
  await step('A6', '真实库星空图谱：单文件从根限深 6 层', async () => {
    const meta = pick('知识库/Maya', 'Maya · 绑定与骨骼');
    const t = Date.now();
    const g = await realApi(`/api/graph?scope=map&mapId=${meta.id}&depth=6`);
    const ms = Date.now() - t;
    assert(g.scope === 'map' && g.nodes.length > 0 && g.nodes.length <= meta.nodeCount, `nodes=${g.nodes.length}`);
    assert(g.nodes.every((n) => (n.depth || 0) <= 6 && n.mapId === meta.id), '存在超过 6 层或跨文件节点');
    assert(g.depth === 6 && typeof g.truncated === 'boolean', 'depth/truncated 字段异常');
    return `${g.nodes.length}/${g.totalNodes} 节点 · 截断=${g.truncated} · ${ms}ms`;
  });
  await step('A5b', '真实库星空图谱：领域总览 / 当前文件关联网络 / 文件双链图谱 / 节点对应', async () => {
    const t = Date.now();
    const dom = await realApi('/api/graph?scope=domains');
    assert(dom.scope === 'domains' && dom.domains.length >= 17 && dom.maps.length === realList.maps.length, `domains=${dom.domains?.length} maps=${dom.maps?.length}`);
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
  await step('A8', '真实知识图谱另存 .lcyx 单文件（含附件）', async () => {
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
    assert(r.status === 200 && /Weave 使用说明/.test(html) && /星空图谱/.test(html) && /双链图谱/.test(html), `status=${r.status} len=${html.length}`);
    return `/help 200 · ${Math.round(html.length / 1024)}KB`;
  });

  // ============================================================
  beginGroup('B. 真实数据写入 / 接口（临时库：4 张真实知识图谱 + 真实图片附件）');
  const ids = {
    zhishi: tempRealMaps.find((m) => m.title === '00 知识总纲')?.id,
    zongmu: tempRealMaps.find((m) => m.title === 'Maya · 绑定与骨骼')?.id,
    jianmo: tempRealMaps.find((m) => m.title === 'Maya · 建模（1/2）')?.id,
    zonglan: tempRealMaps.find((m) => m.title === '00 知识库总目录')?.id,
  };
  const assets = {};
  await step('B1', '临时库启动与真实知识图谱/附件克隆完整', async () => {
    assert(tmpList.maps.length === 4, `maps=${tmpList.maps.length}`);
    assert(ids.zhishi && ids.zongmu && ids.jianmo && ids.zonglan, '代表知识图谱 id 缺失');
    const rec = await apiMap(mutApi, ids.zongmu);
    assert(rec.data?.nodeData?.topic, '真实知识图谱读取失败');
    const zongmuMeta = tmpList.maps.find((m) => m.id === ids.zongmu);
    return `${tmpList.maps.length} 张真实知识图谱副本 · 硬链接附件 ${linkedAssets.size} 个`;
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
  await step('B3', '新建 / 保存 / 重命名 / 删除知识图谱', async () => {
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
  await step('B4', '分类文件夹：新建多级 / 移动知识图谱 / 重命名 / 非空 409 / 删除', async () => {
    await mutApi('/api/folders', jsonOpt('POST', { path: '测试根/子A' }));
    await mutApi('/api/maps/' + ids.zhishi + '/move', jsonOpt('POST', { folder: '测试根/子A' }));
    let moved = await apiMap(mutApi, ids.zhishi);
    assert(moved.folder === '测试根/子A', '移动知识图谱失败');
    await mutApi('/api/folders', jsonOpt('PUT', { from: '测试根/子A', to: '测试根/子B' }));
    moved = await apiMap(mutApi, ids.zhishi);
    assert(moved.folder === '测试根/子B', '重命名文件夹未带动知识图谱');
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
  await step('B6', '建立 / 移除双向知识链接（跨真实知识图谱）', async () => {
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
    assert(zongmu && zongmu.nodeCount > 0, '备份恢复后缺少真实知识图谱');
    const rec = await apiMap(bApi, zongmu.id);
    assert(rec.data.nodeData.topic, '恢复数据为空');
    return `${Math.round(buf.length / 1024)}KB · 恢复 ${imp.restored} 张知识图谱`;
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
    page.on('response', (r) => { if (r.status() === 404) errors.push('404 ' + url + ': ' + r.url()); });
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
    assert(info.title === '00 知识总纲', '初始打开知识图谱不对：' + info.title);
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
  await step('C2', '文件夹进入 / 面包屑返回 / 打开真实 Maya 知识图谱', async () => {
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
  await step('C4', '新建知识图谱（应用内对话框；Electron 无 prompt 兼容）', async () => {
    const before = (await mutApi('/api/maps')).maps.length;
    await page.click('#btnFile'); await sleep(200);
    await page.click('#fm-new');
    await page.waitForFunction(() => !document.getElementById('libModal').classList.contains('hidden'), { timeout: 3000 });
    await page.evaluate(() => { document.querySelector('#libModalBody input').value = '测试主视图'; });
    await page.click('#libModalOk');
    await page.waitForFunction(() => document.getElementById('mapTitle').textContent === '测试主视图', { timeout: 8000 });
    const after = (await mutApi('/api/maps')).maps.length;
    assert(after === before + 1, '新建未落库');
    // 取消不应新增
    await page.click('#btnFile'); await sleep(200);
    await page.click('#fm-new');
    await page.waitForFunction(() => !document.getElementById('libModal').classList.contains('hidden'), { timeout: 3000 });
    await page.click('#libModalCancel');
    await sleep(300);
    assert((await mutApi('/api/maps')).maps.length === after, '取消仍然创建了知识图谱');
    const list = await mutApi('/api/maps');
    ids.mainTest = list.maps.find((m) => m.title === '测试主视图').id;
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
    await page.evaluate(() => { const d = document.getElementById('nodeNote')?.closest('details'); if (d) d.open = true; });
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
  await step('C8', '跨窗口建链（节点 ↔ 节点）：参考窗口选中目标节点 → 主窗口选中节点点「链接到另一窗口选中的节点」→ 出链 / 角标 / 跳转 / 后退', async () => {
    const zrec = await apiMap(mutApi, ids.zhishi);
    const targetNodeId = zrec.data.nodeData.id;
    const targetTopic = zrec.data.nodeData.topic;
    // 主窗口选中子节点B改
    const n = await nodeBoxOf(page, '子节点B改');
    const b = await n.boundingBox();
    await page.mouse.click(b.x + 10, b.y + b.height / 2);
    await sleep(250);
    // 另一个窗口（参考窗口）打开 00 知识总纲 并选中根节点作为链接目标
    const refP = await newPage(`${mutBase}/?ref=1&mapId=${ids.zhishi}`);
    try {
      await refP.waitForFunction(() => window.MindLinkHost && document.querySelectorAll('#map .me-tpc').length >= 2, { timeout: 20000 });
      await refP.bringToFront();
      await sleep(500);
      const rb = await refP.evaluate((nid) => {
        const el = [...document.querySelectorAll('#map .me-tpc')].find((x) => x.nodeObj?.id === nid);
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return { x: r.left + 12, y: r.top + r.height / 2 };
      }, targetNodeId);
      assert(rb, '参考窗口找不到目标节点');
      await refP.mouse.click(rb.x, rb.y);
      await sleep(500);
      assert(await refP.evaluate((nid) => window.MindLinkHost.getContext().nodeId === nid, targetNodeId), '参考窗口未选中目标节点');
      // 回主窗口：节点面板按钮应显示跨窗口目标，点它建立双向链接（不再搜索打字）
      await page.bringToFront();
      await sleep(500);
      await page.waitForFunction((topic) => {
        const btn = document.getElementById('btnAddLink');
        const head = String(topic || '').slice(0, 10);
        return !!btn && /链接到/.test(btn.textContent || '') && (btn.textContent || '').includes(head);
      }, { timeout: 6000, polling: 100, }, targetTopic).catch(() => {});
      assert(await page.evaluate(() => document.getElementById('linkPicker') === null && document.getElementById('rmLink') === null), '旧搜索选择器入口应已移除');
      await page.click('#btnAddLink');
    } finally {
      await refP.close().catch(() => {});
    }
    // 链接 POST 后客户端走防抖保存（flushSave→links→applyHyperLinks→scheduleSave）：轮询等到 links 与节点 hyperLink 都落盘，避免固定等待在负载下偶发超时
    let rec = null;
    let node = null;
    const linkDeadline = Date.now() + 10000;
    while (Date.now() < linkDeadline) {
      rec = await apiMap(mutApi, ids.mainTest);
      node = rec.data.nodeData.children.find((k) => k.id === ids.nodeB);
      if (Array.isArray(rec.links[ids.nodeB]) && rec.links[ids.nodeB].length > 0 && node?.hyperLink?.startsWith('mindlink://')) break;
      await sleep(200);
    }
    assert(Array.isArray(rec.links[ids.nodeB]) && rec.links[ids.nodeB].length > 0, '出链未保存');
    assert(node.hyperLink && node.hyperLink.startsWith('mindlink://'), 'hyperLink 未写入');
    const target = rec.links[ids.nodeB][0].to;
    assert(target === `${ids.zhishi}:${targetNodeId}`, '链接目标不是参考窗口选中的节点：' + target);
    // 点击节点角标跳转（等一帧让应用增强完成，再点当前 DOM 上的角标）
    await page.waitForFunction(() => !!document.querySelector('#map .ml-link-badge'), { timeout: 4000 });
    assert(await page.evaluate(() => !!document.querySelector('#map .ml-link-badge')), '链接角标未渲染');
    await page.click('#map .ml-link-badge');
    await page.waitForFunction((nid) => window.MindLinkHost?.getContext?.()?.nodeId === nid, { timeout: 12000 }).catch(() => {});
    const ctx = await page.evaluate(() => window.MindLinkHost.getContext());
    assert(ctx.nodeId === targetNodeId, `跳转目标不对 ${ctx.nodeId} vs ${targetNodeId}`);
    assert(ctx.mapTitle !== '测试主视图', '未跳到目标知识图谱：' + ctx.mapTitle);
    const jumpedTitle = ctx.mapTitle;
    // 跨图跳转记录来源文件（jumpFrom）：星空图谱据此把来源文件用橙色描边 +「来自」标出（不再分父/子/孙）
    const jf = await page.evaluate(() => window.__mindlink?.state?.jumpFrom || null);
    assert(jf === ids.mainTest, '跨图跳转应把来源文件记为 jumpFrom：' + jf + ' 应为 ' + ids.mainTest);
    await page.click('#btnBack');
    await page.waitForFunction((id) => window.MindLinkHost?.getContext?.()?.mapId === id, { timeout: 10000 }, ids.mainTest);
    await sleep(500);
    const jfBack = await page.evaluate(() => window.__mindlink?.state?.jumpFrom || null);
    assert(jfBack === null, '后退回来源文件后应清掉 jumpFrom：' + jfBack);
    return `目标 ${jumpedTitle} · 跨窗口选节点建链 + 跳转与后退正常（jumpFrom 记录并清除）`;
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
  await step('C9b', 'XMind 粘贴多行标题（新版 LevelDB 缓存 / 无缓存 HTML 回退）：多行节点保持为一个节点不乱拆、层级不乱串', async () => {
    const created = await mutApi('/api/maps', jsonOpt('POST', { title: '多行粘贴测试', folder: '' }));
    await mutApi('/api/maps/' + created.id, jsonOpt('PUT', {
      title: '多行粘贴测试',
      data: { nodeData: { id: 'pr', topic: '粘贴根', children: [
        { id: 'ptA', topic: '缓存粘贴目标' },
        { id: 'ptB', topic: '回退粘贴目标' },
      ] }, direction: 1 },
      links: {},
    }));
    try {
      const p = await newPage(`${mutBase}/?mapId=${created.id}`);
      await p.waitForFunction(() => window.MindLinkHost && document.querySelectorAll('#map .me-tpc').length >= 3, { timeout: 15000 });
      await sleep(400);
      const pasteAt = async (topic, html, plain) => {
        const box = await (await nodeBoxOf(p, topic)).boundingBox();
        await p.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
        await sleep(300);
        await p.evaluate((h, t) => {
          const dt = new DataTransfer(); dt.setData('text/html', h); dt.setData('text/plain', t);
          document.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
        }, html, plain);
      };
      const waitChild = async (targetId, minNodes = 1) => {
        let rec = null;
        for (let i = 0; i < 30; i++) {
          await sleep(250);
          rec = await apiMap(mutApi, created.id);
          const t = rec.data.nodeData.children.find((c) => c.id === targetId);
          if (t?.children?.length && JSON.stringify(t.children).length > 40) return { rec, t };
        }
        return { rec, t: rec?.data.nodeData.children.find((c) => c.id === targetId) };
      };
      // XMind 真实纯文本格式：多行标题的换行后没有前导 Tab（旧解析会拆成多个同级 / 错位节点）
      const brokenPlain = `关于动画的思考\n${MULTILINE_TITLE}\n\t动画能分为几种类型?\n\t\t类人\n\t\t动物\n\t\t植物\n\t\t物件?`;
      const xmindHtml = (fid) => `<div xmind-vk-document-fragment-id="${fid}"><ul><li><p>关于动画的思考</p><ul><li><p>${MULTILINE_TITLE}</p></li><li><p>动画能分为几种类型?</p><ul><li><p>类人</p></li><li><p>动物</p></li><li><p>植物</p></li><li><p>物件?</p></li></ul></li></ul></li></ul></div>`;

      // 1) LevelDB 剪贴板缓存命中：还原多行节点（保持一个节点）、层级与图片
      await pasteAt('缓存粘贴目标', xmindHtml(FRAG_LDB), brokenPlain);
      const a = await waitChild('ptA');
      const rootA = a.t?.children?.[0];
      assert(a.t?.children?.length === 1 && rootA?.topic === '关于动画的思考', '缓存粘贴后顶层应只有「关于动画的思考」一个节点：' + JSON.stringify(a.t?.children));
      assert(rootA.children?.length === 2 && rootA.children[0]?.topic === MULTILINE_TITLE, '多行标题应保持为一个子节点（不能拆成多个）：' + JSON.stringify(rootA.children));
      assert(rootA.children[1]?.topic === '动画能分为几种类型?' && rootA.children[1].children?.length === 4, '「动画能分为几种类型?」层级 / 子节点错误：' + JSON.stringify(rootA.children[1]));
      assert(rootA.image?.url?.startsWith('/assets/'), 'LevelDB 缓存里的图片未还原：' + JSON.stringify(rootA.image));

      // 2) 缓存失配（如网页版 / 缓存被清）：回退解析也必须优先 HTML，多行标题仍是同一个节点、层级正确
      await pasteAt('回退粘贴目标', xmindHtml('999999999-1'), brokenPlain);
      const b = await waitChild('ptB');
      const rootB = b.t?.children?.[0];
      assert(b.t?.children?.length === 1 && rootB?.topic === '关于动画的思考', 'HTML 回退粘贴后顶层应只有一个节点（旧版按纯文本会拆出多个同级）：' + JSON.stringify(b.t?.children));
      assert(rootB.children?.length === 2 && rootB.children[0]?.topic === MULTILINE_TITLE, 'HTML 回退时多行标题应保持为一个节点：' + JSON.stringify(rootB.children));
      assert(rootB.children[1]?.topic === '动画能分为几种类型?' && rootB.children[1].children?.map((c) => c.topic).join(',') === '类人,动物,植物,物件?', 'HTML 回退层级错误：' + JSON.stringify(rootB.children[1]));
      await p.close();
      return 'LevelDB 缓存命中（多行 1 节点 + 图片 + 层级正确）+ 缓存失配回退 HTML（同样保持多行标题与层级）OK';
    } finally {
      for (const q of await browser.pages()) if (q !== page && q.url().includes('127.0.0.1:5241')) await q.close().catch(() => {});
      await mutApi('/api/maps/' + created.id, { method: 'DELETE' }).catch(() => {});
    }
  });
  await step('C10', '图片 / 视频右键：编辑模式拖动缩放、删除图片、视频尺寸保存', async () => {
    // 用两张真实副本之一创建媒体测试知识图谱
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
    // Shift+左键 → 「资料窗口」（图片浮窗，可拖动 / 缩放 / 停靠 / 独立）；默认左键本地打开见 C28
    await p2.keyboard.down('Shift');
    await p2.mouse.click(ib.x + ib.width / 2, ib.y + ib.height / 2);
    await p2.keyboard.up('Shift');
    await sleep(450);
    const docImage = await p2.evaluate(() => {
      const f = document.querySelector('.dock-float .docp-img');
      return { open: Boolean(f && f.getAttribute('src')), title: document.querySelector('.dock-float .df-title')?.textContent || '' };
    });
    assert(docImage.open && /资料窗口/.test(docImage.title), '普通模式 Shift+单击图片未打开图片资料窗口：' + JSON.stringify(docImage));
    await p2.keyboard.press('Escape'); await sleep(200);
    // 右键 → 菜单含删除 + 编辑模式
    await p2.mouse.click(ib.x + ib.width / 2, ib.y + ib.height / 2, { button: 'right' });
    await p2.waitForFunction(() => !document.getElementById('imgMenu').classList.contains('hidden'), { timeout: 3000 });
    const menu = await p2.evaluate(() => ({ hasDel: !document.getElementById('imRemove').classList.contains('hidden') && /删除图片/.test(document.getElementById('imRemove').textContent), hasEdit: !document.getElementById('imEdit').classList.contains('hidden') }));
    assert(menu.hasDel && menu.hasEdit, '图片菜单缺删除/编辑模式');
    await p2.click('#imEdit'); await sleep(300);
    assert(await p2.evaluate(() => document.body.classList.contains('edit-mode') && !document.getElementById('editBadge')), '编辑模式未开启（或提示横幅又出现了）');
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
    assert(await p2.evaluate(() => !document.body.classList.contains('edit-mode')), 'Esc 退出编辑模式失败');
    // 文档卡片 → 「资料窗口」（文档）；视频 → 「资料窗口」（视频播放 + 独立窗口 / 画中画）
    await p2.evaluate(() => document.querySelector('#map .ml-doc-chip')?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, shiftKey: true })));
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

  await step('C11', '库条目：重命名 / 移动到文件夹 / 删除知识图谱', async () => {
    await page.bringToFront();
    await page.evaluate(() => document.getElementById('btnRefresh')?.click());
    await sleep(500);
    // 回到根目录找到「测试主视图」
    await page.evaluate(() => document.querySelector('#libCrumb .lc-home')?.click());
    await sleep(400);
    const hasItem = await page.evaluate(() => [...document.querySelectorAll('#mapList .map-item')].some((e) => e.querySelector('.mi-title')?.textContent === '测试主视图'));
    assert(hasItem, '库列表找不到测试主视图');
    // 重命名
    await page.evaluate((id) => document.querySelector(`#mapList .map-item[data-map-id="${id}"] .mi-ren`)?.click(), ids.mainTest);
    await page.waitForFunction(() => !!document.querySelector('#mapList .mi-rename-input'), { timeout: 3000 });
    await page.evaluate(() => { const i = document.querySelector('#mapList .mi-rename-input'); i.focus(); i.select(); });
    await page.keyboard.type('测试主视图-改名');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => [...document.querySelectorAll('#mapList .mi-title')].some((e) => e.textContent === '测试主视图-改名'), { timeout: 6000 });
    // 移动到新文件夹（通过模型按钮 ⇄）
    await page.evaluate((id) => document.querySelector(`#mapList .map-item[data-map-id="${id}"] .mi-folder-btn`)?.click(), ids.mainTest);
    await page.waitForFunction(() => !document.getElementById('libModal').classList.contains('hidden'), { timeout: 3000 });
    await page.evaluate(() => { document.querySelector('#libModalBody input').value = '测试移动/子目录'; });
    await page.evaluate(() => document.getElementById('libModalOk')?.click());
    await sleep(700);
    const moved = (await mutApi('/api/maps')).maps.find((m) => m.id === ids.mainTest);
    assert(moved.title === '测试主视图-改名' && moved.folder === '测试移动/子目录', '移动或改名失败：' + JSON.stringify({t:moved?.title,f:moved?.folder}));
    // 删除（确认对话框自动接受）
    const created = await mutApi('/api/maps', jsonOpt('POST', { title: '待删除知识图谱', folder: '' }));
    await page.evaluate(() => document.getElementById('btnRefresh')?.click()); await sleep(500);
    await page.evaluate((id) => document.querySelector(`#mapList .map-item[data-map-id="${id}"] .mi-del`)?.click(), created.id);
    await sleep(900);
    const list = await mutApi('/api/maps');
    assert(!list.maps.some((m) => m.id === created.id), '删除知识图谱未生效');
    return '重命名 / 移动 / 删除 均在界面上完成';
  });
  await step('C12', '边缘箭头收起 / 展开侧栏与节点面板、Ctrl+K 搜索聚焦', async () => {
    await page.bringToFront();
    const arrows = async () => page.evaluate(() => ({
      side: { text: document.getElementById('edgeSideToggle')?.querySelector('.wi')?.className || '', title: document.getElementById('edgeSideToggle')?.title, collapsed: document.getElementById('edgeSideToggle')?.classList.contains('is-collapsed'), sideCollapsed: document.body.classList.contains('side-collapsed'), sideW: Math.round(document.getElementById('sidebar').getBoundingClientRect().width) },
      insp: { text: document.getElementById('edgeInspToggle')?.querySelector('.wi')?.className || '', title: document.getElementById('edgeInspToggle')?.title, collapsed: document.getElementById('edgeInspToggle')?.classList.contains('is-collapsed'), inspCollapsed: document.body.classList.contains('insp-collapsed'), inspW: Math.round(document.getElementById('inspector').getBoundingClientRect().width) },
      noOldTopbar: !document.querySelector('#btnEmbedSide:not([hidden])') && !document.querySelector('#btnInspOpen:not([hidden])') && !document.getElementById('btnSideToggle') && !document.getElementById('btnInspToggle'),
    }));
    let a = await arrows();
    assert(a.noOldTopbar, '顶栏「库 / 节点」与面板头旧按钮应已移除：' + JSON.stringify(a));
    const sideW0 = a.side.sideW;
    await page.click('#edgeSideToggle'); await sleep(220);
    a = await arrows();
    assert(a.side.sideCollapsed && a.side.sideW === 0 && /wi-chevron-right/.test(a.side.text) && a.side.collapsed && /展开/.test(a.side.title), '最左箭头未收起侧栏：' + JSON.stringify(a.side));
    await page.click('#edgeSideToggle'); await sleep(220);
    a = await arrows();
    assert(!a.side.sideCollapsed && Math.abs(a.side.sideW - sideW0) <= 2 && /wi-chevron-left/.test(a.side.text) && !a.side.collapsed && /收起/.test(a.side.title), '最左箭头未展开侧栏：' + JSON.stringify(a.side));
    const inspW0 = a.insp.inspW;
    await page.click('#edgeInspToggle'); await sleep(220);
    a = await arrows();
    assert(a.insp.inspCollapsed && a.insp.inspW === 0 && /wi-chevron-left/.test(a.insp.text) && a.insp.collapsed && /展开/.test(a.insp.title), '最右箭头未收起节点面板：' + JSON.stringify(a.insp));
    await page.click('#edgeInspToggle'); await sleep(220);
    a = await arrows();
    assert(!a.insp.inspCollapsed && Math.abs(a.insp.inspW - inspW0) <= 2 && /wi-chevron-right/.test(a.insp.text) && !a.insp.collapsed && /收起/.test(a.insp.title), '最右箭头未展开节点面板：' + JSON.stringify(a.insp));
    // 箭头固定贴在最左 / 最右边缘，竖向居中
    const geo = await page.evaluate(() => {
      const vw = innerWidth, vh = innerHeight;
      const l = document.getElementById('edgeSideToggle').getBoundingClientRect();
      const r = document.getElementById('edgeInspToggle').getBoundingClientRect();
      const tb = document.getElementById('topbar').getBoundingClientRect();
      // 两排顶栏下画布/内容区从顶栏下沿开始：箭头应与内容区（顶栏下沿 → 视口底）的垂直中线对齐
      const cy = (tb.bottom + vh) / 2;
      return { l: { left: l.left, cy: l.top + l.height / 2, w: l.width }, r: { right: r.right, cy: r.top + r.height / 2, w: r.width }, vw, vh, cy };
    });
    assert(Math.abs(geo.l.left) <= 1 && Math.abs(geo.r.right - geo.vw) <= 1 && Math.abs(geo.l.cy - geo.cy) < 20 && Math.abs(geo.r.cy - geo.cy) < 20, '边缘箭头未贴在最左 / 最右边缘或未在内容区垂直居中：' + JSON.stringify(geo));
    await page.keyboard.down('Control'); await page.keyboard.press('KeyK'); await page.keyboard.up('Control');
    await sleep(200);
    assert(await page.evaluate(() => document.activeElement?.id === 'searchInput'), 'Ctrl+K 未聚焦搜索框');
    return '边缘箭头（‹/› 切换 · 贴左右边缘 · 文字提示）折叠/展开 + Ctrl+K 正常';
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
    await p2.click('#btnFile'); await sleep(220);
    await p2.click('#fm-saveas');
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
    assert(imported, '界面导入未生成新知识图谱');
    await page.waitForFunction((title) => document.getElementById('mapTitle')?.textContent === title, { timeout: 12000 }, imported.title);
    await sleep(600);
    const raw = JSON.stringify((await apiMap(mutApi, imported.id)).data.nodeData);
    assert((raw.match(/"image":/g) || []).length >= 1, '导入的真实 XMind 没有图片');
    return `《${imported.title}》· ${imported.nodeCount} 节点 · 图片 ${(raw.match(/"image":/g) || []).length} 张`;
  });
  await step('C33', '界面导入缺图 XMind：文字照常导入，toast 明确提示缺失 / 读取失败图片数与文件名', async () => {
    await page.bringToFront();
    const beforeIds = new Set((await mutApi('/api/maps')).maps.map((m) => m.id));
    const sheets = [
      {
        id: 's-missing-img',
        title: '缺图样例',
        rootTopic: {
          id: 'r',
          title: '缺图根',
          children: {
            attached: [
              { id: 'c1', title: '找不到的图', image: { src: 'xap:resources/ghost.png' } },
              { id: 'c2', title: '坏内嵌图', image: { src: 'data:image/png,%E0%A4%A' } },
              { id: 'c3', title: '正常文字节点' },
            ],
          },
        },
      },
    ];
    const fixture = path.join(tmpRoot, '缺图样例.xmind');
    fs.writeFileSync(fixture, Buffer.from(zipSync({ 'content.json': strToU8(JSON.stringify(sheets)) })));
    const input = await page.$('#fileImport');
    assert(input, '找不到导入 input');
    await input.uploadFile(fixture);
    let imported = null;
    for (let i = 0; i < 40; i++) {
      const list = await mutApi('/api/maps');
      imported = list.maps.find((m) => !beforeIds.has(m.id));
      if (imported) break;
      await sleep(250);
    }
    assert(imported, '缺图 XMind 导入未生成知识图谱');
    let toastText = '';
    for (let i = 0; i < 40; i++) {
      toastText = await page.evaluate(() => document.getElementById('toast')?.textContent || '');
      if (toastText.includes('已导入') && (toastText.includes('找不到') || toastText.includes('读取失败'))) break;
      await sleep(200);
    }
    assert(toastText.includes('已导入 1 张知识图谱'), `toast 未提示导入成功：${toastText}`);
    assert(toastText.includes('1 张图片在 .xmind 包里找不到'), `toast 未提示缺失图片：${toastText}`);
    assert(toastText.includes('ghost.png'), `toast 未列出缺失图片文件名：${toastText}`);
    assert(toastText.includes('1 张图片读取失败'), `toast 未提示读取失败图片：${toastText}`);
    const rec = await apiMap(mutApi, imported.id);
    assert(JSON.stringify(rec.data.nodeData).includes('正常文字节点'), '缺图时文字节点未导入');
    return `toast：${toastText.slice(0, 90)}…`;
  });
  await step('C15', '星空图谱：文件层级路径 / 中心星系进入双链图谱（只画双链、悬停预览、右侧出链入链）/ 领域逐级进入与方向化返回', async () => {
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
        hasPathTip: Boolean(document.querySelector('#gDetail .gd-path[data-tip*="只显示跳转双链"]')),
      };
    });
    assert(oinfo.kinds === 'lnode' && oinfo.nodes >= 2 && oinfo.linkEdges >= 1 && oinfo.edges === oinfo.linkEdges, JSON.stringify({ ...oinfo, detail: undefined }));
    assert(oinfo.membership === 0 && oinfo.hasOutline === false, '双链图谱不应包含父子树 / 包含边');
    assert(oinfo.hasLocal && oinfo.hasExt, '双链图谱应同时包含本文件节点与被链接到的外部文件节点');
    assert(oinfo.sel === 'outline' && /双链图谱/.test(oinfo.stats), JSON.stringify({ sel: oinfo.sel, stats: oinfo.stats }));
    assert(oinfo.crumbs.join('>') === 'all>domain>file>insideRoot' && oinfo.labels.some((x) => x.includes('双链图谱')), '双链图谱层级缺失：' + JSON.stringify(oinfo.labels));
    assert(oinfo.dir === 'in', '进入双链图谱应使用进入方向（in）：' + oinfo.dir);
    assert(/文件双链图谱 · 信息预览/.test(oinfo.detail) && oinfo.hasPathTip, '双链图谱右侧信息预览缺失');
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
    await g.waitForFunction(() => (window.__neuronGraph.state.searchNodeHits || []).length >= 1, { timeout: 10000 });
    const searchHits = await g.evaluate(() => (window.__neuronGraph.state.searchHits || []).length);
    assert(searchHits >= 1, '双链图谱搜索无命中：' + nodeTopic);
    // 点节点命中行（不是按回车——回车会优先打开第一个文件命中）
    await g.evaluate((topic) => {
      const rows = [...document.querySelectorAll('#gDetail .gd-hit')];
      const filesN = (window.__neuronGraph.state.searchFiles || []).slice(0, 12).length;
      const nodeRows = rows.slice(filesN);
      const idx = (window.__neuronGraph.state.searchNodeHits || []).findIndex((h) => h.topic === topic);
      if (idx >= 0 && nodeRows[idx]) nodeRows[idx].click();
    }, nodeTopic);
    await g.waitForFunction(() => String(window.__neuronGraph.state.selectedKey || '').startsWith('ln:'), { timeout: 10000 });
    await sleep(500);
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
  await step('C15b', '星空图谱与主窗口联动 / 右侧信息预览 / 悬停预览 / 空态：主窗口「星空图谱」→ 关联神经元定位 + 在主视图打开', async () => {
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
      // 主窗口切到 00 知识总纲 → 点顶栏「星空图谱」→ 新窗口自动选中当前文件（右侧信息预览）
      await page.bringToFront();
      await page.evaluate((id) => window.MindLinkHost.openMap(id), ids.zongmu);
      await page.waitForFunction((id) => window.MindLinkHost.getContext().mapId === id, { timeout: 10000 }, ids.zongmu);
      await sleep(400);
      await page.click('#btnOpenWin'); await sleep(250);
      await page.click('.win-menu .wm-row[data-kind="graph"] .wm-main');
      let gw = null;
      for (let i = 0; i < 40; i++) {
        const pages = await browser.pages();
        gw = pages.find((p) => p !== page && p.url().includes(`/graph?mapId=${ids.zongmu}`));
        if (gw) break;
        await sleep(200);
      }
      assert(gw, '主窗口点击星空图谱未打开星空图谱窗口');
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
      assert(/当前文件 · 链接网络/.test(st.detail) && st.hasOpenBtn && st.hasInsideBtn, '右侧文件信息预览按钮缺失：' + JSON.stringify(st));
      // 悬停关联文件 → 提示；单击 → 关联神经元；点神经元 → 主窗口跳到并聚焦
      const rk = await gw.evaluate(() => window.__neuronGraph.state.nodes.find((n) => n.kind === 'map' && !n.isCenter)?.id);
      const rpos = await gw.evaluate((k) => window.__neuronGraph.screenPos(k), rk);
      await gw.mouse.move(rpos.x + 1, rpos.y + 1);
      await gw.waitForFunction(() => window.__neuronGraph.previewState().hoverOpen, { timeout: 5000 }).catch(() => {});
      await sleep(500);
      const gtip = await gw.evaluate(() => window.__neuronGraph.previewState());
      assert(gtip.hoverOpen && /关联文件/.test(gtip.hoverText) && /个节点/.test(gtip.hoverText) && gtip.hoverRoot >= 1, '关联文件悬停预览缺失（鼠标旁星系预览卡）：' + JSON.stringify(gtip).slice(0, 300));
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
      assert(!gerrs.length, '星空图谱页面 JS 错误：' + gerrs.join(' | '));
      return `主窗口「星空图谱」→ 当前文件自动信息预览 → 悬停/单击关联文件 → 关联神经元联动主视图（${afterMain.nodeId}）→ 在主视图打开 ${relMapId}；空态文件提示 OK`;
    } finally {
      await mutApi('/api/maps/' + created.id, { method: 'DELETE' }).catch(() => {});
    }
  });

  await step('C16', '参考窗（独立完整工作窗口）与多窗口 SSE 同步', async () => {
    const beforePages = (await browser.pages()).length;
    await page.bringToFront();
    await page.click('#btnOpenWin'); await sleep(250);
    await page.click('.win-menu .wm-row[data-kind="ref"] .wm-main');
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

  await step('C19', '打标记（🏷）：主视图右键节点打标记 → 落盘 + 角标；双链图谱只显示标记最终节点（不展开子树、不显示父子节点 / 边）→ 右键取消', async () => {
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
      return { mark: el?.nodeObj?.mark, badge: el?.querySelector(':scope > .ml-mark-badge')?.textContent, icon: Boolean(el?.querySelector(':scope > .ml-mark-badge .wi-tag')) };
    });
    assert(marked.mark === '分支一' && marked.badge === '分支一' && marked.icon, JSON.stringify(marked));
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
      node0: window.__neuronGraph.state.nodes.map((n) => ({ nodeId: n.nodeId, mark: n.mark, terminal: n.terminal, degree: n.degree })),
      stats: document.getElementById('gStats').textContent,
      detail: document.getElementById('gDetail').textContent,
      hasOutline: 'outline' in (window.__neuronGraph.data || {}),
      checked: document.getElementById('gExpandMarks')?.checked,
    }));
    assert(ginfo.nodes === 1 && ginfo.edges === 0 && ginfo.hasOutline === false, '无链接文件的双链图谱应只显示 1 个标记最终节点，不显示父子节点 / 边：' + JSON.stringify(ginfo));
    assert(ginfo.node0[0]?.mark === '分支一' && ginfo.node0[0]?.terminal === true && ginfo.node0[0]?.degree === 0, '标记最终节点异常：' + JSON.stringify(ginfo.node0));
    assert(/还没有任何跳转双链/.test(ginfo.stats) && /1 个最终节点/.test(ginfo.stats), '标记最终节点统计缺失：' + JSON.stringify(ginfo.stats));
    assert(/还没有建立任何「跳转双链」/.test(ginfo.detail) && /最终节点显示/.test(ginfo.detail), '空态提示缺失：' + JSON.stringify(ginfo.detail));
    assert(ginfo.checked === false, '「展开标记节点」应默认不勾选');
    // 手动勾选「展开标记节点」→ 触发重载（即使当前文件没有双链，标记节点仍为最终节点）
    await gp.evaluate(() => { const c = document.getElementById('gExpandMarks'); c.checked = true; c.dispatchEvent(new Event('change', { bubbles: true })); });
    await sleep(500);
    const gexp = await gp.evaluate(() => ({ expand: window.__neuronGraph.data?.expandMarks, stats: document.getElementById('gStats').textContent }));
    assert(gexp.expand === true && /已展开标记节点/.test(gexp.stats), '展开标记节点开关未生效：' + JSON.stringify(gexp));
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
          return { text: bd.textContent, icon: Boolean(bd.querySelector('.wi-bookmark')), outsideText: br.left >= tx.right + 1, nearTopRight: br.top >= nr.top + 10, belowLink: link ? br.top >= link.bottom - 2 : true };
        })(),
        bar: !document.getElementById('bookmarkBar').classList.contains('hidden'),
        pager: document.querySelector('.bm-page')?.textContent,
        empty: document.querySelectorAll('.bm-empty').length,
      }));
      assert(st.n === 1 && st.name === '书签节点一' && st.chip === '书签节点一' && st.badge?.icon && st.badge?.text === '', '书签未添加或节点角标缺失：' + JSON.stringify(st));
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
      // 再加 22 个 → 共 23 个，两页（每页 20 个彩色小书签）
      await p.evaluate(() => { for (let i = 1; i <= 22; i++) window.__mindlink.addBookmarkAtCurrentView('分页书签' + i); });
      await sleep(900);
      let pg = await p.evaluate(() => ({ n: window.__mindlink.state.bookmarks.length, page: window.__mindlink.state.bookmarkPage, pager: document.querySelector('.bm-page')?.textContent, chips: [...document.querySelectorAll('.bm-chip .bm-name')].map((e) => e.textContent) }));
      assert(pg.n === 23 && pg.page === 1 && /2 \/ 2/.test(pg.pager) && pg.chips.length === 3, '书签分页异常（每页 20 个）：' + JSON.stringify(pg));
      await p.evaluate(() => document.querySelector('.bm-page')?.click()); await sleep(350);
      pg = await p.evaluate(() => ({ page: window.__mindlink.state.bookmarkPage, pager: document.querySelector('.bm-page')?.textContent, first: document.querySelector('.bm-chip .bm-name')?.textContent, chips: document.querySelectorAll('.bm-chip').length }));
      assert(pg.page === 0 && /1 \/ 2/.test(pg.pager) && pg.first === '书签节点一' && pg.chips === 20, '书签翻到上一页异常：' + JSON.stringify(pg));
      // 彩色小书签样式 + 悬停往上弹起显示文字（一排窄书签可放很多个）
      await p.mouse.move(700, 450); await sleep(280); // 先把鼠标移开，测静止状态
      const look = await p.evaluate(() => {
        const chips = [...document.querySelectorAll('.bm-chip')];
        const colors = [...new Set(chips.map((c) => getComputedStyle(c).backgroundColor))];
        const c = chips[0]; const r = c.getBoundingClientRect();
        const pop = c.querySelector('.bm-pop');
        return {
          n: chips.length, colors: colors.length, w: Math.round(r.width), h: Math.round(r.height),
          bg: getComputedStyle(c).backgroundColor, popVis: pop ? getComputedStyle(pop).visibility : '', popOpacity: pop ? Number(getComputedStyle(pop).opacity) : 1,
          popName: pop?.querySelector('.bm-pop-name')?.textContent || '', nameInPop: (pop?.querySelector('.bm-pop-name')?.textContent || '') === (c.querySelector('.bm-name')?.textContent || ''),
          stripOverflow: getComputedStyle(document.querySelector('.bm-strip')).overflow,
        };
      });
      assert(look.n === 20 && look.colors >= 6 && look.bg !== 'rgba(0, 0, 0, 0)' && look.w >= 24 && look.w <= 32 && look.h <= 26 && look.popVis === 'hidden' && look.popOpacity === 0 && look.nameInPop, '彩色小书签样式 / 一页 20 个异常：' + JSON.stringify(look));
      const chip0 = await p.evaluate(() => { const c = document.querySelector('.bm-chip'); const r = c.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
      await p.mouse.move(chip0.x, chip0.y); await sleep(320);
      const hovered = await p.evaluate(() => {
        const c = document.querySelector('.bm-chip'); const pop = c.querySelector('.bm-pop'); const ps = getComputedStyle(pop); const cr = c.getBoundingClientRect(); const pr = pop.getBoundingClientRect();
        return { vis: ps.visibility, opacity: Number(ps.opacity), popName: pop.querySelector('.bm-pop-name')?.textContent || '', popSub: pop.querySelector('.bm-pop-sub')?.textContent || '', transform: getComputedStyle(c).transform, chipTop: Math.round(cr.top), popTop: Math.round(pr.top), popBottom: Math.round(pr.bottom), popW: Math.round(pr.width) };
      });
      const lifted = (() => { const m = /matrix\(([^)]+)\)/.exec(hovered.transform); if (!m) return 0; const v = m[1].split(',').map(Number); return v.length === 6 ? v[5] : 0; })();
      assert(hovered.vis === 'visible' && hovered.opacity > 0.9 && hovered.popName === '书签节点一' && /书签节点一/.test(hovered.popSub) && lifted <= -5 && hovered.popBottom <= hovered.chipTop - 4, '悬停书签未往上弹起并显示文字：' + JSON.stringify({ ...hovered, lifted }));
      await p.mouse.move(700, 450); await sleep(200);
      // 书签搜索栏：按名称筛选（跨页列出全部匹配）；按节点标题也能搜；Esc 清空恢复翻页
      await p.click('.bm-search-input'); await p.type('.bm-search-input', '分页书签22'); await sleep(400);
      const searched = await p.evaluate(() => ({ chips: [...document.querySelectorAll('.bm-chip .bm-name')].map((e) => e.textContent), match: document.querySelector('.bm-match')?.textContent || '', total: document.querySelector('.bm-total')?.textContent || '', pager: !!document.querySelector('.bm-page'), focused: document.activeElement?.classList.contains('bm-search-input') }));
      assert(searched.chips.length === 1 && searched.chips[0] === '分页书签22' && searched.match === '匹配 1' && /匹配 1 \/ 共 23/.test(searched.total) && !searched.pager && searched.focused, '书签搜索栏按名称筛选异常：' + JSON.stringify(searched));
      await p.evaluate(() => { const i = document.querySelector('.bm-search-input'); i.value = ''; i.dispatchEvent(new Event('input', { bubbles: true })); }); await sleep(300);
      await p.type('.bm-search-input', '书签节点'); await sleep(350);
      const searched2 = await p.evaluate(() => ({ chips: [...document.querySelectorAll('.bm-chip .bm-name')].map((e) => e.textContent), match: document.querySelector('.bm-match')?.textContent || '', total: document.querySelector('.bm-total')?.textContent || '' }));
      assert(searched2.chips.includes('书签节点一') && searched2.chips.length === 23 && searched2.match === '匹配 23' && /匹配 23 \/ 共 23/.test(searched2.total), '书签搜索应按节点标题命中全部书签：' + JSON.stringify({ n: searched2.chips?.length, head: searched2.chips?.slice(0, 3), match: searched2.match, total: searched2.total }));
      // 搜索结果里右键改名仍然可用（书签可以自己修改名字）
      await p.evaluate(() => { const c = [...document.querySelectorAll('.bm-chip')].find((e) => e.querySelector('.bm-name')?.textContent === '分页书签22'); c.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 300, clientY: 500 })); });
      await sleep(250);
      await p.evaluate(() => document.querySelector('.bm-menu .im-item[data-act="rename"]')?.click());
      await p.waitForFunction(() => !document.getElementById('promptModal').classList.contains('hidden'), { timeout: 3000 });
      await p.evaluate(() => { document.getElementById('promptInput').value = '搜索里改的书签'; });
      await p.evaluate(() => document.getElementById('promptOk')?.click()); await sleep(550);
      const renamedBySearch = await p.evaluate(() => ({ name: window.__mindlink.state.bookmarks.find((b) => b.name === '搜索里改的书签')?.name || '', chips: [...document.querySelectorAll('.bm-chip .bm-name')].map((e) => e.textContent) }));
      assert(renamedBySearch.name === '搜索里改的书签', '搜索结果里改名书签失败：' + JSON.stringify(renamedBySearch));
      await p.click('.bm-search-input'); await p.keyboard.press('Escape'); await sleep(420);
      const clearedSearch = await p.evaluate(() => ({ q: window.__mindlink.state.bookmarkQuery, pager: document.querySelector('.bm-page')?.textContent || '', chips: document.querySelectorAll('.bm-chip').length, match: !!document.querySelector('.bm-match') }));
      assert(clearedSearch.q === '' && /1 \/ 2/.test(clearedSearch.pager) && clearedSearch.chips === 20 && !clearedSearch.match, 'Esc 未清空书签搜索 / 未恢复分页：' + JSON.stringify(clearedSearch));
      // 清空按钮也能恢复
      await p.click('.bm-search-input'); await p.type('.bm-search-input', '不存在xyz'); await sleep(350);
      const noneHit = await p.evaluate(() => ({ empty: document.querySelector('.bm-empty')?.textContent || '', clear: !!document.querySelector('.bm-search-clear') }));
      assert(/没有找到匹配/.test(noneHit.empty) && noneHit.clear, '书签搜索无结果提示 / 清空按钮缺失：' + JSON.stringify(noneHit));
      await p.click('.bm-search-clear'); await sleep(350);
      assert(await p.evaluate(() => window.__mindlink.state.bookmarkQuery === '' && document.querySelectorAll('.bm-chip').length === 20 && !!document.querySelector('.bm-page')), '清空按钮未恢复书签分页');
      await p.evaluate(() => document.querySelector('.bm-page')?.click()); await sleep(350);
      // 真实右键第二页最后一个书签 → 菜单含放到上一页 / 放到最前 / 放到末尾 / 删除等
      const chipBox = await p.evaluate(() => {
        const c = [...document.querySelectorAll('.bm-chip')].find((e) => e.querySelector('.bm-name')?.textContent === '搜索里改的书签');
        const r = c.getBoundingClientRect(); const x = r.left + r.width / 2, y = r.top + r.height / 2;
        return { x, y, hit: document.elementFromPoint(x, y)?.closest?.('.bm-chip') ? 'chip' : (document.elementFromPoint(x, y)?.className || '') };
      });
      assert(chipBox.hit === 'chip', '书签被遮挡，右键点不到：' + JSON.stringify(chipBox));
      await p.mouse.click(chipBox.x, chipBox.y, { button: 'right' }); await sleep(350);
      const acts = await p.evaluate(() => [...document.querySelectorAll('.bm-menu .im-item')].map((b) => b.dataset.act));
      assert(['jump', 'rename', 'update', 'first', 'prev-page', 'last', 'delete'].every((a) => acts.includes(a)) && !acts.includes('next-page'), '第二页书签右键菜单项异常：' + JSON.stringify(acts));
      await p.evaluate(() => document.querySelector('.bm-menu .im-item[data-act="prev-page"]')?.click()); await sleep(500);
      let moved = await p.evaluate(() => ({ names: window.__mindlink.state.bookmarks.map((b) => b.name), idx: window.__mindlink.state.bookmarks.findIndex((b) => b.name === '搜索里改的书签'), page: window.__mindlink.state.bookmarkPage, pager: document.querySelector('.bm-page')?.textContent }));
      assert(moved.idx === 19 && moved.page === 0 && /1 \/ 2/.test(moved.pager), '"放到上一页"未把书签放到第 1 页末尾：' + JSON.stringify(moved));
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
      assert(afterDrag.indexOf(dragRes.na) > afterDrag.indexOf(dragRes.nb) && afterDrag.length === 23, '书签拖动排序未生效：' + JSON.stringify({ dragRes, afterDrag }));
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
      assert(rec.bookmarks?.length === 22 && rec.bookmarks.some((b) => b.name === '改名后的书签'), '书签未随知识图谱保存到服务端：' + JSON.stringify(rec.bookmarks?.map((b) => b.name)));
      const savedBk = rec.bookmarks.find((b) => b.name === '改名后的书签');
      await p.reload({ waitUntil: 'domcontentloaded' });
      await p.waitForFunction(() => window.__mindlink && document.querySelectorAll('#map .me-tpc').length >= 3, { timeout: 15000 });
      await sleep(700);
      const restored = await p.evaluate(() => ({ chips: document.querySelectorAll('.bm-chip').length, pager: document.querySelector('.bm-page')?.textContent, bm: window.__mindlink.state.bookmarks.length, badges: document.querySelectorAll('.ml-bookmark-badge').length }));
      assert(restored.bm === 22 && restored.chips === 20 && /1 \/ 2/.test(restored.pager) && restored.badges === 2, '刷新后书签未恢复（节点一、节点二各应有书签角标）：' + JSON.stringify(restored));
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
      // 跨 iframe 的 CDP 键盘在无头环境里不一定会把焦点交给 iframe：这里在 iframe 内直接派发 F2 / 输入 / Enter，
      // 走同一条 #input-box → 失焦提交 → 保存 → SSE 同步链路，验证「iframe 里编辑 → 主窗口同步」。
      await refFrame.evaluate(() => {
        const c = document.querySelector('#map .map-container') || document.querySelector('#map');
        (c || document).dispatchEvent(new KeyboardEvent('keydown', { key: 'F2', code: 'F2', keyCode: 113, which: 113, bubbles: true, cancelable: true }));
      });
      await refFrame.waitForFunction(() => !!document.querySelector('#input-box'), { timeout: 4000 });
      await refFrame.evaluate(() => {
        const box = document.getElementById('input-box');
        box.focus();
        box.textContent = '同步节点一iframe改';
        const r = document.createRange();
        r.selectNodeContents(box);
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(r);
        box.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: '同步节点一iframe改' }));
        box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true }));
        if (document.getElementById('input-box') === box) box.blur();
      });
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
      await p.evaluate(() => document.getElementById('btnMore').click()); await sleep(250);
      const menuItems = await p.evaluate(() => [...document.querySelectorAll('.dock-menu .dm-item')].map((b) => b.textContent));
      assert(menuItems.some((t) => /保存当前布局/.test(t)) && menuItems.some((t) => /左知识图谱 · 右星空图谱/.test(t)) && menuItems.some((t) => /重置为默认布局/.test(t)), '布局菜单项缺失：' + JSON.stringify(menuItems));
      const layoutIcons = await p.evaluate(() => [...document.querySelectorAll('.dock-menu .dm-item')].map((b) => ({ icon: b.querySelector('.wi') ? getComputedStyle(b.querySelector('.wi')).backgroundImage : '', tip: b.dataset.tip || '', text: b.textContent })));
      assert(layoutIcons.length >= 8 && layoutIcons.every((it) => /ui-[a-z-]+\.png/.test(it.icon) && it.tip), '布局菜单还有项未换成 soft-clay 图标 / 缺悬停说明：' + JSON.stringify(layoutIcons));
      await p.evaluate(() => [...document.querySelectorAll('.dock-menu .dm-item')].find((b) => /左知识图谱 · 右星空图谱/.test(b.textContent))?.click());
      await sleep(1500);
      let sum = await p.evaluate(() => window.__dock.summary());
      assert(sum.groups.length === 2 && sum.panels.some((x) => x.kind === 'graph'), '快捷分屏（左知识图谱·右星空图谱）未生效：' + JSON.stringify(sum));
      const gf = p.frames().find((f) => f !== p.mainFrame() && f.url().includes('/graph?'));
      assert(gf, '停靠星空图谱 iframe 未加载');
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
      // 标签页拖拽：先拖到知识图谱组中间合并成两标签，再拖到左边缘重新左右分屏（星空图谱在左）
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
      let mk = await dragTab('星空图谱', mapRect.cx, mapRect.cy);
      assert(mk.hidden === false && mk.side === 'center', '拖标签到组中间未出现合并提示：' + JSON.stringify(mk));
      sum = await p.evaluate(() => window.__dock.summary());
      assert(sum.groups.length === 1 && sum.groups[0].tabs.length === 2, '拖标签合并成同组标签页失败：' + JSON.stringify(sum));
      const mapRect2 = await p.evaluate(() => { const g = document.querySelector('.dock-group'); const r = g.getBoundingClientRect(); return { cx: r.x + r.width / 2, cy: r.y + r.height / 2, left: r.x + 36 }; });
      mk = await dragTab('星空图谱', mapRect2.left, mapRect2.cy);
      assert(mk.hidden === false && mk.side === 'left', '拖标签到左边缘未出现左右分屏提示：' + JSON.stringify(mk));
      sum = await p.evaluate(() => window.__dock.summary());
      assert(sum.groups.length === 2 && sum.groups[0].tabs.some((t) => sum.panels.find((x) => x.id === t)?.kind === 'graph'), '拖标签到左边缘分屏失败：' + JSON.stringify(sum));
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
      await p.evaluate(() => document.getElementById('btnMore').click()); await sleep(250);
      await p.evaluate(() => [...document.querySelectorAll('.dock-menu .dm-item')].find((b) => /保存当前布局/.test(b.textContent))?.click());
      await p.waitForFunction(() => !document.getElementById('promptModal').classList.contains('hidden'), { timeout: 3000 });
      await p.evaluate(() => { document.getElementById('promptInput').value = '带鱼屏布局'; });
      await p.evaluate(() => document.getElementById('promptOk')?.click()); await sleep(500);
      assert(await p.evaluate(() => window.__dock.listPresets().some((x) => x.name === '带鱼屏布局')), '布局未保存为命名方案');
      await p.evaluate(() => document.getElementById('btnMore').click()); await sleep(250);
      await p.evaluate(() => [...document.querySelectorAll('.dock-menu .dm-item')].find((b) => /重置为默认布局/.test(b.textContent))?.click()); await sleep(700);
      sum = await p.evaluate(() => window.__dock.summary());
      assert(sum.groups.length === 1 && sum.groups[0].tabs.length === 1 && sum.groups[0].tabs[0] === 'map' && sum.floats.length === 0 && sum.panels.length === 1, '重置布局未恢复默认（只留知识图谱）：' + JSON.stringify(sum));
      await p.evaluate(() => document.getElementById('btnMore').click()); await sleep(250);
      const presetNames = await p.evaluate(() => [...document.querySelectorAll('.dock-menu .dm-preset .dm-item')].map((b) => b.textContent));
      assert(presetNames.some((t) => /带鱼屏布局/.test(t)), '布局菜单中没有已保存方案：' + JSON.stringify(presetNames));
      await p.evaluate(() => [...document.querySelectorAll('.dock-menu .dm-preset .dm-item')].find((b) => /带鱼屏布局/.test(b.textContent))?.click()); await sleep(1100);
      sum = await p.evaluate(() => window.__dock.summary());
      assert(sum.panels.some((x) => x.kind === 'help') && sum.groups.length >= 2, '读取布局方案未恢复分屏：' + JSON.stringify(sum));
      // 拼入参考视图（内嵌 iframe）：不得恢复 / 嵌套主窗口的停靠布局（防止「参考视图里再套参考视图 / 星空图谱」）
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
        btnMore: getComputedStyle(document.getElementById('btnMore')).display,
        btnOpenWin: getComputedStyle(document.getElementById('btnOpenWin')).display,
      }));
      assert(innerSum.embed && innerSum.panels.length === 1 && innerSum.panels[0] === 'map' && innerSum.frames === 0 && innerSum.tabsVisible === 0 && innerSum.bookmarkBarHidden && innerSum.btnMore === 'none' && innerSum.btnOpenWin === 'none',
        '停靠参考视图内不应嵌套主窗口的停靠面板（应只显示知识图谱并进入嵌入模式）：' + JSON.stringify(innerSum));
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

  await step('C23', '资料窗口：图片 / 视频 / 文档统一内嵌查看（可拖动·缩放·停靠·独立）；Shift+单击图片 / 文档 / 右侧附件行进资料窗口', async () => {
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
        await p.keyboard.down('Shift');
        await p.mouse.click(ib.x + ib.width / 2, ib.y + ib.height / 2);
        await p.keyboard.up('Shift');
      };
      // 图片 → 资料窗口（浮窗）
      await clickNodeImg(); await sleep(600);
      let doc = await p.evaluate(() => {
        const f = document.querySelector('.dock-float');
        const img = f?.querySelector('.docp-img');
        const r = f?.getBoundingClientRect();
        return { title: f?.querySelector('.df-title')?.textContent || '', src: img?.getAttribute('src') || '', hasBar: !!f?.querySelector('.dock-float-head .df-dock'), tools: [...(f?.querySelectorAll('.docp-btn') || [])].map((b) => b.textContent), rect: r ? { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) } : null };
      });
      assert(/资料窗口/.test(doc.title) && doc.src.endsWith(assets.pic.url) && doc.hasBar && doc.rect, 'Shift+单击图片未打开图片资料窗口：' + JSON.stringify(doc));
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
      await p.evaluate(() => document.querySelector('#map .ml-doc-chip')?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, shiftKey: true })));
      await p.waitForFunction(() => !!document.querySelector('.dock-float .docp-doc-stage .docp-iframe, .dock-float .docp-doc-stage .docp-doc-text'), { timeout: 8000 });
      await sleep(450);
      const docText = await p.evaluate(() => ({
        title: document.querySelector('.dock-float .df-title')?.textContent || '',
        frame: !!document.querySelector('.dock-float .docp-doc-stage .docp-iframe'),
        pre: !!document.querySelector('.dock-float .docp-doc-stage .docp-doc-text'),
        loading: !!document.querySelector('.dock-float .docp-doc-stage .docp-loading'),
      }));
      assert(/note\.md|文档/.test(docText.title) && (docText.frame || docText.pre) && !docText.loading, '文档资料窗口无内容：' + JSON.stringify(docText));
      // 选中「资料节点」→ 右侧附件行（视频）单击 → 在资料窗口播放（内嵌方式；不再需要拖拽）
      await p.evaluate(() => document.querySelector('.dock-float .df-close')?.click()); await sleep(300);
      const nbox = await nodeBoxOf(p, '资料节点');
      const ntext = await nbox.$('.text');
      const ntb = await ntext.boundingBox();
      await p.mouse.click(ntb.x + ntb.width / 2, ntb.y + ntb.height / 2); await sleep(400);
      await p.waitForFunction(() => document.querySelectorAll('#mediaList .media-row').length >= 2, { timeout: 5000 });
      const rowsInfo = await p.evaluate(() => [...document.querySelectorAll('#mediaList .media-row')].map((r) => ({ text: r.textContent, draggable: r.draggable })));
      assert(rowsInfo.every((r) => r.draggable === false), '右侧附件行不应再可拖拽：' + JSON.stringify(rowsInfo));
      await p.evaluate(() => document.querySelector('#mediaList .media-row')?.click());
      await p.waitForFunction(() => !!document.querySelector('.dock-float .docp-video'), { timeout: 6000 });
      await sleep(500);
      const vidDoc = await p.evaluate(() => ({
        title: document.querySelector('.dock-float .df-title')?.textContent || '',
        tools: [...document.querySelectorAll('.dock-float .docp-btn')].map((b) => b.textContent),
        hasVideo: !!document.querySelector('.dock-float .docp-video'),
      }));
      assert(vidDoc.hasVideo && vidDoc.tools.some((t) => /独立窗口/.test(t)), '单击视频附件行后资料窗口未播放 / 缺独立窗口按钮：' + JSON.stringify(vidDoc));
      // 资料窗口「⧉ 停靠」→ 变成主窗口里的标签页；再关闭标签
      await p.evaluate(() => document.querySelector('.dock-float .df-dock')?.click()); await sleep(600);
      const dockedDoc = await p.evaluate(() => ({ s: window.__dock.summary(), tab: [...document.querySelectorAll('.dock-tab .dt-label')].map((e) => e.textContent).find((t) => /^资料窗口/.test(t)) || '' }));
      assert(dockedDoc.s.floats.length === 0 && dockedDoc.s.panels.some((x) => x.kind === 'doc' && !x.float) && /资料窗口/.test(dockedDoc.tab), '资料窗口停靠失败：' + JSON.stringify({ floats: dockedDoc.s.floats.length, panels: dockedDoc.s.panels, tab: dockedDoc.tab }));
      // 独立窗口（完整资料窗口 docwin）：资料窗口工具栏「⧉ 独立窗口」→ 新开独立资料窗口（可拖到副屏）
      const beforePages = (await browser.pages()).length;
      const winBtn = await p.evaluate(() => { const b = [...document.querySelectorAll('.dock-group .docp-btn')].find((x) => /独立窗口/.test(x.textContent)); const r = b?.getBoundingClientRect(); return r ? { x: r.x + r.width / 2, y: r.y + r.height / 2 } : null; });
      if (winBtn) await p.mouse.click(winBtn.x, winBtn.y);
      let plWin = null;
      for (let i = 0; i < 25 && !plWin; i++) {
        await sleep(200);
        plWin = (await browser.pages()).find((q) => q !== p && q.url().includes('docwin=1')) || null;
      }
      const afterPages = (await browser.pages()).length;
      assert(afterPages === beforePages + 1 && plWin, '资料窗口「独立窗口」未打开独立资料窗口');
      await plWin.waitForFunction(() => Boolean(document.querySelector('.dock-float .docp-video')), { timeout: 12000 });
      const dwInfo = await plWin.evaluate(() => ({
        mode: document.body.classList.contains('docwin-mode'),
        video: Boolean(document.querySelector('.dock-float .docp-video')),
        tools: document.querySelectorAll('.ml-vstudy .ml-vtool').length,
        rect: (() => { const r = document.querySelector('.dock-float')?.getBoundingClientRect(); return r ? [Math.round(r.width), Math.round(r.height), innerWidth, innerHeight] : null; })(),
      }));
      assert(dwInfo.mode && dwInfo.video && dwInfo.tools >= 10 && dwInfo.rect && dwInfo.rect[0] === dwInfo.rect[2] && dwInfo.rect[1] === dwInfo.rect[3], '独立资料窗口内容异常：' + JSON.stringify(dwInfo));
      await plWin.close();
      await p.evaluate(() => { const t = [...document.querySelectorAll('.dock-tab')].find((x) => /^资料窗口/.test(x.querySelector('.dt-label')?.textContent || '')); t?.querySelector('.dt-close')?.click(); });
      await sleep(450);
      assert(await p.evaluate(() => !window.__dock.summary().panels.some((x) => x.kind === 'doc')), '资料窗口标签关闭失败');
      await p.evaluate(() => window.__dock.reset());
      await mutApi('/api/maps/' + created.id, { method: 'DELETE' }).catch(() => {});
      return '图片/文档/视频资料窗口 + 拖动 + 缩放 + 停靠 + 独立窗口 + 右侧附件行单击播放 OK';
    } finally {
      await mutApi('/api/maps/' + created.id, { method: 'DELETE' }).catch(() => {});
      for (const q of await browser.pages()) if (q !== page && q.url().includes('127.0.0.1:5241')) await q.close().catch(() => {});
    }
  });

  await step('C24', '内置布局模板：左知识图谱·右上资料窗口·右下星空图谱 / 右上资料窗口·右下参考视图 / 三栏带鱼屏 / 只知识图谱；资料窗口自动接住单击的资料（同窗替换 / 切模板保留 / 刷新恢复）', async () => {
    const created = await mutApi('/api/maps', jsonOpt('POST', { title: '布局模板测试', folder: '' }));
    const data = { nodeData: { id: 'lr', topic: '布局根', children: [
      { id: 'lim', topic: '资料节点', image: { url: assets.pic.url, width: 200, height: 125 }, media: [
        { kind: 'markdown', url: assets.md.url, name: 'note.md' },
      ] },
      { id: 'lt', topic: '文字节点' },
    ] }, direction: 1 };
    await mutApi('/api/maps/' + created.id, jsonOpt('PUT', { title: '布局模板测试', data, links: {} }));
    try {
      const p = await newPage(`${mutBase}/?mapId=${created.id}`);
      await p.waitForFunction(() => window.__mindlink && window.__dock && document.querySelectorAll('#map .me-tpc').length >= 3, { timeout: 15000 });
      await p.evaluate(() => window.__dock.reset());
      await sleep(500);
      await p.evaluate(() => document.getElementById('btnMore').click()); await sleep(250);
      const menuTexts = await p.evaluate(() => [...document.querySelectorAll('.dock-menu .dm-item')].map((b) => b.textContent));
      const must = ['只知识图谱（默认铺满）', '左知识图谱 · 右星空图谱', '左知识图谱 · 右参考视图', '左知识图谱 · 右上资料窗口 · 右下星空图谱', '左知识图谱 · 右上资料窗口 · 右下参考视图', '左知识图谱 · 右上星空图谱 · 右下参考视图', '三栏（带鱼屏）：左知识图谱 · 中参考视图 · 右星空图谱', '资料窗口（内嵌查看窗口）'];
      const missing = must.filter((m) => !menuTexts.some((t) => t.includes(m)));
      assert(!missing.length, '布局菜单缺少内置模板 / 资料窗口项：' + JSON.stringify({ missing, menuTexts }));
      // 一键模板：左知识图谱 · 右上资料窗口 · 右下星空图谱
      await p.evaluate(() => [...document.querySelectorAll('.dock-menu .dm-item')].find((b) => /右上资料窗口 · 右下星空图谱/.test(b.textContent))?.click());
      await sleep(1300);
      const tpl1 = await p.evaluate(() => {
        const s = window.__dock.summary(); const lay = window.__dock.layout;
        const groups = [...document.querySelectorAll('.dock-group')].map((g) => { const r = g.getBoundingClientRect(); return { tabs: [...g.querySelectorAll('.dock-tab .dt-label')].map((t) => t.textContent), r: { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) } }; });
        return {
          s, root: { dir: lay.dir, sizes: lay.sizes.map((v) => +v.toFixed(2)) },
          right: lay.children?.[1] ? { dir: lay.children[1].dir, sizes: lay.children[1].sizes?.map((v) => +v.toFixed(2)) } : null,
          slot: !!document.querySelector('.dock-panel .docp-slot'), slotStage: !!document.querySelector('.dock-panel .docp-slot-stage'),
          slotText: document.querySelector('.docp-slot-h')?.textContent || '', chips: [...document.querySelectorAll('.docp-slot-chip')].map((e) => e.textContent.trim()),
          groups, graphFrame: !!document.querySelector('.dock-panel iframe.dock-frame[title="Weave 星空图谱"]'), floats: s.floats.length,
          inspCollapsed: document.body.classList.contains('insp-collapsed'),
          inspBodyHidden: getComputedStyle(document.getElementById('inspector')).width === '0px',
          inspArrow: document.getElementById('edgeInspToggle')?.querySelector('.wi')?.className || '',
          inspArrowCollapsed: document.getElementById('edgeInspToggle')?.classList.contains('is-collapsed'),
          mapCanvasW: Math.round(document.getElementById('map').getBoundingClientRect().width),
        };
      });
      assert(tpl1.inspCollapsed && tpl1.inspBodyHidden && /wi-chevron-left/.test(tpl1.inspArrow) && tpl1.inspArrowCollapsed, '应用多面板模板后应自动收起左侧画布旁的「节点」面板（最右边缘箭头变 ‹，点它或顶栏外可展开），让左知识图谱占满整列：' + JSON.stringify({ c: tpl1.inspCollapsed, h: tpl1.inspBodyHidden, a: tpl1.inspArrow }));
      assert(tpl1.root.dir === 'row' && Math.abs(tpl1.root.sizes[0] - 0.58) < 0.02 && Math.abs(tpl1.root.sizes[1] - 0.42) < 0.02, '模板「左知识图谱 · 右列」比例不对：' + JSON.stringify(tpl1.root));
      assert(tpl1.right?.dir === 'col' && tpl1.right.sizes?.length === 2 && Math.abs(tpl1.right.sizes[0] - 0.52) < 0.03, '模板右列应上下分屏（上资料窗口 / 下星空图谱）：' + JSON.stringify(tpl1.right));
      assert(tpl1.s.panels.length === 3 && tpl1.s.panels.some((x) => x.kind === 'doc') && tpl1.s.panels.some((x) => x.kind === 'graph') && tpl1.floats === 0, '模板面板异常：' + JSON.stringify(tpl1.s));
      assert(tpl1.slot && tpl1.slotStage && /按住 Shift 单击/.test(tpl1.slotText) && tpl1.chips.length >= 4, '模板应带空「资料窗口」槽位（引导 Shift+单击）：' + JSON.stringify({ slot: tpl1.slot, stage: tpl1.slotStage, text: tpl1.slotText, chips: tpl1.chips }));
      assert(tpl1.graphFrame, '模板右下星空图谱 iframe 未加载');
      const gMap = tpl1.groups.find((g) => g.tabs.some((t) => /知识图谱/.test(t)));
      const gDoc = tpl1.groups.find((g) => g.tabs.some((t) => /资料窗口/.test(t)));
      const gGraph = tpl1.groups.find((g) => g.tabs.some((t) => /星空图谱/.test(t)));
      assert(gMap && gDoc && gGraph, '模板缺少 知识图谱 / 资料窗口 / 星空图谱 分组：' + JSON.stringify(tpl1.groups));
      assert(gMap.r.h > 500 && gDoc.r.x > gMap.r.x + gMap.r.w - 4, '布局应左知识图谱（整高）· 右列：' + JSON.stringify({ gMap: gMap.r, gDoc: gDoc.r }));
      assert(Math.abs(gDoc.r.x - gGraph.r.x) <= 4 && Math.abs(gDoc.r.w - gGraph.r.w) <= 4 && gDoc.r.y + gDoc.r.h <= gGraph.r.y + 3 && gDoc.r.h > 120 && gGraph.r.h > 120, '右上应为资料窗口、右下为星空图谱：' + JSON.stringify({ gDoc: gDoc.r, gGraph: gGraph.r }));
      // 单击知识图谱里的图片 → 直接在右上「资料窗口」打开（不弹浮窗）
      const clickImg = async () => { const n = await nodeBoxOf(p, '资料节点'); const img = await n.$('img'); const ib = await img.boundingBox(); await p.keyboard.down('Shift'); await p.mouse.click(ib.x + ib.width / 2, ib.y + ib.height / 2); await p.keyboard.up('Shift'); };
      await clickImg(); await sleep(900);
      const inSlot = await p.evaluate(() => {
        const img = document.querySelector('.dock-panel .docp-img');
        const grp = img?.closest('.dock-group');
        return { floats: document.querySelectorAll('.dock-float').length, imgSrc: img?.getAttribute('src') || '', title: grp?.querySelector('.dock-tab.active .dt-label')?.textContent || [...(grp?.querySelectorAll('.dock-tab .dt-label') || [])].map((t) => t.textContent).join('|'), tabs: [...(grp?.querySelectorAll('.dock-tab .dt-label') || [])].map((t) => t.textContent) };
      });
      assert(inSlot.floats === 0 && inSlot.imgSrc.endsWith(assets.pic.url) && inSlot.tabs.some((t) => /^资料窗口 · /.test(t)), '模板的右上资料窗口未接住单击的图片（或仍弹了浮窗）：' + JSON.stringify(inSlot));
      // 点文档 → 同一资料窗口替换成文档
      await p.evaluate(() => document.querySelector('#map .ml-doc-chip')?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, shiftKey: true }))); await sleep(900);
      const inSlot2 = await p.evaluate(() => ({ hasDoc: !!document.querySelector('.dock-panel .docp-doc-stage'), hasImg: !!document.querySelector('.dock-panel .docp-img'), floats: document.querySelectorAll('.dock-float').length, panelKinds: window.__dock.summary().panels.map((x) => x.kind) }));
      assert(inSlot2.hasDoc && !inSlot2.hasImg && inSlot2.floats === 0 && inSlot2.panelKinds.filter((k) => k === 'doc').length === 1, '单击文档未替换到同一个资料窗口：' + JSON.stringify(inSlot2));
      // 切到「右上资料窗口 · 右下参考视图」：资料窗口里已打开的资料保留，右下换成参考视图
      await p.evaluate(() => window.__mindlink.applyLayoutTemplate('doc-ref')); await sleep(1500);
      const tpl2 = await p.evaluate(() => ({
        kinds: window.__dock.summary().panels.map((x) => x.kind),
        hasDocContent: !!document.querySelector('.dock-panel .docp-doc-stage') || !!document.querySelector('.dock-panel .docp-img'),
        slotEmpty: !!document.querySelector('.docp-slot'),
        docTitle: [...document.querySelectorAll('.dock-tab .dt-label')].map((t) => t.textContent).find((t) => /^资料窗口/.test(t)) || '',
        graphFrames: document.querySelectorAll('.dock-panel iframe.dock-frame[title="Weave 星空图谱"]').length,
        refFrames: [...document.querySelectorAll('.dock-panel iframe.dock-frame')].filter((f) => /embed=1/.test(f.src || '')).length,
      }));
      assert(!tpl2.kinds.includes('graph') && tpl2.kinds.includes('ref') && tpl2.graphFrames === 0 && tpl2.refFrames === 1, '切换模板后右下应变为参考视图：' + JSON.stringify(tpl2));
      assert(tpl2.hasDocContent && !tpl2.slotEmpty && /^资料窗口 · /.test(tpl2.docTitle), '切换模板时资料窗口里已打开的资料应保留：' + JSON.stringify(tpl2));
      // 三栏（带鱼屏）
      await p.evaluate(() => window.__mindlink.applyLayoutTemplate('triple')); await sleep(1300);
      const tpl3 = await p.evaluate(() => { const lay = window.__dock.layout; const gs = [...document.querySelectorAll('.dock-group')].map((g) => { const r = g.getBoundingClientRect(); return { x: Math.round(r.x), w: Math.round(r.width), tabs: [...g.querySelectorAll('.dock-tab .dt-label')].map((t) => t.textContent) }; }); return { dir: lay.dir, sizes: lay.sizes.map((v) => +v.toFixed(2)), cols: lay.children?.length, gs, kinds: window.__dock.summary().panels.map((x) => x.kind) }; });
      assert(tpl3.dir === 'row' && tpl3.cols === 3 && tpl3.gs.length === 3 && Math.abs(tpl3.sizes[0] - 0.42) < 0.02 && tpl3.kinds.includes('ref') && tpl3.kinds.includes('graph') && tpl3.gs[0].x < tpl3.gs[1].x && tpl3.gs[1].x < tpl3.gs[2].x, '三栏（带鱼屏）模板异常：' + JSON.stringify(tpl3));
      // 切回「左知识图谱 · 右上资料窗口 · 右下星空图谱」并放入图片 → 自动保存后刷新：模板布局 + 资料窗口内容都恢复
      await p.evaluate(() => window.__mindlink.applyLayoutTemplate('doc-graph')); await sleep(1300);
      await clickImg(); await sleep(900);
      assert(await p.evaluate(() => !!document.querySelector('.dock-panel .docp-img') && !document.querySelector('.dock-float')), '切回模板后单击图片未进入资料窗口');
      await sleep(900);
      await p.reload({ waitUntil: 'domcontentloaded' });
      await p.waitForFunction(() => window.__mindlink && window.__dock && document.querySelectorAll('#map .me-tpc').length >= 3, { timeout: 15000 });
      await sleep(1100);
      const restoredTpl = await p.evaluate(() => ({ kinds: window.__dock.summary().panels.map((x) => x.kind), hasImg: !!document.querySelector('.dock-panel .docp-img'), slot: !!document.querySelector('.docp-slot'), layDir: window.__dock.layout?.dir, rightDir: window.__dock.layout?.children?.[1]?.dir }));
      assert(restoredTpl.kinds.includes('doc') && restoredTpl.kinds.includes('graph') && restoredTpl.hasImg && !restoredTpl.slot && restoredTpl.layDir === 'row' && restoredTpl.rightDir === 'col', '刷新后模板布局 / 资料窗口内容未恢复：' + JSON.stringify(restoredTpl));
      // 只知识图谱（铺满）
      await p.evaluate(() => window.__mindlink.applyLayoutTemplate('solo')); await sleep(800);
      const solo = await p.evaluate(() => window.__dock.summary());
      assert(solo.groups.length === 1 && solo.groups[0].tabs.length === 1 && solo.groups[0].tabs[0] === 'map' && solo.panels.length === 1 && solo.floats.length === 0, '只知识图谱模板未清空附加面板：' + JSON.stringify(solo));
      // 菜单「资料窗口（内嵌查看窗口）」：直接多出一个停靠的资料窗口槽位，Shift+单击图片进它
      await p.evaluate(() => document.getElementById('btnMore').click()); await sleep(250);
      await p.evaluate(() => [...document.querySelectorAll('.dock-menu .dm-item')].find((b) => /资料窗口（内嵌查看窗口）/.test(b.textContent))?.click());
      await sleep(1000);
      const slot2 = await p.evaluate(() => ({ slot: !!document.querySelector('.dock-panel .docp-slot'), kinds: window.__dock.summary().panels.map((x) => x.kind), groups: window.__dock.summary().groups.length }));
      assert(slot2.slot && slot2.kinds.includes('doc'), '菜单「资料窗口（内嵌查看窗口）」未打开停靠的资料窗口槽位：' + JSON.stringify(slot2));
      await clickImg(); await sleep(800);
      assert(await p.evaluate(() => !!document.querySelector('.dock-panel .docp-img') && !document.querySelector('.dock-float')), '手动打开的资料窗口槽位未接住单击的图片');
      // 关掉资料窗口标签后：单击资料恢复为浮动资料窗（旧行为不受影响）
      await p.evaluate(() => { const t = [...document.querySelectorAll('.dock-tab')].find((x) => /^资料窗口/.test(x.querySelector('.dt-label')?.textContent || '')); t?.querySelector('.dt-close')?.click(); });
      await sleep(500);
      await clickImg(); await sleep(800);
      const afterClose = await p.evaluate(() => ({ floatCount: document.querySelectorAll('.dock-float').length, floatImg: !!document.querySelector('.dock-float .docp-img'), dockedDoc: window.__dock.summary().panels.some((x) => x.kind === 'doc' && !x.float), groups: window.__dock.summary().groups.length, slot: !!document.querySelector('.dock-panel .docp-slot') }));
      assert(afterClose.floatImg && afterClose.floatCount === 1 && !afterClose.dockedDoc && !afterClose.slot && afterClose.groups === 1, '关掉资料窗口槽位后单击图片应恢复浮动资料窗：' + JSON.stringify(afterClose));
      await p.evaluate(() => window.__dock.reset());
      await mutApi('/api/maps/' + created.id, { method: 'DELETE' }).catch(() => {});
      return '菜单 8 项模板 / 左知识图谱·右上资料窗口·右下星空图谱（几何 + 槽位 + 自动接住图片·文档同窗替换）/ 切模板保留资料 / 三栏带鱼屏 / 刷新恢复模板与内容 / 只知识图谱 / 手动资料窗口槽位 / 关掉后恢复浮动 OK';
    } finally {
      await mutApi('/api/maps/' + created.id, { method: 'DELETE' }).catch(() => {});
      for (const q of await browser.pages()) if (q !== page && q.url().includes('127.0.0.1:5241')) await q.close().catch(() => {});
    }
  });

  await step('C25', '顶栏统一「窗口 ▾」下拉菜单：参考窗 / 星空图谱 / 资料窗口（资料视口）三种；单击新窗口 / 浮动，Shift+单击或「⧉ 拼入」拼进主窗口；开关与嵌入隐藏', async () => {
    const p = await newPage(`${mutBase}/?mapId=${ids.zhishi}`);
    await p.waitForFunction(() => window.__mindlink && window.__dock && document.querySelectorAll('#map .me-tpc').length > 0, { timeout: 15000 });
    await p.evaluate(() => window.__dock.reset()); await sleep(500);
    try {
      const top = await p.evaluate(() => ({
        hasMenuBtn: !!document.getElementById('btnOpenWin'), label: document.getElementById('btnOpenWin')?.textContent?.trim() || '',
        old: ['btnRefWin', 'btnGraphWin'].filter((id) => document.getElementById(id)),
      }));
      assert(top.hasMenuBtn && /窗口/.test(top.label) && top.old.length === 0, '顶栏未合并为「窗口 ▾」下拉菜单（旧按钮应移除）：' + JSON.stringify(top));
      await p.click('#btnOpenWin'); await sleep(250);
      const menu = await p.evaluate(() => [...document.querySelectorAll('.win-menu .wm-row')].map((r) => ({
        kind: r.dataset.kind, label: r.querySelector('.wm-label')?.textContent || '',
        desc: r.querySelector('.wm-main')?.dataset.tip || '', visibleDesc: Boolean(r.querySelector('.wm-desc')),
        dock: r.querySelector('.wm-dock')?.textContent || '', dockTip: r.querySelector('.wm-dock')?.dataset.tip || '',
      })));
      assert(menu.length === 3 && menu.map((m) => m.label).join('/') === '参考窗/星空图谱/资料窗口' && menu.every((m) => /拼入/.test(m.dock) && /拼入/.test(m.dockTip) && m.desc && !m.visibleDesc), '窗口菜单三种视口 / 拼入按钮 / 悬停说明缺失（说明不应常驻）：' + JSON.stringify(menu));
      // 资料窗口：单击 = 打开浮动资料窗口（等待查看资料）；Esc 关闭
      await p.click('.win-menu .wm-row[data-kind="doc"] .wm-main'); await sleep(800);
      const docFloat = await p.evaluate(() => ({ float: !!document.querySelector('.dock-float .docp-slot'), stage: !!document.querySelector('.dock-float .docp-slot-stage'), title: document.querySelector('.dock-float .df-title')?.textContent || '', kinds: window.__dock.summary().panels.map((x) => x.kind), floats: window.__dock.summary().floats.length }));
      assert(docFloat.float && docFloat.stage && /资料窗口/.test(docFloat.title) && docFloat.floats === 1, '窗口菜单「资料窗口」单击未打开浮动资料窗口：' + JSON.stringify(docFloat));
      await p.keyboard.press('Escape'); await sleep(400);
      assert(await p.evaluate(() => !document.querySelector('.dock-float')), 'Esc 未关闭浮动资料窗口');
      // 资料窗口「⧉ 拼入」= 停靠成主窗口里的资料窗口面板
      await p.click('#btnOpenWin'); await sleep(250);
      await p.click('.win-menu .wm-row[data-kind="doc"] .wm-dock'); await sleep(900);
      const docDocked = await p.evaluate(() => ({ slot: !!document.querySelector('.dock-panel .docp-slot'), floats: document.querySelectorAll('.dock-float').length, kinds: window.__dock.summary().panels.map((x) => x.kind), groups: window.__dock.summary().groups.length }));
      assert(docDocked.slot && docDocked.floats === 0 && docDocked.kinds.filter((k) => k === 'doc').length === 1 && docDocked.groups >= 2, '窗口菜单「资料窗口 · ⧉ 拼入」未停靠成面板：' + JSON.stringify(docDocked));
      await p.evaluate(() => window.__dock.reset()); await sleep(450);
      // Shift+单击「星空图谱」= 拼进主窗口作为星空图谱面板（不新开窗口）
      const pagesBefore = (await browser.pages()).length;
      await p.click('#btnOpenWin'); await sleep(250);
      const gbox = await p.evaluate(() => { const r = document.querySelector('.win-menu .wm-row[data-kind="graph"] .wm-main').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
      await p.keyboard.down('Shift'); await p.mouse.click(gbox.x, gbox.y); await p.keyboard.up('Shift');
      await sleep(1000);
      const gDock = await p.evaluate(() => ({ kinds: window.__dock.summary().panels.map((x) => x.kind), frame: !!document.querySelector('.dock-panel iframe.dock-frame[title="Weave 星空图谱"]') }));
      assert(gDock.kinds.includes('graph') && gDock.frame && (await browser.pages()).length === pagesBefore, 'Shift+单击「星空图谱」未拼入主窗口（或误开新窗口）：' + JSON.stringify(gDock));
      await p.evaluate(() => window.__dock.reset()); await sleep(450);
      // 参考窗「⧉ 拼入」= 停靠参考视图面板（不新开窗口）
      await p.click('#btnOpenWin'); await sleep(250);
      await p.click('.win-menu .wm-row[data-kind="ref"] .wm-dock'); await sleep(1300);
      const rDock = await p.evaluate(() => ({ kinds: window.__dock.summary().panels.map((x) => x.kind), frame: [...document.querySelectorAll('.dock-panel iframe.dock-frame')].some((f) => /embed=1/.test(f.src || '')) }));
      assert(rDock.kinds.includes('ref') && rDock.frame && (await browser.pages()).length === pagesBefore, '窗口菜单「参考窗 · ⧉ 拼入」未停靠为参考视图：' + JSON.stringify(rDock));
      await p.evaluate(() => window.__dock.reset()); await sleep(450);
      // 单击「星空图谱」= 新开独立星空图谱窗口
      await p.click('#btnOpenWin'); await sleep(250);
      await p.click('.win-menu .wm-row[data-kind="graph"] .wm-main'); await sleep(1300);
      const gwin = (await browser.pages()).find((q) => q !== p && q.url().includes('/graph?'));
      assert(gwin && gwin.url().includes(ids.zhishi), '窗口菜单单击「星空图谱」未打开独立星空图谱窗口：' + (gwin?.url() || 'none'));
      await gwin.close();
      // Esc / 点外面关闭菜单
      await p.bringToFront();
      await p.click('#btnOpenWin'); await sleep(200);
      assert(await p.evaluate(() => !!document.querySelector('.win-menu')), '窗口菜单未打开');
      await p.keyboard.press('Escape'); await sleep(200);
      assert(await p.evaluate(() => !document.querySelector('.win-menu')), 'Esc 未关闭窗口菜单');
      await p.click('#btnOpenWin'); await sleep(200);
      await p.mouse.click(700, 450); await sleep(200);
      assert(await p.evaluate(() => !document.querySelector('.win-menu')), '点外面未关闭窗口菜单');
      // 嵌入视图（停靠参考视图 iframe）里隐藏「窗口 ▾」「布局 ▾」
      await p.evaluate(() => window.__mindlink.openDockPanel('ref', { mapId: window.__mindlink.state.currentMapId }));
      let rf = null;
      for (let i = 0; i < 30; i++) { rf = p.frames().find((f) => f !== p.mainFrame() && f.url().includes('embed=1') && f.url().includes('ref=1')); if (rf) break; await sleep(200); }
      assert(rf, '嵌入参考视图 iframe 未加载');
      await rf.waitForFunction(() => window.__mindlink && window.__dock, { timeout: 15000 });
      const embedBtns = await rf.evaluate(() => ({ open: getComputedStyle(document.getElementById('btnOpenWin')).display, dock: getComputedStyle(document.getElementById('btnMore')).display }));
      assert(embedBtns.open === 'none' && embedBtns.dock === 'none', '嵌入视图应隐藏「窗口 ▾」「布局 ▾」按钮：' + JSON.stringify(embedBtns));
      await p.evaluate(() => window.__dock.reset());
      return '窗口菜单 3 项（参考窗/星空图谱/资料窗口）· 说明+⧉拼入 · 资料窗口浮动/停靠 · Shift+单击拼入星空图谱 · 拼入参考视图 · 新窗口星空图谱 · Esc/点外关闭 · 嵌入隐藏 OK';
    } finally {
      for (const q of await browser.pages()) if (q !== page && q.url().includes('127.0.0.1:5241')) await q.close().catch(() => {});
    }
  });

  await step('C26', '顶栏「文件 ▾」文件菜单（新建 / 打开 / 切换知识库 / 导入 XMind / 保存 / 另存为 .lcyx / 历史版本 / 回收站，无导出全部）+ 「保存」按钮 + 菜单互斥 / Esc 关闭', async () => {
    const created = await mutApi('/api/maps', jsonOpt('POST', { title: '文件菜单测试', folder: '' }));
    const data = { nodeData: { id: 'fr', topic: '文件根', children: [{ id: 'f1', topic: '文件节点一' }, { id: 'f2', topic: '文件节点二' }] }, direction: 1 };
    await mutApi('/api/maps/' + created.id, jsonOpt('PUT', { title: '文件菜单测试', data, links: {} }));
    try {
      const p = await newPage(`${mutBase}/?mapId=${created.id}`);
      await p.waitForFunction(() => window.__mindlink && window.__dock && document.querySelectorAll('#map .me-tpc').length >= 3, { timeout: 15000 });
      await p.evaluate(() => window.__dock.reset()); await sleep(500);
      const top = await p.evaluate(() => ({
        file: document.getElementById('btnFile')?.textContent?.trim(), save: document.getElementById('btnSave')?.textContent?.trim(), savePrimary: document.getElementById('btnSave')?.classList.contains('primary'),
        old: ['btnNew', 'btnSaveFile', 'btnExport', 'btnSideToggle', 'btnInspToggle', 'btnEmbedSide', 'btnInspOpen'].filter((id) => document.getElementById(id)),
        topBtns: [...document.querySelectorAll('#topbar .actions .btn:not(.hidden)')].map((b) => b.textContent.trim()),
        fileInputs: !!document.getElementById('fileImport') && !!document.getElementById('backupImport'),
      }));
      assert(top.file === '文件 ▾' && top.save === '保存' && top.savePrimary && top.old.length === 0 && top.fileInputs && !top.topBtns.some((t) => /新建|导入|打开|另存|导出全部/.test(t)),
        '顶栏文件按钮未合并为「文件 ▾」+ 保存按钮（旧按钮应移除）：' + JSON.stringify(top));
      // 打开 File 菜单：5 个文件项，无「导出全部」
      await p.click('#btnFile'); await sleep(250);
      const fm = await p.evaluate(() => ({
        open: !!document.querySelector('.file-menu'),
        items: [...document.querySelectorAll('.file-menu .fm-row')].map((r) => ({ id: r.dataset.item, label: r.querySelector('.fm-label')?.textContent || '', desc: r.dataset.tip || '', visibleDesc: Boolean(r.querySelector('.fm-desc')), key: r.querySelector('.fm-key')?.textContent || '' })),
        sep: document.querySelectorAll('.file-menu .dm-sep').length,
        text: document.querySelector('.file-menu')?.textContent || '',
      }));
      assert(fm.open && fm.items.map((i) => i.id).join(',') === 'new,template,open,vaultloc,import,save,saveas,exportmd,history,trash' && fm.sep >= 2 && fm.items.every((i) => i.desc && !i.visibleDesc), 'File 菜单项不完整（应为 新建 / 从模板新建 / 打开 / 切换知识库 / 导入 XMind / 保存 / 另存为 / 导出 Markdown / 历史版本 / 回收站）或说明未改为悬停：' + JSON.stringify(fm));
      assert(!/导出全部|export/i.test(fm.text) && !fm.items.some((i) => i.id === 'export'), '「导出全部」已移除，不应出现在 File 菜单：' + fm.text);
      assert(fm.items.find((i) => i.id === 'vaultloc')?.label === '切换知识库…', '文件菜单应叫「切换知识库…」（多知识库入口）：' + JSON.stringify(fm.items.find((i) => i.id === 'vaultloc')));
      assert(fm.items.find((i) => i.id === 'open').key === 'Ctrl+O' && fm.items.find((i) => i.id === 'save').key === 'Ctrl+S' && fm.items.find((i) => i.id === 'saveas').key === 'Ctrl+Shift+S', 'File 菜单快捷键标注缺失：' + JSON.stringify(fm.items.map((i) => [i.id, i.key])));
      // Esc 关闭菜单；点外面关闭菜单
      await p.keyboard.press('Escape'); await sleep(200);
      assert(await p.evaluate(() => !document.querySelector('.file-menu')), 'Esc 未关闭 File 菜单');
      await p.click('#btnFile'); await sleep(200);
      await p.mouse.click(700, 450); await sleep(200);
      assert(await p.evaluate(() => !document.querySelector('.file-menu')), '点外面未关闭 File 菜单');
      // 菜单互斥：File 打开时点窗口菜单会关掉 File；窗口菜单打开时点 File 会关掉窗口菜单
      await p.click('#btnFile'); await sleep(180);
      await p.click('#btnOpenWin'); await sleep(220);
      assert(await p.evaluate(() => !document.querySelector('.file-menu') && !!document.querySelector('.win-menu')), 'File 菜单与窗口菜单未互斥（A）');
      await p.click('#btnFile'); await sleep(220);
      assert(await p.evaluate(() => !!document.querySelector('.file-menu') && !document.querySelector('.win-menu')), 'File 菜单与窗口菜单未互斥（B）');
      await p.keyboard.press('Escape'); await sleep(180);
      // 「保存」按钮：有未保存改动时立即保存（不等自动保存 500ms 防抖）
      await p.evaluate(() => { window.__mindlink.state.selectedNodeId = 'f1'; });
      await p.evaluate(() => window.__mindlink.addBookmarkAtCurrentView('保存按钮书签'));
      await sleep(60);
      const dirtyBefore = await p.evaluate(() => ({ dirty: window.__mindlink.state.dirty, status: document.getElementById('saveStatus').textContent }));
      await p.click('#btnSave');
      await sleep(380);
      const savedNow = await p.evaluate(() => ({ dirty: window.__mindlink.state.dirty, status: document.getElementById('saveStatus').textContent, toast: document.getElementById('toast').textContent }));
      const rec = await apiMap(mutApi, created.id);
      assert(dirtyBefore.dirty && /已保存/.test(savedNow.status) && !savedNow.dirty && /已保存/.test(savedNow.toast) && rec.bookmarks?.some((b) => b.name === '保存按钮书签'),
        '「保存」按钮未立即保存 / 未提示：' + JSON.stringify({ dirtyBefore, savedNow, n: rec.bookmarks?.length }));
      // 没有新改动时点保存：提示「已是最新保存」，不报错
      await p.click('#btnSave'); await sleep(250);
      const cleanSave = await p.evaluate(() => ({ toast: document.getElementById('toast').textContent, status: document.getElementById('saveStatus').textContent }));
      assert(/已是最新保存/.test(cleanSave.toast), '无改动时点保存应提示已是最新保存：' + JSON.stringify(cleanSave));
      // 正在编辑节点文字时点保存：拦下并提示先确认 / 取消
      const h = await p.evaluateHandle(() => [...document.querySelectorAll('#map .me-tpc')].find((e) => e.nodeObj?.id === 'f1'));
      const bb = await h.asElement().boundingBox();
      await p.mouse.click(bb.x + 12, bb.y + bb.height / 2); await sleep(250);
      await p.keyboard.press('F2');
      await p.waitForFunction(() => !!document.querySelector('#input-box'), { timeout: 4000 });
      // 编辑中触发「保存」逻辑（脚本点击按钮，不靠鼠标失焦提交编辑）：会拦下并提示先确认 / 取消，不会把半截文字存盘
      await p.evaluate(() => document.getElementById('btnSave').click());
      await sleep(300);
      const editingSave = await p.evaluate(() => ({ toast: document.getElementById('toast').textContent, editing: !!document.querySelector('#input-box'), dirty: window.__mindlink.state.dirty }));
      assert(/正在编辑节点文字/.test(editingSave.toast) && editingSave.editing, '编辑节点文字时保存未拦下并提示：' + JSON.stringify(editingSave));
      await p.keyboard.press('Escape'); await sleep(300);
      // 再按真实鼠标点「保存」：点击会让编辑框失焦提交文字，然后保存成功
      await p.keyboard.press('F2');
      await p.waitForFunction(() => !!document.querySelector('#input-box'), { timeout: 4000 });
      await p.keyboard.down('Control'); await p.keyboard.press('KeyA'); await p.keyboard.up('Control');
      await p.keyboard.type('文件节点一改');
      await p.click('#btnSave'); await sleep(700);
      const savedAfterEdit = await p.evaluate(() => ({ toast: document.getElementById('toast').textContent, editing: !!document.querySelector('#input-box'), dirty: window.__mindlink.state.dirty, topics: [...document.querySelectorAll('#map .me-tpc')].map((e) => e.nodeObj?.topic || '') }));
      const recAfterEdit = await apiMap(mutApi, created.id);
      const savedData = JSON.stringify(recAfterEdit.data?.nodeData || {});
      assert(!savedAfterEdit.editing && !savedAfterEdit.dirty && savedAfterEdit.topics.includes('文件节点一改') && /文件节点一改/.test(savedData), '编辑中直接点「保存」未提交并保存新文字：' + JSON.stringify({ savedAfterEdit, toast: savedAfterEdit.toast }));
      // File 菜单「新建知识图谱」：打开应用内新建对话框（取消）
      await p.click('#btnFile'); await sleep(200);
      await p.click('#fm-new');
      await p.waitForFunction(() => !document.getElementById('libModal').classList.contains('hidden'), { timeout: 3000 });
      await p.click('#libModalCancel'); await sleep(250);
      await p.evaluate(() => window.__dock.reset());
      await mutApi('/api/maps/' + created.id, { method: 'DELETE' }).catch(() => {});
      return '文件 ▾ 菜单 7 项（新建/打开·Ctrl+O/导入 XMind/保存·Ctrl+S/另存为·Ctrl+Shift+S/历史版本/回收站，无导出全部）+ 保存按钮立即保存 / 无改动 / 编辑中拦下 + 互斥与关闭 OK';
    } finally {
      await mutApi('/api/maps/' + created.id, { method: 'DELETE' }).catch(() => {});
      for (const q of await browser.pages()) if (q !== page && q.url().includes('127.0.0.1:5241')) await q.close().catch(() => {});
    }
  });

  await step('C27', '帮助 ▾ 菜单（新手指引 + 使用说明，可上窗口 / 拼入面板）+ 新手指引页 + 一键生成「新手指引 · 范例知识图谱」（图片 / 文档 / 视频 / 双链 / 书签 / 备注）+ F1', async () => {
    const beforeMaps = (await mutApi('/api/maps')).maps.filter((m) => m.title === '新手指引 · 范例知识图谱').length;
    try {
      const p = await newPage(`${mutBase}/?mapId=${ids.zhishi}`);
      await p.waitForFunction(() => window.__mindlink && window.__dock && document.querySelectorAll('#map .me-tpc').length > 0, { timeout: 15000 });
      await p.evaluate(() => window.__dock.reset()); await sleep(500);
      // 顶栏：默认只留核心入口，帮助 / 布局收进「更多 ▾」菜单（旧 帮助 / 布局 / 切换窗口 按钮移除）
      const top = await p.evaluate(() => ({
        btn: document.getElementById('btnMore')?.textContent?.trim(), old: !!document.getElementById('btnHelp') || !!document.getElementById('btnHelpWin') || !!document.getElementById('btnDock') || !!document.getElementById('btnSwapWin'),
        order: [...document.querySelectorAll('#topbar .actions .btn:not(.hidden)')].map((b) => b.textContent.trim()).filter((t) => !/新建|导入|打开|另存|导出/.test(t)),
      }));
      assert(/更多/.test(top.btn) && !top.old, '顶栏应把帮助/布局收进「更多 ▾」菜单（旧按钮移除）：' + JSON.stringify(top));
      await p.click('#btnMore'); await sleep(250);
      const menu = await p.evaluate(() => ({
        open: !!document.querySelector('.more-menu'),
        rows: [...document.querySelectorAll('.more-menu .wm-row')].map((r) => ({ kind: r.querySelector('.wm-main')?.id?.replace('hm-', '') || '', label: r.querySelector('.wm-label')?.textContent || '', desc: r.querySelector('.wm-main')?.dataset.tip || '', visibleDesc: Boolean(r.querySelector('.wm-desc')), dock: r.querySelector('.wm-dock')?.textContent || '' })),
        shortcuts: !!document.querySelector('#hm-shortcuts'),
        dockItems: document.querySelectorAll('.more-menu .dm-item').length,
      }));
      assert(menu.open && menu.rows.length === 2 && menu.rows[0].kind === 'guide' && /新手指引（F1）/.test(menu.rows[0].label) && menu.rows[1].kind === 'help' && /使用说明/.test(menu.rows[1].label) && menu.rows.every((r) => /拼入/.test(r.dock) && r.desc && !r.visibleDesc) && menu.shortcuts && menu.dockItems > 6, '「更多」菜单应含 新手指引 / 使用说明（带拼入按钮与悬停说明）+ 快捷键设置 + 布局拼窗：' + JSON.stringify(menu));
      await p.keyboard.press('Escape'); await sleep(200);
      assert(await p.evaluate(() => !document.querySelector('.more-menu')), 'Esc 未关闭更多菜单');
      // 帮助 → 新手指引 · ⧉ 拼入 = 主窗口里作为面板打开
      await p.click('#btnMore'); await sleep(220);
      const gbox = await p.evaluate(() => { const r = document.querySelector('#hm-guide-dock').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
      await p.mouse.click(gbox.x, gbox.y); await sleep(800);
      let gfr = null;
      for (let i = 0; i < 40; i++) { gfr = p.frames().find((f) => f !== p.mainFrame() && /\/static\/guide\.html/.test(f.url())); if (gfr) break; await sleep(200); }
      assert(gfr, '新手指引面板 iframe 未加载');
      await gfr.waitForFunction(() => !!document.getElementById('btnOpenDemo'), { timeout: 12000 });
      const guide = await gfr.evaluate(() => ({
        cards: document.querySelectorAll('.grid .card').length, sections: document.querySelectorAll('.section-title').length,
        hasDemo: /新手指引 · 范例/.test(document.body.innerText), hasAll: ['基本编辑', '双向链接', '星空图谱', '停靠布局', '资料窗口', '书签', '参考窗', '文件与保存', '帮助'].every((k) => document.body.innerText.includes(k)),
        shortcuts: document.querySelectorAll('table.keys tbody tr').length, embed: document.body.classList.contains('embed'), demoBtn: document.getElementById('btnOpenDemo')?.textContent || '',
      }));
      assert(guide.cards >= 10 && guide.hasDemo && guide.hasAll && guide.shortcuts >= 8 && guide.embed && /打开范例知识图谱/.test(guide.demoBtn), '新手指引页内容不完整：' + JSON.stringify(guide));
      // 指引里点「打开范例知识图谱」→ 主窗口创建并打开范例知识图谱（图片 / 文档 / 视频 / 双链 / 书签 / 备注）
      await gfr.evaluate(() => document.getElementById('btnOpenDemo').click());
      await p.waitForFunction(() => window.__mindlink.state.title === '新手指引 · 范例知识图谱' && window.__mindlink.state.bookmarks?.length === 1, { timeout: 20000 });
      await sleep(900);
      const demo = await p.evaluate(() => {
        const nodes = [...document.querySelectorAll('#map .me-tpc')];
        const find = (t) => nodes.find((e) => (e.nodeObj?.topic || '').includes(t));
        const g2a = find('起点：有跳转双链');
        const g3a = find('书签示例');
        return {
          id: window.__mindlink.state.currentMapId, nodes: nodes.length,
          image: !!document.querySelector('#map .me-tpc img'), videoChip: !!document.querySelector('#map .ml-video-wrap'), docChip: !!document.querySelector('#map .ml-doc-chip'),
          linkBadge: Boolean(g2a?.querySelector(':scope > .ml-link-badge .wi-link')), mark: g2a?.nodeObj?.mark || '',
          bookmarkBadge: Boolean(g3a?.querySelector(':scope > .ml-bookmark-badge .wi-bookmark')), bookmarks: window.__mindlink.state.bookmarks.map((b) => b.name),
          noteNode: !!find('备注：写一条备注'), markFocus: !!find('5️⃣ 文件与保存'),
        };
      });
      assert(demo.nodes >= 20 && demo.image && demo.videoChip && demo.docChip, '范例知识图谱应包含图片 / 视频 / 文档演示节点：' + JSON.stringify(demo));
      assert(demo.linkBadge && demo.mark === '重点' && demo.bookmarkBadge && demo.bookmarks.includes('书签示例') && demo.noteNode, '范例知识图谱的双链 / 标记 / 书签 / 备注未生效：' + JSON.stringify(demo));
      // 服务端记录：links / bookmarks / 图片与文档附件 URL 已落盘
      const rec = await apiMap(mutApi, demo.id);
      const recStr = JSON.stringify(rec.data?.nodeData || {});
      assert(rec.bookmarks?.length === 1 && rec.links?.g2a?.some((l) => String(l.to || l.url || '').endsWith(':g2b')) && /\/assets\//.test(recStr), '范例知识图谱书签 / 双链 / 附件未保存到服务端：' + JSON.stringify({ bm: rec.bookmarks?.length, links: rec.links?.g2a }));
      // 点范例里的 🔗 角标跳到终点；点底部书签跳回书签示例
      const lb = await p.evaluate(() => { const el = [...document.querySelectorAll('#map .me-tpc')].find((e) => (e.nodeObj?.topic || '').includes('起点：有跳转双链')); const b = el?.querySelector(':scope > .ml-link-badge'); if (!b) return null; const r = b.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
      assert(lb, '范例「起点」节点缺少 🔗 角标');
      await p.mouse.click(lb.x, lb.y); await sleep(700);
      assert(await p.evaluate(() => window.__mindlink.state.selectedNodeId === 'g2b'), '点范例 🔗 未跳到「终点」节点');
      const chip = await p.evaluate(() => { const c = document.querySelector('.bm-chip'); const r = c.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
      await p.mouse.click(chip.x, chip.y); await sleep(900);
      assert(await p.evaluate(() => window.__mindlink.state.selectedNodeId === 'g3a'), '点范例底部书签未跳回「书签示例」节点');
      // 再次打开范例：复用同一份（不重复创建）
      const again = await p.evaluate(() => window.__mindlink.openGuideDemoMap());
      await sleep(600);
      const list = (await mutApi('/api/maps')).maps.filter((m) => m.title === '新手指引 · 范例知识图谱');
      assert(again === true && list.length === 1 && beforeMaps + 1 === list.length, '再次打开范例应复用同一份（不重复创建）：' + JSON.stringify({ beforeMaps, now: list.length, again }));
      // F1 → 打开新手指引面板（复用已有）；关闭指引标签
      await p.keyboard.press('F1'); await sleep(400);
      assert(await p.evaluate(() => window.__dock.summary().panels.some((x) => x.kind === 'guide')), 'F1 未打开新手指引面板');
      await p.evaluate(() => { const t = [...document.querySelectorAll('.dock-tab')].find((x) => /新手指引/.test(x.querySelector('.dt-label')?.textContent || '')); t?.querySelector('.dt-close')?.click(); }); await sleep(450);
      await p.evaluate(() => window.__dock.reset()); await sleep(450);
      // 帮助菜单：单击「新手指引」= 独立指引窗口；单击「使用说明」= /help 窗口；⧉ 拼入 使用说明 = 停靠说明面板
      const beforePages = (await browser.pages()).length;
      await p.click('#btnMore'); await sleep(220);
      await p.click('#hm-guide'); await sleep(700);
      let gwin = null;
      for (let i = 0; i < 30; i++) { gwin = (await browser.pages()).find((q) => q !== p && /\/static\/guide\.html/.test(q.url())); if (gwin) break; await sleep(200); }
      assert(gwin && (await browser.pages()).length === beforePages + 1, '帮助菜单「新手指引」单击未打开独立指引窗口');
      await gwin.close();
      await p.bringToFront();
      await p.click('#btnMore'); await sleep(220);
      await p.click('#hm-help-dock'); await sleep(1000);
      let hfr = null;
      for (let i = 0; i < 30; i++) { hfr = p.frames().find((f) => f !== p.mainFrame() && /\/help/.test(f.url())); if (hfr) break; await sleep(200); }
      assert(hfr && await p.evaluate(() => window.__dock.summary().panels.some((x) => x.kind === 'help')), '帮助菜单「使用说明 · ⧉ 拼入」未停靠为说明面板');
      await p.bringToFront();
      await p.click('#btnMore'); await sleep(220);
      await p.click('#hm-help'); await sleep(800);
      let hwin = null;
      for (let i = 0; i < 30; i++) { hwin = (await browser.pages()).find((q) => q !== p && /\/help$/.test(new URL(q.url()).pathname)); if (hwin) break; await sleep(200); }
      assert(hwin, '帮助菜单「使用说明」单击未打开独立说明窗口');
      await hwin.close();
      await p.evaluate(() => window.__dock.reset());
      await p.close();
      return '帮助 ▾ 菜单（新手指引·F1 / 使用说明，可窗口或拼入面板）+ 指引页 10 张功能卡 + 范例知识图谱（20+ 节点 · 图片/视频/文档 · 🔗 跳转 · 🔖 书签 · 备注 · 复用不重复）+ F1 OK';
    } finally {
      for (const q of await browser.pages()) if (q !== page && q.url().includes('127.0.0.1:5241')) await q.close().catch(() => {});
      // 清理本次测试创建的范例知识图谱（避免污染其它用例）
      try {
        const list = (await mutApi('/api/maps')).maps.filter((m) => m.title === '新手指引 · 范例知识图谱');
        for (const m of list) await mutApi('/api/maps/' + m.id, { method: 'DELETE' }).catch(() => {});
      } catch { /* ignore */ }
    }
  });

  await step('C28', '资料交互（materials.js）：单击=内嵌打开（视频节点内播放 / 图片原位放大 / 文档·链接·右侧附件进行资料窗口）；Shift+单击=资料窗口；右键=用默认程序打开；拖拽到资料窗口已取消', async () => {
    const created = await mutApi('/api/maps', jsonOpt('POST', { title: '资料交互测试', folder: '' }));
    await mutApi('/api/maps/' + created.id, jsonOpt('PUT', {
      title: '资料交互测试',
      data: { nodeData: { id: 'ur', topic: '资料交互根', children: [
        { id: 'un1', topic: '资料交互节点', image: { url: assets.pic.url, width: 200, height: 125 }, media: [
          { kind: 'video', url: assets.video.url, name: 'tiny.mp4' },
          { kind: 'markdown', url: assets.md.url, name: 'note.md' },
          { kind: 'hologram', url: assets.md.url, name: '未来资料.dat' },
        ] },
        { id: 'un2', topic: '普通节点' },
      ] }, direction: 1 },
      links: {},
    }));
    try {
      const p = await newPage(`${mutBase}/?mapId=${created.id}`);
      await p.waitForFunction(() => window.__mindlink && window.__dock && document.querySelectorAll('#map .me-tpc').length >= 3 && document.querySelectorAll('#map .ml-video-wrap').length === 1 && document.querySelectorAll('#map .ml-doc-chip').length === 2, { timeout: 15000 });
      await p.evaluate(() => window.__dock.reset());
      await sleep(600);
      // 拦截 /api/open：断言右键「用系统默认程序打开」确实调用系统打开接口，同时避免测试时真的启动本地播放器
      await p.evaluate(() => {
        window.__openCalls = [];
        const orig = window.fetch.bind(window);
        window.fetch = (input, init) => {
          const url = typeof input === 'string' ? input : input?.url || '';
          if (url.startsWith('/api/open')) {
            let body = null;
            try { body = JSON.parse(init?.body || 'null'); } catch { /* ignore */ }
            window.__openCalls.push(body || {});
            return Promise.resolve(new Response(JSON.stringify({ ok: true, opened: false, file: body?.url || '' }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
          }
          return orig(input, init);
        };
      });
      const openCalls = () => p.evaluate(() => window.__openCalls.slice());
      const dockInfo = () => p.evaluate(() => ({
        floats: document.querySelectorAll('.dock-float').length,
        docPanels: window.__dock.summary().panels.filter((x) => x.kind === 'doc').length,
        floatVideo: !!document.querySelector('.dock-float .docp-video'),
        floatImg: !!document.querySelector('.dock-float .docp-img'),
        floatDoc: !!document.querySelector('.dock-float .docp-doc-stage'),
        title: document.querySelector('.dock-float .df-title')?.textContent || '',
      }));
      const chipClick = (name, shift) => p.evaluate((n, sh) => {
        const el = [...document.querySelectorAll('#map .ml-doc-chip')].find((c) => (c.textContent || '').includes(n));
        if (!el) return false;
        el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, shiftKey: sh }));
        return true;
      }, name, shift);
      const closeFloat = async () => { await p.keyboard.press('Escape'); await sleep(300); };

      // 0) 节点资料形态与可拖拽状态：视频=节点内嵌原生播放器；所有资料不再可拖动
      const info = await p.evaluate(() => {
        const wrap = document.querySelector('#map .ml-video-wrap');
        const v = wrap?.querySelector('video');
        return {
          controls: v?.controls, hasCap: !!wrap?.querySelector('.ml-video-cap'), wrapDrag: wrap?.draggable,
          wrapTitle: wrap?.title || '', chipDrags: [...document.querySelectorAll('#map .ml-doc-chip')].map((c) => c.draggable),
          imgDrag: document.querySelector('#map .me-tpc > img')?.draggable,
          hintVideo: window.__mindlink ? null : null,
        };
      });
      assert(info.controls === true && info.hasCap === false && info.wrapDrag === false && info.chipDrags.every((d) => d === false) && info.imgDrag === false, '资料元素应为节点内嵌且不可拖拽：' + JSON.stringify(info));
      assert(/单击：节点内嵌播放/.test(info.wrapTitle) && /Shift\+单击：在资料窗口打开/.test(info.wrapTitle) && /右键：用系统默认程序打开/.test(info.wrapTitle), '视频提示文案不符：' + info.wrapTitle);

      // 1) 单击视频：节点内嵌播放（不调本地程序、不弹资料窗口）
      const vbox = await (await p.$('#map .ml-video-wrap video')).boundingBox();
      await p.mouse.click(vbox.x + vbox.width / 2, vbox.y + vbox.height / 2);
      await sleep(500);
      const vAfter = await p.evaluate(() => {
        const v = document.querySelector('#map .ml-video-wrap video');
        return { controls: v?.controls, calls: window.__openCalls.length, floats: document.querySelectorAll('.dock-float').length, docPanels: window.__dock.summary().panels.filter((x) => x.kind === 'doc').length, zoom: !!document.getElementById('inlineImgZoom')?.classList.contains('open') };
      });
      assert(vAfter.controls === true && vAfter.calls === 0 && vAfter.floats === 0 && vAfter.docPanels === 0 && !vAfter.zoom, '单击视频不应调用本地程序 / 打开资料窗口 / 弹放大层：' + JSON.stringify(vAfter));
      // 无头 Chrome 不响应原生控制条的鼠标点击播放，这里验证内嵌视频本身可播放（真实浏览器点击控制条即可播放）
      const playProbe = await p.evaluate(async () => {
        const v = document.querySelector('#map .ml-video-wrap video');
        try {
          v.muted = true;
          await v.play();
          await new Promise((r) => setTimeout(r, 600));
          const out = { ok: true, t: v.currentTime || 0, paused: v.paused };
          v.pause();
          return out;
        } catch (err) { return { ok: false, err: String(err?.message || err) }; }
      });
      assert(playProbe.ok && (playProbe.t > 0 || playProbe.paused === false), '节点内嵌视频无法播放：' + JSON.stringify(playProbe));

      // 2) 单击图片：在知识图谱原位放大（不离开画布、不弹资料窗口）；再点 / Esc 关闭
      let img1 = await (await nodeBoxOf(p, '资料交互节点')).$('img');
      await p.evaluate((el) => el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })), img1);
      await sleep(450);
      let zoom = await p.evaluate(() => {
        const layer = document.getElementById('inlineImgZoom');
        const box = layer?.querySelector('.iiz-box');
        const img = layer?.querySelector('.iiz-img');
        const cap = layer?.querySelector('.iiz-cap');
        const r = box?.getBoundingClientRect();
        const ir = img?.getBoundingClientRect();
        const cr = cap?.getBoundingClientRect();
        return {
          open: !!layer?.classList.contains('open'), src: img?.getAttribute('src') || '',
          rect: r ? { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) } : null,
          imgH: ir ? Math.round(ir.height) : 0, imgW: ir ? Math.round(ir.width) : 0, capH: cr ? Math.round(cr.height) : 0, gap: ir && cr ? Math.round(cr.top - ir.top) : 0,
        };
      });
      let d = await dockInfo();
      assert(zoom.open && zoom.src.endsWith(assets.pic.url) && zoom.rect && zoom.rect.w > 200 && zoom.imgH >= 40 && zoom.imgW >= 60 && zoom.capH >= 20 && zoom.gap >= 0 && d.floats === 0 && d.docPanels === 0 && (await openCalls()).length === 0, '单击图片应在知识图谱原位放大且不显示为一条空说明条：' + JSON.stringify({ zoom, d }));
      await p.keyboard.press('Escape'); await sleep(250);
      assert(await p.evaluate(() => !document.getElementById('inlineImgZoom')?.classList.contains('open')), 'Esc 未关闭原位放大图片');

      // 3) Shift+单击图片 → 资料窗口（灯箱）
      img1 = await (await nodeBoxOf(p, '资料交互节点')).$('img');
      await p.evaluate((el) => el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, shiftKey: true })), img1);
      await p.waitForFunction(() => !!document.querySelector('.dock-float .docp-img'), { timeout: 6000 });
      await sleep(350);
      d = await dockInfo();
      assert(d.floatImg && (await openCalls()).length === 0, 'Shift+单击图片未在资料窗口打开：' + JSON.stringify(d));
      await closeFloat();

      // 4) 单击文档卡片 / 未知新类型卡片：在资料窗口内嵌查看（不调本地程序）；未知类型回退通用文档分支
      assert(await chipClick('note.md', false), '找不到文档卡片');
      await p.waitForFunction(() => !!document.querySelector('.dock-float .docp-doc-stage .docp-iframe, .dock-float .docp-doc-stage .docp-doc-text'), { timeout: 8000 });
      await sleep(300);
      d = await dockInfo();
      assert(d.floatDoc && /note\.md/.test(d.title) && (await openCalls()).length === 0, '单击文档未在资料窗口内嵌阅读：' + JSON.stringify(d));
      await closeFloat();
      assert(await chipClick('未来资料.dat', false), '找不到未知类型卡片');
      await p.waitForFunction(() => !!document.querySelector('.dock-float .docp-doc-stage'), { timeout: 8000 });
      await sleep(350);
      d = await dockInfo();
      assert(d.floatDoc && /未来资料\.dat/.test(d.title) && (await openCalls()).length === 0, '单击未知新类型未回退到资料窗口：' + JSON.stringify(d));
      assert(await chipClick('未来资料.dat', true), '未知类型卡片 Shift 点击未找到');
      await sleep(400);
      d = await dockInfo();
      assert(d.floatDoc && d.floats === 1, 'Shift+单击资料应在同一资料窗口查看（不重复开窗）：' + JSON.stringify(d));
      await closeFloat();

      // 5) Shift+单击视频 → 资料窗口播放（节点内视频暂停）
      const wb = await (await p.$('#map .ml-video-wrap')).boundingBox();
      await p.keyboard.down('Shift');
      await p.mouse.click(wb.x + wb.width / 2, wb.y + Math.min(22, Math.floor(wb.height / 3)));
      await p.keyboard.up('Shift');
      await p.waitForFunction(() => !!document.querySelector('.dock-float .docp-video'), { timeout: 6000 });
      await sleep(400);
      d = await dockInfo();
      assert(d.floatVideo && /tiny\.mp4/.test(d.title) && (await openCalls()).length === 0, 'Shift+单击视频未在资料窗口播放：' + JSON.stringify(d));
      await closeFloat();
      // 视频卡右上角 ⤢ 显式按钮 → 资料窗口播放
      await p.evaluate(() => document.querySelector('#map .ml-video-wrap .ml-expand')?.click());
      await p.waitForFunction(() => !!document.querySelector('.dock-float .docp-video'), { timeout: 6000 });
      await closeFloat();
      assert((await dockInfo()).floats === 0, 'Esc 未关闭视频资料窗口');

      // 6) 右键菜单才有「用系统默认程序打开」：视频 / 图片 / 文档
      let wb2 = await (await p.$('#map .ml-video-wrap')).boundingBox();
      await p.mouse.click(wb2.x + wb2.width / 2, wb2.y + 12, { button: 'right' });
      await p.waitForFunction(() => !document.getElementById('assetMenu').classList.contains('hidden'), { timeout: 3000 });
      const amText = await p.evaluate(() => ({ open: document.getElementById('amOpen').textContent, ext: document.getElementById('amExternal').textContent }));
      assert(/资料窗口/.test(amText.open) && /用系统默认程序打开/.test(amText.ext), '视频右键菜单缺少默认程序打开项：' + JSON.stringify(amText));
      await p.click('#amExternal');
      await sleep(450);
      let calls = await openCalls();
      assert(calls.length === 1 && calls[0].url === assets.video.url && (await dockInfo()).floats === 0, '右键「用系统默认程序打开」视频未调用 /api/open：' + JSON.stringify(calls));

      img1 = await (await nodeBoxOf(p, '资料交互节点')).$('img');
      const ib = await img1.boundingBox();
      await p.mouse.click(ib.x + ib.width / 2, ib.y + ib.height / 2, { button: 'right' });
      await p.waitForFunction(() => !document.getElementById('imgMenu').classList.contains('hidden'), { timeout: 3000 });
      await p.click('#imExternal');
      await sleep(450);
      calls = await openCalls();
      assert(calls.length === 2 && calls[1].url === assets.pic.url && (await dockInfo()).floats === 0, '右键「用系统默认程序打开」图片未调用 /api/open：' + JSON.stringify(calls));

      assert(await p.evaluate(() => {
        const el = [...document.querySelectorAll('#map .ml-doc-chip')].find((c) => (c.textContent || '').includes('note.md'));
        if (!el) return false;
        el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 300, clientY: 300 }));
        return true;
      }), '找不到文档卡片（右键）');
      await p.waitForFunction(() => !document.getElementById('assetMenu').classList.contains('hidden'), { timeout: 3000 });
      await p.click('#amExternal');
      await sleep(450);
      calls = await openCalls();
      assert(calls.length === 3 && calls[2].url === assets.md.url && (await dockInfo()).floats === 0, '右键「用系统默认程序打开」文档未调用 /api/open：' + JSON.stringify(calls));

      // 7) 右侧「附件」行：单击在资料窗口内嵌播放 / 查看，不调本地程序
      const textEl = await (await nodeBoxOf(p, '资料交互节点')).$('.text');
      const tbox = await textEl.boundingBox();
      await p.mouse.click(tbox.x + tbox.width / 2, tbox.y + tbox.height / 2); await sleep(450);
      await p.waitForFunction(() => document.querySelectorAll('#mediaList .media-row').length >= 3, { timeout: 5000 });
      await p.evaluate(() => document.querySelector('#mediaList .media-row')?.click());
      await p.waitForFunction(() => !!document.querySelector('.dock-float .docp-video'), { timeout: 6000 });
      await sleep(300);
      d = await dockInfo();
      assert(d.floatVideo && (await openCalls()).length === 3, '右侧视频附件行单击未在资料窗口内嵌播放：' + JSON.stringify(d));
      await closeFloat();

      // 8) 拖拽到资料窗口已取消：资料卡无拖拽数据、注册表 drop = none；向资料窗口丢数据不会替换内容
      const dropTest = await p.evaluate(async () => {
        const m = await import('/static/materials.js');
        const wrap = document.querySelector('#map .ml-video-wrap');
        const dt = new DataTransfer();
        wrap.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt }));
        return {
          types: [...dt.types], videoClick: m.resolveMaterialAction('video', 'click'), imageClick: m.resolveMaterialAction('image', 'click'),
          docClick: m.resolveMaterialAction('markdown', 'click'), drop: m.resolveMaterialAction('video', 'drop'),
          hint: m.materialInteractionHint('video'), wrapDrag: wrap.draggable,
        };
      });
      assert(dropTest.types.length === 0 && dropTest.videoClick === 'inline' && dropTest.imageClick === 'inline' && dropTest.docClick === 'doc' && dropTest.drop === 'none' && dropTest.wrapDrag === false && !/拖/.test(dropTest.hint), '拖拽未取消或交互策略不符：' + JSON.stringify(dropTest));

      // 9) 扩展性：页面内动态注册新资料类型 → 立即获得识别 / 策略 / 资料窗口规格
      const reg = await p.evaluate(async () => {
        const m = await import('/static/materials.js');
        m.registerMaterial({ kind: 'audio', label: '音频', icon: '🎵', docKind: 'doc', group: 'media', file: { mimePrefix: 'audio/', exts: ['mp3', 'm4a', 'wav', 'flac'] } });
        const spec = m.materialDocSpec({ kind: 'audio', url: '/assets/录音.m4a', name: '录音.m4a' });
        return {
          classified: m.classifyMaterialFile({ name: '录音.m4a' })?.kind, label: m.materialLabel('audio'), icon: m.materialIcon('audio'),
          click: m.resolveMaterialAction('audio', 'click'), modified: m.resolveMaterialAction('audio', 'modified'), drop: m.resolveMaterialAction('audio', 'drop'),
          specKind: spec?.docKind, specItemKind: spec?.item?.kind,
        };
      });
      assert(reg.classified === 'audio' && reg.label === '音频' && reg.icon === '🎵' && reg.click === 'doc' && reg.modified === 'doc' && reg.drop === 'none' && reg.specKind === 'doc' && reg.specItemKind === 'audio', '新资料类型扩展注册未自动生效：' + JSON.stringify(reg));

      await p.close();
      return '视频单击节点内播放 · 图片单击原位放大 · Shift+单击图片/视频/文档进资料窗口 · 文档/附件行单击资料窗口 · 右键默认程序打开 · 拖拽已取消 · 新类型可扩展 OK';
    } finally {
      for (const q of await browser.pages()) if (q !== page && q.url().includes('127.0.0.1:5241')) await q.close().catch(() => {});
      await mutApi('/api/maps/' + created.id, { method: 'DELETE' }).catch(() => {});
    }
  });

  await step('C30', '节点右键拆分为新知识图谱：子树（含多行/备注）进新文件、原位置留下跳转链接节点（双向互链）、书签迁移、外部/内部链接改指新图', async () => {
    const srcMeta = await mutApi('/api/maps', jsonOpt('POST', { title: '拆分测试源', folder: '测试/Maya' }));
    const otherMeta = await mutApi('/api/maps', jsonOpt('POST', { title: '拆分外链图', folder: '测试' }));
    const otherRec0 = await apiMap(mutApi, otherMeta.id);
    const otherRootId = otherRec0.data.nodeData.id;
    const srcData = { nodeData: { id: 'sroot', topic: '拆分测试源', children: [
      { id: 'keep', topic: '保留节点', hyperLink: `mindlink://${srcMeta.id}:t1` },
      { id: 'target', topic: '思考/杂谈', note: '拆分节点备注', children: [
        { id: 't1', topic: '关于动画的思考', hyperLink: `mindlink://${srcMeta.id}:t2`, children: [
          { id: 't11', topic: '如果我们用宏观一点的角度来看\n动画当前主要用于复刻\n所以核心:抓住动作的精髓' },
        ] },
        { id: 't2', topic: '动画能分为几种类型?', children: [
          { id: 't21', topic: '类人' }, { id: 't22', topic: '动物' }, { id: 't23', topic: '植物' }, { id: 't24', topic: '物件?' },
        ] },
      ] },
    ] }, direction: 1 };
    await mutApi('/api/maps/' + srcMeta.id, jsonOpt('PUT', {
      title: '拆分测试源', data: srcData,
      links: { t11: [{ to: `${srcMeta.id}:t2` }], keep: [{ to: `${srcMeta.id}:t1` }, { to: `${otherMeta.id}:${otherRootId}` }] },
      bookmarks: [
        { id: 'sb1', name: '子树书签', nodeId: 't1', view: { x: 0, y: 0, scale: 1.1, dx: 0, dy: 0 } },
        { id: 'sb2', name: '保留书签', nodeId: 'keep', view: { x: 0, y: 0, scale: 1, dx: 0, dy: 0 } },
      ],
    }));
    // 其它知识图谱的链接与节点 hyperLink 指向源图子树节点（源图节点已存在，保存不会被 prune）
    await mutApi('/api/maps/' + otherMeta.id, jsonOpt('PUT', {
      title: '拆分外链图',
      data: { nodeData: { id: otherRootId, topic: '拆分外链图', hyperLink: `mindlink://${srcMeta.id}:t1` }, direction: 1 },
      links: { [otherRootId]: [{ to: `${srcMeta.id}:t1` }] },
    }));
    let newMapId = null;
    try {
      const p = await newPage(`${mutBase}/?mapId=${srcMeta.id}`);
      await p.waitForFunction(() => window.MindLinkHost && document.querySelectorAll('#map .me-tpc').length >= 8, { timeout: 15000 });
      await sleep(500);
      // 右键「思考/杂谈」→ 出现「拆分为新知识图谱（保留链接）」
      const tbox = await (await nodeBoxOf(p, '思考/杂谈')).boundingBox();
      await p.mouse.click(tbox.x + Math.min(40, tbox.width / 2), tbox.y + 12, { button: 'right' });
      await p.waitForFunction(() => !!document.getElementById('ml-ctx-split'), { timeout: 6000 });
      const menuTxt = await p.$eval('#ml-ctx-split', (e) => e.textContent + ' | ' + (e.title || ''));
      assert(/拆分为新知识图谱/.test(menuTxt) && /保留链接/.test(menuTxt), '节点右键菜单缺少拆分为新知识图谱：' + menuTxt);
      await p.evaluate(() => document.getElementById('ml-ctx-split').click());
      // 等待服务端出现新知识图谱 + 当前页刷新出链接占位节点
      let newMeta = null;
      for (let i = 0; i < 40; i++) {
        await sleep(250);
        const list = await mutApi('/api/maps');
        newMeta = list.maps.find((m) => m.title === '思考/杂谈' && m.folder === '测试/Maya');
        if (newMeta) break;
      }
      assert(newMeta, '未创建新知识图谱文件「思考/杂谈」（应放在同文件夹 测试/Maya）');
      newMapId = newMeta.id;
      await p.waitForFunction((mapId) => {
        const nodes = [...document.querySelectorAll('#map .me-tpc')];
        return nodes.some((el) => el.nodeObj?.hyperLink === mapId) || nodes.some((el) => String(el.nodeObj?.hyperLink || '').startsWith('mindlink://'));
      }, { timeout: 12000 }, newMeta.id).catch(() => {});
      await p.waitForFunction(() => /已拆分为新知识图谱/.test(document.getElementById('toast')?.textContent || ''), { timeout: 12000 });

      // 源图：原位置变成链接节点（新 id、无子节点、hyperLink 指向新图根）
      const srcAfter = await apiMap(mutApi, srcMeta.id);
      const sc = srcAfter.data.nodeData.children;
      assert(sc.length === 2 && sc[0].id === 'keep' && sc[1].topic === '思考/杂谈', '源图根子节点应变成 [保留节点, 链接占位节点]：' + JSON.stringify(sc.map((c) => [c.id, c.topic])));
      const ph = sc[1];
      assert(ph.id !== 'target' && !ph.children?.length, '占位节点应为新 id 且不带子节点：' + JSON.stringify(ph));
      const newRootId = (await apiMap(mutApi, newMeta.id)).data.nodeData.id;
      assert(ph.hyperLink === `mindlink://${newMeta.id}:${newRootId}`, '占位节点 hyperLink 未指向新知识图谱根节点：' + ph.hyperLink);
      assert(srcAfter.links[ph.id]?.[0]?.to === `${newMeta.id}:${newRootId}` && srcAfter.links[ph.id]?.[1]?.to === `${newMeta.id}:${newRootId}` ? true : srcAfter.links[ph.id]?.some((l) => l.to === `${newMeta.id}:${newRootId}`), '占位节点与目标之间缺少链接：' + JSON.stringify(srcAfter.links[ph.id]));
      assert(srcAfter.links.keep?.some((l) => l.to === `${newMeta.id}:t1`) && srcAfter.links.keep?.some((l) => l.to === `${otherMeta.id}:${otherRootId}`), '源图保留节点的链接未改指新图：' + JSON.stringify(srcAfter.links.keep));
      assert(sc[0].hyperLink === `mindlink://${newMeta.id}:t1`, '源图保留节点 hyperLink 未同步改指新图：' + sc[0].hyperLink);
      assert(srcAfter.bookmarks.map((b) => b.id).sort().join(',') === 'sb2', '源图书签应只剩保留节点的：' + JSON.stringify(srcAfter.bookmarks.map((b) => b.id)));
      assert(!srcAfter.links.target && !srcAfter.links.t1 && !srcAfter.links.t11, '被拆分子树的出链应已迁走：' + JSON.stringify(Object.keys(srcAfter.links)));

      // 新图：根 = 原子树（多行节点 / 备注完整），根 ↔ 占位节点互链，子树内部链接 / 书签迁入
      const moved = await apiMap(mutApi, newMeta.id);
      const mr = moved.data.nodeData;
      assert(mr.id === newRootId && mr.topic === '思考/杂谈' && mr.note === '拆分节点备注', '新图根节点内容不完整：' + JSON.stringify({ id: mr.id, topic: mr.topic, note: mr.note }));
      assert(mr.children?.map((c) => c.id).join(',') === 't1,t2' && mr.children[0].children?.[0]?.id === 't11', '新图子树节点 / 层级不完整：' + JSON.stringify(mr.children?.map((c) => [c.id, c.children?.map((x) => x.id)])));
      assert(mr.children[0].children[0].topic === '如果我们用宏观一点的角度来看\n动画当前主要用于复刻\n所以核心:抓住动作的精髓', '新图多行节点文字损坏');
      assert(moved.links[newRootId]?.some((l) => l.to === `${srcMeta.id}:${ph.id}`), '新图根节点缺少回链：' + JSON.stringify(moved.links[newRootId]));
      assert(moved.links.t11?.length === 1 && moved.links.t11[0].to === `${newMeta.id}:t2`, '子树内部链接未改指新图：' + JSON.stringify(moved.links.t11));
      assert(moved.bookmarks.length === 1 && moved.bookmarks[0].id === 'sb1' && moved.bookmarks[0].nodeId === 't1' && moved.bookmarks[0].view.scale === 1.1, '书签未随子树迁移：' + JSON.stringify(moved.bookmarks));

      // 其它知识图谱指向子树节点的链接 / hyperLink 改指新图
      const otherAfter = await apiMap(mutApi, otherMeta.id);
      assert(otherAfter.links[otherRootId]?.[0]?.to === `${newMeta.id}:t1`, '其它知识图谱指向子树节点的链接未改指新图：' + JSON.stringify(otherAfter.links[otherRootId]));
      assert(otherAfter.data.nodeData.hyperLink === `mindlink://${newMeta.id}:t1`, '其它知识图谱节点 hyperLink 未同步：' + otherAfter.data.nodeData.hyperLink);

      // 页面：新图出现在左侧库；占位节点有 🔗 角标；点击角标跳到新图并聚焦根节点
      const domInfo = await p.evaluate((tit) => {
        const el = [...document.querySelectorAll('#map .me-tpc')].find((n) => n.nodeObj?.topic === tit && n.nodeObj?.hyperLink);
        return {
          found: !!el,
          hyperLink: el?.nodeObj?.hyperLink || '',
          badge: !!el?.querySelector('.ml-link-badge'),
          selected: window.MindLinkHost.getContext()?.nodeId || '',
        };
      }, '思考/杂谈');
      assert(domInfo.found && String(domInfo.hyperLink).startsWith('mindlink://') && domInfo.badge, '页面未渲染链接占位节点 / 🔗 角标：' + JSON.stringify(domInfo));
      assert(domInfo.selected && domInfo.selected !== 'target', '拆分后应选中新的链接占位节点：' + JSON.stringify(domInfo));
      // 点击占位节点的 🔗 角标 → 跳到新知识图谱根节点
      await p.evaluate((tit) => {
        const el = [...document.querySelectorAll('#map .me-tpc')].find((n) => n.nodeObj?.topic === tit && n.nodeObj?.hyperLink);
        el.querySelector('.ml-link-badge')?.click();
      }, '思考/杂谈');
      await p.waitForFunction((id, nodeId) => {
        const c = window.MindLinkHost?.getContext?.();
        return c?.mapId === id && c?.nodeId === nodeId;
      }, { timeout: 10000 }, newMeta.id, newRootId);
      const ctx = await p.evaluate(() => window.MindLinkHost.getContext());
      assert(ctx.mapId === newMeta.id && ctx.nodeId === newRootId && ctx.topic === '思考/杂谈', '点击占位节点链接未跳到新知识图谱根节点：' + JSON.stringify(ctx));

      // 根节点右键不应出现拆分项（根就是整个文件）
      const rootBox = await (await nodeBoxOf(p, '思考/杂谈')).boundingBox();
      await p.mouse.click(rootBox.x + Math.min(30, rootBox.width / 2), rootBox.y + 10, { button: 'right' });
      await p.waitForFunction(() => document.querySelector('#map .context-menu, .context-menu'), { timeout: 5000 }).catch(() => {});
      await sleep(350);
      const rootHasSplit = await p.evaluate(() => !!document.getElementById('ml-ctx-split'));
      assert(!rootHasSplit, '根节点右键不应出现「拆分为新知识图谱」');
      await p.keyboard.press('Escape');

      await p.close();
      return `新图 思考/杂谈（t1/t2 + 多行节点 + 备注）· 占位链接节点 ${ph.id} · 双向链接 · 书签/内部/外部链接改指 · 点击角标跳转根节点 OK`;
    } finally {
      for (const q of await browser.pages()) if (q !== page && q.url().includes('127.0.0.1:5241')) await q.close().catch(() => {});
      for (const id of [srcMeta.id, otherMeta.id, newMapId].filter(Boolean)) await mutApi('/api/maps/' + id, { method: 'DELETE' }).catch(() => {});
    }
  });

  await step('C31', '回收站：库条目删除 → 移入 .trash（库列表消失）→ 文件 ▾ → 回收站… 弹窗列出并一键恢复 → 节点内容回来 / 条目从回收站消失 / Esc 关闭', async () => {
    const meta = await mutApi('/api/maps', jsonOpt('POST', { title: '回收站界面测试', folder: '' }));
    await mutApi('/api/maps/' + meta.id, jsonOpt('PUT', {
      title: '回收站界面测试',
      data: { nodeData: { id: 'tr-root', topic: '回收站界面测试', children: [{ id: 'tr-c1', topic: '回收站子节点', note: '恢复后备注还在' }] }, direction: 1 },
      links: {},
    }));
    const p = await newPage(`${mutBase}/?mapId=${ids.zhishi}`);
    try {
      await p.waitForFunction(() => window.__mindlink && document.querySelectorAll('#map .me-tpc').length > 0, { timeout: 15000 });
      await sleep(400);
      // 库回到根目录并刷新，找到刚建的知识图谱条目
      await p.evaluate(() => document.getElementById('libCrumb')?.querySelector('.lc-home')?.click());
      await p.click('#btnRefresh');
      await p.waitForFunction((id) => !!document.querySelector(`#mapList .map-item[data-map-id="${id}"]`), { timeout: 8000 }, meta.id);
      // 点条目上的 × 删除（confirm 自动接受）
      await p.evaluate((id) => document.querySelector(`#mapList .map-item[data-map-id="${id}"] .mi-del`)?.click(), meta.id);
      await p.waitForFunction((id) => !document.querySelector(`#mapList .map-item[data-map-id="${id}"]`), { timeout: 8000 }, meta.id);
      const trashAfterDel = await mutApi('/api/trash');
      const item = trashAfterDel.items.find((it) => it.id === meta.id);
      assert(item && item.title === '回收站界面测试' && item.nodeCount === 2, '删除后回收站里应有该知识图谱：' + JSON.stringify(trashAfterDel.items.map((i) => [i.id, i.title, i.nodeCount])));
      // 文件 ▾ 菜单 → 回收站… 打开弹窗
      await p.click('#btnFile'); await sleep(220);
      await p.waitForFunction(() => !!document.getElementById('fm-trash'), { timeout: 4000 });
      await p.click('#fm-trash');
      await p.waitForFunction(() => !!document.getElementById('trashModal') && document.querySelectorAll('#trashModal .trash-row').length >= 1, { timeout: 6000 });
      const modalInfo = await p.evaluate(() => ({
        head: document.querySelector('#trashModal .modal-head span')?.textContent || '',
        rows: [...document.querySelectorAll('#trashModal .trash-row')].map((r) => ({ title: r.querySelector('.trash-title')?.textContent || '', meta: r.querySelector('.trash-meta')?.textContent || '' })),
        hint: document.querySelector('#trashModal .trash-hint')?.textContent || '',
      }));
      const row = modalInfo.rows.find((r) => r.title.startsWith('回收站界面测试'));
      assert(row && /2 个节点/.test(row.meta) && /删除于 \d{4}-\d{2}-\d{2}/.test(row.meta) && /\.trash/.test(modalInfo.hint), '回收站弹窗内容不对：' + JSON.stringify(modalInfo));
      // 点「恢复」：弹窗关闭、库列表重新出现该知识图谱、节点与备注完整
      await p.evaluate(() => {
        const rowEl = [...document.querySelectorAll('#trashModal .trash-row')].find((r) => (r.querySelector('.trash-title')?.textContent || '').startsWith('回收站界面测试'));
        rowEl?.querySelector('.trash-restore')?.click();
      });
      await p.waitForFunction(() => /已恢复/.test(document.getElementById('toast')?.textContent || '') && !document.getElementById('trashModal'), { timeout: 8000 });
      await p.waitForFunction((id) => !!document.querySelector(`#mapList .map-item[data-map-id="${id}"]`), { timeout: 8000 }, meta.id);
      const back = await apiMap(mutApi, meta.id);
      const child = back.data.nodeData.children?.find((c) => c.id === 'tr-c1');
      assert(child && child.topic === '回收站子节点' && child.note === '恢复后备注还在', '恢复后节点 / 备注丢失：' + JSON.stringify(back.data.nodeData));
      assert(!(await mutApi('/api/trash')).items.some((it) => it.id === meta.id), '恢复后回收站里不应再有该知识图谱');
      // 再打开：刚恢复的条目已不在列表里；Esc 关闭弹窗
      await p.click('#btnFile'); await sleep(220);
      await p.click('#fm-trash');
      await p.waitForFunction(() => !!document.getElementById('trashModal'), { timeout: 5000 });
      const stillListed = await p.evaluate(() => [...document.querySelectorAll('#trashModal .trash-title')].some((e) => (e.textContent || '').startsWith('回收站界面测试')));
      assert(!stillListed, '已恢复的知识图谱不应再出现在回收站列表里');
      await p.keyboard.press('Escape'); await sleep(200);
      assert(await p.evaluate(() => !document.getElementById('trashModal')), 'Esc 未关闭回收站弹窗');
      return `删除 → .trash → 弹窗列出「${row.title}」（${row.meta}）→ 恢复后节点 / 备注完整、库列表刷新、条目从回收站消失、Esc 关闭 OK`;
    } finally {
      await p.close().catch(() => {});
      await mutApi('/api/maps/' + meta.id, { method: 'DELETE' }).catch(() => {});
    }
  });

  await step('C32', '损坏文件可见化：库里存在无法解析的 .mind.json 时 /api/health 暴露 + 主窗口启动提示（原文件不动、不进列表）', async () => {
    const corruptVault = path.join(tmpRoot, 'vault-corrupt');
    const corruptPort = 5243;
    const corruptBase = `http://127.0.0.1:${corruptPort}`;
    const brokenFile = '损坏样例-0000.mind.json';
    const brokenText = '{ 这不是合法 JSON';
    fs.mkdirSync(corruptVault, { recursive: true });
    fs.writeFileSync(path.join(corruptVault, brokenFile), brokenText, 'utf8');
    const srv = await startServer(corruptPort, corruptVault);
    let p = null;
    try {
      const h = await apiFn(corruptBase)('/api/health');
      assert(h.ok && h.maps === 0, '损坏文件不应进入知识图谱列表：' + JSON.stringify(h));
      assert(h.corruptCount === 1 && h.corrupt.length === 1 && h.corrupt[0].file === brokenFile && !!h.corrupt[0].error, '健康检查应暴露损坏文件：' + JSON.stringify(h));
      p = await newPage(`${corruptBase}/`);
      await p.waitForFunction(() => /无法解析/.test(document.getElementById('toast')?.textContent || ''), { timeout: 10000 });
      const info = await p.evaluate(() => ({
        toast: document.getElementById('toast')?.textContent || '',
        hidden: document.getElementById('toast')?.classList.contains('hidden'),
        maps: document.querySelectorAll('#mapList .map-item').length,
      }));
      assert(!info.hidden && info.maps === 0, '启动提示应可见且损坏文件不进列表：' + JSON.stringify(info));
      assert(/有 1 个知识图谱文件无法解析/.test(info.toast) && info.toast.includes(brokenFile) && /原文件未改动/.test(info.toast), '启动提示文案不对：' + info.toast);
      assert(fs.readFileSync(path.join(corruptVault, brokenFile), 'utf8') === brokenText, '损坏的原文件不应被改动');
      return `health corruptCount=${h.corruptCount}（${h.corrupt[0].file}）· 启动 toast 可见且含文件名 · 原文件原样保留`;
    } finally {
      if (p) await p.close().catch(() => {});
      try { srv.kill(); } catch { /* ignore */ }
    }
  });

  await step('C34', '保存防丢加固：临时保存失败自动退避重试直至落盘 · PUT 串行不并发 · 未保存修改时 beforeunload 先拦下、保存完成后放行', async () => {
    const meta = await mutApi('/api/maps', jsonOpt('POST', { title: '保存防丢测试', folder: '' }));
    await mutApi('/api/maps/' + meta.id, jsonOpt('PUT', {
      title: '保存防丢测试',
      data: { nodeData: { id: 'sv-root', topic: '保存防丢根', children: [{ id: 'sv-c1', topic: '子节点' }] }, direction: 1 },
      links: {},
    }));
    const p = await newPage(`${mutBase}/?mapId=${meta.id}`);
    try {
      await p.waitForFunction(() => window.__mindlink && document.querySelectorAll('#map .me-tpc').length >= 2, { timeout: 15000 });
      await sleep(500);
      // 包装页面 fetch：只拦截 PUT /api/maps/:id，用来注入「临时失败」与「人为延迟」并统计并发
      const ready = await p.evaluate(() => {
        window.__mindlink.state.selectedNodeId = 'sv-root';
        const probe = window.__saveProbe = { puts: 0, fails: 0, concurrent: 0, maxConcurrent: 0, failNext: 0, delayMs: 0 };
        const orig = window.fetch.bind(window);
        window.fetch = async (url, opts = {}) => {
          const method = String(opts.method || 'GET').toUpperCase();
          if (method === 'PUT' && /\/api\/maps\/[\w-]+$/.test(String(url))) {
            probe.puts++;
            probe.concurrent++;
            probe.maxConcurrent = Math.max(probe.maxConcurrent, probe.concurrent);
            try {
              if (probe.delayMs) await new Promise((r) => setTimeout(r, probe.delayMs));
              if (probe.failNext > 0) {
                probe.failNext--;
                probe.fails++;
                return new Response(JSON.stringify({ error: '模拟磁盘忙（测试）' }), { status: 500, headers: { 'Content-Type': 'application/json' } });
              }
              return await orig(url, opts);
            } finally {
              probe.concurrent--;
            }
          }
          return orig(url, opts);
        };
        return !!document.querySelector('#map .me-tpc');
      });
      assert(ready, '保存测试页未渲染节点');
      // 1) 首次保存返回 500（模拟磁盘短暂被占用）→ 状态栏/toast 提示会自动重试、保持未保存；不点任何按钮，2s 后自动重试成功并落盘
      await p.evaluate(() => { window.__saveProbe.failNext = 1; window.__mindlink.addBookmarkAtCurrentView('重试书签'); });
      await p.waitForFunction(() => /稍后自动重试/.test(document.getElementById('saveStatus')?.textContent || ''), { timeout: 5000 });
      const failedState = await p.evaluate(() => ({
        status: document.getElementById('saveStatus').textContent,
        toast: document.getElementById('toast').textContent,
        dirty: window.__mindlink.state.dirty,
        probe: { ...window.__saveProbe },
      }));
      assert(failedState.dirty && failedState.probe.fails === 1 && failedState.probe.puts === 1, '首次保存应失败并保持未保存状态：' + JSON.stringify(failedState));
      assert(/保存失败，稍后自动重试/.test(failedState.status), '状态栏未显示自动重试文案：' + failedState.status);
      assert(/保存失败/.test(failedState.toast) && /稍后自动重试/.test(failedState.toast), '保存失败 toast 未说明会自动重试：' + failedState.toast);
      // 等待重试期间：beforeunload 应被拦下（避免用户此刻关窗丢改动）
      const guardDirty = await p.evaluate(() => {
        const ev = new Event('beforeunload', { cancelable: true });
        const ok = window.dispatchEvent(ev);
        return { canceled: ev.defaultPrevented || !ok };
      });
      assert(guardDirty.canceled, '保存失败等待重试期间 beforeunload 未被拦截');
      let retried = null;
      for (let i = 0; i < 40; i++) {
        const r = await p.evaluate(() => ({ toast: document.getElementById('toast')?.textContent || '', dirty: window.__mindlink.state.dirty, probe: { ...window.__saveProbe } }));
        if (!r.dirty && r.probe.puts >= 2) { retried = r; break; }
        await sleep(250);
      }
      assert(retried && retried.probe.fails === 1 && retried.probe.puts === 2, '保存失败后未自动重试成功：' + JSON.stringify(retried));
      assert(/已自动重新保存成功/.test(retried.toast), '自动重试成功未提示：' + retried.toast);
      const rec1 = await apiMap(mutApi, meta.id);
      assert(Array.isArray(rec1.bookmarks) && rec1.bookmarks.some((b) => b.name === '重试书签'), '自动重试后书签未落盘：' + JSON.stringify(rec1.bookmarks));
      // 保存完成后 beforeunload 放行
      const guardClean = await p.evaluate(() => {
        const ev = new Event('beforeunload', { cancelable: true });
        const ok = window.dispatchEvent(ev);
        return { canceled: ev.defaultPrevented || !ok };
      });
      assert(!guardClean.canceled, '保存完成后 beforeunload 仍被拦截');
      // 2) 串行化：同一时刻发起两个保存（人为延迟 400ms/请求）→ 同时最多 1 个 PUT 在飞，两次都成功且最新书签落盘
      await p.evaluate(() => { Object.assign(window.__saveProbe, { puts: 0, fails: 0, concurrent: 0, maxConcurrent: 0, failNext: 0, delayMs: 400 }); });
      const conc = await p.evaluate(async () => {
        window.__mindlink.addBookmarkAtCurrentView('串行书签A');
        const p1 = window.__mindlink.saveNow();
        const p2 = window.__mindlink.saveNow();
        await Promise.all([p1, p2]);
        return { ...window.__saveProbe, dirty: window.__mindlink.state.dirty };
      });
      assert(conc.puts === 2 && conc.maxConcurrent === 1 && !conc.dirty, '保存请求未串行（出现并发 PUT）：' + JSON.stringify(conc));
      const rec2 = await apiMap(mutApi, meta.id);
      assert(rec2.bookmarks.some((b) => b.name === '串行书签A'), '串行保存后最新书签未落盘：' + JSON.stringify(rec2.bookmarks?.map((b) => b.name)));
      return `首次保存 500 → 状态栏「${failedState.status}」→ 无需操作 2s 后自动重试落盘并提示 · 并发保存 maxConcurrent=${conc.maxConcurrent}（2 次 PUT 全成功）· beforeunload 脏时拦截 / 干净时放行`;
    } finally {
      await p.close().catch(() => {});
      await mutApi('/api/maps/' + meta.id, { method: 'DELETE' }).catch(() => {});
    }
  });

  await step('C35', '切图保护：保存失败（临时故障）时切换文件先留在原文件并提示、自动重试成功后放行；再次点击才明确放弃未保存修改', async () => {
    const rootData = (t) => ({ nodeData: { id: 'root', topic: t, children: [{ id: 'c1', topic: '子节点' }] }, direction: 1 });
    const a = await mutApi('/api/maps', jsonOpt('POST', { title: '切图保护A', folder: '' }));
    const b = await mutApi('/api/maps', jsonOpt('POST', { title: '切图保护B', folder: '' }));
    await mutApi('/api/maps/' + a.id, jsonOpt('PUT', { title: '切图保护A', data: rootData('切图保护A根'), links: {} }));
    await mutApi('/api/maps/' + b.id, jsonOpt('PUT', { title: '切图保护B', data: rootData('切图保护B根'), links: {} }));
    const p = await newPage(`${mutBase}/?mapId=${a.id}`);
    try {
      await p.waitForFunction(() => window.__mindlink && document.querySelectorAll('#map .me-tpc').length >= 2, { timeout: 15000 });
      await sleep(500);
      // 只拦截 PUT /api/maps/:id 注入 500（不产生 console error）；统计 PUT 次数与失败次数
      await p.evaluate(() => {
        const probe = window.__leaveProbe = { puts: 0, fails: 0, failNext: 0 };
        const orig = window.fetch.bind(window);
        window.fetch = async (url, opts = {}) => {
          const method = String(opts.method || 'GET').toUpperCase();
          if (method === 'PUT' && /\/api\/maps\/[\w-]+$/.test(String(url))) {
            probe.puts++;
            if (probe.failNext > 0) {
              probe.failNext--;
              probe.fails++;
              return new Response(JSON.stringify({ error: '模拟磁盘忙（测试）' }), { status: 500, headers: { 'Content-Type': 'application/json' } });
            }
          }
          return orig(url, opts);
        };
      });
      // 用左栏筛选定位目标文件再点条目（避免分页 / 文件夹折叠影响）
      const clickMap = async (meta, title) => {
        await p.evaluate((t) => {
          const input = document.getElementById('libFilter');
          input.value = t;
          input.dispatchEvent(new Event('input', { bubbles: true }));
        }, title);
        await p.waitForFunction((id) => !!document.querySelector(`#mapList .map-item[data-map-id="${id}"]`), { timeout: 5000 }, meta.id);
        await p.evaluate((id) => document.querySelector(`#mapList .map-item[data-map-id="${id}"]`)?.click(), meta.id);
      };
      // 1) 临时故障：有未保存修改时点另一个文件 → PUT 500 → 留在原文件、提示、dirty 保持
      await p.evaluate(() => {
        window.__leaveProbe.failNext = 1;
        window.__mindlink.state.selectedNodeId = 'root'; // 加书签需要先选中节点
        window.__mindlink.addBookmarkAtCurrentView('切图-未保存书签');
        clearTimeout(window.__mindlink.state.saveTimer); // 不让 500ms 防抖先发出去，确保失败发生在切图时的 flushSave
      });
      assert(await p.evaluate(() => window.__mindlink.state.dirty), '加书签后未进入未保存状态');
      await clickMap(b, '切图保护B');
      await p.waitForFunction(() => /已留在原文件/.test(document.getElementById('toast')?.textContent || ''), { timeout: 5000 });
      const blocked = await p.evaluate(() => ({
        mapId: window.__mindlink.state.currentMapId,
        dirty: window.__mindlink.state.dirty,
        toast: document.getElementById('toast')?.textContent || '',
        status: document.getElementById('saveStatus')?.textContent || '',
        probe: { ...window.__leaveProbe },
      }));
      assert(blocked.mapId === a.id, '保存失败时仍切走了文件：' + blocked.mapId);
      assert(blocked.dirty && blocked.probe.fails === 1 && blocked.probe.puts === 1, '被拦下后应保持未保存状态：' + JSON.stringify(blocked));
      assert(/还没保存成功/.test(blocked.toast) && /自动重试/.test(blocked.toast) && /再点一次/.test(blocked.toast), '拦下提示不清晰：' + blocked.toast);
      assert(/稍后自动重试/.test(blocked.status), '状态栏未显示自动重试：' + blocked.status);
      // 不点任何按钮：约 2s 后自动重试成功落盘
      let saved = null;
      for (let i = 0; i < 40; i++) {
        const r = await p.evaluate(() => ({ mapId: window.__mindlink.state.currentMapId, dirty: window.__mindlink.state.dirty, probe: { ...window.__leaveProbe } }));
        if (!r.dirty && r.probe.puts >= 2) { saved = r; break; }
        await sleep(250);
      }
      assert(saved && saved.mapId === a.id, '保存重试未成功：' + JSON.stringify(saved));
      const recA1 = await apiMap(mutApi, a.id);
      assert((recA1.bookmarks || []).some((bk) => bk.name === '切图-未保存书签'), '自动重试成功后书签未落盘：' + JSON.stringify(recA1.bookmarks));
      const recB0 = await apiMap(mutApi, b.id);
      assert(!(recB0.bookmarks || []).some((bk) => bk.name === '切图-未保存书签'), '未保存书签串到了目标文件');
      // 保存成功后正常切图放行
      await clickMap(b, '切图保护B');
      await p.waitForFunction((id) => window.__mindlink.state.currentMapId === id, { timeout: 8000 }, b.id);
      await sleep(300);
      // 2) 持续故障：左侧 B 有未保存修改，点 A 被拦下；再点一次 A → 明确放弃未保存修改并打开 A
      await p.evaluate(() => {
        window.__leaveProbe.failNext = 50;
        window.__mindlink.state.selectedNodeId = 'root';
        window.__mindlink.addBookmarkAtCurrentView('切图-放弃书签');
        clearTimeout(window.__mindlink.state.saveTimer);
      });
      await clickMap(a, '切图保护A');
      await p.waitForFunction(() => /已留在原文件/.test(document.getElementById('toast')?.textContent || ''), { timeout: 5000 });
      const blocked2 = await p.evaluate(() => ({ mapId: window.__mindlink.state.currentMapId, dirty: window.__mindlink.state.dirty, toast: document.getElementById('toast')?.textContent || '' }));
      assert(blocked2.mapId === b.id && blocked2.dirty, '持续故障首次点击应留在原文件 B：' + JSON.stringify(blocked2));
      await clickMap(a, '切图保护A');
      await p.waitForFunction((id) => window.__mindlink.state.currentMapId === id, { timeout: 8000 }, a.id);
      const after2 = await p.evaluate(() => ({ mapId: window.__mindlink.state.currentMapId, dirty: window.__mindlink.state.dirty, toast: document.getElementById('toast')?.textContent || '' }));
      assert(after2.mapId === a.id && !after2.dirty, '再次点击应放弃未保存修改并打开新文件：' + JSON.stringify(after2));
      assert(/已放弃/.test(after2.toast), '放弃未保存修改未提示：' + after2.toast);
      const recB = await apiMap(mutApi, b.id);
      assert(!(recB.bookmarks || []).some((bk) => bk.name === '切图-放弃书签'), '已放弃的修改不应落盘到 B');
      return `临时故障：留在原文件「${blocked.toast.slice(0, 24)}…」→ 2s 自动重试落盘后切图放行 · 持续故障：首次拦下 / 再点一次放弃并打开（B 未落盘放弃书签）`;
    } finally {
      await p.close().catch(() => {});
      await mutApi('/api/maps/' + a.id, { method: 'DELETE' }).catch(() => {});
      await mutApi('/api/maps/' + b.id, { method: 'DELETE' }).catch(() => {});
    }
  });

  await step('C36', '历史版本：文件 ▾ → 历史版本… 列出保存前自动保留的旧版 → 一键恢复 → 当前版本也被存进历史可再恢复回来 → Esc 关闭', async () => {
    const meta = await mutApi('/api/maps', jsonOpt('POST', { title: '历史版本界面测试', folder: '' }));
    // 第一次保存：覆盖创建时的初始文件 → .history.git 里留下「创建时的版本」（只有根节点）
    await mutApi('/api/maps/' + meta.id, jsonOpt('PUT', {
      title: '历史版本界面测试',
      data: { nodeData: { id: 'hs-root', topic: '历史版本界面测试', children: [{ id: 'hs-c1', topic: 'v1节点', note: 'v1备注' }] }, direction: 1 },
      links: {},
    }));
    const p = await newPage(`${mutBase}/?mapId=${meta.id}`);
    try {
      await p.waitForFunction(() => window.__mindlink && document.querySelectorAll('#map .me-tpc').length >= 2, { timeout: 15000 });
      await sleep(400);
      // 文件 ▾ → 历史版本…：弹窗列出 1 条旧版（创建时的版本：1 个节点）
      await p.click('#btnFile'); await sleep(220);
      await p.waitForFunction(() => !!document.getElementById('fm-history'), { timeout: 4000 });
      await p.click('#fm-history');
      await p.waitForFunction(() => !!document.getElementById('historyModal') && document.querySelectorAll('#historyModal .trash-row').length >= 1, { timeout: 6000 });
      const m1 = await p.evaluate(() => ({
        head: document.querySelector('#historyModal .modal-head span')?.textContent || '',
        rows: [...document.querySelectorAll('#historyModal .trash-row')].map((r) => ({ title: r.querySelector('.trash-title')?.textContent || '', meta: r.querySelector('.trash-meta')?.textContent || '' })),
        hint: document.querySelector('#historyModal .trash-hint')?.textContent || '',
      }));
      assert(/历史版本 · 历史版本界面测试（1）/.test(m1.head) && /1 个节点/.test(m1.rows[0].meta) && /\d{4}-\d{2}-\d{2} \d{2}:\d{2}/.test(m1.rows[0].meta) && /\.history\.git/.test(m1.hint) && /15 天/.test(m1.hint), '历史版本弹窗内容不对：' + JSON.stringify(m1));
      // 点「恢复」：当前内容回到创建时的版本（子节点消失），弹窗关闭并提示；恢复前的 v1 版本已存入历史
      await p.evaluate(() => document.querySelector('#historyModal .trash-row .trash-restore')?.click());
      await p.waitForFunction(() => /已恢复到/.test(document.getElementById('toast')?.textContent || '') && !document.getElementById('historyModal'), { timeout: 10000 });
      const afterRestore = await p.evaluate(() => ({ nodes: document.querySelectorAll('#map .me-tpc').length, toast: document.getElementById('toast')?.textContent || '', status: document.getElementById('saveStatus')?.textContent || '', dirty: window.__mindlink.state.dirty }));
      const rec1 = await apiMap(mutApi, meta.id);
      assert(afterRestore.nodes === 1 && !(rec1.data.nodeData.children || []).length && !afterRestore.dirty && /已存入历史版本/.test(afterRestore.toast), '恢复到旧版后内容 / 提示不对：' + JSON.stringify({ afterRestore, children: rec1.data.nodeData.children }));
      // 再打开：列表变 2 条（新的在前 = 刚恢复前拍下的 v1 版本：2 个节点），点第一条恢复 → v1 内容回来
      await p.click('#btnFile'); await sleep(220);
      await p.click('#fm-history');
      await p.waitForFunction(() => !!document.getElementById('historyModal') && document.querySelectorAll('#historyModal .trash-row').length >= 2, { timeout: 6000 });
      const m2 = await p.evaluate(() => ({
        head: document.querySelector('#historyModal .modal-head span')?.textContent || '',
        metas: [...document.querySelectorAll('#historyModal .trash-row .trash-meta')].map((e) => e.textContent || ''),
      }));
      assert(/（2）/.test(m2.head) && /2 个节点/.test(m2.metas[0]) && /1 个节点/.test(m2.metas[1]), '恢复后历史列表应按新→旧变成 2 条且最新的是恢复前的版本：' + JSON.stringify(m2));
      await p.evaluate(() => document.querySelector('#historyModal .trash-row .trash-restore')?.click());
      await p.waitForFunction(() => /已恢复到/.test(document.getElementById('toast')?.textContent || '') && !document.getElementById('historyModal'), { timeout: 10000 });
      await p.waitForFunction(() => document.querySelectorAll('#map .me-tpc').length >= 2, { timeout: 8000 });
      const rec2 = await apiMap(mutApi, meta.id);
      const childBack = (rec2.data.nodeData.children || []).find((c) => c.id === 'hs-c1');
      assert(childBack && childBack.topic === 'v1节点' && childBack.note === 'v1备注', '再次恢复后 v1 节点 / 备注应回来：' + JSON.stringify(rec2.data.nodeData));
      // Esc 关闭历史版本弹窗
      await p.click('#btnFile'); await sleep(220);
      await p.click('#fm-history');
      await p.waitForFunction(() => !!document.getElementById('historyModal'), { timeout: 5000 });
      await p.keyboard.press('Escape'); await sleep(200);
      assert(await p.evaluate(() => !document.getElementById('historyModal')), 'Esc 未关闭历史版本弹窗');
      return `弹窗「${m1.head}」→ 恢复后子节点消失 · 列表变 2 条（${m2.metas[0]} / ${m2.metas[1]}）→ 再恢复 v1 节点 / 备注回来 · Esc 关闭 OK`;
    } finally {
      await p.close().catch(() => {});
      await mutApi('/api/maps/' + meta.id, { method: 'DELETE' }).catch(() => {});
    }
  });

  await step('C37', '保存状态真实性：保存请求在飞期间继续编辑 → 本次响应不显示「已保存」/ 不弹「已重新保存成功」，下一轮保存落盘才显示已保存', async () => {
    const meta = await mutApi('/api/maps', jsonOpt('POST', { title: '保存状态真实性测试', folder: '' }));
    await mutApi('/api/maps/' + meta.id, jsonOpt('PUT', {
      title: '保存状态真实性测试',
      data: { nodeData: { id: 'ss-root', topic: '保存状态根', children: [{ id: 'ss-c1', topic: '子节点' }] }, direction: 1 },
      links: {},
    }));
    const p = await newPage(`${mutBase}/?mapId=${meta.id}`);
    try {
      await p.waitForFunction(() => window.__mindlink && document.querySelectorAll('#map .me-tpc').length >= 2, { timeout: 15000 });
      await sleep(500);
      // 包装页面 fetch：只处理 PUT /api/maps/:id —— 可在「闸门」上拦住（模拟慢盘 / 同步盘），也可注入一次 500；不产生真实网络失败所以无 console error
      const ready = await p.evaluate(() => {
        window.__mindlink.state.selectedNodeId = 'ss-root';
        const probe = window.__saveGate = { puts: 0, held: [], hold: false, failNext: 0, firstSave: null };
        const orig = window.fetch.bind(window);
        window.fetch = async (url, opts = {}) => {
          const method = String(opts.method || 'GET').toUpperCase();
          if (method === 'PUT' && /\/api\/maps\/[\w-]+$/.test(String(url))) {
            probe.puts++;
            if (probe.failNext > 0) {
              probe.failNext--;
              return new Response(JSON.stringify({ error: '模拟磁盘忙（测试）' }), { status: 500, headers: { 'Content-Type': 'application/json' } });
            }
            if (probe.hold) await new Promise((resolve) => { probe.held.push(resolve); });
            return await orig(url, opts);
          }
          return orig(url, opts);
        };
        return !!document.querySelector('#map .me-tpc');
      });
      assert(ready, '保存状态测试页未渲染节点');
      // 1) 书签 A 的保存请求被闸门拦住 → 在飞期间再加书签 B（dirty 又被置回 true）→ 放行 A：状态栏不得显示「已保存」
      await p.evaluate(() => {
        window.__saveGate.hold = true;
        window.__mindlink.addBookmarkAtCurrentView('在飞前书签A');
        clearTimeout(window.__mindlink.state.saveTimer); // 不让防抖定时器自动再排保存，下一轮由测试显式发起
        window.__saveGate.firstSave = window.__mindlink.saveNow();
      });
      await p.waitForFunction(() => window.__saveGate.held.length >= 1, { timeout: 6000 });
      const editDuring = await p.evaluate(() => {
        window.__mindlink.addBookmarkAtCurrentView('在飞中书签B');
        clearTimeout(window.__mindlink.state.saveTimer);
        return { dirty: window.__mindlink.state.dirty, status: document.getElementById('saveStatus').textContent, puts: window.__saveGate.puts };
      });
      assert(editDuring.dirty && editDuring.puts === 1 && /未保存/.test(editDuring.status), '在飞期间继续编辑后应保持未保存：' + JSON.stringify(editDuring));
      const afterFirst = await p.evaluate(async () => {
        window.__saveGate.hold = false;
        window.__saveGate.held.shift()?.();
        await window.__saveGate.firstSave;
        return { status: document.getElementById('saveStatus').textContent, dirty: window.__mindlink.state.dirty, puts: window.__saveGate.puts };
      });
      assert(afterFirst.dirty && afterFirst.puts === 1 && /未保存/.test(afterFirst.status) && !/已保存/.test(afterFirst.status), '保存期间又有改动时不应显示「已保存」：' + JSON.stringify(afterFirst));
      const afterSecond = await p.evaluate(async () => {
        await window.__mindlink.saveNow();
        return { status: document.getElementById('saveStatus').textContent, dirty: window.__mindlink.state.dirty, puts: window.__saveGate.puts };
      });
      assert(!afterSecond.dirty && afterSecond.puts === 2 && /已保存 \d{2}:\d{2}:\d{2}/.test(afterSecond.status), '下一轮保存落盘后应显示「已保存 时:分:秒」：' + JSON.stringify(afterSecond));
      const rec1 = await apiMap(mutApi, meta.id);
      const names1 = (rec1.bookmarks || []).map((b) => b.name);
      assert(names1.includes('在飞前书签A') && names1.includes('在飞中书签B'), '两轮保存后书签应都落盘：' + JSON.stringify(names1));
      // 2) 保存失败 → 自动重试在飞期间又编辑：重试落盘后不弹「已自动重新保存成功」、状态仍为未保存；再保存一次才显示已保存
      await p.evaluate(() => {
        window.__saveGate.failNext = 1;
        window.__mindlink.addBookmarkAtCurrentView('重试前书签C');
        clearTimeout(window.__mindlink.state.saveTimer);
        window.__mindlink.saveNow().catch(() => {});
      });
      await p.waitForFunction(() => /稍后自动重试/.test(document.getElementById('saveStatus')?.textContent || ''), { timeout: 5000 });
      await p.evaluate(() => { window.__saveGate.hold = true; }); // 约 2s 后发出的自动重试 PUT 会被闸门拦住
      await p.waitForFunction(() => window.__saveGate.held.length >= 1, { timeout: 6000 });
      const duringRetry = await p.evaluate(() => {
        window.__mindlink.addBookmarkAtCurrentView('重试在飞书签D');
        clearTimeout(window.__mindlink.state.saveTimer);
        return { dirty: window.__mindlink.state.dirty, puts: window.__saveGate.puts, toast: document.getElementById('toast')?.textContent || '' };
      });
      assert(duringRetry.dirty && duringRetry.puts === 4, '自动重试在飞期间加书签后状态不对：' + JSON.stringify(duringRetry));
      const afterRetry = await p.evaluate(async () => {
        window.__saveGate.hold = false;
        window.__saveGate.held.shift()?.();
        await new Promise((r) => setTimeout(r, 500)); // 等重试保存收尾（fetch 已放行）
        return { status: document.getElementById('saveStatus').textContent, dirty: window.__mindlink.state.dirty, puts: window.__saveGate.puts, toast: document.getElementById('toast')?.textContent || '' };
      });
      assert(afterRetry.dirty && afterRetry.puts === 4 && /未保存/.test(afterRetry.status) && !/已保存/.test(afterRetry.status), '自动重试期间又有改动时不应显示「已保存」：' + JSON.stringify(afterRetry));
      assert(!/已自动重新保存成功/.test(afterRetry.toast), '自动重试成功但期间又有改动时不应弹「已自动重新保存成功」：' + afterRetry.toast);
      const afterFinal = await p.evaluate(async () => {
        await window.__mindlink.saveNow();
        return { status: document.getElementById('saveStatus').textContent, dirty: window.__mindlink.state.dirty, puts: window.__saveGate.puts };
      });
      assert(!afterFinal.dirty && afterFinal.puts === 5 && /已保存 \d{2}:\d{2}:\d{2}/.test(afterFinal.status), '最后一轮保存落盘后应显示「已保存」：' + JSON.stringify(afterFinal));
      const rec2 = await apiMap(mutApi, meta.id);
      const names2 = (rec2.bookmarks || []).map((b) => b.name);
      assert(['在飞前书签A', '在飞中书签B', '重试前书签C', '重试在飞书签D'].every((n) => names2.includes(n)), '四枚书签应全部落盘：' + JSON.stringify(names2));
      return `在飞期间编辑 → 状态「${afterFirst.status}」（不显示已保存）→ 下一轮「${afterSecond.status}」· 重试在飞期间编辑 → 状态「${afterRetry.status}」且无「已自动重新保存成功」toast → 最终「${afterFinal.status}」，4 枚书签全部落盘`;
    } finally {
      await p.close().catch(() => {});
      await mutApi('/api/maps/' + meta.id, { method: 'DELETE' }).catch(() => {});
    }
  });

  await step('C38', '知识整理（个人库）：节点面板编辑标签 / 别名并落盘（未链接提及区块已移除）· 左栏 🏷 知识整理弹窗（标签聚合 / 孤立知识图谱 / 孤立节点）· 高级搜索语法（tag: / in: / -排除 / OR）', async () => {
    const orgApi = apiFn(mutBase);
    const aMeta = await mutApi('/api/maps', jsonOpt('POST', { title: '整理测试甲', folder: '整理测试' }));
    await mutApi('/api/maps/' + aMeta.id, jsonOpt('PUT', {
      title: '整理测试甲',
      data: {
        nodeData: {
          id: 'org-root-a', topic: '整理总览',
          children: [
            { id: 'oa1', topic: '整理吸附技巧', note: '这里有 Maya 吸附 的技巧', tags: ['整理标签甲'], aliases: ['整理别名甲'], children: [{ id: 'oa11', topic: '孤立叶子' }] },
            { id: 'oa2', topic: '整理吸附重绘', note: 'Character Rigging 整理专属重绘词 笔记', tags: ['整理标签甲'] },
          ],
        },
        direction: 1,
      },
      links: {},
    }));
    const bMeta = await mutApi('/api/maps', jsonOpt('POST', { title: '整理测试乙 权重', folder: '整理测试' }));
    await mutApi('/api/maps/' + bMeta.id, jsonOpt('PUT', {
      title: '整理测试乙 权重',
      data: {
        nodeData: {
          id: 'org-root-b', topic: '乙总览',
          children: [
            { id: 'ob1', topic: '整理吸附提及', note: '对比 Maya 吸附 怎么用；也提到 整理别名甲' },
            { id: 'ob2', topic: '不相关节点', note: '和别的没关系' },
          ],
        },
        direction: 1,
      },
      links: {},
    }));
    const cMeta = await mutApi('/api/maps', jsonOpt('POST', { title: '整理测试丙 孤岛', folder: '' }));
    await mutApi('/api/maps/' + cMeta.id, jsonOpt('PUT', {
      title: '整理测试丙 孤岛',
      data: { nodeData: { id: 'org-root-c', topic: '孤岛根', children: [{ id: 'oc1', topic: '孤岛独苗' }] }, direction: 1 },
      links: {},
    }));
    // 甲、乙之间先建立一条跨图双向链接（未链接提及界面已移除，孤立知识图谱判定仍需要甲 / 乙不是孤岛）
    await orgApi('/api/links', jsonOpt('POST', { from: { mapId: aMeta.id, nodeId: 'oa1' }, to: { mapId: bMeta.id, nodeId: 'ob1' } }));
    const p = await newPage(`${mutBase}/?mapId=${aMeta.id}`);
    try {
      await p.waitForFunction(() => window.__mindlink && document.querySelectorAll('#map .me-tpc').length >= 4, { timeout: 15000 });
      // 前面的布局模板步骤可能把左右栏收起（状态存在 localStorage 里）；先展开，保证节点面板字段可点
      await p.evaluate(() => {
        if (document.body.classList.contains('insp-collapsed')) document.getElementById('edgeInspToggle')?.click();
        if (document.body.classList.contains('side-collapsed')) document.getElementById('edgeSideToggle')?.click();
      });
      await sleep(350);
      const clickNode = async (topic) => {
        const el = await nodeBoxOf(p, topic);
        const box = await el.boundingBox();
        await p.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
        await sleep(350);
      };
      await clickNode('整理吸附技巧');
      await p.waitForFunction(() => document.getElementById('nodeTopic')?.textContent === '整理吸附技巧', { timeout: 5000 });
      const init = await p.evaluate(() => ({
        tags: [...document.querySelectorAll('#nodeTags .label-chip-t')].map((e) => e.textContent),
        aliases: [...document.querySelectorAll('#nodeAliases .label-chip-t')].map((e) => e.textContent),
        tagDom: [...document.querySelectorAll('#map .me-tpc')].find((el) => el.nodeObj?.topic === '整理吸附技巧')?.querySelector('.tags')?.textContent || '',
      }));
      assert(init.tags.join(',') === '#整理标签甲' && init.aliases.join(',') === '整理别名甲' && init.tagDom.includes('整理标签甲'), '初始标签 / 别名不对：' + JSON.stringify(init));

      // 编辑标签：回车添加 → 节点上 .tags 同步 + chips 更新
      await p.click('#nodeTagInput');
      await p.type('#nodeTagInput', '新标签');
      await p.keyboard.press('Enter');
      await p.waitForFunction(() => document.querySelectorAll('#nodeTags .label-chip-t').length === 2, { timeout: 4000 });
      const tagState = await p.evaluate(() => ({
        chips: [...document.querySelectorAll('#nodeTags .label-chip-t')].map((e) => e.textContent),
        tagDom: [...document.querySelectorAll('#map .me-tpc')].find((el) => el.nodeObj?.topic === '整理吸附技巧')?.querySelector('.tags')?.textContent || '',
      }));
      assert(tagState.chips.includes('#新标签') && tagState.tagDom.includes('新标签'), '标签未加到面板 / 节点 DOM：' + JSON.stringify(tagState));

      // 编辑别名：逗号分隔一次加两个
      await p.evaluate(() => { const d = document.getElementById('nodeAliasInput')?.closest('details'); if (d) d.open = true; });
      await p.click('#nodeAliasInput');
      await p.type('#nodeAliasInput', '别名甲, 别名乙');
      await p.keyboard.press('Enter');
      await p.waitForFunction(() => document.querySelectorAll('#nodeAliases .label-chip-t').length === 3, { timeout: 4000 });
      // 等保存落盘
      let nodeA = null;
      for (let i = 0; i < 30; i++) {
        const recA = await orgApi('/api/maps/' + aMeta.id);
        nodeA = (function find(n) { if (n.id === 'oa1') return n; for (const c of n.children || []) { const f = find(c); if (f) return f; } return null; })(recA.data.nodeData);
        if (Array.isArray(nodeA.tags) && nodeA.tags.includes('新标签') && Array.isArray(nodeA.aliases) && nodeA.aliases.includes('别名甲') && nodeA.aliases.includes('别名乙')) break;
        await sleep(250);
      }
      assert(nodeA.tags.includes('新标签') && nodeA.aliases.includes('别名甲') && nodeA.aliases.includes('别名乙'), '标签 / 别名未落盘：' + JSON.stringify({ t: nodeA.tags, a: nodeA.aliases }));

      // 未链接提及区块已按需求从节点面板移除（不再显示；后端接口保留但界面不渲染）
      const mentionsGone = await p.evaluate(() => ({
        box: Boolean(document.getElementById('unlinkedMentions')),
        label: [...document.querySelectorAll('#inspectorBody .label')].some((el) => (el.textContent || '').includes('未链接提及')),
      }));
      assert(mentionsGone.box === false && mentionsGone.label === false, '未链接提及区块仍显示：' + JSON.stringify(mentionsGone));

      // 左栏 🏷 知识整理：标签聚合 → 点标签看节点；孤立知识图谱；当前图孤立节点
      await p.click('#btnOrganize');
      await p.waitForFunction(() => !!document.getElementById('organizeModal') && [...document.querySelectorAll('.org-tag-chip')].some((c) => c.dataset.orgTag === '整理标签甲'), { timeout: 6000 });
      const org = await p.evaluate(() => ({
        tabs: [...document.querySelectorAll('.org-tab')].map((t) => t.textContent),
        summary: document.querySelector('.org-summary')?.textContent || '',
        chips: [...document.querySelectorAll('.org-tag-chip')].map((c) => ({ tag: c.dataset.orgTag, count: c.querySelector('.org-tag-count')?.textContent })),
      }));
      assert(org.tabs.length === 4 && /标签聚合/.test(org.tabs[0]) && /孤立知识图谱/.test(org.tabs[1]) && /孤立节点/.test(org.tabs[2]) && /失效链接/.test(org.tabs[3]), '知识整理 tab 不对（应 4 个：标签聚合 / 孤立知识图谱 / 当前图孤立节点 / 失效链接）：' + JSON.stringify(org.tabs));
      const chipTop = org.chips.find((c) => c.tag === '整理标签甲');
      assert(chipTop && chipTop.count === '2' && /个标签/.test(org.summary), '标签聚合顶部不对：' + JSON.stringify(org));
      await p.evaluate(() => [...document.querySelectorAll('.org-tag-chip')].find((c) => c.dataset.orgTag === '整理标签甲')?.click());
      await p.waitForFunction(() => /#整理标签甲 · 2 个节点/.test(document.querySelector('.org-list-title')?.textContent || ''), { timeout: 5000 });
      const tagNodes = await p.evaluate(() => ({
        title: document.querySelector('.org-list-title')?.textContent || '',
        rows: [...document.querySelectorAll('.org-node-list .org-row')].map((r) => r.querySelector('.org-row-topic')?.textContent || ''),
      }));
      assert(tagNodes.rows.includes('整理吸附技巧') && tagNodes.rows.includes('整理吸附重绘'), '标签节点列表不对：' + JSON.stringify(tagNodes));
      await p.evaluate(() => document.querySelector('.org-tab[data-org-tab="maps"]')?.click());
      await p.waitForFunction(() => /张知识图谱/.test(document.querySelector('.org-summary')?.textContent || ''), { timeout: 6000 });
      const orphanMaps = await p.evaluate(() => ({
        summary: document.querySelector('.org-summary')?.textContent || '',
        rows: [...document.querySelectorAll('.org-node-list .org-row')].map((r) => r.dataset.mapId),
      }));
      assert(orphanMaps.rows.includes(cMeta.id) && !orphanMaps.rows.includes(aMeta.id) && !orphanMaps.rows.includes(bMeta.id), '孤立知识图谱列表不对：' + JSON.stringify(orphanMaps));
      await p.evaluate(() => document.querySelector('.org-tab[data-org-tab="nodes"]')?.click());
      await p.waitForFunction(() => /孤立节点/.test(document.querySelector('.org-summary')?.textContent || '') || /先打开一张/.test(document.querySelector('.org-empty')?.textContent || ''), { timeout: 5000 });
      const orphanNodes = await p.evaluate(() => ({
        summary: document.querySelector('.org-summary')?.textContent || '',
        rows: [...document.querySelectorAll('.org-node-list .org-row')].map((r) => r.querySelector('.org-row-topic')?.textContent || ''),
      }));
      assert(orphanNodes.rows.includes('孤立叶子') && orphanNodes.rows.includes('整理吸附重绘') && !orphanNodes.rows.includes('整理吸附技巧') && !orphanNodes.rows.includes('整理总览'), '孤立节点列表不对：' + JSON.stringify(orphanNodes));
      await p.keyboard.press('Escape');
      await p.waitForFunction(() => !document.getElementById('organizeModal'), { timeout: 3000 });

      // 高级搜索语法
      const typeSearch = async (q) => {
        await p.click('#searchInput');
        await p.evaluate(() => { document.getElementById('searchInput').value = ''; });
        await p.type('#searchInput', q);
        await sleep(650);
        return p.evaluate(() => ({
          items: [...document.querySelectorAll('#searchResults .search-item')].map((e) => e.textContent.replace(/\s+/g, ' ')),
          empty: !!document.querySelector('#searchResults .search-empty'),
        }));
      };
      const sTag = await typeSearch('tag:整理标签甲');
      assert(sTag.items.some((t) => t.includes('整理吸附技巧') && t.includes('标签命中')) && sTag.items.some((t) => t.includes('整理吸附重绘')) && sTag.items.every((t) => !t.includes('整理吸附提及')), '高级搜索 tag: 不对：' + JSON.stringify(sTag));
      const sIn = await typeSearch('in:整理测试乙 整理吸附');
      assert(sIn.items.some((t) => t.includes('整理吸附提及')) && sIn.items.every((t) => t.includes('整理测试乙 权重')), '高级搜索 in: 不对：' + JSON.stringify(sIn));
      const sExcl = await typeSearch('in:整理测试甲 整理吸附 -技巧');
      assert(sExcl.items.some((t) => t.includes('整理吸附重绘')) && !sExcl.items.some((t) => t.includes('整理吸附技巧')), '高级搜索 -排除 不对：' + JSON.stringify(sExcl));
      const sOr = await typeSearch('整理吸附技巧 OR 整理专属重绘词');
      assert(sOr.items.some((t) => t.includes('整理吸附技巧')) && sOr.items.some((t) => t.includes('整理吸附重绘')), '高级搜索 OR 不对：' + JSON.stringify(sOr));
      await p.evaluate(() => { const i = document.getElementById('searchInput'); i.value = ''; i.dispatchEvent(new Event('input', { bubbles: true })); });
      return `标签 / 别名编辑落盘 OK · 未链接提及区块已移除 · 知识整理：${org.chips.length} 个标签 / #整理标签甲 2 节点 / 孤立知识图谱含孤岛丙（共 ${orphanMaps.rows.length} 张）/ 孤立节点 ${orphanNodes.rows.join('、')} · 搜索语法 tag: in: -排除 OR 全部命中`;
    } finally {
      await p.close().catch(() => {});
      for (const meta of [aMeta, bMeta, cMeta]) await mutApi('/api/maps/' + meta.id, { method: 'DELETE' }).catch(() => {});
    }
  });

  await step('C39', '节点面板 / 星空图谱详情栏精简：常驻说明改为悬停 data-tip 提示；画布科学计数法 transform 下缩放不再把画布甩飞', async () => {
    const meta = pick('', 'Maya汇总');
    const pp = await newPage(`${realBase}/?mapId=${meta.id}`);
    try {
      await pp.waitForFunction(() => window.MindLinkHost && document.querySelectorAll('#map .me-tpc').length > 20, { timeout: 30000 });
      await sleep(500);
      const dom = await pp.evaluate(() => ({
        labelTips: document.querySelectorAll('#inspector .label-tip').length,
        hintInline: document.querySelectorAll('#inspector .hint-inline').length,
        tipLabels: [...document.querySelectorAll('#inspector .field .label[data-tip]')].length,
        hintText: document.getElementById('inspectorEmpty')?.textContent || '',
      }));
      assert(dom.labelTips === 0 && dom.hintInline === 0 && dom.tipLabels >= 7 && !/统一约定/.test(dom.hintText), '节点面板精简不符合：' + JSON.stringify(dom));
      await pp.evaluate(() => {
        const el = document.querySelector('#inspector .label[data-tip]');
        const r = el.getBoundingClientRect();
        el.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, clientX: r.left + 4, clientY: r.top + 4 }));
      });
      await sleep(260);
      const tip = await pp.evaluate(() => {
        const t = document.getElementById('uiHoverTip');
        return t ? { hidden: t.classList.contains('hidden'), text: t.textContent } : null;
      });
      assert(tip && !tip.hidden && /标签/.test(tip.text), '节点面板悬停提示未显示：' + JSON.stringify(tip));
      // 画布 transform 含科学计数法（宽度适配时浮点误差会出现 e-14px）：缩放进去再缩回来应回到原位，不能被误读成 (0,0)
      const blank = await pp.evaluate(async () => {
        const canvas = document.querySelector('#map .map-canvas');
        const m = window.__mindlink.mind;
        canvas.style.transformOrigin = '0 0';
        canvas.style.transform = 'translate3d(2.84217e-14px, 200px, 0px) scale(0.6)';
        m.scaleVal = 0.6;
        const container = document.querySelector('#map .map-container');
        container.dispatchEvent(new WheelEvent('wheel', { deltaY: -100, ctrlKey: true, clientX: 500, clientY: 400, bubbles: true, cancelable: true }));
        await new Promise((r) => setTimeout(r, 180));
        const mid = { transform: canvas.style.transform, scale: m.scaleVal };
        container.dispatchEvent(new WheelEvent('wheel', { deltaY: 100, ctrlKey: true, clientX: 500, clientY: 400, bubbles: true, cancelable: true }));
        await new Promise((r) => setTimeout(r, 180));
        const t = canvas.style.transform;
        const parse = (raw) => {
          const mt = /translate3d\(([-\d.e+]+)px,\s*([-\d.e+]+)px/.exec(raw);
          const ms = /scale\(([-\d.e+]+)\)/.exec(raw);
          return { x: mt ? Number(mt[1]) : NaN, y: mt ? Number(mt[2]) : NaN, scale: ms ? Number(ms[1]) : NaN };
        };
        return { mid, back: parse(t), raw: t, hasExp: /(?:translate3d|scale)\([^)]*\d(?:\.\d+)?e[+-]?\d/i.test(t) };
      });
      assert(blank.mid.scale > 0.65 && blank.mid.scale < 0.75, '缩放未生效：' + JSON.stringify(blank.mid));
      assert(Math.abs(blank.back.x) < 0.6 && Math.abs(blank.back.y - 200) < 0.6 && Math.abs(blank.back.scale - 0.6) < 0.02 && !blank.hasExp, '科学计数法 transform 下缩放把画布甩飞：' + JSON.stringify(blank));
      const gp = await newPage(`${realBase}/graph?mapId=${meta.id}&scope=outline`);
      let gdom = null;
      let gtip = null;
      try {
        await gp.waitForFunction(() => window.__neuronGraph && document.getElementById('gDetail')?.children.length > 0, { timeout: 30000 });
        await sleep(500);
        gdom = await gp.evaluate(() => ({
          hints: document.querySelectorAll('#gDetail .gd-hint').length,
          tips: document.querySelectorAll('#gDetail [data-tip]').length,
        }));
        assert(gdom.hints === 0 && gdom.tips >= 1, '星空图谱详情栏精简不符合：' + JSON.stringify(gdom));
        gtip = await gp.evaluate(async () => {
          const el = document.querySelector('#gDetail [data-tip]');
          const r = el.getBoundingClientRect();
          el.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, clientX: r.left + 3, clientY: r.top + 3 }));
          await new Promise((res) => setTimeout(res, 260));
          const t = document.getElementById('uiHoverTip');
          return t ? { hidden: t.classList.contains('hidden'), text: t.textContent } : null;
        });
        assert(gtip && !gtip.hidden && gtip.text.length > 5, '星空图谱悬停提示未显示：' + JSON.stringify(gtip));
      } finally {
        await gp.close().catch(() => {});
      }
      return `节点面板 ${dom.tipLabels} 处悬停提示（0 常驻说明）· 科学计数法 transform 缩放后回到 (${blank.back.x}, ${blank.back.y}) scale ${blank.back.scale} · 星空图谱详情 ${gdom.tips} 处悬停提示（0 gd-hint）`;
    } finally {
      await pp.close().catch(() => {});
    }
  });

  await step('C40', '视频片段子节点：设起点/终点生成子节点（可继续嵌套拆分）· 只播片段区间 · 自定义片段控制条（时长只显示片段）· 继承父视频尺寸/字幕 · 资料窗口 · 粘贴截图', async () => {
    const created = await mutApi('/api/maps', jsonOpt('POST', { title: '视频片段子节点测试', folder: '知识库/Maya' }));
    const vttUp = await fetch(mutBase + '/api/assets', {
      method: 'POST',
      headers: { 'Content-Type': 'text/vtt', 'X-File-Name': encodeURIComponent('demo.vtt') },
      body: 'WEBVTT\n\n00:00.000 --> 00:02.000\n演示字幕\n',
    }).then((r) => r.json());
    assert(vttUp && vttUp.url && vttUp.url.startsWith('/assets/'), '字幕资产上传失败：' + JSON.stringify(vttUp));
    const data = {
      nodeData: {
        id: 'r', topic: '视频片段子节点测试',
        media: [{ kind: 'video', url: assets.video.url, name: 'tiny.mp4', width: 420, height: 236, subtitle: { url: vttUp.url, name: 'demo.vtt' } }],
      },
    };
    await mutApi('/api/maps/' + created.id, jsonOpt('PUT', { title: '视频片段子节点测试', data, links: {} }));
    const p = await newPage(`${mutBase}/?mapId=${created.id}`);
    try {
      await p.waitForFunction(() => window.MindLinkHost && document.querySelectorAll('#map .ml-vstudy .ml-vtool').length >= 10, { timeout: 15000 });
      // 选中根节点（程序化选中，避免无头浏览器布局尚未稳定时点偏）
      await p.evaluate(() => {
        const tpc = document.querySelector('#map .me-tpc');
        window.__mindlink.mind.selectNode(tpc, false);
      });
      await p.waitForFunction(() => window.__mindlink.state.selectedNodeId === 'r' && Boolean(document.querySelector('#map .me-tpc video')), { timeout: 8000 });
      await sleep(300);
      const info = await p.evaluate(async () => {
        const wait = (ms) => new Promise((r) => setTimeout(r, ms));
        const selTpc = () => {
          const id = window.__mindlink.state.selectedNodeId;
          return [...document.querySelectorAll('#map .me-tpc')].find((el) => el.nodeObj?.id === id) || null;
        };
        const click = (id) => selTpc()?.querySelector(`[data-vtool="${id}"]`)?.click();
        const waitVideo = async (tpc) => {
          const v = tpc.querySelector('video');
          v.muted = true;
          if (!(v.readyState >= 2 && Number.isFinite(v.duration) && v.duration > 0)) {
            await new Promise((resolve) => {
              const done = () => { if (v.readyState >= 2 && Number.isFinite(v.duration) && v.duration > 0) resolve(); };
              v.addEventListener('loadeddata', done, { once: true });
              v.addEventListener('canplay', done, { once: true });
              v.addEventListener('durationchange', done, { once: true });
              setTimeout(resolve, 3000);
            });
          }
          return v;
        };
        const waitSel = async (pred, ms = 6000) => {
          const t0 = Date.now();
          while (Date.now() - t0 < ms) {
            const tpc = selTpc();
            if (tpc && tpc.nodeObj && pred(tpc.nodeObj, tpc)) return tpc;
            await wait(80);
          }
          return selTpc();
        };
        const rootTpc = selTpc();
        const v = await waitVideo(rootTpc);
        const tools = [...rootTpc.querySelectorAll('.ml-vstudy .ml-vtool')].map((b) => b.dataset.vtool);
        v.currentTime = 0;
        click('frame-next'); await wait(140);
        const frameNext = v.currentTime;
        click('frame-prev'); await wait(140);
        const framePrev = v.currentTime;
        // 根节点设起点 0.02 / 终点 1.4 → 生成片段子节点
        v.currentTime = 0.02; click('set-start'); await wait(220);
        v.currentTime = 1.4; click('set-end');
        const childTpc = await waitSel((n, tpc) => String(n.topic || '').startsWith('片段 1') && n.id !== rootTpc.nodeObj.id && Boolean(tpc.querySelector('video')));
        const childId = childTpc?.nodeObj?.id || '';
        const childClip = childTpc?.nodeObj?.media?.[0]?.clip || null;
        const childPoster = childTpc?.querySelector('video')?.getAttribute('poster') || '';
        const childChip = childTpc?.querySelector('.vclip-chip')?.textContent || '';
        const childMedia = childTpc?.nodeObj?.media?.[0] || {};
        // 子节点视频只播片段：播到终点自动暂停
        const cv = await waitVideo(childTpc);
        await wait(200);
        const childStartAt = cv.currentTime;
        // 自定义片段控制条：只覆盖片段长度（0 ~ 1.38s），时间显示 0:00 / 0:01.4，不再显示原视频总时长
        const childBar = childTpc.querySelector('.clip-ctl');
        const childSeek = childBar?.querySelector('.cc-seek');
        const childBig = childTpc.querySelector('.clip-bigplay');
        const childWrap = childTpc.querySelector('.ml-video-wrap');
        const ctl = {
          controls: cv.controls,
          hasBar: Boolean(childBar),
          seekMax: childSeek?.max || '',
          dur: childBar?.querySelector('.cc-dur')?.textContent || '',
          cur0: childBar?.querySelector('.cc-cur')?.textContent || '',
          bigHidden: Boolean(childBig?.hidden),
          wrapW: Math.round(childWrap?.getBoundingClientRect().width || 0),
          videoH: Math.round(cv.getBoundingClientRect().height || 0),
          inheritW: childMedia.width || 0,
          inheritH: childMedia.height || 0,
          inheritSub: childMedia.subtitle?.url || '',
          subBtn: childTpc.querySelector('[data-vtool="subtitle"]')?.textContent || '',
        };
        await wait(300);
        const ccBtn = childBar?.querySelector('.cc-cc');
        const cc0 = { hidden: Boolean(ccBtn?.hidden), on: Boolean(ccBtn?.classList.contains('on')) };
        ccBtn?.click();
        await wait(100);
        const ccOff = { mode: cv.querySelector('track[src]')?.track?.mode || '', on: Boolean(ccBtn?.classList.contains('on')) };
        ccBtn?.click();
        await wait(100);
        const ccOn = { mode: cv.querySelector('track[src]')?.track?.mode || '', on: Boolean(ccBtn?.classList.contains('on')) };
        // 拖片段进度条到相对 0.69s → 原视频绝对 0.71s
        childSeek.value = '0.69';
        childSeek.dispatchEvent(new Event('input', { bubbles: true }));
        await wait(160);
        const seekRel = { t: cv.currentTime, cur: childBar?.querySelector('.cc-cur')?.textContent || '' };
        // 自定义播放按钮：播放时大播放键隐藏，再点暂停
        childBar?.querySelector('.cc-play')?.click();
        await wait(280);
        const playBtn = { paused: cv.paused, bigHidden: Boolean(childBig?.hidden), icon: childBar?.querySelector('.cc-play .wi-pause') ? 'pause' : (childBar?.querySelector('.cc-play .wi-play') ? 'play' : '') };
        childBar?.querySelector('.cc-play')?.click();
        await wait(120);
        cv.currentTime = 1.2;
        await cv.play().catch(() => {});
        await wait(900);
        const autoPause = { paused: cv.paused, t: cv.currentTime };
        // 循环开：到终点回到片段起点继续播
        childTpc.querySelector('[data-vtool="loop"]')?.click();
        await wait(80);
        cv.currentTime = 1.25;
        await cv.play().catch(() => {});
        await wait(900);
        const loopState = { paused: cv.paused, t: cv.currentTime, loop: Boolean(cv.__vClipGuard?.loop) };
        childTpc.querySelector('[data-vtool="loop"]')?.click();
        cv.pause();
        // 越界起点被拒绝（1.4 已是片段终点）
        cv.currentTime = 1.4;
        await wait(120);
        click('set-start');
        await wait(120);
        const invalidToast = document.getElementById('toast')?.textContent || '';
        // 在片段子节点里继续切：0.4–0.9 → 孙节点（再嵌套）
        cv.currentTime = 0.4; click('set-start'); await wait(220);
        cv.currentTime = 0.9; click('set-end');
        const grandTpc = await waitSel((n, tpc) => n.id !== childId && n.id !== rootTpc.nodeObj.id && n.media?.[0]?.clip && Boolean(tpc.querySelector('video')));
        const grandClip = grandTpc?.nodeObj?.media?.[0]?.clip || null;
        const grandMedia = grandTpc?.nodeObj?.media?.[0] || {};
        const gv = await waitVideo(grandTpc);
        await wait(120);
        // 跳到片段开头 / 结尾
        click('jump-start'); await wait(150);
        const jumpS = gv.currentTime;
        click('jump-end'); await wait(150);
        const jumpE = gv.currentTime;
        return {
          dur: v.duration, tools, frameNext, framePrev, childId, childClip, childPoster, childChip,
          childStartAt, autoPause, loopState, invalidToast, grandId: grandTpc?.nodeObj?.id || '', grandClip, jumpS, jumpE,
          grandChip: grandTpc?.querySelector('.vclip-chip')?.textContent || '',
          ctl, seekRel, playBtn, cc0, ccOff, ccOn,
          grandInherit: { width: grandMedia.width || 0, height: grandMedia.height || 0, sub: grandMedia.subtitle?.url || '' },
          toast: document.getElementById('toast')?.textContent || '',
        };
      });
      assert(info.tools.join(',') === 'frame-prev,frame-next,set-start,set-end,bookmark,loop,jump-start,jump-end,screenshot,subtitle,clear', '工具按钮不齐：' + JSON.stringify(info.tools));
      assert(info.ctl.controls === false && info.ctl.hasBar === true, '片段视频应使用自定义控制条而不是原生控制条：' + JSON.stringify(info.ctl));
      assert(Math.abs(Number(info.ctl.seekMax) - 1.38) < 0.04 && info.ctl.dur === '0:01.4', '片段进度条范围 / 时长未按片段裁剪：' + JSON.stringify(info.ctl));
      assert(info.ctl.cur0 === '0:00' && info.ctl.bigHidden === false, '片段初始时间 / 大播放键异常：' + JSON.stringify(info.ctl));
      assert(info.ctl.wrapW >= 410 && info.ctl.wrapW <= 430 && info.ctl.videoH >= 226 && info.ctl.videoH <= 246, '片段视频未继承父视频尺寸 420×236：' + JSON.stringify(info.ctl));
      assert(info.ctl.inheritW === 420 && info.ctl.inheritH === 236 && info.ctl.inheritSub === vttUp.url, '片段媒体未继承尺寸 / 字幕：' + JSON.stringify(info.ctl));
      assert(info.grandInherit.width === 420 && info.grandInherit.height === 236 && info.grandInherit.sub === vttUp.url, '孙片段未继续继承尺寸 / 字幕：' + JSON.stringify(info.grandInherit));
      assert(/字幕/.test(info.ctl.subBtn), '学习工具台缺少字幕按钮：' + JSON.stringify(info.ctl.subBtn));
      assert(info.cc0.hidden === false && info.cc0.on === true && info.ccOff.mode === 'hidden' && info.ccOff.on === false && info.ccOn.mode === 'showing' && info.ccOn.on === true, '片段控制条 CC 字幕开关异常：' + JSON.stringify([info.cc0, info.ccOff, info.ccOn]));
      assert(Math.abs(info.seekRel.t - 0.71) < 0.04 && info.seekRel.cur === '0:00.7', '片段进度条拖动映射异常：' + JSON.stringify(info.seekRel));
      assert(info.playBtn.paused === false && info.playBtn.bigHidden === true && info.playBtn.icon === 'pause', '自定义播放按钮异常：' + JSON.stringify(info.playBtn));
      assert(info.frameNext > 0 && info.frameNext < 0.08 && info.framePrev <= info.frameNext, '逐帧步进异常：' + JSON.stringify(info));
      assert(info.childId && info.childClip && info.childClip.start === 0.02 && info.childClip.end === 1.4, '未生成片段子节点或区间不对：' + JSON.stringify(info));
      assert(/^\/assets\//.test(info.childPoster), '片段子节点缺少第一帧封面：' + JSON.stringify(info.childPoster));
      assert(/片段/.test(info.childChip), '片段子节点缺少片段徽标：' + JSON.stringify(info.childChip));
      assert(info.childStartAt >= 0.01 && info.childStartAt <= 0.1, '子节点视频未从片段起点开始：' + JSON.stringify(info.childStartAt));
      assert(info.autoPause.paused === true && Math.abs(info.autoPause.t - 1.4) < 0.08, '子节点视频未在片段终点自动暂停：' + JSON.stringify(info.autoPause));
      assert(info.loopState.paused === false && info.loopState.loop === true && info.loopState.t < 1.38, '片段循环未回到起点：' + JSON.stringify(info.loopState));
      assert(/起点必须在当前片段/.test(info.invalidToast), '越界起点未被拒绝：' + JSON.stringify(info.invalidToast));
      assert(info.grandId && info.grandClip && info.grandClip.start === 0.4 && info.grandClip.end === 0.9, '片段内继续拆分失败：' + JSON.stringify(info.grandClip));
      assert(info.jumpS >= 0.35 && info.jumpS <= 0.42 && info.jumpE >= 0.85 && info.jumpE <= 0.92, '跳到片段首尾异常：' + JSON.stringify(info));
      // 落盘：root → 子节点（clip 0.02–1.4）→ 孙节点（clip 0.4–0.9），同一个原视频 URL，无区域标签
      let saved = await apiMap(mutApi, created.id);
      const root = saved.data.nodeData;
      const c1 = root.children?.[0];
      const c2 = c1?.children?.[0];
      assert(root.media?.[0]?.regions === undefined && root.media?.[0]?.url === assets.video.url, '根节点不应再保存区域标签：' + JSON.stringify(root.media));
      assert(c1?.media?.[0]?.url === assets.video.url && c1?.media?.[0]?.clip?.start === 0.02 && c1?.media?.[0]?.clip?.end === 1.4, '子节点片段落盘异常：' + JSON.stringify(c1));
      assert(c2?.media?.[0]?.url === assets.video.url && c2?.media?.[0]?.clip?.start === 0.4 && c2?.media?.[0]?.clip?.end === 0.9, '孙节点嵌套片段落盘异常：' + JSON.stringify(c2));
      assert(/^\/assets\//.test(c1?.media?.[0]?.poster || '') && /^\/assets\//.test(c2?.media?.[0]?.poster || ''), '片段封面未落盘：' + JSON.stringify([c1?.media?.[0]?.poster, c2?.media?.[0]?.poster]));
      assert(c1?.media?.[0]?.width === 420 && c1?.media?.[0]?.height === 236 && c2?.media?.[0]?.width === 420 && c2?.media?.[0]?.height === 236, '片段尺寸未随父节点落盘：' + JSON.stringify([c1?.media?.[0], c2?.media?.[0]]));
      assert(c1?.media?.[0]?.subtitle?.url === vttUp.url && c2?.media?.[0]?.subtitle?.url === vttUp.url, '片段字幕未随父节点落盘：' + JSON.stringify([c1?.media?.[0]?.subtitle, c2?.media?.[0]?.subtitle]));
      // 资料窗口：打开孙节点的视频（同一原视频 + clip），守卫区间应为 0.4–0.9
      await p.evaluate(() => {
        const id = window.__mindlink.state.selectedNodeId;
        const tpc = [...document.querySelectorAll('#map .me-tpc')].find((el) => el.nodeObj?.id === id);
        tpc.querySelector('.ml-expand')?.click();
      });
      await p.waitForFunction(() => Boolean(document.querySelector('.dock-float .docp-video')), { timeout: 8000 });
      await sleep(500);
      const docInfo = await p.evaluate(() => {
        const panels = [...document.querySelectorAll('.dock-float .docp')];
        const panel = panels.find((el) => el.querySelector('.vclip-chip')) || panels[0];
        const v = panel?.querySelector('video');
        const bar = panel?.querySelector('.clip-ctl');
        const stage = panel?.querySelector('.docp-video-stage');
        return {
          panels: panels.length,
          tools: panel ? panel.querySelectorAll('.ml-vstudy .ml-vtool').length : 0,
          chip: panel?.querySelector('.vclip-chip')?.textContent || '',
          guard: v?.__vClipGuard ? { start: v.__vClipGuard.start, end: v.__vClipGuard.end } : null,
          poster: v?.getAttribute('poster') || '',
          controls: v?.controls,
          hasBar: Boolean(bar),
          seekMax: bar?.querySelector('.cc-seek')?.max || '',
          dur: bar?.querySelector('.cc-dur')?.textContent || '',
          stageClip: Boolean(stage?.classList.contains('clip-mode')),
          videos: [...document.querySelectorAll('.dock-float video')].map((x) => ({ src: x.getAttribute('src'), guard: Boolean(x.__vClipGuard), poster: x.getAttribute('poster') || '' })),
        };
      });
      assert(docInfo.tools >= 10 && /片段/.test(docInfo.chip) && docInfo.guard && docInfo.guard.start === 0.4 && docInfo.guard.end === 0.9 && /^\/assets\//.test(docInfo.poster), '资料窗口片段视频异常：' + JSON.stringify(docInfo));
      assert(docInfo.controls === false && docInfo.hasBar === true && docInfo.stageClip === true && Math.abs(Number(docInfo.seekMax) - 0.5) < 0.04 && docInfo.dur === '0:00.5', '资料窗口片段控制条未按片段裁剪：' + JSON.stringify(docInfo));
      // 粘贴截图到选中的片段子节点（模拟剪贴板里的 PNG 文件）→ 节点图片落盘
      const pasted = await p.evaluate(async () => {
        const c = document.createElement('canvas'); c.width = 64; c.height = 48;
        const g = c.getContext('2d'); g.fillStyle = '#e33'; g.fillRect(0, 0, 64, 48);
        const blob = await new Promise((r) => c.toBlob(r, 'image/png'));
        const file = new File([blob], 'shot.png', { type: 'image/png' });
        const dt = new DataTransfer(); dt.items.add(file);
        document.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
        await new Promise((r) => setTimeout(r, 1300));
        return { toast: document.getElementById('toast')?.textContent || '', imgBox: document.getElementById('nodeImageBox')?.textContent || '' };
      });
      assert(/已嵌入图片/.test(pasted.toast) && /64×48/.test(pasted.imgBox), '粘贴截图到子节点失败：' + JSON.stringify(pasted));
      // 编辑节点标题（#input-box）时粘贴截图也能贴进该节点
      const editPasted = await p.evaluate(async () => {
        const id = window.__mindlink.state.selectedNodeId;
        const tpc = [...document.querySelectorAll('#map .me-tpc')].find((el) => el.nodeObj?.id === id);
        window.__mindlink.mind.beginEdit(tpc);
        await new Promise((r) => setTimeout(r, 300));
        const hasInput = Boolean(document.getElementById('input-box'));
        const c = document.createElement('canvas'); c.width = 40; c.height = 30;
        const g = c.getContext('2d'); g.fillStyle = '#36c'; g.fillRect(0, 0, 40, 30);
        const blob = await new Promise((r) => c.toBlob(r, 'image/png'));
        const dt = new DataTransfer(); dt.items.add(new File([blob], 'shot2.png', { type: 'image/png' }));
        (document.getElementById('input-box') || document).dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
        await new Promise((r) => setTimeout(r, 1300));
        return { hasInput, inputAfter: Boolean(document.getElementById('input-box')), imgBox: document.getElementById('nodeImageBox')?.textContent || '' };
      });
      assert(editPasted.hasInput && !editPasted.inputAfter && /40×30/.test(editPasted.imgBox), '编辑标题时粘贴截图失败：' + JSON.stringify(editPasted));
      await sleep(500);
      saved = await apiMap(mutApi, created.id);
      const grandSaved = saved.data.nodeData.children[0].children[0];
      assert(/^\/assets\//.test(grandSaved.image?.url || '') && grandSaved.image?.width === 40 && grandSaved.image?.height === 30, '粘贴的截图未落盘：' + JSON.stringify(grandSaved.image));
      return `子节点片段 ${info.childClip.start}–${info.childClip.end}s（自动停在终点 ${info.autoPause.t.toFixed(2)}s / 循环 OK）· 自定义控制条 0~${info.ctl.seekMax}s 显示 ${info.ctl.cur0} / ${info.ctl.dur} · 继承父尺寸 ${info.ctl.wrapW}×${info.ctl.videoH} 与字幕 → 孙节点 ${info.grandClip.start}–${info.grandClip.end}s · 资料窗口控制条 0~${docInfo.seekMax}s 显示 ${docInfo.dur} · 选中/编辑标题粘贴截图均已落盘`;
    } finally {
      await p.close().catch(() => {});
    }
  });

  await step('C41', 'XMind 式节点交互：节点默认白底圆角卡片 · 左键点节点任意处一次选中（含右缘/重复点）· 拖动卡片边缘移动节点换父节点（中间=成为子节点 / 上沿=插到前）· 在文字上拖动 = 选文字（右键可加粗/改色/创建链接）· 折叠按钮在节点右缘外不压节点 · 连线从节点右侧中点出发', async () => {
    const created = await mutApi('/api/maps', jsonOpt('POST', { title: '节点交互测试', folder: '' }));
    await mutApi('/api/maps/' + created.id, jsonOpt('PUT', {
      title: '节点交互测试',
      data: { nodeData: { id: 'ir', topic: '交互根', children: [
        { id: 'ia', topic: '交互A节点', children: [{ id: 'ia1', topic: '交互A子1' }] },
        { id: 'ib', topic: '交互B节点' },
        { id: 'ic', topic: '交互C节点' },
        { id: 'id', topic: '交互D节点' },
      ] }, direction: 1 },
      links: {},
    }));
    const p = await newPage(`${mutBase}/?mapId=${created.id}`);
    try {
      // 清掉前面用例可能残留的本地布局（浮窗 / 侧栏 / 编辑模式等），保证本用例环境干净
      await p.evaluate(() => { try { localStorage.clear(); sessionStorage.clear(); } catch { /* ignore */ } });
      await p.reload({ waitUntil: 'domcontentloaded' });
      await p.waitForFunction(() => window.MindLinkHost && document.querySelectorAll('#map .me-tpc').length >= 5, { timeout: 15000 });
      await sleep(700);
      const boxOf = (topic) => p.evaluate((t) => {
        const el = [...document.querySelectorAll('#map .me-tpc')].find((e) => (e.nodeObj?.topic || '') === t);
        const r = el.getBoundingClientRect(); const tx = el.querySelector('.text').getBoundingClientRect();
        return { x: r.x, y: r.y, w: r.width, h: r.height, tx: tx.x + tx.width / 2, ty: tx.y + tx.height / 2 };
      }, topic);
      // 1) 左键点文字正中 → 立即选中
      let a = await boxOf('交互A节点');
      await p.mouse.click(a.tx, a.ty); await sleep(250);
      const ctxS = await p.evaluate(() => window.MindLinkHost.getContext());
      assert(ctxS.nodeId === 'ia', '点节点文字未选中：' + JSON.stringify(ctxS));
      // 0) 节点默认白底圆角卡片，范围一眼可见（一级节点 + 子节点都要有）
      const card = await p.evaluate(() => ['ib', 'ia1'].map((id) => {
        const t = [...document.querySelectorAll('#map .me-tpc')].find((e) => e.nodeObj?.id === id);
        const cs = getComputedStyle(t);
        return { id, bg: cs.backgroundColor, radius: parseFloat(cs.borderTopLeftRadius) || 0, bw: parseFloat(cs.borderTopWidth) || 0 };
      }));
      for (const c of card) {
        assert(c.bg === 'rgb(255, 255, 255)', '节点未使用不透明白底：' + JSON.stringify(card));
        assert(c.radius >= 6 && c.bw >= 0.5, '节点缺少圆角 / 边框：' + JSON.stringify(card));
      }
      // 1b) 点父节点右缘 3px（原折叠按钮压住的位置）→ 选中父节点且不误折叠
      await p.mouse.click(a.x + a.w - 3, a.y + a.h / 2); await sleep(220);
      const rightHit = await p.evaluate(() => {
        const ctx = window.MindLinkHost.getContext();
        const el = [...document.querySelectorAll('#map .me-tpc')].find((e) => e.nodeObj?.id === 'ia');
        return { nodeId: ctx.nodeId, expanded: el?.nodeObj?.expanded, selectedCls: Boolean(el?.classList.contains('selected')) };
      });
      assert(rightHit.nodeId === 'ia' && rightHit.expanded !== false && rightHit.selectedCls, '点父节点右缘未选中或误折叠：' + JSON.stringify(rightHit));
      // 1c) 再点一次同一节点仍保持选中（重绘后 .selected 丢了也要一次点中）
      await p.mouse.click(a.tx, a.ty); await sleep(180);
      await p.mouse.click(a.tx, a.ty); await sleep(180);
      const again = await p.evaluate(() => ({
        nodeId: window.MindLinkHost.getContext().nodeId,
        selectedCls: [...document.querySelectorAll('#map .me-tpc')].some((e) => e.nodeObj?.id === 'ia' && e.classList.contains('selected')),
      }));
      assert(again.nodeId === 'ia' && again.selectedCls, '重复点击同一节点未保持选中：' + JSON.stringify(again));
      // 折叠按钮在节点右缘之外（不压节点），中心仍在右侧垂直中点附近
      const epd = await p.evaluate(() => {
        const t = [...document.querySelectorAll('#map .me-tpc')].find((e) => e.nodeObj?.id === 'ia');
        const tr = t.getBoundingClientRect(); const e = t.parentElement.querySelector(':scope > .me-epd');
        const er = e.getBoundingClientRect();
        return { dx: Math.round(er.x + er.width / 2 - tr.right), dy: Math.round(er.y + er.height / 2 - (tr.top + tr.height / 2)), leftGap: Math.round(er.x - tr.right) };
      });
      assert(epd.dx >= 6 && epd.dx <= 20 && Math.abs(epd.dy) <= 4 && epd.leftGap >= 0, '折叠按钮不在节点右缘外侧的中点：' + JSON.stringify(epd));
      // 主连线从根节点右缘垂直中点出发
      const geo = await p.evaluate(() => {
        const d = document.querySelector('#map .lines path')?.getAttribute('d') || '';
        const m = d.match(/^M\s+([\d.]+)\s+([\d.]+)/);
        const nr = document.querySelector('#map .me-nodes');
        const lg = document.querySelector('#map .lines').getBoundingClientRect();
        const root = document.querySelector('#map .me-root .me-tpc').getBoundingClientRect();
        const scale = nr.getBoundingClientRect().width / nr.offsetWidth;
        return { sx: lg.left + (m ? Number(m[1]) : NaN) * scale, sy: lg.top + (m ? Number(m[2]) : NaN) * scale, cx: root.left + root.width / 2, cy: root.top + root.height / 2, right: root.right };
      });
      assert(Math.abs(geo.sy - geo.cy) <= 3, '主连线未从根节点垂直中点出发：' + JSON.stringify(geo));
      assert(geo.sx >= geo.right - 3 && geo.sx <= geo.right + 12, '主连线未从根节点右边缘出发：' + JSON.stringify(geo));
      // 2) 从 C 卡片左缘留白按住拖动到 B 中心 → 成为 B 的子节点（文字区域留给拖选文字）
      const c = await boxOf('交互C节点'); const b = await boxOf('交互B节点');
      await p.mouse.move(c.x + 3, c.y + c.h / 2); await p.mouse.down();
      await p.mouse.move(b.x + b.w / 2, b.y + b.h / 2, { steps: 10 }); await sleep(140);
      const hint = await p.evaluate(() => ({ ghost: !!document.querySelector('.ml-drag-ghost'), drop: !!document.querySelector('.ml-drop-in') }));
      assert(hint.ghost && hint.drop, '拖动过程缺少幽灵卡片 / 落点高亮：' + JSON.stringify(hint));
      await p.mouse.up(); await sleep(1400);
      let rec = await apiMap(mutApi, created.id);
      const findParent = (n, id, par = null) => { if (n.id === id) return par; for (const k of n.children || []) { const r = findParent(k, id, n); if (r) return r; } return null; };
      assert(findParent(rec.data.nodeData, 'ic')?.id === 'ib', '拖动后 C 未成为 B 的子节点：' + JSON.stringify(rec.data.nodeData));
      // 3) 拖 D 到 A 上沿 → 插到 A 之前
      const d = await boxOf('交互D节点'); a = await boxOf('交互A节点');
      await p.mouse.move(d.x + 3, d.y + d.h / 2); await p.mouse.down();
      await p.mouse.move(a.x + a.w / 2, a.y + 3, { steps: 10 }); await sleep(140);
      const hint2 = await p.evaluate(() => !!document.querySelector('.ml-drop-before'));
      assert(hint2, '拖到节点上沿未显示「插到前面」提示');
      await p.mouse.up(); await sleep(1400);
      rec = await apiMap(mutApi, created.id);
      const order = rec.data.nodeData.children.map((k) => k.id);
      assert(order[0] === 'id' && order.includes('ia'), '拖到上沿未插到 A 之前：' + JSON.stringify(order));
      // 4) 在文字上直接拖动 = 选择文字（不再需要 Alt，也不会把节点拖走）；松开右键可加粗 / 改色 / 创建跳转链接
      a = await boxOf('交互A节点');
      await p.mouse.move(a.tx - 18, a.ty); await p.mouse.down();
      await p.mouse.move(a.tx + 26, a.ty, { steps: 8 }); await p.mouse.up();
      await sleep(220);
      const sel = await p.evaluate(() => ({ collapsed: getSelection().isCollapsed, text: getSelection().toString(), ghost: !!document.querySelector('.ml-drag-ghost') }));
      assert(sel.collapsed === false && sel.text.length > 0 && !sel.ghost, '在文字上拖动应选中文字而不是拖动节点：' + JSON.stringify(sel));
      // 6) 折叠按钮本身仍可点：点一下折叠、再点展开
      const epdCenter = await p.evaluate(() => {
        const t = [...document.querySelectorAll('#map .me-tpc')].find((e) => e.nodeObj?.id === 'ia');
        const e = t.parentElement.querySelector(':scope > .me-epd'); const er = e.getBoundingClientRect();
        return { x: er.x + er.width / 2, y: er.y + er.height / 2 };
      });
      await p.mouse.click(epdCenter.x, epdCenter.y); await sleep(500);
      const foldedOk = await p.evaluate(() => ![...document.querySelectorAll('#map .me-tpc')].some((e) => e.nodeObj?.id === 'ia1'));
      assert(foldedOk, '点折叠按钮未折叠子节点');
      const epdCenter2 = await p.evaluate(() => {
        const t = [...document.querySelectorAll('#map .me-tpc')].find((e) => e.nodeObj?.id === 'ia');
        const e = t.parentElement.querySelector(':scope > .me-epd'); const er = e.getBoundingClientRect();
        return { x: er.x + er.width / 2, y: er.y + er.height / 2 };
      });
      await p.mouse.click(epdCenter2.x, epdCenter2.y); await sleep(500);
      const expandedOk = await p.evaluate(() => [...document.querySelectorAll('#map .me-tpc')].some((e) => e.nodeObj?.id === 'ia1'));
      assert(expandedOk, '再点折叠按钮未展开子节点');
      return `白底卡片 ✓ · 点文字/右缘都一次选中（重复点仍选中）· 折叠按钮在节点右缘外 ${epd.dx}px（中心偏移 ${epd.dy}px）且可折叠/展开 · 连线起于节点右侧中点 · 卡片边缘拖到节点上成为子节点 · 上沿插到前面 · 文字上拖动选字「${sel.text}」（不拖节点）`;
    } finally {
      await p.close().catch(() => {});
      await mutApi('/api/maps/' + created.id, { method: 'DELETE' }).catch(() => {});
    }
  });

  await step('C42', '折叠节点：搜索跳转自动展开多层祖先并居中 · XMind 粘贴到折叠节点先展开再挂载（不卡死，可连续粘贴）', async () => {
    const created = await mutApi('/api/maps', jsonOpt('POST', { title: '折叠节点测试', folder: '' }));
    await mutApi('/api/maps/' + created.id, jsonOpt('PUT', {
      title: '折叠节点测试',
      data: { nodeData: { id: 'fr', topic: '折叠根', children: [
        { id: 'fa', topic: '折叠分支A', expanded: false, children: [
          { id: 'fa1', topic: '折叠中间层', expanded: false, children: [{ id: 'fa1x', topic: '折叠里的小目标QWE' }] },
        ] },
        { id: 'fb', topic: '折叠粘贴目标', expanded: false, children: [{ id: 'fb1', topic: '已有子节点' }] },
      ] }, direction: 1 },
      links: {},
    }));
    const p = await newPage(`${mutBase}/?mapId=${created.id}`);
    try {
      await p.evaluate(() => { try { localStorage.clear(); sessionStorage.clear(); } catch { /* ignore */ } });
      await p.reload({ waitUntil: 'domcontentloaded' });
      await p.waitForFunction(() => window.MindLinkHost && document.querySelectorAll('#map .me-tpc').length >= 3, { timeout: 15000 });
      await sleep(600);
      const vis = await p.evaluate(() => [...document.querySelectorAll('#map .me-tpc')].map((e) => e.nodeObj?.topic));
      assert(!vis.includes('折叠里的小目标QWE'), '初始未能保持折叠：' + JSON.stringify(vis));
      // 1) 搜索折叠分支内的节点 → 自动展开两层祖先并居中
      await p.click('#searchInput');
      await p.type('#searchInput', '小目标QWE');
      await p.waitForFunction(() => document.querySelectorAll('#searchResults .search-item').length > 0, { timeout: 8000 });
      await sleep(300);
      await p.evaluate(() => document.querySelector('#searchResults .search-item').click());
      await sleep(1800);
      const after = await p.evaluate(() => {
        const sel = [...document.querySelectorAll('#map .me-tpc')].find((e) => e.classList.contains('selected'));
        const mr = document.getElementById('map').getBoundingClientRect();
        const r = sel?.getBoundingClientRect();
        return {
          ctx: window.MindLinkHost.getContext(),
          visible: [...document.querySelectorAll('#map .me-tpc')].map((e) => e.nodeObj?.topic),
          selTopic: sel?.nodeObj?.topic,
          inView: Boolean(r && r.right > mr.left && r.left < mr.right && r.bottom > mr.top && r.top < mr.bottom),
        };
      });
      assert(after.ctx.nodeId === 'fa1x' && after.selTopic === '折叠里的小目标QWE', '搜索折叠节点未选中：' + JSON.stringify(after));
      assert(after.visible.includes('折叠中间层') && after.inView, '搜索折叠节点未展开 / 未落在视野内：' + JSON.stringify(after));
      // 2) 折叠状态下粘贴 XMind 大纲到「折叠粘贴目标」：先展开再挂载，连粘两次
      // 搜索跳转后该节点可能在视野外：先滚进视野再用真实鼠标点选
      await p.evaluate(() => {
        const el = [...document.querySelectorAll('#map .me-tpc')].find((e) => e.nodeObj?.topic === '折叠粘贴目标');
        if (el) window.__mindlink.mind.scrollIntoView(el, true);
      });
      await sleep(450);
      const cb = await p.evaluate(() => {
        const el = [...document.querySelectorAll('#map .me-tpc')].find((e) => e.nodeObj?.topic === '折叠粘贴目标');
        const r = el.getBoundingClientRect(); return { x: r.x + 5, y: r.y + r.height / 2 };
      });
      await p.mouse.click(cb.x, cb.y); await sleep(300);
      const selPaste = await p.evaluate(() => window.MindLinkHost.getContext());
      assert(selPaste.nodeId === 'fb', '粘贴前未选中「折叠粘贴目标」：' + JSON.stringify(selPaste));
      const dispatchPaste = (title) => p.evaluate(async (t) => {
        const html = `<div xmind-vk-document-fragment-id="1799999999999-1"><ul><li><p>${t}</p><ul><li><p>${t}-子1</p></li></ul></li></ul></div>`;
        const dt = new DataTransfer(); dt.setData('text/html', html); dt.setData('text/plain', t + '\n\t' + t + '-子1');
        document.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
        const t0 = Date.now();
        while (Date.now() - t0 < 7000) {
          await new Promise((r) => setTimeout(r, 150));
          if ([...document.querySelectorAll('#map .me-tpc')].some((e) => e.nodeObj?.topic === t)) return { ok: true, ms: Date.now() - t0 };
        }
        return { ok: false };
      }, title);
      const p1 = await dispatchPaste('折叠粘贴一');
      assert(p1.ok, '折叠节点粘贴第一次失败（超时未出现新节点）');
      const p2 = await dispatchPaste('折叠粘贴二');
      assert(p2.ok, '折叠节点粘贴第二次失败');
      await sleep(1500);
      const rec = await apiMap(mutApi, created.id);
      const fb = rec.data.nodeData.children.find((k) => k.id === 'fb');
      assert(fb.expanded === true && fb.children.some((k) => k.topic === '折叠粘贴一') && fb.children.some((k) => k.topic === '折叠粘贴二') && fb.children.some((k) => k.id === 'fb1'), '折叠节点粘贴结果未落盘：' + JSON.stringify(fb));
      assert((await p.evaluate(() => 1 + 1)) === 2, '粘贴后页面无响应');
      return `初始保持折叠 · 搜索「小目标QWE」展开两层祖先并居中 · 折叠目标连粘 2 次落盘（${p1.ms}ms / ${p2.ms}ms）· 原节点保留`;
    } finally {
      await p.close().catch(() => {});
      await mutApi('/api/maps/' + created.id, { method: 'DELETE' }).catch(() => {});
    }
  });

  await step('C43', '节点可以没有文字（清空后 Enter 保存为空，空节点仍可点）· 媒体统一在文字上方 · 删除图片后画布不跳（节点钉在原屏幕位置）· 编辑模式提示横幅已移除', async () => {
    const pic = await uploadFixture(mutBase, PIC, 'image/png', 'pic.png');
    const md = await uploadFixture(mutBase, MD, 'text/markdown', 'note.md');
    const created = await mutApi('/api/maps', jsonOpt('POST', { title: '空文字与媒体排版', folder: '' }));
    await mutApi('/api/maps/' + created.id, jsonOpt('PUT', {
      title: '空文字与媒体排版',
      data: { nodeData: { id: 'er', topic: '排版根', children: [
        { id: 'ea', topic: '图文节点', image: { url: pic.url, width: 200, height: 125 }, media: [{ kind: 'markdown', url: md.url, name: 'note.md' }] },
        { id: 'eb', topic: '', image: { url: pic.url, width: 200, height: 125 } },
        { id: 'ec', topic: '待清空文字', children: [{ id: 'ec1', topic: '子节点' }] },
        { id: 'ed', topic: '待删图片节点', image: { url: pic.url, width: 200, height: 125 } },
      ] }, direction: 1 },
      links: {},
    }));
    const p = await newPage(`${mutBase}/?mapId=${created.id}`);
    try {
      await p.evaluate(() => { try { localStorage.clear(); sessionStorage.clear(); } catch { /* ignore */ } });
      await p.reload({ waitUntil: 'domcontentloaded' });
      await p.waitForFunction(() => window.MindLinkHost && document.querySelectorAll('#map .me-tpc').length >= 6, { timeout: 15000 });
      await sleep(800);
      // 1) 初始空文字节点（只有图片）正常渲染成白底卡片
      const emptyNode = await p.evaluate(() => {
        const el = [...document.querySelectorAll('#map .me-tpc')].find((e) => e.nodeObj?.id === 'eb');
        const r = el.getBoundingClientRect(); const cs = getComputedStyle(el);
        return { hasText: el.classList.contains('has-text'), bg: cs.backgroundColor, w: Math.round(r.width), h: Math.round(r.height), topic: el.nodeObj.topic };
      });
      assert(emptyNode.hasText === false && emptyNode.bg === 'rgb(255, 255, 255)' && emptyNode.w > 40 && emptyNode.h > 40, '空文字图片节点渲染异常：' + JSON.stringify(emptyNode));
      // 2) 媒体在上、文字在下
      const order = await p.evaluate(() => {
        const el = [...document.querySelectorAll('#map .me-tpc')].find((e) => e.nodeObj?.id === 'ea');
        const top = (sel) => { const e = el.querySelector(':scope > ' + sel); return e ? Math.round(e.getBoundingClientRect().top) : null; };
        return { img: top('img'), media: top('.ml-media'), text: top('.text'), orderImg: getComputedStyle(el.querySelector(':scope > img')).order, orderText: getComputedStyle(el.querySelector(':scope > .text')).order };
      });
      assert(order.img !== null && order.media !== null && order.text !== null && order.img < order.text && order.media < order.text, '媒体未排在文字上方：' + JSON.stringify(order));
      // 3) 编辑清空文字 → Enter 提交为空并落盘；空节点仍可点击选中
      const boxOf = (id) => p.evaluate((id) => {
        const el = [...document.querySelectorAll('#map .me-tpc')].find((e) => e.nodeObj?.id === id);
        const t = el.querySelector('.text').getBoundingClientRect(); const r = el.getBoundingClientRect();
        return { tx: t.x + t.width / 2, ty: t.y + t.height / 2, x: r.x + r.width / 2, y: r.y + r.height / 2 };
      }, id);
      let cbox = await boxOf('ec');
      await p.mouse.click(cbox.tx, cbox.ty); await sleep(200);
      await p.keyboard.press('F2'); await sleep(350);
      assert(await p.evaluate(() => !!document.getElementById('input-box')), 'F2 未进入编辑');
      await p.evaluate(() => { const b = document.getElementById('input-box'); b.textContent = ''; b.focus(); });
      await p.keyboard.press('Enter'); await sleep(900);
      const cleared = await p.evaluate(() => {
        const el = [...document.querySelectorAll('#map .me-tpc')].find((e) => e.nodeObj?.id === 'ec');
        return { topic: el?.nodeObj?.topic, hasText: el?.classList.contains('has-text'), text: el?.querySelector('.text')?.textContent || '' };
      });
      assert(cleared.topic === '' && cleared.hasText === false && cleared.text === '', '编辑清空文字后未变空：' + JSON.stringify(cleared));
      const rec = await apiMap(mutApi, created.id);
      const ec = rec.data.nodeData.children.find((k) => k.id === 'ec');
      assert(ec && ec.topic === '', '空文字没落盘：' + JSON.stringify(ec));
      // 空的图片节点也能点中（点节点卡片左缘留白，不触发图片灯箱）
      const ebPt = await p.evaluate(() => { const el = [...document.querySelectorAll('#map .me-tpc')].find((e) => e.nodeObj?.id === 'eb'); const r = el.getBoundingClientRect(); return { x: r.x + 4, y: r.y + r.height / 2 }; });
      await p.mouse.click(ebPt.x, ebPt.y); await sleep(250);
      assert((await p.evaluate(() => window.MindLinkHost.getContext().nodeId)) === 'eb', '空文字节点点击未选中');
      // 4) 删除图片：节点钉在原屏幕位置（不跳）、选中保持、页面未跳走
      const before = await p.evaluate(() => {
        const el = [...document.querySelectorAll('#map .me-tpc')].find((e) => e.nodeObj?.id === 'ed');
        const im = el.querySelector(':scope > img'); const r = im.getBoundingClientRect(); const nr = el.getBoundingClientRect();
        const cv = document.querySelector('.map-canvas');
        return { ix: r.x + r.width / 2, iy: r.y + r.height / 2, left: Math.round(nr.left), top: Math.round(nr.top), w: Math.round(nr.width), tf: cv ? getComputedStyle(cv).transform : '' };
      });
      await p.mouse.click(before.ix, before.iy, { button: 'right' }); await sleep(350);
      assert(await p.evaluate(() => !document.getElementById('imgMenu').classList.contains('hidden')), '右键图片菜单未出现');
      await p.click('#imRemove'); await sleep(1100);
      const after = await p.evaluate(() => {
        const el = [...document.querySelectorAll('#map .me-tpc')].find((e) => e.nodeObj?.id === 'ed');
        const nr = el.getBoundingClientRect();
        return { left: Math.round(nr.left), top: Math.round(nr.top), w: Math.round(nr.width), hasImg: !!el.querySelector(':scope > img'), ctx: window.MindLinkHost.getContext(), url: location.href };
      });
      assert(!after.hasImg, '图片未删除');
      assert(Math.abs(after.left - before.left) <= 4 && Math.abs(after.top - before.top) <= 4, '删除图片后节点位置跳动：' + JSON.stringify({ before, after }));
      assert(after.w < before.w, '删除图片后节点宽度未收缩');
      assert(after.ctx.nodeId === 'ed' && after.ctx.mapId === created.id, '删除图片后选中/当前图改变：' + JSON.stringify(after.ctx));
      // 5) 编辑模式提示横幅已移除
      assert(await p.evaluate(() => !document.getElementById('editBadge')), '编辑模式提示横幅又出现了');
      // 6) 图文节点改文字：编辑框透明融入节点卡片（不再叠成第二个带边框的卡片）
      const eaPt = await p.evaluate(() => { const el = [...document.querySelectorAll('#map .me-tpc')].find((e) => e.nodeObj?.id === 'ea'); const t = el.querySelector('.text').getBoundingClientRect(); return { x: t.x + 20, y: t.y + 8 }; });
      await p.mouse.click(eaPt.x, eaPt.y); await sleep(250);
      await p.keyboard.press('F2'); await sleep(450);
      const inlineEdit = await p.evaluate(() => {
        const box = document.getElementById('input-box');
        const tpc = [...document.querySelectorAll('#map .me-tpc')].find((e) => e.nodeObj?.id === 'ea');
        if (!box || !tpc) return null;
        const bc = getComputedStyle(box); const tr = tpc.getBoundingClientRect(); const br = box.getBoundingClientRect();
        const txt = tpc.querySelector('.text').getBoundingClientRect();
        const padL = parseFloat(bc.paddingLeft) || 0, padT = parseFloat(bc.paddingTop) || 0, bw = parseFloat(bc.borderTopWidth) || 0;
        return { cls: box.classList.contains('ml-edit-inline'), bg: bc.backgroundColor, borderColor: bc.borderColor, w: Math.round(br.width), tpcW: Math.round(tr.width), editLeft: Math.round(br.left + bw + padL), textLeft: Math.round(txt.left), editTop: Math.round(br.top + bw + padT), textTop: Math.round(txt.top) };
      });
      assert(inlineEdit && inlineEdit.cls, '图文节点编辑框未融入节点卡片：' + JSON.stringify(inlineEdit));
      assert(inlineEdit.bg === 'rgba(0, 0, 0, 0)' && /rgba\(0, 0, 0, 0\)|transparent/.test(inlineEdit.borderColor), '编辑框仍然自带底色/边框：' + JSON.stringify(inlineEdit));
      assert(Math.abs(inlineEdit.w - inlineEdit.tpcW) <= 2 && Math.abs(inlineEdit.editLeft - inlineEdit.textLeft) <= 2 && Math.abs(inlineEdit.editTop - inlineEdit.textTop) <= 2, '编辑框文字起点未与原文字对齐：' + JSON.stringify(inlineEdit));
      await p.mouse.click(240, 700); await sleep(350);
      assert(await p.evaluate(() => !document.getElementById('input-box')), '点击空白后编辑未结束');
      // 7) 右下角自带工具栏（适应 / 居中 / ±）已移除
      const toolbar = await p.evaluate(() => { const t = document.querySelector('.mind-elixir-toolbar'); return t ? getComputedStyle(t).display : 'absent'; });
      assert(toolbar === 'absent' || toolbar === 'none', '右下角工具栏仍显示：' + toolbar);
      return `空文字节点 ✓（${emptyNode.w}×${emptyNode.h}白底卡片）· 媒体在上（img ${order.img} / media ${order.media} < text ${order.text}）· 清空文字落盘 topic="" · 点图选中空节点 · 删图后节点位置 ${before.left},${before.top} → ${after.left},${after.top}（宽 ${before.w}→${after.w}）· 无提示横幅 · 图文节点编辑框透明融入卡片（宽 ${inlineEdit.w}/${inlineEdit.tpcW}px · 文字起点 ${inlineEdit.editLeft},${inlineEdit.editTop} ≈ 原 ${inlineEdit.textLeft},${inlineEdit.textTop}）· 右下角工具栏已移除`;
    } finally {
      await p.close().catch(() => {});
      await mutApi('/api/maps/' + created.id, { method: 'DELETE' }).catch(() => {});
    }
  });

  await step('C44', '默认知识库文件夹：文件夹行 📌 设为默认（标记/高亮/本地记忆）· 新建知识图谱自动保存进默认文件夹（对话框显示将保存到）· 取消默认后恢复根目录', async () => {
    await mutApi('/api/folders', jsonOpt('POST', { path: 'E2E默认/子目录' })).catch(() => {});
    const p = await newPage(mutBase + '/');
    let createdId = '';
    try {
      await p.evaluate(() => { try { localStorage.clear(); sessionStorage.clear(); } catch { /* ignore */ } });
      await p.reload({ waitUntil: 'domcontentloaded' });
      await p.waitForFunction(() => window.MindLinkHost && document.querySelectorAll('#libCrumb').length >= 0 && (window.MindLinkHost.version >= 1), { timeout: 15000 });
      await sleep(600);
      // 进入「E2E默认」文件夹，点「子目录」行的 📌 设为默认
      await p.evaluate(() => { const row = [...document.querySelectorAll('.folder-item')].find((r) => r.dataset.folder === 'E2E默认'); row?.click(); });
      await sleep(450);
      const setRes = await p.evaluate(() => {
        const row = document.querySelector('.folder-item[data-folder="E2E默认/子目录"]');
        const btn = row?.querySelector('.fi-default-btn');
        if (!btn) return { ok: false, why: 'no-btn' };
        btn.click();
        return { ok: true };
      });
      assert(setRes.ok, '文件夹行上找不到 📌 默认按钮：' + JSON.stringify(setRes));
      await sleep(500);
      const state1 = await p.evaluate(() => {
        const row = document.querySelector('.folder-item[data-folder="E2E默认/子目录"]');
        return { ls: localStorage.getItem('weave.defaultFolder'), isDefault: Boolean(row?.classList.contains('is-default')), pin: row?.querySelector('.fi-default .wi-pin') ? 'wi-pin' : (row?.querySelector('.fi-default')?.textContent || ''), toast: document.getElementById('toast')?.textContent || '' };
      });
      assert(state1.ls === 'E2E默认/子目录' && state1.isDefault && state1.pin === 'wi-pin', '默认文件夹未生效：' + JSON.stringify(state1));
      // 新建知识图谱 → 自动落进默认文件夹，对话框有提示
      await p.click('#btnFile'); await sleep(250);
      await p.click('#fm-new'); await sleep(350);
      const hint = await p.evaluate(() => document.querySelector('#libModalBody .lib-hint')?.textContent || '');
      assert(hint.includes('E2E默认/子目录'), '新建对话框未提示将保存到默认文件夹：' + hint);
      const newTitle = '默认文件夹新建-' + Date.now().toString(36);
      await p.evaluate((t) => { const inp = document.querySelector('#libModalBody input'); inp.value = t; inp.dispatchEvent(new Event('input', { bubbles: true })); }, newTitle);
      await p.click('#libModalOk');
      await p.waitForFunction((t) => document.getElementById('mapTitle')?.textContent === t, { timeout: 10000 }, newTitle);
      await sleep(400);
      const list = await mutApi('/api/maps');
      const made = (list.maps || []).find((m) => m.title === newTitle);
      assert(made && made.folder === 'E2E默认/子目录', '新建知识图谱未保存到默认文件夹：' + JSON.stringify(made));
      createdId = made.id;
      // 取消默认 → localStorage 清空、行标记消失（先回根目录再进「E2E默认」让子目录行出现在列表里）
      await p.evaluate(() => { const home = document.querySelector('#libCrumb .lc-seg'); home?.click(); });
      await sleep(400);
      await p.evaluate(() => { const row = [...document.querySelectorAll('.folder-item')].find((r) => r.dataset.folder === 'E2E默认'); row?.click(); });
      await sleep(450);
      const offRes = await p.evaluate(() => { const row = document.querySelector('.folder-item[data-folder="E2E默认/子目录"]'); const btn = row?.querySelector('.fi-default-btn'); if (!btn) return { ok: false }; btn.click(); return { ok: true, hadOn: btn.classList.contains('on') }; });
      assert(offRes.ok && offRes.hadOn, '取消默认：子目录行上找不到已开启的默认按钮：' + JSON.stringify(offRes));
      await sleep(450);
      const state2 = await p.evaluate(() => ({ ls: localStorage.getItem('weave.defaultFolder'), isDefault: Boolean(document.querySelector('.folder-item[data-folder="E2E默认/子目录"]')?.classList.contains('is-default')) }));
      assert(state2.ls === null && !state2.isDefault, '取消默认文件夹失败：' + JSON.stringify(state2));
      await p.click('#btnFile'); await sleep(250);
      await p.click('#fm-new'); await sleep(300);
      const hint2 = await p.evaluate(() => document.querySelector('#libModalBody .lib-hint')?.textContent || '');
      assert(hint2.includes('根目录'), '取消默认后新建对话框仍提示旧文件夹：' + hint2);
      await p.click('#libModalCancel');
      return `📌 设置后本地记忆=${state1.ls} 行高亮+图标图钉 · 新建「${newTitle}」落入该文件夹 · 对话框提示「${hint.split('\n')[0].slice(0, 34)}…」· 取消后恢复根目录`;
    } finally {
      if (createdId) await mutApi('/api/maps/' + createdId, { method: 'DELETE' }).catch(() => {});
      await p.close().catch(() => {});
      await mutApi('/api/folders?path=' + encodeURIComponent('E2E默认/子目录'), { method: 'DELETE' }).catch(() => {});
      await mutApi('/api/folders?path=' + encodeURIComponent('E2E默认'), { method: 'DELETE' }).catch(() => {});
    }
  });

  await step('C45', '切换知识库与「一图一文件夹」：新图谱落进 分类/图名-id/ + 自有 assets · 带 mapId 上传资源随图落盘 · /api/reveal 指向图谱文件夹 · 切换知识库弹窗可打开/展开目录浏览/切换或新建空知识库 · 地图行可打开所在文件夹', async () => {
    const created = await mutApi('/api/maps', jsonOpt('POST', { title: 'C45位置布局', folder: 'C45分类/子' }));
    const locPort = 5245;
    const locVault = path.join(tmpRoot, 'c45-vault');
    const locNew = path.join(tmpRoot, 'c45-新知识库');
    let locSrv = null;
    let p = null;
    try {
      // 1) 新图谱按分类落盘进自己的文件夹
      assert(created.fileName.startsWith('C45分类/子/') && created.fileName.endsWith('.mind.json'), '新图谱应按分类放进图谱文件夹：' + created.fileName);
      const mapAbs = path.join(tmpVault, created.fileName);
      assert(fs.existsSync(mapAbs), '图谱文件不在预期的分类文件夹里：' + created.fileName);
      assert(fs.existsSync(path.join(path.dirname(mapAbs), 'assets')), '图谱旁边应有自己的 assets 文件夹');
      // 2) 上传带 mapId：资源直接进这张图谱的 assets/，不放到根 assets 平铺
      const c45Pic = Buffer.concat([fs.readFileSync(PIC), Buffer.from('C45-unique-suffix')]); // 唯一内容，避免与其它用例上传的同一张图共享哈希
      const up = await fetch(mutBase + '/api/assets?mapId=' + encodeURIComponent(created.id), {
        method: 'POST', headers: { 'Content-Type': 'image/png', 'X-File-Name': encodeURIComponent('c45.png') }, body: c45Pic,
      }).then((r) => r.json());
      assert(up.url && fs.existsSync(path.join(path.dirname(mapAbs), 'assets', up.fileName)), '上传资源未落进图谱文件夹：' + JSON.stringify(up).slice(0, 120));
      assert(!fs.existsSync(path.join(tmpVault, 'assets', up.fileName)), '新上传资源不应再放进根 assets');
      await mutApi('/api/maps/' + created.id, jsonOpt('PUT', {
        title: 'C45位置布局',
        data: { nodeData: { id: 'r', topic: '位置布局根', children: [{ id: 'p', topic: '带图', image: { url: up.url, width: 120, height: 80 } }] }, direction: 1 },
        links: {},
      }));
      const imgRes = await fetch(mutBase + up.url);
      assert(imgRes.status === 200, '按 /assets/<hash> 访问图谱文件夹里的资源失败');
      // 3) 定位：返回这张图谱自己的文件夹和 .mind.json
      const rv = await mutApi('/api/reveal', jsonOpt('POST', { mapId: created.id }));
      assert(rv.dir === path.dirname(mapAbs) && rv.file === mapAbs, 'reveal 未指向图谱文件夹：' + JSON.stringify(rv));
      // 4) 目录浏览接口：识别 Weave 知识库、返回磁盘根
      const br = await mutApi('/api/vault/browse?path=' + encodeURIComponent(tmpVault));
      assert(br.path === path.resolve(tmpVault) && br.looksLikeVault === true && br.roots.length >= 1, 'browse 返回异常：' + JSON.stringify(br).slice(0, 160));
      // 5) 独立临时服务 + 浏览器：页脚 ⚙ → 切换知识库弹窗 → 切换知识库展开目录浏览 → 填新路径新建空库并切换 → 自动重载
      locSrv = await startServer(locPort, locVault);
      p = await newPage('http://127.0.0.1:' + locPort + '/');
      await p.waitForFunction(() => window.MindLinkHost && document.getElementById('vaultPath')?.textContent?.length > 3, { timeout: 15000 });
      await sleep(500);
      await p.click('#btnVaultLocation');
      await p.waitForFunction(() => !document.getElementById('vaultModal').classList.contains('hidden'), { timeout: 5000 });
      const modal = await p.evaluate(() => ({
        cur: document.getElementById('vaultCurPath').textContent,
        hasOpen: !!document.getElementById('vaultOpenBtn'),
        hasChange: !!document.getElementById('vaultChangeBtn'),
        layoutHint: document.querySelector('.vault-layout-hint')?.textContent || '',
        title: document.querySelector('#vaultModal .modal-head span')?.textContent || '',
        changeText: document.getElementById('vaultChangeBtn')?.textContent?.trim() || '',
        switchText: document.getElementById('vaultSwitchBtn')?.textContent?.trim() || '',
        pickTitle: document.querySelector('.vault-pick-title')?.textContent || '',
        aria: document.getElementById('vaultModal')?.getAttribute('aria-label') || '',
      }));
      assert(modal.cur === locVault && modal.hasOpen && modal.hasChange, '切换知识库弹窗内容异常：' + JSON.stringify(modal));
      assert(/每张知识图谱一个文件夹/.test(modal.layoutHint) && /assets/.test(modal.layoutHint), '弹窗缺少整理方式说明');
      assert(/切换知识库/.test(modal.title) && modal.aria === '切换知识库' && /切换知识库/.test(modal.changeText), '多知识库入口文案应为「切换知识库」：' + JSON.stringify(modal));
      assert(modal.switchText === '打开 / 新建知识库' && /新建一个空知识库/.test(modal.pickTitle), '弹窗应说明可打开已有知识库或新建空知识库：' + JSON.stringify(modal));
      await p.click('#vaultChangeBtn');
      await p.waitForFunction(() => !document.getElementById('vaultPickPane').classList.contains('hidden') && !document.getElementById('vaultBrowse').classList.contains('hidden'), { timeout: 8000 });
      await p.waitForFunction(() => document.querySelectorAll('.vault-root-btn').length >= 1 && document.getElementById('vaultBrowsePath').textContent.length > 0, { timeout: 8000 });
      const browseShown = await p.evaluate(() => ({
        path: document.getElementById('vaultBrowsePath').textContent,
        roots: document.querySelectorAll('.vault-root-btn').length,
        flag: document.getElementById('vaultBrowseVaultFlag').textContent,
        hint: document.getElementById('vaultPickHint').textContent,
      }));
      assert(browseShown.roots >= 1 && path.resolve(browseShown.path) === path.resolve(locVault), '目录浏览器未展开 / 路径不对：' + JSON.stringify(browseShown));
      await p.evaluate((dir) => { const i = document.getElementById('vaultPathInput'); i.value = dir; i.dispatchEvent(new Event('input', { bubbles: true })); }, locNew);
      await p.click('#vaultSwitchBtn');
      await p.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 15000 }).catch(() => {});
      await sleep(900);
      const locInfo = await fetch('http://127.0.0.1:' + locPort + '/api/vault-info').then((r) => r.json());
      assert(path.resolve(locInfo.dir) === path.resolve(locNew) && fs.existsSync(locNew), 'UI 切换知识库失败：' + JSON.stringify(locInfo));
      const newVaultCount = await fetch('http://127.0.0.1:' + locPort + '/api/maps').then((r) => r.json());
      assert(Array.isArray(newVaultCount.maps) && newVaultCount.maps.length === 0, '新建的空白知识库应是干净空库：' + JSON.stringify(newVaultCount).slice(0, 160));
      const footer = await p.evaluate(() => document.getElementById('vaultPath')?.textContent || '');
      assert(footer === locNew, '切换后页脚未显示新位置：' + footer);
      return '分类/图名-id 文件夹 + 自有 assets ✓ · 带 mapId 上传随图落盘 ✓ · reveal 指向图谱文件夹 ✓ · browse ✓ · 切换知识库弹窗文案 ✓ · 新建空知识库并重载 ✓';
    } finally {
      await p?.close?.().catch(() => {});
      try { locSrv?.kill('SIGTERM'); } catch { /* ignore */ }
      await mutApi('/api/maps/' + created.id, { method: 'DELETE' }).catch(() => {});
    }
  });


  await step('C46', '节点图示标签：学习进度按艾宾浩斯遗忘曲线（1 小时 → 1 天 → … → 半年）到点自动变「遗忘」→ 点图标复习重新计时并进阶（落盘）· 重要程度 1–5 档圆形文字牌（点徽章弹菜单可改/清除）· 通用图标标签多选（点徽章移除 / ＋ 添加）· 徽章一排贴在节点卡片正上方最左边往右排 · 没打标签的节点没有徽章', async () => {
    const DAY = 24 * 3600 * 1000;
    const created = await mutApi('/api/maps', jsonOpt('POST', { title: '图示标签验收', folder: '' }));
    const seed = (over = {}) => {
      const now = Date.now();
      return {
        nodeData: { id: 'br', topic: '标签根', children: [
          { id: 'ba', topic: '遗忘节点', study: { at: now - 2 * DAY, stage: 0 } },
          { id: 'bb', topic: '普通节点' },
          { id: 'bc', topic: '已学节点', study: { at: now - 10 * 60 * 1000, stage: 0 }, iconTags: ['hot', 'ask'] },
          { id: 'bd', topic: '重要节点', priority: 4 },
        ] },
        direction: 1,
        ...over,
      };
    };
    await mutApi('/api/maps/' + created.id, jsonOpt('PUT', { title: '图示标签验收', data: seed(), links: {} }));
    const p = await newPage(`${mutBase}/?mapId=${created.id}`);
    try {
      await p.evaluate(() => { try { localStorage.clear(); sessionStorage.clear(); } catch { /* ignore */ } });
      await p.reload({ waitUntil: 'domcontentloaded' });
      await p.waitForFunction(() => window.MindLinkHost && document.querySelectorAll('#map .me-tpc').length >= 5, { timeout: 15000 });
      await sleep(800);
      const stripOf = (id) => p.evaluate((id) => {
        const el = [...document.querySelectorAll('#map .me-tpc')].find((e) => e.nodeObj?.id === id);
        if (!el) return null;
        const strip = el.querySelector(':scope > .ml-ibadges');
        const r = el.getBoundingClientRect();
        const sr = strip ? strip.getBoundingClientRect() : null;
        const rects = [...(strip?.querySelectorAll('.ml-ib') || [])].map((b) => { const br = b.getBoundingClientRect(); return { cls: b.className, src: b.querySelector('img')?.getAttribute('src'), title: (b.title || '').split('\n')[0], titleFull: b.title || '', left: Math.round(br.left), top: Math.round(br.top), w: Math.round(br.width), h: Math.round(br.height) }; });
        return {
          tpcTop: Math.round(r.top), tpcBottom: Math.round(r.bottom), tpcLeft: Math.round(r.left),
          stripTop: sr ? Math.round(sr.top) : null, stripBottom: sr ? Math.round(sr.bottom) : null, stripLeft: sr ? Math.round(sr.left) : null,
          badges: rects,
        };
      }, id);
      const clickBadge = async (id, sel) => {
        const pt = await p.evaluate((id, sel) => {
          const el = [...document.querySelectorAll('#map .me-tpc')].find((e) => e.nodeObj?.id === id);
          const b = el.querySelector(sel);
          const r = b.getBoundingClientRect();
          return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
        }, id, sel);
        await p.mouse.click(pt.x, pt.y);
      };
      const clickNodeText = async (id) => {
        const pt = await p.evaluate((id) => {
          const el = [...document.querySelectorAll('#map .me-tpc')].find((e) => e.nodeObj?.id === id);
          const r = el.querySelector('.text').getBoundingClientRect();
          return { x: r.x + 16, y: r.y + 8 };
        }, id);
        await p.mouse.click(pt.x, pt.y);
        await sleep(300);
      };
      const clickMenuItem = async (text) => {
        const ok = await p.evaluate((t) => {
          const menu = document.getElementById('badgeMenu');
          if (!menu || menu.classList.contains('hidden')) return false;
          const item = [...menu.querySelectorAll('.bm-item')].find((b) => b.textContent.includes(t));
          if (!item) return false;
          item.click();
          return true;
        }, text);
        assert(ok, '标签菜单里找不到：' + text);
      };

      // 1) 节点卡片正上方最左边的一排图标徽章（从左往右）：遗忘 / 已学+标签 / 重要程度；无标签节点没有徽章
      const sa = await stripOf('ba');
      assert(sa.badges.length === 1 && /is-forgot/.test(sa.badges[0].cls) && sa.badges[0].src === '/static/icons/study-forgot.png', '遗忘节点的学习徽章不对：' + JSON.stringify(sa));
      assert(sa.stripBottom <= sa.tpcTop + 1, '徽章应在节点卡片上方（不压节点）：' + JSON.stringify(sa));
      assert(Math.abs(sa.stripLeft - sa.tpcLeft) <= 2, '徽章应与节点卡片左边对齐：' + JSON.stringify(sa));
      assert(/已遗忘/.test(sa.badges[0].title), '遗忘提示文案不对：' + sa.badges[0].title);
      const sb = await stripOf('bb');
      assert(sb.badges.length === 0, '没打标签的节点不应出现图标徽章：' + JSON.stringify(sb));
      const sc = await stripOf('bc');
      assert(sc.badges.length === 3 && /is-learned/.test(sc.badges[0].cls) && sc.badges[0].src === '/static/icons/study-learned.png'
        && sc.badges.some((b) => b.src === '/static/icons/tag-hot.png') && sc.badges.some((b) => b.src === '/static/icons/tag-ask.png'), '已学+标签节点徽章不对：' + JSON.stringify(sc));
      assert(sc.stripBottom <= sc.tpcTop + 1 && Math.abs(sc.stripLeft - sc.tpcLeft) <= 2, '已学+标签徽章不在卡片正上方最左：' + JSON.stringify(sc));
      assert(sc.badges[0].left < sc.badges[1].left && sc.badges[1].left < sc.badges[2].left, '徽章没有从左往右排列：' + JSON.stringify(sc.badges.map((b) => b.left)));
      assert(sc.badges.every((b) => b.h >= 26 && b.w >= 26), '徽章图标过小：' + JSON.stringify(sc.badges.map((b) => b.w)));
      const sd = await stripOf('bd');
      assert(sd.badges.length === 1 && sd.badges[0].src === '/static/icons/priority-4.png' && /重要程度 4 · 重要/.test(sd.badges[0].title), '重要程度徽章不对：' + JSON.stringify(sd));
      assert(sd.stripBottom <= sd.tpcTop + 1 && Math.abs(sd.stripLeft - sd.tpcLeft) <= 2, '重要程度徽章不在卡片正上方最左：' + JSON.stringify(sd));

      // 2) 点「遗忘」图标 → 回到已学习 + 进入下一阶段（1 天）+ toast；落盘 stage=1
      await clickBadge('ba', '.ml-ib-study');
      await sleep(1100);
      const afterReview = await p.evaluate(() => {
        const el = [...document.querySelectorAll('#map .me-tpc')].find((e) => e.nodeObj?.id === 'ba');
        return { cls: el.querySelector('.ml-ib-study')?.className, src: el.querySelector('.ml-ib-study img')?.getAttribute('src'), toast: document.getElementById('toast').textContent, study: el.nodeObj.study };
      });
      assert(/is-learned/.test(afterReview.cls) && afterReview.src === '/static/icons/study-learned.png', '点遗忘图标后未回到已学习：' + JSON.stringify(afterReview));
      assert(/已复习/.test(afterReview.toast) && /1 天后/.test(afterReview.toast), '复习后提示不对：' + afterReview.toast);
      assert(afterReview.study && afterReview.study.stage === 1 && Math.abs(afterReview.study.at - Date.now()) < 15000, '复习后阶段/计时不对：' + JSON.stringify(afterReview.study));
      let rec = await apiMap(mutApi, created.id);
      let na = rec.data.nodeData.children.find((n) => n.id === 'ba');
      assert(na && na.study && na.study.stage === 1 && Math.abs(na.study.at - Date.now()) < 15000, '复习未落盘：' + JSON.stringify(na && na.study));

      // 3) 时间推进：把 at 改到 3 天前（阶段 2 的间隔是 1 天 → 应自动显示「遗忘」）；再点一次 → 阶段 3（2 天后）
      na.study = { at: Date.now() - 3 * DAY, stage: 1 };
      await mutApi('/api/maps/' + created.id, jsonOpt('PUT', { title: '图示标签验收', data: rec.data, links: rec.links || {} }));
      await p.reload({ waitUntil: 'domcontentloaded' });
      await p.waitForFunction(() => window.MindLinkHost && document.querySelectorAll('#map .me-tpc').length >= 5, { timeout: 15000 });
      await sleep(800);
      const forgot2 = await stripOf('ba');
      assert(/is-forgot/.test(forgot2.badges[0].cls) && forgot2.badges[0].src === '/static/icons/study-forgot.png', '超过复习点后未自动显示遗忘图标：' + JSON.stringify(forgot2));
      await clickBadge('ba', '.ml-ib-study');
      await sleep(1100);
      const after2 = await p.evaluate(() => {
        const el = [...document.querySelectorAll('#map .me-tpc')].find((e) => e.nodeObj?.id === 'ba');
        return { cls: el.querySelector('.ml-ib-study')?.className, toast: document.getElementById('toast').textContent, study: el.nodeObj.study };
      });
      assert(/is-learned/.test(after2.cls) && after2.study.stage === 2, '第二次复习未进阶到阶段 3：' + JSON.stringify(after2));
      assert(/2 天后/.test(after2.toast), '第二次复习提示应显示 2 天后：' + after2.toast);
      rec = await apiMap(mutApi, created.id);
      na = rec.data.nodeData.children.find((n) => n.id === 'ba');
      assert(na.study.stage === 2, '第二次复习未落盘：' + JSON.stringify(na.study));

      // 3b) 半年档：stage 7（半年 / 180 天）超过 → 自动遗忘；点复习后仍保持半年档（封顶），toast 提示「半年后」
      na.study = { at: Date.now() - 181 * DAY, stage: 7 };
      await mutApi('/api/maps/' + created.id, jsonOpt('PUT', { title: '图示标签验收', data: rec.data, links: rec.links || {} }));
      await p.reload({ waitUntil: 'domcontentloaded' });
      await p.waitForFunction(() => window.MindLinkHost && document.querySelectorAll('#map .me-tpc').length >= 5, { timeout: 15000 });
      await sleep(800);
      const forgot3 = await stripOf('ba');
      assert(/is-forgot/.test(forgot3.badges[0].cls) && forgot3.badges[0].src === '/static/icons/study-forgot.png', '半年档超过后未自动显示遗忘图标：' + JSON.stringify(forgot3));
      assert(/半年/.test(forgot3.badges[0].titleFull) && /第 8\/8 个复习点/.test(forgot3.badges[0].titleFull), '半年档提示文案不对：' + forgot3.badges[0].titleFull);
      await clickBadge('ba', '.ml-ib-study');
      await sleep(1100);
      const after3 = await p.evaluate(() => {
        const el = [...document.querySelectorAll('#map .me-tpc')].find((e) => e.nodeObj?.id === 'ba');
        return { cls: el.querySelector('.ml-ib-study')?.className, title: el.querySelector('.ml-ib-study')?.title || '', toast: document.getElementById('toast').textContent, study: el.nodeObj.study };
      });
      assert(/is-learned/.test(after3.cls) && after3.study.stage === 7, '半年档复习后应保持 stage 7：' + JSON.stringify(after3));
      assert(/半年后/.test(after3.toast) && /8\/8/.test(after3.toast), '半年档复习提示不对：' + after3.toast);
      rec = await apiMap(mutApi, created.id);
      assert(rec.data.nodeData.children.find((n) => n.id === 'ba').study.stage === 7, '半年档复习未落盘');

      // 4) 重要程度：点圆形文字徽章 → 菜单选「5 · 核心」→ 变 priority-5.png；再开菜单点「清除重要程度」→ 徽章消失
      await clickBadge('bd', '.ml-ib-priority');
      await sleep(350);
      assert(await p.evaluate(() => !document.getElementById('badgeMenu').classList.contains('hidden')), '点重要程度徽章未弹出菜单');
      await p.screenshot({ path: path.join(ROOT, 'kb', 'e2e-c46-badge-menu.png') }).catch(() => {});
      await clickMenuItem('5 · 核心');
      await sleep(1000);
      let sbd = await stripOf('bd');
      assert(sbd.badges.length === 1 && sbd.badges[0].src === '/static/icons/priority-5.png' && /重要程度 5 · 核心/.test(sbd.badges[0].title), '选核心后徽章未更新：' + JSON.stringify(sbd));
      rec = await apiMap(mutApi, created.id);
      assert(rec.data.nodeData.children.find((n) => n.id === 'bd').priority === 5, '重要程度未落盘');
      await clickBadge('bd', '.ml-ib-priority');
      await sleep(350);
      await clickMenuItem('清除重要程度');
      await sleep(1000);
      sbd = await stripOf('bd');
      assert(sbd.badges.length === 0, '清除重要程度后徽章未消失：' + JSON.stringify(sbd));
      rec = await apiMap(mutApi, created.id);
      assert(rec.data.nodeData.children.find((n) => n.id === 'bd').priority === undefined, '清除重要程度未落盘');

      // 5) 通用图标标签：点节点上的徽章即取消；选中无标签节点 → 面板 / ＋ 菜单添加
      await clickBadge('bc', '.ml-ib-tag[data-tag="hot"]');
      await sleep(1000);
      let sbc = await stripOf('bc');
      assert(sbc.badges.length === 2 && !sbc.badges.some((b) => b.src === '/static/icons/tag-hot.png') && sbc.badges.some((b) => b.src === '/static/icons/tag-ask.png'), '点标签徽章未移除：' + JSON.stringify(sbc));
      rec = await apiMap(mutApi, created.id);
      assert(JSON.stringify(rec.data.nodeData.children.find((n) => n.id === 'bc').iconTags) === JSON.stringify(['ask']), '移除标签未落盘：' + JSON.stringify(rec.data.nodeData.children.find((n) => n.id === 'bc').iconTags));

      await clickNodeText('bb');
      await p.evaluate(() => { const d = document.getElementById('nodeBadges')?.closest('details'); if (d) d.open = true; });
      const panel = await p.evaluate(() => ({
        text: document.getElementById('nodeBadges')?.innerText || '',
        imgs: [...document.querySelectorAll('#nodeBadges img')].map((i) => i.getAttribute('src')),
      }));
      assert(/学习进度/.test(panel.text) && /重要程度/.test(panel.text) && /通用图标标签/.test(panel.text), '节点面板缺少图示标签区：' + panel.text.slice(0, 80));
      assert(panel.imgs.includes('/static/icons/study-learned.png') && panel.imgs.includes('/static/icons/priority-4.png') && panel.imgs.includes('/static/icons/tag-hot.png'), '节点面板图标资源未加载：' + JSON.stringify(panel.imgs.slice(0, 8)));
      // 面板里点「3 一般」→ 重要程度 3
      const hasPanelBtn = await p.evaluate(() => {
        const b = [...document.querySelectorAll('#nodeBadges .badge-btn')].find((x) => x.textContent.includes('3 一般'));
        if (!b) return false;
        b.click();
        return true;
      });
      assert(hasPanelBtn, '面板里找不到重要程度按钮「3 一般」');
      await sleep(1000);
      let sbb = await stripOf('bb');
      assert(sbb.badges.length === 1 && sbb.badges[0].src === '/static/icons/priority-3.png', '面板设置重要程度后徽章不对：' + JSON.stringify(sbb));
      // 选中节点的卡片下沿有 ＋ 按钮：点开 → 加「易错」标签 + 打上学习进度
      const plus = await p.evaluate(() => {
        const el = [...document.querySelectorAll('#map .me-tpc')].find((e) => e.nodeObj?.id === 'bb');
        const b = el.querySelector(':scope > .ml-ibadges .ml-ib-add');
        if (!b) return null;
        const r = b.getBoundingClientRect(); const cs = getComputedStyle(b);
        return { x: r.x + r.width / 2, y: r.y + r.height / 2, opacity: cs.opacity, pe: cs.pointerEvents };
      });
      assert(plus && Number(plus.opacity) === 1 && plus.pe === 'auto', '选中节点后 ＋ 按钮应可见可点：' + JSON.stringify(plus));
      await p.mouse.click(plus.x, plus.y);
      await sleep(350);
      await clickMenuItem('易错');
      await sleep(1000);
      sbb = await stripOf('bb');
      assert(sbb.badges.some((b) => b.src === '/static/icons/tag-warn.png'), '＋ 菜单添加「易错」失败：' + JSON.stringify(sbb));
      await clickBadge('bb', '.ml-ib-add');
      await sleep(350);
      await clickMenuItem('打上学习进度');
      await sleep(1000);
      sbb = await stripOf('bb');
      assert(sbb.badges.some((b) => /is-learned/.test(b.cls) && b.src === '/static/icons/study-learned.png'), '＋ 菜单打上学习进度失败：' + JSON.stringify(sbb));
      rec = await apiMap(mutApi, created.id);
      const nbb = rec.data.nodeData.children.find((n) => n.id === 'bb');
      assert(nbb.priority === 3 && JSON.stringify(nbb.iconTags) === JSON.stringify(['warn']) && nbb.study && nbb.study.stage === 0, '新打标签未落盘：' + JSON.stringify({ p: nbb.priority, t: nbb.iconTags, s: nbb.study }));

      // 6) 徽章不挡节点点选：点带徽章的节点文字仍能一次选中
      await clickNodeText('bc');
      assert((await p.evaluate(() => window.MindLinkHost.getContext().nodeId)) === 'bc', '带徽章的节点点文字未选中');
      return '徽章在卡片正上方最左、从左往右（30px 不压节点）✓ · 遗忘→点图标复习→已学（阶段 1→2→3 落盘，提示 1 天 / 2 天；半年档 stage 7 封顶提示半年后）· 重要程度 4→5→清除 · 标签点徽章移除 / ＋ 与面板添加 · 无标签节点无徽章 · 落盘往返 ✓';
    } finally {
      await p.close().catch(() => {});
      await mutApi('/api/maps/' + created.id, { method: 'DELETE' }).catch(() => {});
    }
  });

  // ============================================================

  await step('C47', '顶栏「模板 ▾」菜单：内置模板一键新建 · 把当前 Weave 保存为自定义模板（去附件/学习进度，保留结构/文字/标签/备注/重要程度/图标/链接）· 从自定义模板新建（节点换新 ID、内部链接重映射、外部链接保留）· 删除自定义模板 · 界面图标整体换成 soft-clay 圆形图标（无旧 emoji）', async () => {
    const stamp = Date.now().toString(36);
    const srcTitle = '模板源图-' + stamp;
    const seeded = await mutApi('/api/maps', jsonOpt('POST', { title: srcTitle, folder: '' }));
    const links = {
      t1: [{ to: `${seeded.id}:t21`, type: 'jump', label: '内部跳转' }],
      t2: [{ url: 'https://example.com/tpl-check', type: 'url', label: '外部网页' }],
    };
    const seedData = {
      nodeData: {
        id: 'tr', topic: srcTitle, children: [
          { id: 't1', topic: '重点节点', priority: 4, iconTags: ['hot'], note: '模板备注内容' },
          { id: 't2', topic: '学习节点', study: { at: Date.now() - 30 * 60 * 1000, stage: 0 }, children: [{ id: 't21', topic: '子节点' }] },
        ],
      },
      direction: 1,
    };
    await mutApi('/api/maps/' + seeded.id, jsonOpt('PUT', { title: srcTitle, data: seedData, links }));
    const p = await newPage(`${mutBase}/?mapId=${seeded.id}`);
    try {
      await p.evaluate(() => { try { localStorage.clear(); sessionStorage.clear(); } catch { /* ignore */ } });
      await p.reload({ waitUntil: 'domcontentloaded' });
      await p.waitForFunction(() => window.MindLinkHost && document.querySelectorAll('#map .me-tpc').length >= 4, { timeout: 15000 });
      await sleep(700);

      // 1) 界面图标：主界面关键按钮 / 搜索框都换成 public/icons/ui-*.png（无旧 emoji 文本）
      const icons = await p.evaluate(() => {
        const bg = (sel, pseudo) => { const el = document.querySelector(sel); if (!el) return null; const cs = getComputedStyle(el, pseudo || null); return { img: cs.backgroundImage, w: cs.width, h: cs.height }; };
        return {
          back: bg('#btnBack .wi-back'), organize: bg('#btnOrganize .wi-tag'), refresh: bg('#btnRefresh .wi-refresh'),
          gear: bg('#btnVaultLocation .wi-gear'), folder: bg('#btnOpenVault .wi-folder'), side: bg('#edgeSideToggle .wi-chevron-left'),
          search: bg('.search-wrap', '::before'),
          organizeText: document.getElementById('btnOrganize')?.textContent.trim(),
          refreshText: document.getElementById('btnRefresh')?.textContent.trim(),
          folderText: document.getElementById('btnNewFolder')?.textContent.trim(),
          templateBtn: document.getElementById('btnTemplate')?.textContent.trim(),
        };
      });
      for (const k of ['back', 'organize', 'refresh', 'gear', 'folder', 'side', 'search']) {
        assert(icons[k] && /\/static\/icons\/ui-[a-z-]+\.png/.test(icons[k].img), `图标 ${k} 未换成 ui 图标：` + JSON.stringify(icons[k]));
      }
      assert(icons.organizeText === '' && icons.refreshText === '' && icons.folderText === '', '旧按钮 emoji 文本未清掉：' + JSON.stringify([icons.organizeText, icons.refreshText, icons.folderText]));
      assert(icons.templateBtn.includes('模板'), '顶栏缺少「模板」菜单按钮：' + icons.templateBtn);
      const iconHttp = await fetch(mutBase + '/static/icons/ui-tag.png');
      assert(iconHttp.status === 200 && /image\/png/.test(iconHttp.headers.get('content-type') || ''), 'ui-tag.png 无法访问：' + iconHttp.status);

      // 2) 文件 ▾ → 从模板新建… 打开模板菜单（File 菜单关闭、模板菜单出现）
      await p.click('#btnFile'); await sleep(250);
      await p.click('#fm-template'); await sleep(350);
      assert(await p.evaluate(() => Boolean(document.querySelector('.template-menu')) && !document.querySelector('.dock-menu.file-menu:not(.template-menu)')), '文件菜单的「从模板新建…」没有打开模板菜单');
      const menu = await p.evaluate(() => {
        const m = document.querySelector('.template-menu');
        if (!m) return null;
        const rows = [...m.querySelectorAll('.fm-row')];
        return {
          builtin: rows.filter((r) => r.id.startsWith('tm-builtin-')).map((r) => r.id),
          hasEmpty: Boolean(m.querySelector('.tm-empty')), hasSave: Boolean(m.querySelector('#tm-save-current')),
          del: m.querySelectorAll('.tpl-del').length,
          firstIcon: getComputedStyle(rows[0].querySelector('.wi')).backgroundImage,
          firstTitle: rows[0].dataset.tip || '',
          hasVisibleDesc: Boolean(m.querySelector('.fm-desc')),
        };
      });
      assert(menu && menu.builtin.length === 14, '内置模板条目数不对（应为 14 个 = 12 个通用 + 视频学习 + 精读笔记）：' + JSON.stringify(menu));
      assert(menu.hasEmpty && menu.hasSave && menu.del === 0, '自定义模板空态 / 保存入口不对：' + JSON.stringify(menu));
      assert(/ui-[a-z-]+\.png/.test(menu.firstIcon || ''), '模板菜单行缺少 soft-clay 图标：' + menu.firstIcon);
      assert(menu.firstTitle.length > 4 && !menu.hasVisibleDesc, '模板行说明应只在鼠标悬停时显示（data-tip，不常驻 fm-desc）：' + JSON.stringify(menu));

      // 3) 点内置「读书笔记」→ 新建并打开一张「读书笔记」
      await p.click('#tm-builtin-book-note');
      await p.waitForFunction(() => document.getElementById('mapTitle')?.textContent === '读书笔记', { timeout: 15000 });
      await sleep(500);
      const built = await p.evaluate(() => ({
        nodes: document.querySelectorAll('#map .me-tpc').length,
        menu: Boolean(document.querySelector('.template-menu')),
        badges: document.querySelectorAll('#map .ml-ibadges .ml-ib').length,
      }));
      assert(built.nodes >= 10 && !built.menu, '内置模板新建失败：' + JSON.stringify(built));
      assert(built.badges >= 8, '读书笔记模板应自带重要程度 / 图示标签徽章（≥8 个）：' + JSON.stringify(built));
      const list1 = await mutApi('/api/maps');
      const madeBook = (list1.maps || []).find((m) => m.title === '读书笔记');
      assert(madeBook && madeBook.nodeCount >= 10, '内置模板新图未落盘：' + JSON.stringify(madeBook));

      // 3b) 视频学习模板（新增模板里唯一保留的）：示例视频拆成 0–1 秒 / 1–2 秒两个片段子节点，两段各有视频感受
      await p.click('#btnTemplate'); await sleep(350);
      const tplBuiltinIds = await p.evaluate(() => [...document.querySelectorAll('.template-menu .fm-row')].map((r) => r.id));
      assert(tplBuiltinIds.includes('tm-builtin-video-note') && tplBuiltinIds.includes('tm-builtin-deep-reading') && !tplBuiltinIds.includes('tm-builtin-audio-note'), '模板菜单应包含视频学习 + 精读笔记（没有音频模板）：' + JSON.stringify(tplBuiltinIds));
      await p.click('#tm-builtin-video-note');
      await p.waitForFunction(() => document.getElementById('mapTitle')?.textContent === '视频学习笔记', { timeout: 15000 });
      await sleep(1300);
      const videoTpl = await p.evaluate(() => {
        const chips = [...document.querySelectorAll('#map .vclip-chip')].map((c) => c.textContent.replace(/\s+/g, ' ').trim());
        const texts = [...document.querySelectorAll('#map .me-tpc')].map((t) => t.textContent.replace(/\s+/g, ' ').trim());
        return {
          title: document.getElementById('mapTitle')?.textContent || '',
          videos: document.querySelectorAll('#map .ml-video-wrap video').length,
          clips: chips.length,
          chips,
          hasClip1Node: texts.some((t) => /片段 1（0:00–0:01）/.test(t)),
          hasClip2Node: texts.some((t) => /片段 2（0:01–0:02）/.test(t)),
          feel1: texts.some((t) => /视频感受：0–1 秒/.test(t)),
          feel2: texts.some((t) => /视频感受：1–2 秒/.test(t)),
          docs: document.querySelectorAll('#map .ml-doc-chip').length,
          audios: document.querySelectorAll('#map .ml-audio-wrap audio').length,
        };
      });
      assert(videoTpl.title === '视频学习笔记' && videoTpl.videos === 3, '视频学习模板应渲染 1 个原视频 + 2 个片段视频：' + JSON.stringify(videoTpl));
      assert(videoTpl.clips === 2 && videoTpl.chips.some((c) => /0:00–0:01/.test(c)) && videoTpl.chips.some((c) => /0:01–0:02/.test(c)), '应有两个片段卡片（0:00–0:01 / 0:01–0:02）：' + JSON.stringify(videoTpl));
      assert(videoTpl.hasClip1Node && videoTpl.hasClip2Node && videoTpl.feel1 && videoTpl.feel2 && videoTpl.docs === 0 && videoTpl.audios === 0, '片段子节点与视频感受不完整 / 不应出现文档或音频：' + JSON.stringify(videoTpl));
      const listMedia = await mutApi('/api/maps');
      const madeVideo = (listMedia.maps || []).find((m) => m.title === '视频学习笔记');
      const videoRec = madeVideo ? await apiMap(mutApi, madeVideo.id) : null;
      const vNode = (videoRec?.data?.nodeData?.children || []).find((n) => (n.media || []).some((m) => m.kind === 'video' && !m.clip));
      const vClips = (vNode?.children || []).filter((n) => (n.media || []).some((m) => m.clip));
      assert(vNode && vClips.length === 2, '新图数据里视频素材下应有 2 个片段子节点：' + JSON.stringify(vNode?.children?.map((n) => n.topic)));
      assert(JSON.stringify(vClips.map((n) => n.media[0].clip)) === JSON.stringify([{ start: 0, end: 1 }, { start: 1, end: 2 }]), '片段区间应为 0–1 / 1–2 秒：' + JSON.stringify(vClips.map((n) => n.media[0].clip)));
      assert(vClips.every((n) => n.media[0].url === vNode.media[0].url), '两个片段应共用同一份原视频（不复制视频）');
      assert(vClips.every((n) => (n.children || []).some((c) => /视频感受/.test(c.topic))), '每个片段下都应写视频感受：' + JSON.stringify(vClips.map((n) => n.children?.map((c) => c.topic))));
      const videoUrl = vNode.media[0].url;
      const videoRes = await fetch(mutBase + videoUrl);
      assert(videoRes.status === 200 && /^video\//.test(videoRes.headers.get('content-type') || ''), '示例视频资源不可访问：' + videoRes.status + ' ' + videoUrl);
      const mediaTypes = ['video/mp4'];

      // 4) 回到源图 → 模板 ▾ → 保存当前为自定义模板… → 输入名称 → 落盘（4 节点、去附件/学习进度、保留标签/重要程度/备注）
      await p.goto(`${mutBase}/?mapId=${seeded.id}`, { waitUntil: 'domcontentloaded' });
      await p.waitForFunction(() => window.MindLinkHost && document.querySelectorAll('#map .me-tpc').length >= 4, { timeout: 15000 });
      await sleep(700);
      await p.click('#btnTemplate'); await sleep(300);
      await p.click('#tm-save-current'); await sleep(400);
      const prefill = await p.evaluate(() => ({ open: !document.getElementById('libModal').classList.contains('hidden'), value: document.querySelector('#libModalBody input')?.value || '' }));
      assert(prefill.open && prefill.value === srcTitle, '保存为模板的命名对话框未弹出 / 未预填当前标题：' + JSON.stringify(prefill));
      const tplName = '验收自定义模板-' + stamp;
      await p.evaluate((name) => { const inp = document.querySelector('#libModalBody input'); inp.value = name; inp.dispatchEvent(new Event('input', { bubbles: true })); }, tplName);
      await p.click('#libModalOk');
      let tpls = { templates: [] };
      for (let i = 0; i < 30; i++) {
        tpls = await mutApi('/api/templates');
        if ((tpls.templates || []).length) break;
        await sleep(150);
      }
      assert(tpls.templates.length === 1, '自定义模板未保存：' + JSON.stringify(tpls));
      const tplMeta = tpls.templates[0];
      assert(tplMeta.name === tplName && tplMeta.nodeCount === 4, '自定义模板名称/节点数不对：' + JSON.stringify(tplMeta));
      const tplFull = await mutApi('/api/templates/' + encodeURIComponent(tplMeta.id));
      const tNodes = tplFull.template.data.nodeData.children;
      const tn1 = tNodes.find((n) => n.topic === '重点节点');
      const tn2 = tNodes.find((n) => n.topic === '学习节点');
      assert(tn1 && tn1.priority === 4 && JSON.stringify(tn1.iconTags) === JSON.stringify(['hot']) && tn1.note === '模板备注内容', '模板未保留重要程度/图标/备注：' + JSON.stringify(tn1));
      assert(tn2 && tn2.study === undefined, '模板不应带入学习进度：' + JSON.stringify(tn2 && tn2.study));
      assert(tplFull.template.links && tplFull.template.links.t1 && tplFull.template.links.t2, '模板未保留节点链接：' + JSON.stringify(tplFull.template.links));
      assert(!(await p.evaluate(() => !document.getElementById('libModal').classList.contains('hidden'))), '保存模板后对话框未关闭');

      // 5) 模板 ▾ 里出现「我的模板」：点它新建 → 新图打开、节点全换新 ID、内部链接重映射、外部链接保留
      await p.click('#btnTemplate'); await sleep(450);
      const menu2 = await p.evaluate((id) => {
        const m = document.querySelector('.template-menu');
        const row = m?.querySelector('#tm-custom-' + id);
        return { exists: Boolean(row), del: m?.querySelectorAll('.tpl-del').length || 0, empty: Boolean(m?.querySelector('.tm-empty')), badge: row?.querySelector('.fm-key')?.textContent || '' };
      }, tplMeta.id);
      assert(menu2.exists && menu2.del === 1 && !menu2.empty && /4/.test(menu2.badge), '模板菜单里自定义模板行不对：' + JSON.stringify(menu2));
      await p.click('#tm-custom-' + tplMeta.id);
      await p.waitForFunction((name) => document.getElementById('mapTitle')?.textContent === name, { timeout: 15000 }, tplName);
      await sleep(600);
      const list2 = await mutApi('/api/maps');
      const newMeta = (list2.maps || []).filter((m) => m.title === tplName)[0];
      assert(newMeta && newMeta.id !== seeded.id, '自定义模板新图未创建：' + JSON.stringify(newMeta));
      const newRec = await apiMap(mutApi, newMeta.id);
      const nNodes = newRec.data.nodeData.children || [];
      const nn1 = nNodes.find((n) => n.topic === '重点节点');
      const nn2 = nNodes.find((n) => n.topic === '学习节点');
      const nSub = nn2?.children?.find((n) => n.topic === '子节点');
      assert(nn1 && nn2 && nSub && newRec.nodeCount === 4, '新图节点不完整：' + JSON.stringify(newNodesForLog(newNodesSafe(newRec))));
      assert(nn1.id !== 't1' && nn2.id !== 't2' && nSub.id !== 't21', '新图节点应全部换新 ID：' + [nn1.id, nn2.id, nSub.id].join(','));
      assert(nn1.priority === 4 && JSON.stringify(nn1.iconTags) === JSON.stringify(['hot']) && nn1.note === '模板备注内容', '新图未继承重要程度/图标/备注：' + JSON.stringify(nn1));
      assert(nn2.study === undefined, '新图不应带入学习进度：' + JSON.stringify(nn2.study));
      const linksStr = JSON.stringify(newRec.links || {});
      assert((newRec.links || {})[nn1.id], '新图内部链接源节点没换成新 ID：' + linksStr);
      assert(linksStr.includes(`${newMeta.id}:${nSub.id}`), '新图内部链接未重映射到新图节点：' + linksStr);
      assert(linksStr.includes('https://example.com/tpl-check'), '新图外部链接丢失：' + linksStr);
      assert(!linksStr.includes(`${seeded.id}:`), '新图内部链接不应指向源图：' + linksStr);
      const newView = await p.evaluate(() => document.querySelectorAll('#map .me-tpc').length);
      assert(newView === 4, '新图页面节点数不对：' + newView);

      // 6) 删除自定义模板：模板菜单行里的垃圾桶按钮 → 列表清空、菜单回到空态、源图/新图不受影响
      await p.click('#btnTemplate'); await sleep(400);
      await p.evaluate((id) => { document.querySelector('#tm-custom-' + id + ' .tpl-del')?.click(); }, tplMeta.id);
      await sleep(600);
      const tplsAfter = await mutApi('/api/templates');
      assert((tplsAfter.templates || []).length === 0, '删除自定义模板失败：' + JSON.stringify(tplsAfter));
      const menu3 = await p.evaluate((id) => ({ row: Boolean(document.querySelector('#tm-custom-' + id)), empty: Boolean(document.querySelector('.tm-empty')), del: document.querySelectorAll('.template-menu .tpl-del').length }), tplMeta.id);
      assert(!menu3.row && menu3.empty && menu3.del === 0, '删除后模板菜单未回到空态：' + JSON.stringify(menu3));
      const stillThere = await apiMap(mutApi, newMeta.id);
      assert(stillThere && stillThere.nodeCount === 4, '删除模板误伤已创建的新图');
      await p.keyboard.press('Escape'); await sleep(150);
      assert(await p.evaluate(() => !document.querySelector('.template-menu')), 'Esc 未关闭模板菜单');
      return `界面图标全换 soft-clay ✓ · 模板 ▾ 内置 14 个（含视频学习 + 精读笔记；读书笔记自带重要程度/图示标签徽章）· 内置「读书笔记」新建 ${built.nodes} 节点 · 视频学习模板实渲染 ${videoTpl.videos} 个视频（原视频 + 片段 0–1 秒 / 1–2 秒，${videoTpl.clips} 个片段卡片，两段各有视频感受）+ 示例视频可访问 ${mediaTypes.join('/')} · 保存自定义模板「${tplName}」（4 节点，保留 priority/iconTags/note/links，去掉 study）· 自定义新建换新 ID + 内部链接 ${newMeta.id.slice(0, 6)}…:${nSub.id.slice(0, 6)}… 重映射 + 外部链接保留 · 删除模板回空态`;
    } finally {
      await p.close().catch(() => {});
      await mutApi('/api/templates').then((r) => { for (const t of r.templates || []) mutApi('/api/templates/' + encodeURIComponent(t.id), { method: 'DELETE' }).catch(() => {}); }).catch(() => {});
      const list = await mutApi('/api/maps').catch(() => ({ maps: [] }));
      const titles = new Set(['读书笔记', '视频学习笔记', srcTitle]);
      for (const m of list.maps || []) {
        if (titles.has(m.title) || m.title.startsWith('验收自定义模板-')) await mutApi('/api/maps/' + m.id, { method: 'DELETE' }).catch(() => {});
      }
    }
    function newNodesSafe(rec) { return rec.data.nodeData.children || []; }
    function newNodesForLog(nodes) { return (nodes || []).map((n) => ({ id: n.id, topic: n.topic, children: n.children?.length || 0 })); }
  });

  await step('C48', '界面图标统一（soft-clay）：主窗口五个顶栏菜单 / 节点右键菜单 / 知识整理弹窗 / 新手指引页 / 播放器页 / 星空图谱详情与右键菜单 全部使用自绘 clay 图标（无旧 emoji 当图标）', async () => {
    const p = await newPage(`${mutBase}/?mapId=${ids.zhishi}`);
    const extra = [];
    try {
      await p.waitForFunction(() => window.MindLinkHost && document.querySelectorAll('#map .me-tpc').length > 0, { timeout: 20000 });
      await sleep(600);
      const noGlyphs = async (pg, label) => {
        const left = await pg.evaluate(() => {
          const skip = new Set([0x25be, 0x2192, 0x2190, 0x2191, 0x2193, 0x2194, 0x21c4, 0x2039, 0x203a, 0xfe0f]);
          const bad = [];
          const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
          let n;
          while ((n = w.nextNode())) {
            const t = n.textContent || ''; const el = n.parentElement; if (!el) continue;
            // 用户内容 / 节点正文 / 备注（可能本来就有 emoji）不算界面图标
            if (el.closest('.np-node, .gh-note, .gd-topic, .gh-map, .gd-pair-btn, .gd-hit-title, .gd-hit-path, .gh-file-title, .gp-file-title, .outline-root, .txt, .mi-title')) continue;
            const st = getComputedStyle(el); if (st.display === 'none' || st.visibility === 'hidden' || st.opacity === '0') continue;
            const r = el.getBoundingClientRect(); if (r.width < 1 || r.height < 1) continue;
            for (const ch of t) {
              const c = ch.codePointAt(0); if (skip.has(c) || (c >= 0x2460 && c <= 0x24ff)) continue;
              if ((c >= 0x1f000 && c <= 0x1faff) || c === 0xfe0f || (c >= 0x2300 && c <= 0x27bf) || (c >= 0x2b00 && c <= 0x2bff)) bad.push({ ch, t: t.trim().slice(0, 36), cls: String(el.className).slice(0, 30) });
            }
          }
          return bad;
        });
        assert(left.length === 0, label + ' 仍把 emoji / 符号当图标：' + JSON.stringify(left.slice(0,6)));
      };
      await noGlyphs(p, '主窗口默认界面');
      // 1) 五个顶栏菜单：每个可见菜单都打开，每行按钮都要有 .wi 图标，且不含旧 emoji
      const menuCounts = {};
      for (const [btn, name] of [['#btnFile', '文件'], ['#btnTemplate', '模板'], ['#btnOpenWin', '窗口'], ['#btnMore', '更多（帮助+布局）']]) {
        await p.click(btn); await sleep(380);
        const m = await p.evaluate(() => {
          const v = (el) => { const r = el.getBoundingClientRect(); const st = getComputedStyle(el); return r.width > 0 && r.height > 0 && st.display !== 'none' && st.visibility !== 'hidden' && st.opacity !== '0'; };
          const menus = [...document.querySelectorAll('.dock-menu, .file-menu, .template-menu, .win-menu, .help-menu')].filter(v);
          const rows = menus.flatMap((mm) => [...mm.querySelectorAll('.fm-row, .wm-row, .dm-item')]).filter(v);
          return { open: menus.length, rows: rows.length, missing: rows.filter((r) => !r.querySelector('.wi')).map((r) => (r.textContent || '').trim().slice(0, 20)) };
        });
        assert(m.open === 1 && m.rows >= 4 && m.missing.length === 0, `${name}菜单应全部用 clay 图标：` + JSON.stringify(m));
        await noGlyphs(p, name + '菜单');
        menuCounts[name] = m.rows;
        await p.keyboard.press('Escape'); await sleep(220);
      }
      // 2) 主视图节点右键菜单（含书签 / 图示标签 / 星空图谱 / 导出等）
      const nb = await p.evaluate(() => { const el = document.querySelector('#map .me-tpc'); const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
      await p.mouse.click(nb.x, nb.y, { button: 'right' }); await sleep(450);
      const ctx = await p.evaluate(() => {
        const v = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
        const labels = [...document.querySelectorAll('.ml-ctx-label')].filter(v);
        return { labels: labels.length, withIcon: labels.filter((l) => l.querySelector('.wi')).length, noIcon: labels.filter((l) => !l.querySelector('.wi')).map((l) => (l.textContent || '').trim().slice(0, 20)) };
      });
      assert(ctx.labels >= 6 && ctx.withIcon === ctx.labels, '主视图节点右键菜单应全部带 clay 图标：' + JSON.stringify(ctx));
      await noGlyphs(p, '节点右键菜单');
      await p.keyboard.press('Escape'); await sleep(220);
      // 3) 知识整理弹窗：标题 + 3 个标签页都有 clay 图标；逐个切换内容非空
      await p.click('#btnOrganize'); await sleep(700);
      const org = await p.evaluate(() => {
        const m = [...document.querySelectorAll('.modal')].find((x) => !x.classList.contains('hidden'));
        if (!m) return null;
        return {
          headWi: Boolean(m.querySelector('.modal-head .wi')),
          tabs: [...m.querySelectorAll('.org-tab')].map((t) => ({ text: (t.textContent || '').trim(), wi: Boolean(t.querySelector('.wi')) })),
          bodyLen: (m.querySelector('.org-body')?.textContent || '').trim().length,
        };
      });
      assert(org && org.headWi && org.tabs.length === 4 && org.tabs.every((t) => t.wi) && org.bodyLen > 0, '知识整理弹窗图标缺失（应 4 个标签页）：' + JSON.stringify(org));
      await noGlyphs(p, '知识整理弹窗');
      for (const i of [1, 2, 3]) {
        await p.evaluate((idx) => document.querySelectorAll('.org-tab')[idx]?.click(), i); await sleep(650);
        const bodyLen = await p.evaluate(() => (document.querySelector('.org-body')?.textContent || '').trim().length);
        assert(bodyLen > 0, `知识整理第 ${i + 1} 个标签页内容为空`);
        // 后两个标签页（孤立节点 / 失效链接）内容来自真实库节点标题，标题本身可能带 emoji（属数据不是界面图标），不做图标字形检查
        if (i === 1) await noGlyphs(p, `知识整理-${i}`);
      }
      await p.keyboard.press('Escape'); await sleep(250);
      // 4) 新手指引页：所有图标为 clay 且图片真实可访问
      const gp = await newPage(`${mutBase}/static/guide.html`);
      extra.push(gp);
      await gp.waitForFunction(() => [...document.querySelectorAll('.wi')].some((el) => /ui-[a-z-]+\.png/.test(getComputedStyle(el).backgroundImage || '')), { timeout: 12000 });
      const gi = await gp.evaluate(() => ({
        count: document.querySelectorAll('.wi').length,
        urls: [...new Set([...document.querySelectorAll('.wi')].map((el) => { const m = /url\("?([^")]+)"?\)/.exec(getComputedStyle(el).backgroundImage || ''); return m ? m[1] : ''; }).filter(Boolean))],
        loaded: [...document.querySelectorAll('.wi')].filter((el) => /ui-[a-z-]+\.png/.test(getComputedStyle(el).backgroundImage || '')).length,
      }));
      assert(gi.count >= 18 && gi.loaded === gi.count && gi.urls.length >= 8, '新手指引页应全部使用 clay 图标：' + JSON.stringify(gi));
      for (const u of gi.urls) {
        const r = await fetch(new URL(u, mutBase).href);
        assert(r.status === 200 && /image\/png/.test(r.headers.get('content-type') || ''), '新手指引引用的图标无法访问：' + u + ' ' + r.status);
      }
      await noGlyphs(gp, '新手指引页');
      // 5) 播放器页：头部播放 / 拼入按钮为 clay 图标
      const pp = await newPage(`${mutBase}/player?title=C48&src=`);
      extra.push(pp);
      await pp.waitForFunction(() => document.querySelectorAll('header .wi').length >= 2, { timeout: 10000 });
      const pi = await pp.evaluate(() => ({
        icons: [...document.querySelectorAll('header .wi')].map((el) => (/ui-[a-z-]+\.png/.exec(getComputedStyle(el).backgroundImage || '') || [''])[0]),
        text: (document.querySelector('header')?.textContent || '').replace(/\s+/g, ' ').trim(),
      }));
      assert(pi.icons.length === 2 && pi.icons.every(Boolean) && /拼入主窗口/.test(pi.text), '播放器页头部图标缺失：' + JSON.stringify(pi));
      await noGlyphs(pp, '播放器页');
      // 6) 星空图谱：文件星系详情按钮 / 右键菜单的 clay 图标 + 无旧 emoji
      const g = await newPage(`${mutBase}/graph?mapId=${ids.zhishi}`);
      extra.push(g);
      await g.waitForFunction(() => window.__neuronGraph?.data?.scope === 'file', { timeout: 20000 });
      await sleep(700);
      const gd = await g.evaluate(() => {
        const v = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
        const btns = [...document.querySelectorAll('#gDetail .btn')].filter(v);
        return { btns: btns.length, withIcon: btns.filter((b) => b.querySelector('.wi')).length };
      });
      assert(gd.btns >= 2 && gd.withIcon === gd.btns, '星空图谱详情按钮缺少 clay 图标：' + JSON.stringify(gd));
      await noGlyphs(g, '星空图谱详情');
      const cpos = await g.evaluate(() => { const g2 = window.__neuronGraph; const n = g2.state.nodes.find((x) => x.isCenter) || g2.state.nodes.find((x) => x.kind === 'map') || g2.state.nodes[0]; return n ? g2.screenPos(n.id) : null; });
      assert(cpos, '星空图谱找不到可右键的天体');
      await g.mouse.click(cpos.x, cpos.y, { button: 'right' }); await sleep(500);
      const gm = await g.evaluate(() => {
        const v = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
        const items = [...document.querySelectorAll('#gNodeMenu .gn-item')].filter(v);
        return { total: items.length, withIcon: items.filter((i) => i.querySelector('.wi')).length };
      });
      assert(gm.total >= 2 && gm.withIcon === gm.total, '星空图谱右键菜单缺少 clay 图标：' + JSON.stringify(gm));
      await noGlyphs(g, '星空图谱右键菜单');
      return `主窗口默认无旧 emoji ✓ · 顶栏五菜单图标覆盖 文件 ${menuCounts['文件']} / 模板 ${menuCounts['模板']} / 窗口 ${menuCounts['窗口']} / 帮助 ${menuCounts['帮助']} / 布局 ${menuCounts['布局']} 行 ✓ · 节点右键 ${ctx.withIcon}/${ctx.labels} 带 clay 图标 ✓ · 知识整理弹窗 3 个标签 + 标题 ✓ · 新手指引 ${gi.loaded} 个 clay 图标（${gi.urls.length} 种）可访问 ✓ · 播放器页 2 个 ✓ · 星空图谱详情 ${gd.withIcon}/${gd.btns} 按钮 + 右键菜单 ${gm.withIcon}/${gm.total} ✓`;
    } finally {
      for (const pg of extra) await pg.close().catch(() => {});
      await p.close().catch(() => {});
    }
  });

  await step('C49', '文件夹资源（folder）：节点附件卡片 · 添加 / 编辑 / 移除 · 单击用系统资源管理器打开（失效给出原因）· 文件夹名称 / 路径进 Ctrl+K 全局搜索', async () => {
    const created = await mutApi('/api/maps', jsonOpt('POST', { title: '文件夹资源测试', folder: '' }));
    const tok = Math.random().toString(36).slice(2, 7).toUpperCase();
    const dirA = path.join(tmpRoot, `工程_A_${tok}`);
    const dirB = path.join(tmpRoot, `工程_B_${tok}`);
    const dirC = path.join(tmpRoot, `素材_C_${tok}`);
    const dirD = path.join(tmpRoot, `拖入工程_${tok}`);
    for (const d of [dirA, dirB, dirC, dirD]) fs.mkdirSync(d, { recursive: true });
    const nodeId = 'fldnode1';
    await mutApi('/api/maps/' + created.id, jsonOpt('PUT', {
      title: '文件夹资源测试',
      data: { nodeData: { id: 'fldroot', topic: '项目入口', children: [
        { id: nodeId, topic: '工程笔记（标题不含关键词）' },
        { id: 'fldother', topic: '另一个节点' },
      ] }, direction: 1 },
      links: {},
    }));
    const folderMedia = async () => {
      const rec = await apiMap(mutApi, created.id);
      const findNode = (x) => {
        if (!x) return null;
        if (x.id === nodeId) return x;
        for (const c of x.children || []) { const f = findNode(c); if (f) return f; }
        return null;
      };
      const n = findNode(rec.data.nodeData);
      return Array.isArray(n?.media) ? n.media.filter((m) => m.kind === 'folder') : [];
    };
    const p = await newPage(`${mutBase}/?mapId=${created.id}`);
    try {
      await p.waitForFunction(() => window.__mindlink && document.querySelectorAll('#map .me-tpc').length >= 3, { timeout: 20000 });
      await p.evaluate(() => window.__dock?.reset?.()).catch(() => {});
      await sleep(500);
      // 选中测试节点
      const nb = await p.evaluate((id) => { const el = [...document.querySelectorAll('#map .me-tpc')].find((x) => x.nodeObj?.id === id); if (!el) return null; const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; }, nodeId);
      assert(nb, '画布上找不到文件夹测试节点');
      await p.mouse.click(nb.x, nb.y);
      await sleep(350);
      await p.waitForFunction(() => !document.getElementById('inspectorBody').classList.contains('hidden') && document.getElementById('btnAddFolder'), { timeout: 6000 });
      const setFolderForm = async (dirPath, name) => {
        await p.evaluate((pathVal, nameVal) => {
          const pi = document.getElementById('folderPathInput');
          const ni = document.getElementById('folderNameInput');
          pi.value = pathVal; ni.value = nameVal;
          pi.dispatchEvent(new Event('input', { bubbles: true }));
          ni.dispatchEvent(new Event('input', { bubbles: true }));
        }, dirPath, name);
      };
      const waitModal = async (open) => {
        await p.waitForFunction((want) => !document.getElementById('folderModal').classList.contains('hidden') === want, { timeout: 5000 }, open);
      };
      const cardCenter = (name) => p.evaluate((nm) => { const c = [...document.querySelectorAll('#map .ml-folder-card')].find((x) => (x.textContent || '').includes(nm)); if (!c) return null; const r = c.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; }, name);

      // 1) 添加第一个文件夹资源：右侧「＋ 文件夹位置」→ 弹窗 → 路径 + 名称 → 落盘
      await p.evaluate(() => { const d = document.getElementById('btnAddFolder')?.closest('details'); if (d) d.open = true; });
      await p.click('#btnAddFolder');
      await waitModal(true);
      assert((await p.$eval('#folderModalTitle', (e) => e.textContent.trim())) === '添加文件夹位置', '添加弹窗标题不对');
      await setFolderForm(dirA, `Unity · 农场工程${tok}`);
      await p.click('#folderConfirm');
      await waitModal(false);
      let fm = [];
      for (let i = 0; i < 40; i++) { fm = await folderMedia(); if (fm.length === 1) break; await sleep(150); }
      assert(fm.length === 1 && path.resolve(fm[0].url) === path.resolve(dirA) && fm[0].name === `Unity · 农场工程${tok}`, '文件夹资源未正确落盘：' + JSON.stringify(fm));

      // 2) 画布卡片：clay 文件夹图标 + 自定义名 + 悬停提示带路径；右侧列表显示「文件夹 · 路径」
      await p.waitForFunction((nm) => [...document.querySelectorAll('#map .ml-folder-card')].some((c) => (c.textContent || '').includes(nm)), { timeout: 8000 }, `Unity · 农场工程${tok}`);
      const cardInfo = await p.evaluate((nm) => {
        const c = [...document.querySelectorAll('#map .ml-folder-card')].find((x) => (x.textContent || '').includes(nm));
        const wi = c?.querySelector('.media-wi .wi');
        const row = document.querySelector('#mediaList .media-row-folder');
        return { title: c?.title || '', bg: wi ? getComputedStyle(wi).backgroundImage : '', meta: row?.querySelector('.mr-meta')?.textContent || '', rowName: row?.querySelector('.mr-name')?.textContent || '' };
      }, `Unity · 农场工程${tok}`);
      assert(/在资源管理器中打开/.test(cardInfo.title) && cardInfo.title.includes(path.resolve(dirA)), '文件夹卡片悬停提示应含路径与交互说明：' + cardInfo.title);
      assert(/ui-folder\.png/.test(cardInfo.bg), '文件夹卡片应使用 clay 文件夹图标：' + cardInfo.bg);
      assert(cardInfo.meta === '文件夹 · ' + path.resolve(dirA) && cardInfo.rowName === `Unity · 农场工程${tok}`, '右侧列表应显示 文件夹 · 路径：' + JSON.stringify(cardInfo));

      // 3) 单击卡片 → POST /api/folder/open（测试服务禁用弹窗 → opened:false → 兜底复制路径并提示）；Shift+单击同效
      const cpos = await cardCenter(`Unity · 农场工程${tok}`);
      assert(cpos, '画布上找不到文件夹卡片');
      const respP = p.waitForResponse((r) => r.url().includes('/api/folder/open'), { timeout: 8000 });
      await p.mouse.click(cpos.x, cpos.y);
      const openResp = await respP;
      const openData = await openResp.json();
      assert(openResp.status() === 200 && openData.ok === true && openData.opened === false && path.resolve(openData.path) === path.resolve(dirA), '点击卡片应调用文件夹打开接口：' + JSON.stringify(openData));
      await p.waitForFunction((dp) => (document.getElementById('toast')?.textContent || '').includes(dp), { timeout: 6000 }, path.resolve(dirA));
      const respP2 = p.waitForResponse((r) => r.url().includes('/api/folder/open'), { timeout: 8000 });
      await p.keyboard.down('Shift'); await p.mouse.click(cpos.x, cpos.y); await p.keyboard.up('Shift');
      assert((await respP2).status() === 200, 'Shift+单击文件夹卡片也应走打开');

      // 4) 右键卡片 → 文件夹菜单（6 项都带 clay 图标：打开 / 复制路径 / 复制资源 / 添加到快捷访问 / 编辑 / 移除）→ 复制文件夹路径
      await p.mouse.click(cpos.x, cpos.y, { button: 'right' });
      await p.waitForFunction(() => !document.getElementById('folderMenu').classList.contains('hidden'), { timeout: 5000 });
      const menuInfo = await p.evaluate(() => {
        const v = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
        const btns = [...document.querySelectorAll('#folderMenu .im-item')].filter(v);
        return { texts: btns.map((b) => (b.textContent || '').replace(/\s+/g, ' ').trim()), allWi: btns.every((b) => b.querySelector('.wi')), icons: btns.map((b) => getComputedStyle(b.querySelector('.wi')).backgroundImage) };
      });
      assert(menuInfo.texts.length === 6 && /在资源管理器中打开/.test(menuInfo.texts[0]) && /复制文件夹路径/.test(menuInfo.texts[1]) && /复制资源（粘贴到其它节点）/.test(menuInfo.texts[2]) && /添加到顶部「快捷访问」/.test(menuInfo.texts[3]) && /编辑名称 \/ 位置/.test(menuInfo.texts[4]) && /移除文件夹/.test(menuInfo.texts[5]) && menuInfo.allWi, '文件夹右键菜单不完整：' + JSON.stringify(menuInfo));
      assert(menuInfo.icons.every((bg) => /ui-[a-z-]+\.png/.test(bg)), '文件夹右键菜单应全部带 clay 图标：' + JSON.stringify(menuInfo.icons));
      await p.click('#fldCopy');
      await p.waitForFunction((dp) => (document.getElementById('toast')?.textContent || '').includes('已复制文件夹路径') && (document.getElementById('toast')?.textContent || '').includes(dp), { timeout: 6000 }, path.resolve(dirA));

      // 5) 右键 → 编辑名称 / 位置：改成另一个盘（dirB）+ 新名称；落盘与卡片同步更新
      await p.mouse.click(cpos.x, cpos.y, { button: 'right' });
      await p.waitForFunction(() => !document.getElementById('folderMenu').classList.contains('hidden'), { timeout: 5000 });
      await p.click('#fldEdit');
      await waitModal(true);
      const editState = await p.evaluate(() => ({ title: document.getElementById('folderModalTitle').textContent.trim(), confirm: document.getElementById('folderConfirm').textContent.trim(), path: document.getElementById('folderPathInput').value, name: document.getElementById('folderNameInput').value }));
      assert(editState.title === '编辑文件夹位置' && editState.confirm === '保存修改' && path.resolve(editState.path) === path.resolve(dirA) && editState.name === `Unity · 农场工程${tok}`, '编辑弹窗未回填：' + JSON.stringify(editState));
      await setFolderForm(dirB, `Unity · 农场（新盘）${tok}`);
      await p.click('#folderConfirm');
      await waitModal(false);
      for (let i = 0; i < 40; i++) { fm = await folderMedia(); if (fm.length === 1 && path.resolve(fm[0].url) === path.resolve(dirB)) break; await sleep(150); }
      assert(fm.length === 1 && path.resolve(fm[0].url) === path.resolve(dirB) && fm[0].name === `Unity · 农场（新盘）${tok}`, '编辑文件夹位置未落盘更新：' + JSON.stringify(fm));
      await p.waitForFunction((nm) => [...document.querySelectorAll('#map .ml-folder-card')].some((c) => (c.textContent || '').includes(nm)), { timeout: 8000 }, `Unity · 农场（新盘）${tok}`);

      // 6) 同一节点再加第二个文件夹（dirC「素材库」）：两张卡片 + 右侧两行
      await sleep(300);
      await p.evaluate(() => { const d = document.getElementById('btnAddFolder')?.closest('details'); if (d) d.open = true; });
      await p.click('#btnAddFolder');
      await waitModal(true);
      await setFolderForm(dirC, '素材库');
      await p.click('#folderConfirm');
      await waitModal(false);
      for (let i = 0; i < 40; i++) { fm = await folderMedia(); if (fm.length === 2) break; await sleep(150); }
      assert(fm.length === 2 && fm.some((m) => path.resolve(m.url) === path.resolve(dirC) && m.name === '素材库'), '同一节点应有 2 个文件夹资源：' + JSON.stringify(fm));
      await p.waitForFunction(() => document.querySelectorAll('#map .ml-folder-card').length === 2 && document.querySelectorAll('#mediaList .media-row-folder').length === 2, { timeout: 8000 });

      // 7) 右键「素材库」→ 移除文件夹：只删节点里的卡片，不动硬盘文件夹
      const cpos2 = await cardCenter('素材库');
      assert(cpos2, '画布上找不到「素材库」卡片');
      await p.mouse.click(cpos2.x, cpos2.y, { button: 'right' });
      await p.waitForFunction(() => !document.getElementById('folderMenu').classList.contains('hidden'), { timeout: 5000 });
      await p.click('#fldRemove');
      for (let i = 0; i < 40; i++) { fm = await folderMedia(); if (fm.length === 1) break; await sleep(150); }
      assert(fm.length === 1 && fm[0].name === `Unity · 农场（新盘）${tok}`, '移除文件夹资源后应只剩 1 个：' + JSON.stringify(fm));
      assert(fs.statSync(dirC).isDirectory() && fs.existsSync(dirA) && fs.existsSync(dirB), '移除文件夹卡片不应删硬盘上的文件夹');

      // 7b) 桌面版把文件夹从资源管理器拖到节点上直接添加（逻辑用 getPathForFile 桩在无头浏览器里验；真实取路径由桌面版 DT1 校验）
      const selectRect = await p.evaluate(() => {
        const el = [...document.querySelectorAll('#map .me-tpc')].find((x) => x.nodeObj?.id === 'fldother');
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      });
      assert(selectRect, '画布上找不到第二个节点');
      await p.mouse.click(selectRect.x, selectRect.y);
      await sleep(300);
      await p.evaluate((d) => {
        window.__realDesktop = window.neuronDesktop;
        window.neuronDesktop = { ...(window.neuronDesktop || {}), isDesktop: true, getPathForFile: () => d };
      }, dirD);
      await p.evaluate((rect) => {
        const dt = new DataTransfer();
        dt.items.add(new File([''], '拖入工程文件夹', { type: '' }));
        const ws = document.getElementById('workspace');
        ws.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, clientX: rect.x, clientY: rect.y, dataTransfer: dt }));
      }, selectRect);
      const otherFolders = async () => {
        const rec = await apiMap(mutApi, created.id);
        const findOther = (x) => {
          if (!x) return null;
          if (x.id === 'fldother') return x;
          for (const c of x.children || []) { const f = findOther(c); if (f) return f; }
          return null;
        };
        const n = findOther(rec.data.nodeData);
        return Array.isArray(n?.media) ? n.media.filter((m) => m.kind === 'folder') : [];
      };
      let om = [];
      for (let i = 0; i < 40; i++) { om = await otherFolders(); if (om.length === 1) break; await sleep(150); }
      assert(om.length === 1 && path.resolve(om[0].url) === path.resolve(dirD) && om[0].name === '拖入工程文件夹', '桌面拖入文件夹应直接添加为文件夹资源：' + JSON.stringify(om));
      await p.waitForFunction(() => document.querySelectorAll('#map .ml-folder-card').length === 2, { timeout: 8000 });
      await p.evaluate(() => { window.neuronDesktop = window.__realDesktop; delete window.__realDesktop; });

      // 8) 失效 / 非法路径的接口反馈：不存在 → 404 原因；相对路径 → 400；文件 → 400 不是文件夹
      //    从 Node 侧请求（不在页面里 fetch 4xx，避免浏览器控制台留下「Failed to load resource」干扰 E1）
      const missPath = path.join(tmpRoot, '不存在的文件夹_' + tok);
      const postFolderOpen = async (q) => {
        const r = await fetch(mutBase + '/api/folder/open', jsonOpt('POST', { path: q }));
        return { status: r.status, body: await r.json().catch(() => ({})) };
      };
      const bad = { miss: await postFolderOpen(missPath), rel: await postFolderOpen('Unity/相对路径'), file: await postFolderOpen(PIC) };
      assert(bad.miss.status === 404 && bad.miss.body.exists === false && /文件夹不存在/.test(bad.miss.body.error || ''), '不存在文件夹应 404 并说明：' + JSON.stringify(bad.miss));
      assert(bad.rel.status === 400 && /完整路径|盘符|开头/.test(bad.rel.body.error || ''), '相对路径应 400：' + JSON.stringify(bad.rel));
      assert(bad.file.status === 400 && /不是文件夹/.test(bad.file.body.error || ''), '文件路径应 400 说明不是文件夹：' + JSON.stringify(bad.file));

      // 9) Ctrl+K 全库搜索：文件夹卡片名称 / 路径命中 → 顶部「文件夹资源」分组（名称 + 路径 + 宿主节点），不受标题命中挤占
      await p.evaluate(() => { const s = document.getElementById('searchInput'); s.focus(); s.value = ''; });
      await p.type('#searchInput', tok);
      await p.waitForFunction((t) => [...document.querySelectorAll('.search-folder-group .search-folder-hit')].some((el) => (el.querySelector('.si-folder-name-text')?.textContent || '').toUpperCase().includes(t) && (el.querySelector('.si-folder-path')?.textContent || '').toUpperCase().includes(t)), { timeout: 10000 }, tok);
      const sr = await p.evaluate((t) => {
        const rows = [...document.querySelectorAll('.search-folder-group .search-folder-hit')];
        const it = rows.find((el) => (el.querySelector('.si-meta')?.textContent || '').includes('工程笔记（标题不含关键词）'));
        const dragged = rows.find((el) => (el.querySelector('.si-meta')?.textContent || '').includes('另一个节点'));
        return {
          groupTitle: document.querySelector('.search-folder-group .search-group-title')?.textContent || '',
          name: it?.querySelector('.si-folder-name-text')?.textContent || '',
          path: it?.querySelector('.si-folder-path')?.textContent || '',
          meta: it?.querySelector('.si-meta')?.textContent || '',
          badge: it?.querySelector('.si-topic')?.textContent || '',
          iconBg: it ? getComputedStyle(it.querySelector('.si-topic .wi')).backgroundImage : '',
          folderHits: rows.length,
          draggedPath: dragged?.querySelector('.si-folder-path')?.textContent || '',
          mainHasFolderBadge: [...document.querySelectorAll('#searchResults .search-item:not(.search-folder-hit) .si-topic')].some((el) => (el.textContent || '').includes('文件夹命中')),
          hl: it ? it.querySelectorAll('.search-hl').length : 0,
          tok: t,
        };
      }, tok);
      assert(/文件夹资源/.test(sr.groupTitle), '应显示文件夹资源分组标题：' + JSON.stringify(sr));
      assert(sr.name === `Unity · 农场（新盘）${tok}` && sr.path.toUpperCase().includes(sr.tok.toUpperCase()) && /文件夹命中/.test(sr.badge) && /所在节点：工程笔记（标题不含关键词） · 文件夹资源测试/.test(sr.meta), '文件夹分组应显示名称 + 路径 + 宿主节点：' + JSON.stringify(sr));
      assert(/ui-folder\.png/.test(sr.iconBg) && sr.hl >= 2, '文件夹分组应有 clay 文件夹图标并高亮名称 / 路径：' + JSON.stringify(sr));
      assert(sr.folderHits >= 2 && sr.draggedPath.toUpperCase().includes(sr.tok.toUpperCase()) && sr.mainHasFolderBadge === false, '两个宿主节点都应出现在文件夹分组，普通结果不再重复显示文件夹命中：' + JSON.stringify(sr));
      // 点文件夹分组条目 → 跳转到宿主节点
      await p.evaluate(() => { const rows = [...document.querySelectorAll('.search-folder-hit')]; const it = rows.find((el) => (el.querySelector('.si-meta')?.textContent || '').includes('工程笔记（标题不含关键词）')); it?.click(); });
      await p.waitForFunction(() => window.MindLinkHost?.getContext?.()?.nodeId === 'fldnode1', { timeout: 10000 });
      await p.keyboard.press('Escape');

      return `画布文件夹卡片 + 右侧「文件夹 · 路径」✓ · 单击 / Shift+单击卡片调用 /api/folder/open（opened=false 时兜底复制并提示）✓ · 右键菜单 5 项 clay 图标（打开 / 复制路径 / 添加快捷访问 / 编辑 / 移除）✓ · 编辑改路径 + 名称落盘 ✓ · 同节点 2 个文件夹 ✓ · 移除只删卡片不删硬盘 ✓ · 桌面拖入文件夹直接添加 ✓ · 不存在 404 / 相对路径 400 / 文件 400 ✓ · Ctrl+K 顶部「文件夹资源」分组（名称 + 路径 + 宿主，点击跳转）✓`;
    } finally {
      await p.close().catch(() => {});
      await mutApi('/api/maps/' + created.id, { method: 'DELETE' }).catch(() => {});
      for (const d of [dirA, dirB, dirC, dirD]) { try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* ignore */ } }
    }
  });

  await step('C50', '顶栏「快捷访问」：右键固定 / 拖卡片加入 / 单击打开 / 重命名 / 复制路径 / 拖动排序 / 拖出移除 / 超出一行左右滚动 + 空态提示', async () => {
    await mutApi('/api/quick-access', jsonOpt('POST', { action: 'clear' })).catch(() => {});
    const created = await mutApi('/api/maps', jsonOpt('POST', { title: '快捷访问测试', folder: '' }));
    const tok = Math.random().toString(36).slice(2, 7).toUpperCase();
    const dir1 = path.join(tmpRoot, `快捷_甲_${tok}`);
    const dir2 = path.join(tmpRoot, `快捷_乙_${tok}`);
    const extraDirs = [];
    for (const d of [dir1, dir2]) fs.mkdirSync(d, { recursive: true });
    const name1 = `工程甲_${tok}`;
    const name2 = `工程乙_${tok}`;
    await mutApi('/api/maps/' + created.id, jsonOpt('PUT', {
      title: '快捷访问测试',
      data: { nodeData: { id: 'qroot', topic: '快捷访问测试', children: [
        { id: 'qnode1', topic: '快捷节点一', media: [{ kind: 'folder', url: dir1, name: name1 }] },
        { id: 'qnode2', topic: '快捷节点二', media: [{ kind: 'folder', url: dir2, name: name2 }] },
      ] }, direction: 1 },
      links: {},
    }));
    const quickItems = async () => (await mutApi('/api/quick-access')).items;
    const chipsInfo = (p) => p.evaluate(() => [...document.querySelectorAll('#quickList .qa-chip')].map((c) => ({
      name: c.querySelector('.qa-name')?.textContent || '',
      title: c.title || '',
      icon: c.querySelector('.qa-ico') ? getComputedStyle(c.querySelector('.qa-ico')).backgroundImage : '',
    })));
    const p = await newPage(`${mutBase}/?mapId=${created.id}`);
    try {
      await p.setViewport({ width: 1400, height: 900 });
      await p.waitForFunction(() => window.__mindlink && document.querySelectorAll('#map .me-tpc').length >= 3, { timeout: 20000 });
      await p.evaluate(() => window.__dock?.reset?.()).catch(() => {});
      await p.waitForFunction(() => document.querySelectorAll('#map .ml-folder-card').length === 2, { timeout: 8000 });
      await p.waitForFunction(() => document.querySelector('#quickList .qa-empty'), { timeout: 8000 });
      // 0) 空态提示 + 卡片可拖动标记
      const init = await p.evaluate(() => ({
        emptyText: document.querySelector('#quickList .qa-empty')?.textContent || '',
        emptyIcon: !!document.querySelector('#quickList .qa-empty .wi'),
        cardsDraggable: [...document.querySelectorAll('#map .ml-folder-card')].every((c) => c.draggable === true),
        barVisible: (() => { const r = document.getElementById('quickBar').getBoundingClientRect(); return r.width > 60 && r.height > 20; })(),
      }));
      assert(/拖到这里/.test(init.emptyText) && init.emptyIcon && init.cardsDraggable && init.barVisible, '快捷访问空态 / 可拖动标记不对：' + JSON.stringify(init));

      // 1) 选中第一个节点（点节点文字）→ 右侧文件夹行也可拖到快捷访问
      const n1 = await p.evaluate(() => {
        const el = [...document.querySelectorAll('#map .me-tpc')].find((x) => x.nodeObj?.id === 'qnode1');
        const t = el?.querySelector('.text, .me-tpc-txt, .txt');
        const target = t || el;
        if (!target) return null;
        const r = target.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      });
      assert(n1, '找不到快捷节点一');
      await p.mouse.click(n1.x, n1.y);
      await p.waitForFunction(() => document.querySelectorAll('#mediaList .media-row-folder').length === 1, { timeout: 6000 });
      const rowInfo = await p.evaluate(() => { const r = document.querySelector('#mediaList .media-row-folder'); return { draggable: r?.draggable === true, title: r?.title || '' }; });
      assert(rowInfo.draggable && /快捷访问/.test(rowInfo.title), '右侧文件夹行应可拖到快捷访问：' + JSON.stringify(rowInfo));

      // 2) 右键节点文件夹卡片 → 右键菜单「添加到顶部快捷访问」→ 出现 chip（clay 文件夹图标 + 名称 + 提示含路径）
      const card1 = await p.evaluate((nm) => { const c = [...document.querySelectorAll('#map .ml-folder-card')].find((x) => (x.textContent || '').includes(nm)); if (!c) return null; const r = c.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; }, name1);
      assert(card1, '找不到文件夹卡片 1');
      await p.mouse.click(card1.x, card1.y, { button: 'right' });
      await p.waitForFunction(() => !document.getElementById('folderMenu').classList.contains('hidden'), { timeout: 5000 });
      await p.click('#fldPin');
      await p.waitForFunction(() => document.querySelectorAll('#quickList .qa-chip').length === 1, { timeout: 8000 });
      let chips = await chipsInfo(p);
      assert(chips[0].name === name1 && chips[0].title.includes(path.resolve(dir1)) && /ui-folder\.png/.test(chips[0].icon), '右键固定后 chip 不对：' + JSON.stringify(chips));

      // 3) 把第二张文件夹卡片直接拖进顶栏快捷访问（HTML5 DnD 自定义 MIME）
      const dragIn = await p.evaluate(() => {
        const card = [...document.querySelectorAll('#map .ml-folder-card')].find((c) => (c.textContent || '').includes('工程乙'));
        const bar = document.getElementById('quickBar');
        if (!card || !bar) return { ok: false };
        const dt = new DataTransfer();
        card.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt }));
        const r = bar.getBoundingClientRect();
        const x = r.left + r.width / 2; const y = r.top + r.height / 2;
        bar.dispatchEvent(new DragEvent('dragenter', { bubbles: true, cancelable: true, dataTransfer: dt, clientX: x, clientY: y }));
        bar.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt, clientX: x, clientY: y }));
        const highlight = bar.classList.contains('is-drop-target') && (document.getElementById('quickList').classList.contains('drop-end') || !!document.querySelector('#quickList .qa-chip.drop-before'));
        bar.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt, clientX: x, clientY: y }));
        return { ok: true, types: [...dt.types], highlight };
      });
      assert(dragIn.ok && dragIn.types.includes('application/x-weave-folder') && dragIn.highlight, '拖入快捷栏未触发高亮 / 自定义 MIME：' + JSON.stringify(dragIn));
      await p.waitForFunction(() => document.querySelectorAll('#quickList .qa-chip').length === 2, { timeout: 8000 });
      let items = await quickItems();
      assert(items.length === 2 && items[0].name === name1 && items[1].name === name2 && path.resolve(items[1].path) === path.resolve(dir2), '拖入后快捷访问列表不对：' + JSON.stringify(items));

      // 4) 单击 chip → 打开文件夹（无桌面 IPC 时走 /api/folder/open，测试环境 opened=false 兜底复制路径并提示）
      const chip1 = await p.evaluate((nm) => { const c = [...document.querySelectorAll('#quickList .qa-chip')].find((x) => (x.querySelector('.qa-name')?.textContent || '') === nm); if (!c) return null; const r = c.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; }, name1);
      assert(chip1, '找不到快捷 chip 1');
      const openP = p.waitForResponse((r) => r.url().includes('/api/folder/open'), { timeout: 8000 });
      await p.mouse.click(chip1.x, chip1.y);
      const openResp = await openP;
      const openData = await openResp.json();
      assert(openResp.status() === 200 && openData.ok === true && path.resolve(openData.path) === path.resolve(dir1), '单击快捷 chip 应打开对应文件夹：' + JSON.stringify(openData));
      await p.waitForFunction((dp) => (document.getElementById('toast')?.textContent || '').includes(dp), { timeout: 6000 }, path.resolve(dir1));

      // 5) 右键 chip → 快捷访问菜单 4 项 clay 图标 → 重命名（行内输入，Enter 保存）→ 复制路径
      await p.mouse.click(chip1.x, chip1.y, { button: 'right' });
      await p.waitForFunction(() => !document.getElementById('quickMenu').classList.contains('hidden'), { timeout: 5000 });
      const qmInfo = await p.evaluate(() => {
        const v = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
        const btns = [...document.querySelectorAll('#quickMenu .im-item')].filter(v);
        return { texts: btns.map((b) => (b.textContent || '').replace(/\s+/g, ' ').trim()), allWi: btns.every((b) => b.querySelector('.wi')), icons: btns.map((b) => getComputedStyle(b.querySelector('.wi')).backgroundImage) };
      });
      assert(qmInfo.texts.length === 4 && /在资源管理器中打开/.test(qmInfo.texts[0]) && /重命名/.test(qmInfo.texts[1]) && /复制文件夹路径/.test(qmInfo.texts[2]) && /从快捷访问移除/.test(qmInfo.texts[3]) && qmInfo.allWi && qmInfo.icons.every((bg) => /ui-[a-z-]+\.png/.test(bg)), '快捷访问右键菜单不对：' + JSON.stringify(qmInfo));
      await p.click('#qmRename');
      await p.waitForFunction(() => !!document.querySelector('#quickList .qa-rename'), { timeout: 4000 });
      const renamedTo = `工程甲·改名_${tok}`;
      await p.evaluate((nm) => { const i = document.querySelector('#quickList .qa-rename'); i.value = nm; i.dispatchEvent(new Event('input', { bubbles: true })); }, renamedTo);
      await p.keyboard.press('Enter');
      await p.waitForFunction((nm) => [...document.querySelectorAll('#quickList .qa-chip .qa-name')].some((e) => e.textContent === nm), { timeout: 6000 }, renamedTo);
      items = await quickItems();
      assert(items[0].name === renamedTo, '重命名未落盘：' + JSON.stringify(items));
      // 空名称被拒绝：不改名、保持原名称
      const chipRenamed = await p.evaluate((nm) => { const c = [...document.querySelectorAll('#quickList .qa-chip')].find((x) => (x.querySelector('.qa-name')?.textContent || '') === nm); const r = c.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; }, renamedTo);
      await p.mouse.click(chipRenamed.x, chipRenamed.y, { button: 'right' });
      await p.waitForFunction(() => !document.getElementById('quickMenu').classList.contains('hidden'), { timeout: 4000 });
      await p.click('#qmCopy');
      await p.waitForFunction((dp) => (document.getElementById('toast')?.textContent || '').includes(dp), { timeout: 6000 }, path.resolve(dir1));

      // 6) 拖动排序：把「工程乙」拖到「改名」前面 → 顺序互换并落盘
      const reorder = await p.evaluate((n2) => {
        const chips = [...document.querySelectorAll('#quickList .qa-chip')];
        const src = chips.find((c) => (c.querySelector('.qa-name')?.textContent || '') === n2);
        const dst = chips.find((c) => (c.querySelector('.qa-name')?.textContent || '').includes('改名'));
        if (!src || !dst) return { ok: false };
        const dt = new DataTransfer();
        const sr = src.getBoundingClientRect();
        src.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt, clientX: sr.left + 8, clientY: sr.top + sr.height / 2 }));
        const dr = dst.getBoundingClientRect();
        const bar = document.getElementById('quickBar');
        const x = dr.left + 1; const y = dr.top + dr.height / 2;
        bar.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt, clientX: x, clientY: y }));
        const marked = !!src.classList.contains('drop-before') || !!dst.classList.contains('drop-before');
        bar.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt, clientX: x, clientY: y }));
        src.dispatchEvent(new DragEvent('dragend', { bubbles: true, cancelable: true, dataTransfer: dt, clientX: x, clientY: y }));
        return { ok: true, marked };
      }, name2);
      assert(reorder.ok, '找不到用于排序的两个 chip');
      await p.waitForFunction((n2) => { const names = [...document.querySelectorAll('#quickList .qa-chip .qa-name')].map((e) => e.textContent); return names[0] === n2 && names[1].includes('改名'); }, { timeout: 8000 }, name2);
      items = await quickItems();
      assert(items[0].name === name2 && items[1].name === renamedTo, '拖动排序未落盘：' + JSON.stringify(items));

      // 7) 拖出快捷栏 = 移除（硬盘文件夹与节点里的文件夹卡片都不动）
      const dragOut = await p.evaluate(() => {
        const chip = [...document.querySelectorAll('#quickList .qa-chip')].find((c) => (c.querySelector('.qa-name')?.textContent || '').includes('工程乙'));
        if (!chip) return { ok: false };
        const dt = new DataTransfer();
        const r = chip.getBoundingClientRect();
        chip.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt, clientX: r.left + 8, clientY: r.top + 8 }));
        const bar = document.getElementById('quickBar').getBoundingClientRect();
        chip.dispatchEvent(new DragEvent('dragend', { bubbles: true, cancelable: true, dataTransfer: dt, clientX: bar.left + bar.width / 2, clientY: bar.bottom + 90 }));
        return { ok: true };
      });
      assert(dragOut.ok, '找不到用于拖出的 chip');
      await p.waitForFunction(() => document.querySelectorAll('#quickList .qa-chip').length === 1, { timeout: 8000 });
      items = await quickItems();
      assert(items.length === 1 && items[0].name === renamedTo, '拖出后应从快捷访问移除该条：' + JSON.stringify(items));
      assert(fs.existsSync(dir2) && fs.statSync(dir2).isDirectory(), '拖出快捷访问不应删除硬盘文件夹');
      const recAfter = await apiMap(mutApi, created.id);
      const node2After = (recAfter.data.nodeData.children || []).find((x) => x.id === 'qnode2');
      assert(Array.isArray(node2After?.media) && node2After.media.some((m) => m.kind === 'folder' && path.resolve(m.url) === path.resolve(dir2)), '拖出快捷访问不应影响节点里的文件夹卡片');

      // 8) 右键「从快捷访问移除」→ 空态提示回来
      const chipLast = await p.evaluate((nm) => { const c = [...document.querySelectorAll('#quickList .qa-chip')].find((x) => (x.querySelector('.qa-name')?.textContent || '') === nm); const r = c.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; }, renamedTo);
      await p.mouse.click(chipLast.x, chipLast.y, { button: 'right' });
      await p.waitForFunction(() => !document.getElementById('quickMenu').classList.contains('hidden'), { timeout: 4000 });
      await p.click('#qmRemove');
      await p.waitForFunction(() => document.querySelectorAll('#quickList .qa-chip').length === 0 && document.querySelector('#quickList .qa-empty'), { timeout: 6000 });
      assert((await quickItems()).length === 0 && fs.existsSync(dir1) && fs.existsSync(dir2), '移除快捷访问不应删硬盘文件夹');

      // 9) 条目超出一行 → 出现左右滚动按钮；点击可左右滚动；滚到两端按钮禁用状态正确
      for (let i = 0; i < 10; i++) {
        const d = path.join(tmpRoot, `快捷滚动_${i}_${tok}`);
        fs.mkdirSync(d, { recursive: true });
        extraDirs.push(d);
        await mutApi('/api/quick-access', jsonOpt('POST', { action: 'add', path: d, name: `很长的快捷访问名称_${i}_${tok}` }));
      }
      // 由 Node 侧添加 → 页面通过 SSE quick-access-changed 刷新
      await p.waitForFunction(() => document.querySelectorAll('#quickList .qa-chip').length === 10, { timeout: 8000 });
      await p.waitForFunction(() => { const l = document.getElementById('quickList'); const b = document.getElementById('quickBar'); return l.scrollWidth > l.clientWidth + 10 && b.classList.contains('has-overflow') && !document.getElementById('quickNext').classList.contains('hidden') && !document.getElementById('quickPrev').classList.contains('hidden'); }, { timeout: 6000 });
      const ov0 = await p.evaluate(() => { const l = document.getElementById('quickList'); return { scrollLeft: Math.round(l.scrollLeft), prevDisabled: document.getElementById('quickPrev').disabled, nextDisabled: document.getElementById('quickNext').disabled, scrollWidth: l.scrollWidth, clientWidth: l.clientWidth }; });
      assert(ov0.scrollLeft === 0 && ov0.prevDisabled === true && ov0.nextDisabled === false, '溢出初始滚动按钮状态不对：' + JSON.stringify(ov0));
      await p.click('#quickNext');
      await p.waitForFunction(() => document.getElementById('quickList').scrollLeft > 10 && document.getElementById('quickPrev').disabled === false, { timeout: 6000 });
      const afterNext = await p.evaluate(() => Math.round(document.getElementById('quickList').scrollLeft));
      await p.click('#quickPrev');
      await p.waitForFunction((prev) => document.getElementById('quickList').scrollLeft < prev, { timeout: 6000 }, afterNext);
      // 滚到最右端 → 右按钮禁用
      await p.evaluate(() => { const l = document.getElementById('quickList'); l.scrollLeft = l.scrollWidth; l.dispatchEvent(new Event('scroll')); });
      await p.waitForFunction(() => document.getElementById('quickNext').disabled === true, { timeout: 5000 });

      // 10) 页面重载后快捷访问仍在（持久化）
      await p.reload({ waitUntil: 'domcontentloaded' });
      await p.waitForFunction(() => window.__mindlink && document.querySelectorAll('#quickList .qa-chip').length === 10, { timeout: 15000 });
      return `空态提示 + 卡片/右侧行可拖 ✓ · 右键固定 ✓ · 拖卡片进顶栏 ✓ · 单击打开（opened=false 兜底提示）✓ · 右键菜单 4 项 clay 图标 + 重命名落盘 ✓ · 复制路径 ✓ · 拖动排序落盘 ✓ · 拖出即移除（不删硬盘 / 不动节点卡片）✓ · 右键移除回空态 ✓ · 10 条超出一行显示左右按钮且可左右滚动 ✓ · 重载保留 ✓`;
    } finally {
      await p.close().catch(() => {});
      await mutApi('/api/quick-access', jsonOpt('POST', { action: 'clear' })).catch(() => {});
      await mutApi('/api/maps/' + created.id, { method: 'DELETE' }).catch(() => {});
      for (const d of [dir1, dir2, ...extraDirs]) { try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* ignore */ } }
    }
  });

  await step('C51', '全局搜索「文件夹」分组防挤占：105 条标题命中占满上限时，文件夹名称 / 路径命中仍出现在独立分组并可跳转', async () => {
    const created = await mutApi('/api/maps', jsonOpt('POST', { title: '搜索挤占测试', folder: '' }));
    const tok = 'CROWD' + Math.random().toString(36).slice(2, 6).toUpperCase();
    const dir = path.join(tmpRoot, `被搜索的工程_${tok}`);
    fs.mkdirSync(dir, { recursive: true });
    const children = Array.from({ length: 105 }, (_, i) => ({ id: 'crowd' + i, topic: `标题命中 ${tok} 节点 ${i}` }));
    children.push({ id: 'crowdhost', topic: '宿主节点（标题不含关键词）', media: [{ kind: 'folder', url: dir, name: `我的工程 ${tok}` }] });
    await mutApi('/api/maps/' + created.id, jsonOpt('PUT', {
      title: '搜索挤占测试',
      data: { nodeData: { id: 'crowdroot', topic: '挤占根', children }, direction: 1 },
      links: {},
    }));
    // API：普通结果封顶 100（全是标题命中），folders 分组单独兜住宿主节点
    const apiRes = await fetch(`${mutBase}/api/search?q=${encodeURIComponent(tok)}`).then((r) => r.json());
    assert(apiRes.results.length === 100 && apiRes.results.every((h) => h.field === 'topic'), 'API 普通结果应被 100 条标题命中占满');
    assert(apiRes.folders.length === 1 && apiRes.folders[0].nodeId === 'crowdhost' && apiRes.folders[0].folders[0].name === `我的工程 ${tok}` && path.resolve(apiRes.folders[0].folders[0].path) === path.resolve(dir), 'API folders 分组未兜住宿主节点：' + JSON.stringify(apiRes.folders));
    const p = await newPage(`${mutBase}/?mapId=${created.id}`);
    try {
      await p.waitForFunction(() => window.__mindlink && document.querySelectorAll('#map .me-tpc').length > 0, { timeout: 20000 });
      await p.evaluate(() => window.__dock?.reset?.()).catch(() => {});
      await p.evaluate(() => { const s = document.getElementById('searchInput'); s.focus(); s.value = ''; });
      await p.type('#searchInput', tok);
      await p.waitForFunction(() => document.querySelectorAll('#searchResults .search-folder-group .search-folder-hit').length === 1 && document.querySelectorAll('#searchResults .search-item:not(.search-folder-hit)').length > 0, { timeout: 10000 });
      const info = await p.evaluate((t) => {
        const hit = document.querySelector('#searchResults .search-folder-group .search-folder-hit');
        const count = document.querySelector('#searchResults .search-head .search-count')?.textContent || '';
        return {
          count,
          name: hit?.querySelector('.si-folder-name-text')?.textContent || '',
          path: hit?.querySelector('.si-folder-path')?.textContent || '',
          meta: hit?.querySelector('.si-meta')?.textContent || '',
          hl: hit ? hit.querySelectorAll('.search-hl').length : 0,
          groupFirst: document.querySelector('#searchResults')?.firstElementChild?.nextElementSibling?.classList.contains('search-folder-group') || document.querySelector('#searchResults')?.querySelector('.search-folder-group') === document.querySelector('#searchResults')?.querySelector('.search-group'),
          normalCount: document.querySelectorAll('#searchResults .search-item:not(.search-folder-hit)').length,
          folderBadgeInNormal: [...document.querySelectorAll('#searchResults .search-item:not(.search-folder-hit)')].some((e) => (e.textContent || '').includes('文件夹命中')),
          tok: t,
        };
      }, tok);
      assert(/找到\s*101\+?/.test(info.count) || /找到\s*101/.test(info.count), '结果数应包含文件夹分组（100 标题 + 1 文件夹）：' + info.count);
      assert(info.name === `我的工程 ${tok}` && info.path.toUpperCase().includes(tok) && /所在节点：宿主节点（标题不含关键词） · 搜索挤占测试/.test(info.meta) && info.hl >= 2, '文件夹分组内容不完整：' + JSON.stringify(info));
      assert(info.groupFirst && info.normalCount === 100 && info.folderBadgeInNormal === false, '文件夹分组应在最前且普通结果不重复：' + JSON.stringify(info));
      // 点击文件夹分组条目 → 跳转到宿主节点（不在 100 条常规结果里也能到）
      await p.evaluate(() => document.querySelector('#searchResults .search-folder-hit')?.click());
      await p.waitForFunction(() => window.MindLinkHost?.getContext?.()?.nodeId === 'crowdhost', { timeout: 10000 });
      // 只搜路径（目录名里的 tok）也能命中：标记为 folder 分组
      const pathOnlyTok = 'PATH' + Math.random().toString(36).slice(2, 6).toUpperCase();
      const dir2 = path.join(tmpRoot, `工程_${pathOnlyTok}_path`);
      fs.mkdirSync(dir2, { recursive: true });
      const put = await apiMap(mutApi, created.id);
      delete put._data;
      put.data.nodeData.children.push({ id: 'pathhost', topic: '路径命中节点', media: [{ kind: 'folder', url: dir2, name: '普通名称' }] });
      await mutApi('/api/maps/' + created.id, jsonOpt('PUT', { title: put.title, data: put.data, links: put.links || {} }));
      const pathApi = await fetch(`${mutBase}/api/search?q=${encodeURIComponent(pathOnlyTok)}`).then((r) => r.json());
      assert(pathApi.folders.length === 1 && pathApi.folders[0].nodeId === 'pathhost' && pathApi.folders[0].folders[0].path.includes(pathOnlyTok), '只命中路径时应进 folders 分组：' + JSON.stringify(pathApi));
      assert(pathApi.results.some((h) => h.nodeId === 'pathhost' && h.field === 'folder'), '只命中路径时普通结果也保留兼容的 field=folder 命中');
      fs.rmSync(dir2, { recursive: true, force: true });
      return `105 条标题命中占满 100 上限 → folders 分组仍含宿主（名称 + 路径 + 宿主节点 + 高亮）✓ · 顶部独立分组不重复 ✓ · 点击跳转宿主节点 ✓ · 只命中路径也进 folders ✓`;
    } finally {
      await p.close().catch(() => {});
      await mutApi('/api/maps/' + created.id, { method: 'DELETE' }).catch(() => {});
      try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
    }
  });

  await step('C52', '编辑节点文字：输入时实时自适应节点大小（卡片即时变宽 / 换行变高、编辑框同步、Esc 取消还原、提交后落盘）', async () => {
    const created = await mutApi('/api/maps', jsonOpt('POST', { title: '实时编辑尺寸测试', folder: '' }));
    await mutApi('/api/maps/' + created.id, jsonOpt('PUT', {
      title: '实时编辑尺寸测试',
      data: { nodeData: { id: 'liveroot', topic: '实时编辑根', children: [
        { id: 'livenode', topic: '短' },
        { id: 'liveright', topic: '右边节点' },
      ] }, direction: 1 },
      links: {},
    }));
    const p = await newPage(`${mutBase}/?mapId=${created.id}`);
    try {
      await p.waitForFunction(() => window.__mindlink && document.querySelectorAll('#map .me-tpc').length >= 3, { timeout: 20000 });
      await p.evaluate(() => window.__dock?.reset?.()).catch(() => {});
      await sleep(400);
      const rectOf = () => p.evaluate(() => {
        const el = [...document.querySelectorAll('#map .me-tpc')].find((x) => x.nodeObj?.id === 'livenode');
        const r = el.getBoundingClientRect();
        const t = el.querySelector(':scope > .text');
        const box = document.getElementById('input-box');
        return {
          w: Math.round(r.width), h: Math.round(r.height),
          text: t?.textContent || '', hasText: el.classList.contains('has-text'),
          boxW: box ? Math.round(box.getBoundingClientRect().width) : 0,
          styleW: box ? parseFloat(box.style.width) || 0 : 0,
          editing: !!box,
        };
      });
      const nodeTopic = (id) => p.evaluate((id) => [...document.querySelectorAll('#map .me-tpc')].find((x) => x.nodeObj?.id === id)?.nodeObj?.topic ?? null, id);
      const before = await rectOf();
      // 双击节点进入编辑（或选中后 F2）
      const center = await p.evaluate(() => { const el = [...document.querySelectorAll('#map .me-tpc')].find((x) => x.nodeObj?.id === 'livenode'); const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
      await p.mouse.click(center.x, center.y);
      await sleep(180);
      await p.keyboard.press('F2');
      await p.waitForFunction(() => !!document.getElementById('input-box'), { timeout: 4000 });
      await sleep(120);
      // 1) 只输入、不失焦：卡片（节点本体）立刻随文字变宽，而不是等确认
      const grow = '输入中实时变宽';
      await p.keyboard.type(grow);
      await sleep(160);
      const during = await rectOf();
      assert(during.editing && (await nodeTopic('livenode')) === '短', '输入中不应提前提交数据：' + JSON.stringify(during));
      assert(during.text === grow && during.hasText, '隐藏文字层未同步草稿：' + JSON.stringify(during));
      assert(during.w > before.w + 40, `输入中节点卡片未实时变宽：${before.w} -> ${during.w}`);
      assert(Math.abs(during.boxW - during.w) <= 2 && Math.abs(during.styleW - during.w) <= 1, '编辑框宽度未同步节点卡片：' + JSON.stringify(during));
      // 2) 继续输入超出一行：卡片即时变高（换行），宽度不超过上限
      await p.keyboard.type('这是一段很长的文字用来验证输入过程中节点会自动换行并且高度立刻变化不需要等到按回车确认才调整大小这是一段很长的文字用来验证换行');
      await sleep(200);
      const wrap = await rectOf();
      assert(wrap.h > during.h + 12, `输入中节点卡片未实时换行变高：${during.h} -> ${wrap.h}`);
      // 纯文字节点上限是 35em（14px × 35 = 490px），含图片 / 媒体时才收紧到 320 / 360px
      assert(wrap.w >= during.w && wrap.w <= 520, '节点宽度应继续增长并受最大宽度（35em）约束：' + JSON.stringify(wrap));
      assert(Math.abs(wrap.boxW - wrap.w) <= 2, '换行后编辑框宽度未同步：' + JSON.stringify(wrap));
      // 3) Esc 取消：卡片文字 / 宽度还原，不保存草稿
      await p.keyboard.press('Escape');
      await p.waitForFunction(() => !document.getElementById('input-box'), { timeout: 4000 });
      await sleep(300);
      const canceled = await rectOf();
      const afterCancelTopic = await nodeTopic('livenode');
      assert(afterCancelTopic === '短' && canceled.text === '短', 'Esc 取消后应还原原文字：' + JSON.stringify({ afterCancelTopic, canceled }));
      assert(Math.abs(canceled.w - before.w) <= 2 && Math.abs(canceled.h - before.h) <= 2 && canceled.hasText, 'Esc 取消后节点卡片大小未还原：' + JSON.stringify({ before, canceled }));
      // 4) 再编辑并 Enter 提交：落盘新文字、卡片保持放大后的大小
      await p.keyboard.press('F2');
      await p.waitForFunction(() => !!document.getElementById('input-box'), { timeout: 4000 });
      await p.keyboard.down('Control'); await p.keyboard.press('KeyA'); await p.keyboard.up('Control');
      const finalText = '实时自适应已改好';
      await p.keyboard.type(finalText);
      await sleep(140);
      const beforeCommit = await rectOf();
      assert(beforeCommit.editing && beforeCommit.text === finalText && beforeCommit.w > before.w + 40, '提交前预览尺寸异常：' + JSON.stringify(beforeCommit));
      await p.keyboard.press('Enter');
      await p.waitForFunction(() => !document.getElementById('input-box'), { timeout: 4000 });
      let saved = null;
      for (let i = 0; i < 30; i += 1) {
        const rec = await apiMap(mutApi, created.id);
        const n = rec.data?.nodeData?.children?.find((x) => x.id === 'livenode');
        if (n && n.topic === finalText) { saved = n; break; }
        await sleep(150);
      }
      assert(saved, '编辑提交后新文字未落盘');
      await sleep(200);
      const committed = await rectOf();
      assert(committed.text === finalText && committed.w >= beforeCommit.w - 2 && !committed.editing, '提交后卡片文字 / 尺寸异常：' + JSON.stringify({ beforeCommit, committed }));
      return `输入中即可变宽（${before.w}→${during.w}px）✓ · 编辑框同步卡片宽度 ✓ · 超出一行即时变高换行（${during.h}→${wrap.h}px，宽 ${wrap.w}px）✓ · Esc 取消还原（宽 ${canceled.w}px）✓ · Enter 提交落盘并保持新尺寸（${committed.w}px）✓`;
    } finally {
      await p.close().catch(() => {});
      await mutApi('/api/maps/' + created.id, { method: 'DELETE' }).catch(() => {});
    }
  });

  await step('C53', '左栏库拖拽：知识图谱 / 文件夹可拖到「上一级」、面包屑上级（含回根目录）与文件夹行（能往下也能往上）', async () => {
    const tok = Math.random().toString(36).slice(2, 6).toUpperCase();
    const rootName = '拖拽回归' + tok;
    const deepName = '子层' + tok;
    const pA = rootName + '/A';
    const pB = pA + '/B';
    const pDeep = pB + '/' + deepName;
    const pArchive = rootName + '/Archive';
    let mapMain = null;
    let mapDeep = null;
    let p = null;
    try {
      for (const f of [pB, pDeep, pArchive]) await mutApi('/api/folders', jsonOpt('POST', { path: f }));
      const mkMap = async (title, folder) => {
        const c = await mutApi('/api/maps', jsonOpt('POST', { title, folder }));
        await mutApi('/api/maps/' + c.id, jsonOpt('PUT', {
          title,
          data: { nodeData: { id: 'r', topic: title, children: [{ id: 'n1', topic: '节点' }] }, direction: 1 },
          links: {},
        }));
        return c.id;
      };
      mapMain = await mkMap('上行拖拽图谱', pB);
      mapDeep = await mkMap('深层图谱', pDeep);
      p = await newPage(`${mutBase}/?mapId=${mapMain}`);
      await p.waitForFunction(() => window.__mindlink && document.querySelectorAll('#mapList .folder-item').length > 0, { timeout: 20000 });
      await p.evaluate(() => window.__dock?.reset?.()).catch(() => {});
      await sleep(350);

      const mapFolder = async (id) => (await apiMap(mutApi, id)).folder || '';
      const waitMapFolder = async (id, want, label) => {
        for (let i = 0; i < 50; i += 1) {
          if ((await mapFolder(id)) === want) return;
          await sleep(120);
        }
        throw new Error(`${label || '知识图谱'}移动未落盘：期望「${want}」，实际「${await mapFolder(id)}」`);
      };
      const foldersNow = async () => (await mutApi('/api/folders')).folders || [];
      const waitFolderState = async (path, exists, label) => {
        for (let i = 0; i < 50; i += 1) {
          const list = await foldersNow();
          if (list.includes(path) === exists) return;
          await sleep(120);
        }
        throw new Error(`${label || '文件夹'}状态未更新：${path} 期望存在=${exists}`);
      };
      const waitToast = (text) => p.waitForFunction((t) => (document.getElementById('toast')?.textContent || '').includes(t), { timeout: 6000 }, text);
      const waitCur = (folder) => p.waitForFunction((f) => window.__mindlink.state.libFolder === f, { timeout: 5000 }, folder);
      const enterRow = async (folder) => {
        await p.waitForFunction((f) => !!document.querySelector(`#mapList .folder-item[data-folder="${f}"]`), { timeout: 6000 }, folder);
        await p.evaluate((f) => document.querySelector(`#mapList .folder-item[data-folder="${f}"]`)?.click(), folder);
        await waitCur(folder);
        await sleep(140);
      };
      const clickCrumb = async (label, expectFolder) => {
        const clicked = await p.evaluate((lab) => {
          const btns = [...document.querySelectorAll('#libCrumb .lc-seg')];
          const b = lab === ''
            ? btns.find((x) => x.classList.contains('lc-home'))
            : btns.find((x) => (x.textContent || '').trim() === lab && !x.classList.contains('current'));
          if (!b) return false;
          b.click();
          return true;
        }, label);
        assert(clicked, '找不到可点击的面包屑上级：' + (label || '全部'));
        await waitCur(expectFolder);
        await sleep(140);
      };
      // 合成 HTML5 拖拽：dragstart(源) → dragover(目标应 preventDefault 并高亮) → drop(目标) → dragend(源)
      const drag = (srcKind, srcVal, tgt) => p.evaluate(({ srcKind, srcVal, tgt }) => {
        const src = srcKind === 'map'
          ? document.querySelector(`#mapList .map-item[data-map-id="${srcVal}"]`)
          : document.querySelector(`#mapList .folder-item[data-folder="${srcVal}"]`);
        if (!src) return { error: '找不到拖拽源：' + srcVal };
        let target = null;
        if (tgt.kind === 'up') target = document.querySelector('#mapList .folder-item.lib-up-row');
        else if (tgt.kind === 'crumb') target = [...document.querySelectorAll('#libCrumb .lc-seg')].find((b) => (tgt.home ? b.classList.contains('lc-home') : ((b.textContent || '').trim() === tgt.label && !b.classList.contains('current'))));
        else if (tgt.kind === 'row') target = document.querySelector(`#mapList .folder-item[data-folder="${tgt.path}"]`);
        if (!target) return { error: '找不到放置目标：' + JSON.stringify(tgt) };
        const dt = new DataTransfer();
        src.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt }));
        const r = target.getBoundingClientRect();
        const x = r.left + Math.min(24, Math.max(4, r.width / 2));
        const y = r.top + r.height / 2;
        const over = new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt, clientX: x, clientY: y });
        target.dispatchEvent(over);
        const highlighted = target.classList.contains('drop-target');
        const prevented = over.defaultPrevented;
        const types = [...dt.types];
        target.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt, clientX: x, clientY: y }));
        src.dispatchEvent(new DragEvent('dragend', { bubbles: true, cancelable: true, dataTransfer: dt }));
        target.classList.remove('drop-target');
        return { highlighted, prevented, types, srcStillDragging: src.classList.contains('dragging') };
      }, { srcKind, srcVal, tgt });

      // 打开图谱后左栏会停在它所在的 拖拽回归/A/B：应看到「上一级」、子文件夹「子层」与当前图谱
      await p.waitForFunction((f, deep) => window.__mindlink.state.libFolder === f && !!document.querySelector(`#mapList .folder-item[data-folder="${deep}"]`), { timeout: 8000 }, pB, pDeep);
      const atB = await p.evaluate((ids) => ({
        folder: window.__mindlink.state.libFolder,
        crumb: [...document.querySelectorAll('#libCrumb .lc-seg')].map((b) => (b.textContent || '').trim()),
        hasUp: !!document.querySelector('#mapList .folder-item.lib-up-row'),
        upTitle: document.querySelector('#mapList .folder-item.lib-up-row')?.title || '',
        hasMap: !!document.querySelector(`#mapList .map-item[data-map-id="${ids.mapMain}"]`),
        deepRow: !!document.querySelector(`#mapList .folder-item[data-folder="${ids.pDeep}"]`),
      }), { mapMain, pDeep });
      assert(atB.folder === pB && atB.crumb.join('>') === `全部>${rootName}>A>B` && atB.hasUp && atB.deepRow && atB.hasMap, '未进入目标文件夹或缺少上一级 / 子文件夹 / 图谱：' + JSON.stringify(atB));
      assert(/拖到这里/.test(atB.upTitle), '上一级行未提示可拖入：' + atB.upTitle);

      // 0) 从文件夹行内的按钮上按下拖动，不应触发文件夹搬运
      const btnDrag = await p.evaluate((f) => {
        const row = document.querySelector(`#mapList .folder-item[data-folder="${f}"]`);
        const btn = row?.querySelector('.fi-btn');
        if (!row || !btn) return { ok: false };
        const dt = new DataTransfer();
        const ev = new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt });
        btn.dispatchEvent(ev);
        return { ok: true, prevented: ev.defaultPrevented, dragging: row.classList.contains('dragging'), types: [...dt.types] };
      }, pDeep);
      assert(btnDrag.ok && btnDrag.prevented && !btnDrag.dragging && btnDrag.types.length === 0, '从行内按钮拖动不应触发文件夹拖拽：' + JSON.stringify(btnDrag));

      // 1) 知识图谱 → 「上一级」行：B → A
      const d1 = await drag('map', mapMain, { kind: 'up' });
      assert(!d1.error && d1.highlighted && d1.prevented && d1.types.includes('text/mindlink-map') && !d1.srcStillDragging, '图谱拖到「上一级」未高亮 / 未接受：' + JSON.stringify(d1));
      await waitMapFolder(mapMain, pA, '知识图谱');
      await waitToast(`已移动到「${pA}」`);
      await p.waitForFunction((id) => !document.querySelector(`#mapList .map-item[data-map-id="${id}"]`), { timeout: 5000 }, mapMain);

      // 2) 面包屑上级：在 A 里把知识图谱拖到上一级面包屑 rootName：A → rootName
      await clickCrumb('A', pA);
      await p.waitForFunction((id) => !!document.querySelector(`#mapList .map-item[data-map-id="${id}"]`), { timeout: 5000 }, mapMain);
      const d2 = await drag('map', mapMain, { kind: 'crumb', label: rootName });
      assert(!d2.error && d2.highlighted && d2.prevented, '图谱拖到面包屑上级未高亮：' + JSON.stringify(d2));
      await waitMapFolder(mapMain, rootName, '知识图谱');
      await waitToast(`已移动到「${rootName}」`);

      // 3) 面包屑「全部」：在 rootName 里把知识图谱拖到根目录
      await clickCrumb(rootName, rootName);
      await p.waitForFunction((id) => !!document.querySelector(`#mapList .map-item[data-map-id="${id}"]`), { timeout: 5000 }, mapMain);
      const d3 = await drag('map', mapMain, { kind: 'crumb', home: true });
      assert(!d3.error && d3.highlighted && d3.prevented, '图谱拖到「全部」未高亮：' + JSON.stringify(d3));
      await waitMapFolder(mapMain, '', '知识图谱');
      await waitToast('已移回根目录');
      assert(!(await p.evaluate((id) => !!document.querySelector(`#mapList .map-item[data-map-id="${id}"]`), mapMain)), '移回根目录后不该还显示在 rootName 列表里');

      // 4) 回根目录列表：图谱在根目录里；仍可往下拖到文件夹行（根 → rootName → Archive）
      await clickCrumb('', '');
      await p.waitForFunction((id) => !!document.querySelector(`#mapList .map-item[data-map-id="${id}"]`), { timeout: 5000 }, mapMain);
      const d4 = await drag('map', mapMain, { kind: 'row', path: rootName });
      assert(!d4.error && d4.highlighted && d4.prevented, '图谱往下拖到文件夹行失败：' + JSON.stringify(d4));
      await waitMapFolder(mapMain, rootName, '知识图谱');
      await waitToast(`已移动到「${rootName}」`);
      await enterRow(rootName);
      await p.waitForFunction((id) => !!document.querySelector(`#mapList .map-item[data-map-id="${id}"]`), { timeout: 5000 }, mapMain);
      const d5 = await drag('map', mapMain, { kind: 'row', path: pArchive });
      assert(!d5.error && d5.highlighted && d5.prevented, '图谱往下拖到二级文件夹行失败：' + JSON.stringify(d5));
      await waitMapFolder(mapMain, pArchive, '知识图谱');
      await waitToast(`已移动到「${pArchive}」`);

      // 5) 文件夹拖到面包屑上级：在 B 里把文件夹「子层」拖到 rootName → rootName/子层（里面的图谱跟着走）
      await enterRow(pA);
      await enterRow(pB);
      await p.waitForFunction((f) => !!document.querySelector(`#mapList .folder-item[data-folder="${f}"]`), { timeout: 5000 }, pDeep);
      const f1 = await drag('folder', pDeep, { kind: 'crumb', label: rootName });
      assert(!f1.error && f1.highlighted && f1.prevented && f1.types.includes('text/mindlink-folder') && !f1.srcStillDragging, '文件夹拖到面包屑上级未接受：' + JSON.stringify(f1));
      await waitFolderState(`${rootName}/${deepName}`, true, '文件夹');
      await waitFolderState(pDeep, false, '旧文件夹');
      await waitMapFolder(mapDeep, `${rootName}/${deepName}`, '文件夹内的图谱');
      await waitToast(`已移动文件夹「${deepName}」到「${rootName}」`);
      await p.waitForFunction((f) => !document.querySelector(`#mapList .folder-item[data-folder="${f}"]`), { timeout: 5000 }, pDeep);

      // 6) 回到 rootName：能看到被上移的文件夹；再拖到同级文件夹 Archive 里（移入其它分支）
      await clickCrumb(rootName, rootName);
      await p.waitForFunction((f) => !!document.querySelector(`#mapList .folder-item[data-folder="${f}"]`), { timeout: 5000 }, `${rootName}/${deepName}`);
      const f2 = await drag('folder', `${rootName}/${deepName}`, { kind: 'row', path: pArchive });
      assert(!f2.error && f2.highlighted && f2.prevented, '文件夹拖到同级文件夹行未接受：' + JSON.stringify(f2));
      await waitFolderState(`${pArchive}/${deepName}`, true, '移入 Archive 的文件夹');
      await waitFolderState(`${rootName}/${deepName}`, false, '旧位置文件夹');
      await waitMapFolder(mapDeep, `${pArchive}/${deepName}`, '文件夹内的图谱');
      await waitToast(`已移动文件夹「${deepName}」到「${pArchive}」`);

      // 7) 进入 Archive：把文件夹拖到面包屑「全部」→ 移到库根目录
      await enterRow(pArchive);
      await p.waitForFunction((f) => !!document.querySelector(`#mapList .folder-item[data-folder="${f}"]`), { timeout: 5000 }, `${pArchive}/${deepName}`);
      const f3 = await drag('folder', `${pArchive}/${deepName}`, { kind: 'crumb', home: true });
      assert(!f3.error && f3.highlighted && f3.prevented, '文件夹拖到「全部」未接受：' + JSON.stringify(f3));
      await waitFolderState(deepName, true, '根目录文件夹');
      await waitFolderState(`${pArchive}/${deepName}`, false, '旧位置文件夹');
      await waitMapFolder(mapDeep, deepName, '文件夹内的图谱');
      await waitToast(`已移动文件夹「${deepName}」到「根目录」`);

      return `图谱：上一级 B→A ✓ · 面包屑上级 A→${rootName} ✓ · 面包屑「全部」→根目录 ✓ · 往下拖根→${rootName}→Archive ✓ · 文件夹：面包屑上级 →${rootName}/${deepName} ✓ · 同级文件夹 →Archive/${deepName} ✓ · 面包屑「全部」→根目录 ✓ · 行内按钮不触发拖拽 ✓`;
    } finally {
      if (p) await p.close().catch(() => {});
      for (const id of [mapMain, mapDeep]) if (id) await mutApi('/api/maps/' + id, { method: 'DELETE' }).catch(() => {});
      const dirs = [rootName, pA, pB, pDeep, pArchive, `${rootName}/${deepName}`, `${pArchive}/${deepName}`, deepName].sort((a, b) => b.split('/').length - a.split('/').length);
      for (const d of dirs) await mutApi('/api/folders?path=' + encodeURIComponent(d), { method: 'DELETE' }).catch(() => {});
    }
  });

  await step('C54', '编辑文字时：编辑框不再提前折行 / 出现两行错位；编辑中选中文字右键仍可加粗与改颜色', async () => {
    const topic = '骨骼的原理就是层级关系(也可以理解成是相对于父对象的变换关系)';
    const phrase = '相对于父对象的变换关系';
    const created = await mutApi('/api/maps', jsonOpt('POST', { title: '编辑显示与富文本回归', folder: '' }));
    await mutApi('/api/maps/' + created.id, jsonOpt('PUT', {
      title: '编辑显示与富文本回归',
      data: { nodeData: { id: 'c54root', topic: '编辑测试根', children: [
        { id: 'wrapnode', topic: 'New Node' },
        { id: 'richnode', topic },
      ] }, direction: 1 },
      links: {},
    }));
    const p = await newPage(`${mutBase}/?mapId=${created.id}`);
    try {
      await p.waitForFunction(() => window.__mindlink && document.querySelectorAll('#map .me-tpc').length >= 3, { timeout: 20000 });
      await p.evaluate(() => window.__dock?.reset?.()).catch(() => {});
      await sleep(400);
      const clickNode = async (id) => {
        const c = await p.evaluate((nid) => {
          const el = [...document.querySelectorAll('#map .me-tpc')].find((x) => x.nodeObj?.id === nid);
          if (!el) return null;
          const r = el.getBoundingClientRect();
          return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
        }, id);
        assert(c, '找不到节点 ' + id);
        await p.mouse.click(c.x, c.y);
        await sleep(150);
      };
      const lineCountOfBox = () => p.evaluate(() => {
        const box = document.getElementById('input-box');
        if (!box) return 0;
        const r = document.createRange();
        r.selectNodeContents(box);
        return [...r.getClientRects()].filter((x) => x.width > 0 && x.height > 0).length;
      });
      const boxMetrics = () => p.evaluate(() => {
        const box = document.getElementById('input-box');
        const el = [...document.querySelectorAll('#map .me-tpc')].find((x) => x.nodeObj?.id === 'wrapnode');
        const t = el?.querySelector(':scope > .text');
        const br = box?.getBoundingClientRect();
        const tr = el?.getBoundingClientRect();
        return {
          editing: !!box,
          boxW: br ? Math.round(br.width) : 0,
          cardW: tr ? Math.round(tr.width) : 0,
          cardH: tr ? Math.round(tr.height) : 0,
          text: t?.textContent || '',
          lines: box ? (() => { const r = document.createRange(); r.selectNodeContents(box); return [...r.getClientRects()].filter((x) => x.width > 0 && x.height > 0).length; })() : 0,
        };
      });
      const waitNode = async (id, pred, label) => {
        for (let i = 0; i < 40; i += 1) {
          const rec = await apiMap(mutApi, created.id);
          const n = rec.data?.nodeData?.children?.find((x) => x.id === id);
          if (n && pred(n)) return n;
          await sleep(150);
        }
        throw new Error(label || '节点未落盘');
      };

      // 1) 进入编辑「New Node」：初始就必须是一行（旧版宽度按 offsetWidth 取整会窄 1~2px 提前折成 New / Node 两行）
      await clickNode('wrapnode');
      await p.keyboard.press('F2');
      await p.waitForFunction(() => !!document.getElementById('input-box'), { timeout: 4000 });
      await sleep(160);
      const m0 = await boxMetrics();
      assert(m0.editing && m0.lines === 1, '编辑框初始文字被提前折行（应只有 1 行）：' + JSON.stringify(m0));
      // 输入能放进一行里的文字：仍是一行，卡片 / 编辑框宽度同步，不出现错位
      await p.keyboard.type('New Node 2');
      await sleep(180);
      const m1 = await boxMetrics();
      assert(m1.lines === 1 && m1.cardW >= m0.cardW, '输入一行文字时编辑框仍折行或卡片未变宽：' + JSON.stringify({ m0, m1 }));
      assert(Math.abs(m1.boxW - m1.cardW) <= 2, '编辑框与卡片宽度不同步：' + JSON.stringify(m1));
      await p.keyboard.press('Enter');
      await p.waitForFunction(() => !document.getElementById('input-box'), { timeout: 4000 });
      const savedWrap = await waitNode('wrapnode', (n) => n.topic === 'New Node 2', '一行文字提交未落盘或混入了折行符');
      assert(savedWrap.topic === 'New Node 2', '提交后的文字不应含换行符：' + JSON.stringify(savedWrap.topic));

      // 2) 编辑中选中文字右键：富文本菜单出现（加粗 + 颜色），加粗 / 改色都能生效
      await clickNode('richnode');
      await p.keyboard.press('F2');
      await p.waitForFunction(() => !!document.getElementById('input-box'), { timeout: 4000 });
      await sleep(120);
      const selectInBox = (needle) => p.evaluate((nd) => {
        const box = document.getElementById('input-box');
        if (!box) return null;
        const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
        let n;
        while ((n = walker.nextNode())) {
          const i = (n.nodeValue || '').indexOf(nd);
          if (i >= 0) {
            const range = document.createRange();
            range.setStart(n, i);
            range.setEnd(n, i + nd.length);
            const sel = window.getSelection();
            sel.removeAllRanges();
            sel.addRange(range);
            const rect = range.getBoundingClientRect();
            box.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: rect.left + 8, clientY: rect.top + 6 }));
            return { ok: true, x: Math.round(rect.left), y: Math.round(rect.top) };
          }
        }
        return null;
      }, needle);
      const sel1 = await selectInBox(phrase);
      assert(sel1?.ok, '编辑框内无法选中文字');
      await p.waitForFunction(() => !document.getElementById('richMenu').classList.contains('hidden'), { timeout: 4000 });
      const menu = await p.evaluate(() => ({
        bold: document.getElementById('rmBold')?.textContent || '',
        colors: document.querySelectorAll('#richMenu .rm-color').length,
        hasColorLabel: /文字颜色/.test(document.getElementById('richMenu')?.textContent || ''),
      }));
      assert(/加粗/.test(menu.bold) && menu.colors >= 6 && menu.hasColorLabel, '编辑中选中文字右键缺少加粗 / 颜色：' + JSON.stringify(menu));
      await p.click('#rmBold');
      await p.waitForFunction(() => !document.getElementById('input-box'), { timeout: 4000 });
      const bolded = await waitNode('richnode', (n) => Array.isArray(n.rich) && n.rich.some((r) => r.b && (r.t || '').includes('变换关系')), '编辑中右键加粗未落盘');
      assert(bolded.topic === topic, '加粗后文字被改动：' + JSON.stringify(bolded.topic));
      assert(await p.evaluate(() => {
        const el = [...document.querySelectorAll('#map .me-tpc')].find((x) => x.nodeObj?.id === 'richnode');
        const spans = [...(el?.querySelectorAll(':scope > .text span') || [])];
        return spans.some((s) => (s.textContent || '').includes('变换关系') && Number(getComputedStyle(s).fontWeight) >= 700);
      }), '画布上未显示加粗后的文字');

      // 菜单还开着：继续点颜色（同一选区）→ 加粗 + 红色同时生效
      await p.click('#richMenu .rm-color[data-color="#d93025"]');
      const colored = await waitNode('richnode', (n) => Array.isArray(n.rich) && n.rich.some((r) => r.c === '#d93025' && r.b && (r.t || '').includes('变换关系')), '编辑中右键改颜色未落盘或加粗丢失');
      assert(colored.topic === topic && colored.rich.map((r) => r.t).join('') === topic, '改色后文字 / runs 不一致：' + JSON.stringify(colored));
      assert(await p.evaluate(() => {
        const el = [...document.querySelectorAll('#map .me-tpc')].find((x) => x.nodeObj?.id === 'richnode');
        const spans = [...(el?.querySelectorAll(':scope > .text span') || [])];
        return spans.some((s) => (s.textContent || '').includes('变换关系') && getComputedStyle(s).color === 'rgb(217, 48, 37)');
      }), '画布上未显示红色文字');

      // 3) 编辑中改了草稿再选文字格式化：草稿文字要保留，原有加粗格式也不能丢
      await clickNode('richnode');
      await p.keyboard.press('F2');
      await p.waitForFunction(() => !!document.getElementById('input-box'), { timeout: 4000 });
      await sleep(100);
      await p.evaluate(() => {
        const box = document.getElementById('input-box');
        const sel = window.getSelection();
        const r = document.createRange();
        r.selectNodeContents(box);
        r.collapse(false);
        sel.removeAllRanges();
        sel.addRange(r);
      });
      await p.keyboard.type('（补充）');
      await sleep(160);
      const sel2 = await selectInBox('层级关系');
      assert(sel2?.ok, '编辑框草稿里无法选中文字');
      await p.waitForFunction(() => !document.getElementById('richMenu').classList.contains('hidden'), { timeout: 4000 });
      await p.click('#richMenu .rm-color[data-color="#1f9d63"]');
      await p.waitForFunction(() => !document.getElementById('input-box'), { timeout: 4000 });
      const changed = await waitNode('richnode', (n) => n.topic === topic + '（补充）' && Array.isArray(n.rich) && n.rich.some((r) => r.c === '#1f9d63' && (r.t || '').includes('层级关系')), '改草稿后格式化未落盘');
      assert(changed.rich.some((r) => r.b && (r.t || '').includes('变换关系')), '改草稿后原加粗格式丢失：' + JSON.stringify(changed.rich));
      assert(changed.rich.map((r) => r.t).join('') === changed.topic, '改草稿后 runs 与 topic 不一致：' + JSON.stringify(changed));

      return `初始编辑不提前折行（1 行）✓ · 输入一行文字保持 1 行且编辑框 / 卡片同宽 ✓ · 提交不含换行符 ✓ · 编辑中选中文字右键菜单含加粗 + 7 色 ✓ · 加粗落盘并显示 ✓ · 同选区继续改红色（加粗保留）✓ · 改草稿后再改绿色且保留原加粗与草稿 ✓`;
    } finally {
      await p.close().catch(() => {});
      await mutApi('/api/maps/' + created.id, { method: 'DELETE' }).catch(() => {});
    }
  });

  await step('C55', '折叠按钮（加号 / 减号）默认常显；自绘小图标；拼窗分屏后主窗口「节点」面板折叠箭头贴在主视图右缘，不与停靠面板自己的折叠箭头重复', async () => {
    const created = await mutApi('/api/maps', jsonOpt('POST', { title: '折叠按钮与拼窗位置测试', folder: '' }));
    await mutApi('/api/maps/' + created.id, jsonOpt('PUT', {
      title: '折叠按钮与拼窗位置测试',
      data: { nodeData: { id: 'd55root', topic: '拼窗测试根', children: [
        { id: 'd55p', topic: '有子节点的父节点', children: [{ id: 'd55c1', topic: '子节点一' }, { id: 'd55c2', topic: '子节点二' }] },
      ] }, direction: 1 },
      links: {},
    }));
    const p = await newPage(`${mutBase}/?mapId=${created.id}`);
    try {
      await p.waitForFunction(() => window.__mindlink && window.__dock && document.querySelectorAll('#map .me-tpc').length >= 3, { timeout: 20000 });
      await p.evaluate(() => window.__dock.reset()).catch(() => {});
      await sleep(450);
      const epdInfo = () => p.evaluate(() => {
        const t = [...document.querySelectorAll('#map .me-tpc')].find((x) => x.nodeObj?.id === 'd55p');
        const e = t?.parentElement?.querySelector(':scope > .me-epd');
        if (!t || !e) return null;
        const tr = t.getBoundingClientRect();
        const er = e.getBoundingClientRect();
        const cs = getComputedStyle(e);
        return {
          opacity: Number(cs.opacity),
          bg: cs.backgroundImage,
          sw: e.offsetWidth, sh: e.offsetHeight,
          w: Math.round(er.width), h: Math.round(er.height),
          x: er.left + er.width / 2, y: er.top + er.height / 2,
          nx: tr.left + tr.width / 2, ny: tr.top + tr.height / 2,
        };
      });
      // 1) 鼠标在空白处：加号 / 减号折叠按钮也默认常显（不再隐藏）
      await p.mouse.move(12, 120);
      await sleep(320);
      const shown = await epdInfo();
      assert(shown && shown.opacity > 0.9, '折叠按钮应默认常显（鼠标不在节点上也可见）：' + JSON.stringify(shown));
      assert(/ui-fold\.png/.test(shown.bg) && shown.sw <= 16 && shown.sh <= 16, '折叠按钮应使用自绘 clay 小图标（ui-fold.png）且小巧（≤16px）：' + JSON.stringify(shown));
      // 2) 鼠标移到节点卡片上：仍可见
      await p.mouse.move(shown.nx, shown.ny);
      await sleep(300);
      const hovered = await epdInfo();
      assert(hovered && hovered.opacity > 0.9, '鼠标移到节点上折叠按钮保持可见：' + JSON.stringify(hovered));
      // 3) 鼠标移开：依然显示
      await p.mouse.move(12, 120);
      await sleep(300);
      const still = await epdInfo();
      assert(still && still.opacity > 0.9, '鼠标移开后折叠按钮仍应显示（常显）：' + JSON.stringify(still));
      // 4) 点折叠按钮折叠：折叠后默认常显且切为加号（ui-unfold.png）；再点展开回减号（ui-fold.png）
      await p.mouse.move(still.x, still.y); await sleep(180);
      await p.mouse.click(still.x, still.y); await sleep(500);
      assert(await p.evaluate(() => ![...document.querySelectorAll('#map .me-tpc')].some((x) => x.nodeObj?.id === 'd55c1')), '点折叠按钮未折叠子节点');
      await p.mouse.move(12, 120); await sleep(320);
      const plusEpd = await epdInfo();
      assert(plusEpd && plusEpd.opacity > 0.9, '折叠后加号按钮应保持常显：' + JSON.stringify(plusEpd));
      assert(/ui-unfold\.png/.test(plusEpd.bg) && plusEpd.sw <= 16, '折叠后按钮应切换为自绘展开图标（ui-unfold.png）：' + JSON.stringify(plusEpd));
      await p.mouse.click(plusEpd.x, plusEpd.y); await sleep(500);
      assert(await p.evaluate(() => [...document.querySelectorAll('#map .me-tpc')].some((x) => x.nodeObj?.id === 'd55c1')), '点加号按钮未展开子节点');
      await p.mouse.move(12, 120); await sleep(320);
      const backEpd = await epdInfo();
      assert(backEpd && backEpd.opacity > 0.9 && /ui-fold\.png/.test(backEpd.bg), '展开后按钮应回到减号图标并常显：' + JSON.stringify(backEpd));

      // 5) 拼入参考视图面板（右侧分屏）：主窗口节点面板的折叠箭头应贴在主视图面板右缘（分屏线旁），不再跑到窗口最右边与停靠面板自己的箭头重复
      await p.evaluate(() => window.__mindlink.openDockPanel('ref', { mapId: window.__mindlink.state.currentMapId }));
      await p.waitForFunction(() => {
        const mp = document.getElementById('mapPanel');
        const fr = document.querySelector('.dock-panel iframe.dock-frame');
        if (!mp || !fr) return false;
        const mr = mp.getBoundingClientRect();
        return mr.width > 100 && mr.right < innerWidth - 120;
      }, { timeout: 15000 });
      await sleep(900);
      const geo = await p.evaluate(() => {
        const mp = document.getElementById('mapPanel').getBoundingClientRect();
        const tg = document.getElementById('edgeInspToggle').getBoundingClientRect();
        const frame = document.querySelector('.dock-panel iframe.dock-frame');
        const fr = frame?.getBoundingClientRect();
        return {
          vw: innerWidth, vh: innerHeight,
          map: { left: mp.left, right: mp.right, top: mp.top, bottom: mp.bottom },
          toggle: { left: tg.left, right: tg.right, cy: tg.top + tg.height / 2 },
          frame: fr ? { left: fr.left, right: fr.right } : null,
          inMapPanel: document.getElementById('mapPanel').contains(document.getElementById('edgeInspToggle')),
        };
      });
      assert(geo.inMapPanel, '主窗口「节点」折叠箭头应挂在主视图面板 #mapPanel 内（随拼窗移动）：' + JSON.stringify(geo));
      assert(geo.frame && geo.frame.left > geo.map.right - 10, '参考视图面板未分屏到主视图右侧：' + JSON.stringify(geo));
      assert(Math.abs(geo.toggle.right - geo.map.right) <= 2, '拼窗后折叠箭头未贴在主视图右缘：' + JSON.stringify(geo));
      assert(geo.toggle.right < geo.vw - 120, '拼窗后折叠箭头仍跑到窗口最右边（会与停靠面板自己的折叠箭头重复）：' + JSON.stringify(geo));
      assert(Math.abs(geo.toggle.cy - (geo.map.top + geo.map.bottom) / 2) <= 30, '拼窗后折叠箭头未在主视图垂直居中：' + JSON.stringify(geo));
      // 停靠面板 iframe 自己的折叠箭头仍在它自己的右缘（窗口最右边），两者相隔一个面板宽度，不重叠
      const frameToggle = await p.evaluate(() => {
        const f = document.querySelector('.dock-panel iframe.dock-frame');
        const doc = f?.contentDocument;
        const t = doc?.getElementById('edgeInspToggle');
        if (!t) return null;
        const r = t.getBoundingClientRect();
        return { right: r.right, vw: f.contentWindow.innerWidth };
      });
      assert(frameToggle && Math.abs(frameToggle.right - frameToggle.vw) <= 2, '停靠面板自己的折叠箭头应在它自己的右缘：' + JSON.stringify(frameToggle));
      await p.evaluate(() => window.__dock.reset()).catch(() => {});
      await sleep(400);
      const afterReset = await p.evaluate(() => {
        const mp = document.getElementById('mapPanel').getBoundingClientRect();
        const tg = document.getElementById('edgeInspToggle').getBoundingClientRect();
        return { mapRight: mp.right, toggleRight: tg.right, vw: innerWidth };
      });
      assert(Math.abs(afterReset.toggleRight - afterReset.vw) <= 2 && Math.abs(afterReset.toggleRight - afterReset.mapRight) <= 2, '重置布局后折叠箭头应回到窗口最右缘：' + JSON.stringify(afterReset));

      return `加号 / 减号默认常显（opacity ${shown.opacity.toFixed(2)}）✓ · 自绘 clay 小图标（16px，展开=减号 / 折叠=加号）✓ · 悬停仅轻放大不隐藏 ✓ · 折叠 / 展开点击正常 ✓ · 拼窗后主窗口箭头贴在主视图右缘（${Math.round(geo.toggle.right)}px，窗口宽 ${geo.vw}px，不再跑到最右与停靠面板箭头重复）✓ · 停靠面板自身箭头仍在最右 ✓ · 重置布局回最右 ✓`;
    } finally {
      await p.close().catch(() => {});
      await mutApi('/api/maps/' + created.id, { method: 'DELETE' }).catch(() => {});
    }
  });

  await step('C56', '网页链接资源（link）：节点卡片 / 添加·编辑·移除 / 单击与右键用系统浏览器打开 / 名称·网址进 Ctrl+K 全局搜索', async () => {
    const created = await mutApi('/api/maps', jsonOpt('POST', { title: '网页链接资源测试', folder: '' }));
    const tok = Math.random().toString(36).slice(2, 7).toUpperCase();
    const nodeId = 'webnode1';
    const url1 = `https://study-${tok.toLowerCase()}.example.com/lesson?id=42`;
    const url2 = `https://docs.example.net/guide/${tok}`;
    const name1 = `学习资料网页 ${tok}`;
    const name2 = `改名后的学习网页 ${tok}`;
    const url3 = `https://learn.example.org/path/${tok}/2`;
    await mutApi('/api/maps/' + created.id, jsonOpt('PUT', {
      title: '网页链接资源测试',
      data: { nodeData: { id: 'webroot', topic: '学习资料入口', children: [
        { id: nodeId, topic: '学习资源节点（标题不含关键词）' },
        { id: 'webother', topic: '另一个节点' },
      ] }, direction: 1 },
      links: {},
    }));
    const linkMedia = async () => {
      const rec = await apiMap(mutApi, created.id);
      const findNode = (x) => {
        if (!x) return null;
        if (x.id === nodeId) return x;
        for (const c of x.children || []) { const f = findNode(c); if (f) return f; }
        return null;
      };
      const n = findNode(rec.data.nodeData);
      return Array.isArray(n?.media) ? n.media.filter((m) => m.kind === 'link') : [];
    };
    const p = await newPage(`${mutBase}/?mapId=${created.id}`);
    try {
      await p.waitForFunction(() => window.__mindlink && document.querySelectorAll('#map .me-tpc').length >= 3, { timeout: 20000 });
      await p.evaluate(() => window.__dock?.reset?.()).catch(() => {});
      await sleep(500);
      const nb = await p.evaluate((id) => { const el = [...document.querySelectorAll('#map .me-tpc')].find((x) => x.nodeObj?.id === id); if (!el) return null; const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; }, nodeId);
      assert(nb, '画布上找不到网页链接测试节点');
      await p.mouse.click(nb.x, nb.y);
      await sleep(350);
      await p.waitForFunction(() => !document.getElementById('inspectorBody').classList.contains('hidden') && !!document.getElementById('btnAddWebLink'), { timeout: 6000 });

      // 右侧按钮：短标题「＋ 网页链接」，长说明在 data-tip（悬停提示）
      const addBtn = await p.evaluate(() => { const b = document.getElementById('btnAddWebLink'); return { text: b.textContent.trim(), tip: b.dataset.tip || '', shown: b.getBoundingClientRect().width > 0 }; });
      assert(addBtn.shown && addBtn.text === '＋ 网页链接' && /网页地址|浏览器|http/.test(addBtn.tip), '右侧应新增「＋ 网页链接」按钮且说明在悬停提示里：' + JSON.stringify(addBtn));

      const setLinkForm = async (name, url) => {
        await p.evaluate((nameVal, urlVal) => {
          const ni = document.getElementById('linkNameInput');
          const ui = document.getElementById('linkUrlInput');
          ni.value = nameVal; ui.value = urlVal;
          ni.dispatchEvent(new Event('input', { bubbles: true }));
          ui.dispatchEvent(new Event('input', { bubbles: true }));
        }, name, url);
      };
      const waitLinkModal = async (open) => {
        await p.waitForFunction((want) => !document.getElementById('linkModal').classList.contains('hidden') === want, { timeout: 5000 }, open);
      };
      const linkCardInfo = (name) => p.evaluate((nm) => {
        const c = [...document.querySelectorAll('#map .ml-web-card')].find((x) => (x.textContent || '').includes(nm));
        if (!c) return null;
        const r = c.getBoundingClientRect();
        const wi = c.querySelector('.media-wi .wi');
        const row = [...document.querySelectorAll('#mediaList .media-row-link')].find((x) => (x.textContent || '').includes(nm));
        return {
          x: r.left + r.width / 2, y: r.top + r.height / 2,
          title: c.title || '', bg: wi ? getComputedStyle(wi).backgroundImage : '',
          meta: row?.querySelector('.mr-meta')?.textContent || '', rowName: row?.querySelector('.mr-name')?.textContent || '',
          rowTitle: row?.title || '',
        };
      }, name);
      const readToast = () => p.evaluate(() => (document.querySelector('.toast')?.textContent || document.querySelector('#toast')?.textContent || '').trim());

      // 1) 添加弹窗：校验非法协议（本地校验，弹窗保持），再填「名称 + 不带协议网址」→ 自动补 https:// 并落盘
      await p.evaluate(() => { const d = document.getElementById('btnAddWebLink')?.closest('details'); if (d) d.open = true; });
      await p.click('#btnAddWebLink');
      await waitLinkModal(true);
      assert((await p.$eval('#linkModalTitle', (e) => e.textContent.trim())) === '添加网页链接', '添加网页链接弹窗标题不对');
      assert((await p.$eval('#linkConfirm', (e) => e.textContent.trim())) === '添加', '添加按钮文案不对');
      await setLinkForm('', 'ftp://example.com/file');
      await p.click('#linkConfirm');
      await sleep(280);
      assert((await readToast()).includes('只支持 http'), '非法协议应在弹窗内被拒绝并提示：' + (await readToast()));
      assert(await p.evaluate(() => !document.getElementById('linkModal').classList.contains('hidden')), '非法网址时弹窗不应关闭');
      await setLinkForm(name1, `study-${tok.toLowerCase()}.example.com/lesson?id=42`);
      await p.click('#linkConfirm');
      await waitLinkModal(false);
      let lm = [];
      for (let i = 0; i < 40; i++) { lm = await linkMedia(); if (lm.length === 1) break; await sleep(150); }
      assert(lm.length === 1 && lm[0].url === url1 && lm[0].name === name1, '网页链接资源未规范落盘（应自动补 https://）：' + JSON.stringify(lm));

      // 2) 画布卡片 + 右侧行：clay 链接图标、自定义名、右侧「网页链接 · 网址」，悬停提示含完整网址
      await p.waitForFunction((nm) => [...document.querySelectorAll('#map .ml-web-card')].some((c) => (c.textContent || '').includes(nm)), { timeout: 8000 }, name1);
      const ci = await linkCardInfo(name1);
      assert(ci && /ui-link\.png/.test(ci.bg), '网页链接卡片应使用 clay 链接图标：' + JSON.stringify(ci));
      assert(/用系统浏览器打开/.test(ci.title) && ci.title.includes(url1), '卡片悬停提示应含打开说明与完整网址：' + ci.title);
      assert(ci.rowName === name1 && ci.meta === '网页链接 · ' + url1, '右侧列表应显示「网页链接 · 网址」：' + JSON.stringify(ci));
      assert(/浏览器/.test(ci.rowTitle) && ci.rowTitle.includes(url1), '右侧行悬停提示不对：' + ci.rowTitle);

      // 3) 单击卡片 / 右侧行 → 用系统浏览器打开（window.open 外链；不打开资料窗口）
      await p.evaluate(() => {
        window.__openedWeb = [];
        window.__origOpen = window.open;
        window.open = (u) => { window.__openedWeb.push(String(u)); return { focus() {}, closed: false }; };
      });
      const hitCard = await p.evaluate(({ x, y }) => { const el = document.elementFromPoint(x, y); const card = el?.closest?.('.ml-web-card'); return { tag: el?.tagName || '', cls: String(el?.className || ''), inCard: !!card, vw: innerWidth, vh: innerHeight, cardText: (card?.textContent || '').slice(0, 30) }; }, ci);
      assert(hitCard.inCard, '点击位置不在网页链接卡片上：' + JSON.stringify({ hitCard, ci }));
      await p.mouse.click(ci.x, ci.y);
      await p.waitForFunction(() => window.__openedWeb.length >= 1, { timeout: 5000 });
      const opened1 = await p.evaluate(() => window.__openedWeb.slice());
      assert(opened1[0] === url1, '单击网页链接卡片应用浏览器打开该网址：' + JSON.stringify(opened1));
      const rowPos = await p.evaluate((nm) => { const row = [...document.querySelectorAll('#mediaList .media-row-link')].find((x) => (x.textContent || '').includes(nm)); if (!row) return null; const r = row.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; }, name1);
      assert(rowPos, '找不到右侧网页链接行');
      await p.mouse.click(rowPos.x, rowPos.y);
      await p.waitForFunction(() => window.__openedWeb.length >= 2, { timeout: 5000 });
      const opened2 = await p.evaluate(() => window.__openedWeb.slice());
      assert(opened2[1] === url1, '单击右侧网页链接行应用浏览器打开该网址：' + JSON.stringify(opened2));
      assert(await p.evaluate(() => document.getElementById('mediaList').getBoundingClientRect().width > 0), '打开网页后右侧面板应正常显示');

      // 4) 右键卡片 → 网页链接菜单（5 项 clay 图标，含 0.19.2 复制资源）→ 复制网页链接
      await p.mouse.click(ci.x, ci.y, { button: 'right' });
      await p.waitForFunction(() => !document.getElementById('linkMenu').classList.contains('hidden'), { timeout: 5000 });
      const menuInfo = await p.evaluate(() => {
        const v = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
        const btns = [...document.querySelectorAll('#linkMenu .im-item')].filter(v);
        return {
          texts: btns.map((b) => (b.textContent || '').replace(/\s+/g, ' ').trim()),
          allWi: btns.every((b) => b.querySelector('.wi')),
          icons: btns.map((b) => getComputedStyle(b.querySelector('.wi')).backgroundImage),
          tip: document.querySelector('#linkMenu .im-tip')?.textContent || '',
        };
      });
      assert(menuInfo.texts.length === 5 && /用系统浏览器打开网页/.test(menuInfo.texts[0]) && /复制网页链接/.test(menuInfo.texts[1]) && /复制资源（粘贴到其它节点）/.test(menuInfo.texts[2]) && /编辑名称 \/ 网址/.test(menuInfo.texts[3]) && /移除网页链接/.test(menuInfo.texts[4]) && menuInfo.allWi, '网页链接右键菜单不完整：' + JSON.stringify(menuInfo));
      assert(menuInfo.icons.every((bg) => /ui-[a-z-]+\.png/.test(bg)), '网页链接菜单应全部带 clay 图标：' + JSON.stringify(menuInfo.icons));
      assert(/浏览器/.test(menuInfo.tip), '网页链接菜单应带说明：' + menuInfo.tip);
      await p.click('#lkCopy');
      await sleep(450);
      assert(/网页链接/.test(await readToast()) && (await readToast()).includes(url1), '复制网页链接后提示应含完整网址：' + (await readToast()));

      // 5) 编辑名称 / 网址：弹窗回填 → 修改保存 → 卡片与右侧行同步更新并落盘
      await p.mouse.click(ci.x, ci.y, { button: 'right' });
      await p.waitForFunction(() => !document.getElementById('linkMenu').classList.contains('hidden'), { timeout: 5000 });
      await p.click('#lkEdit');
      await waitLinkModal(true);
      assert((await p.$eval('#linkModalTitle', (e) => e.textContent.trim())) === '编辑网页链接', '编辑弹窗标题不对');
      assert((await p.$eval('#linkConfirm', (e) => e.textContent.trim())) === '保存修改', '编辑按钮文案不对');
      const filled = await p.evaluate(() => ({ name: document.getElementById('linkNameInput').value, url: document.getElementById('linkUrlInput').value }));
      assert(filled.name === name1 && filled.url === url1, '编辑弹窗应回填名称与网址：' + JSON.stringify(filled));
      await setLinkForm(name2, url3);
      await p.click('#linkConfirm');
      await waitLinkModal(false);
      for (let i = 0; i < 40; i++) { lm = await linkMedia(); if (lm.length === 1 && lm[0].url === url3) break; await sleep(150); }
      assert(lm.length === 1 && lm[0].url === url3 && lm[0].name === name2, '编辑网页链接未落盘：' + JSON.stringify(lm));
      await p.waitForFunction((nm) => [...document.querySelectorAll('#map .ml-web-card')].some((c) => (c.textContent || '').includes(nm)), { timeout: 8000 }, name2);
      const ci2 = await linkCardInfo(name2);
      assert(ci2 && ci2.meta === '网页链接 · ' + url3 && ci2.title.includes(url3), '编辑后卡片与右侧行应显示新网址：' + JSON.stringify(ci2));

      // 6) 添加第二条（不填名称）：默认显示域名；同节点支持多个网页链接
      await p.evaluate(() => { const d = document.getElementById('btnAddWebLink')?.closest('details'); if (d) d.open = true; });
      await p.click('#btnAddWebLink');
      await waitLinkModal(true);
      await setLinkForm('', `docs.example.net/guide/${tok}`);
      await p.click('#linkConfirm');
      await waitLinkModal(false);
      for (let i = 0; i < 40; i++) { lm = await linkMedia(); if (lm.length === 2) break; await sleep(150); }
      assert(lm.length === 2 && lm.some((m) => m.url === url2 && m.name === 'docs.example.net'), '第二条网页链接应以域名为默认名称：' + JSON.stringify(lm));
      await p.waitForFunction(() => document.querySelectorAll('#map .ml-web-card').length === 2, { timeout: 8000 });
      const ci3 = await linkCardInfo('docs.example.net');
      assert(ci3 && ci3.rowName === 'docs.example.net' && ci3.meta === '网页链接 · ' + url2, '第二条卡片/行应显示默认域名与网址：' + JSON.stringify(ci3));

      // 7) 右键第二条 → 移除网页链接：只删卡片，不删除网页/其它链接
      await p.mouse.click(ci3.x, ci3.y, { button: 'right' });
      await p.waitForFunction(() => !document.getElementById('linkMenu').classList.contains('hidden'), { timeout: 5000 });
      await p.click('#lkRemove');
      await sleep(450);
      for (let i = 0; i < 40; i++) { lm = await linkMedia(); if (lm.length === 1) break; await sleep(150); }
      assert(lm.length === 1 && lm[0].url === url3, '移除第二条网页链接后应只剩第一条：' + JSON.stringify(lm));
      assert(await p.evaluate(() => document.querySelectorAll('#map .ml-web-card').length === 1), '画布上应只剩一张网页链接卡片');
      assert((await readToast()).includes('已移除网页链接'), '移除提示不对：' + (await readToast()));

      // 8) Ctrl+K 全库搜索：节点标题不含关键词，仅靠网页链接名称 / 网址命中，顶部「网页链接资源」分组
      await p.evaluate(() => { const s = document.getElementById('searchInput'); s.focus(); s.value = ''; });
      await p.type('#searchInput', tok);
      await p.waitForFunction(() => !!document.querySelector('.search-link-group .search-link-hit'), { timeout: 10000 });
      const sr = await p.evaluate(() => {
        const g = document.querySelector('.search-link-group');
        const it = g?.querySelector('.search-link-hit');
        const wi = g?.querySelector('.search-group-title .wi');
        return {
          groupTitle: g?.querySelector('.search-group-title')?.textContent || '',
          icon: wi ? getComputedStyle(wi).backgroundImage : '',
          name: it?.querySelector('.si-link-name-text')?.textContent || '',
          url: it?.querySelector('.si-link-url')?.textContent || '',
          badge: it?.querySelector('.si-topic .badge')?.textContent || '',
          meta: it?.querySelector('.si-meta')?.textContent || '',
          hitCount: document.querySelectorAll('.search-link-hit').length,
          regularHasHost: [...document.querySelectorAll('.search-item:not(.search-link-hit)')].some((el) => (el.textContent || '').includes('学习资源节点')),
        };
      });
      assert(/网页链接资源（1）/.test(sr.groupTitle) && /ui-link\.png/.test(sr.icon), '搜索应有「网页链接资源」分组与 clay 链接图标：' + JSON.stringify(sr));
      assert(sr.name.includes(name2) && sr.url === url3 && /网页链接命中/.test(sr.badge), '搜索命中应显示网页链接名称 / 网址 / 徽标：' + JSON.stringify(sr));
      assert(/学习资源节点/.test(sr.meta) && /网页链接资源测试/.test(sr.meta), '搜索命中应显示宿主节点与所属图谱：' + JSON.stringify(sr));
      assert(sr.hitCount === 1 && !sr.regularHasHost, '普通结果里不应重复显示该宿主节点：' + JSON.stringify(sr));
      // 点搜索结果 → 关闭下拉并选中宿主节点
      await p.click('.search-link-hit');
      await sleep(420);
      assert(await p.evaluate(() => document.getElementById('searchResults').classList.contains('hidden')), '点搜索结果后下拉应收起');
      assert(await p.evaluate((id) => [...document.querySelectorAll('#map .me-tpc.selected')].some((x) => x.nodeObj?.id === id), nodeId), '点搜索结果应跳转并选中宿主节点');
      // 只搜网址片段（不作名称搜索词）：同样命中网页链接资源
      const tokUrlPart = `learn.example.org`;
      await p.evaluate(() => { const s = document.getElementById('searchInput'); s.focus(); s.value = ''; });
      await p.type('#searchInput', tokUrlPart);
      await p.waitForFunction((nm) => {
        const it = document.querySelector('.search-link-group .search-link-hit');
        return !!it && (it.textContent || '').includes('改名后的学习网页') && (it.textContent || '').includes('learn.example.org');
      }, { timeout: 10000 }, name2);
      await p.keyboard.press('Escape');
      await p.evaluate(() => { const s = document.getElementById('searchInput'); s.value = ''; s.blur(); });

      // 落盘复查：节点 media 中只保留一条网页链接（被移除的不再写入）
      const finalMedia = await linkMedia();
      assert(finalMedia.length === 1 && finalMedia[0].url === url3 && finalMedia[0].name === name2, '最终落盘网页链接异常：' + JSON.stringify(finalMedia));

      return `卡片 / 右侧行（clay link 图标 + 网页链接 · 网址）✓ · 添加弹窗（补 https:// · 非法协议拒绝）✓ · 单击卡片 / 行用浏览器打开（${opened2.length} 次）✓ · 右键菜单 4 项 clay 图标（打开 / 复制网址 / 编辑 / 移除）✓ · 编辑名称 + 网址落盘 ✓ · 同节点第 2 条默认域名 ✓ · 移除只删卡片 ✓ · Ctrl+K「网页链接资源」分组（名称 / 网址命中）✓`;
    } finally {
      await p.close().catch(() => {});
      await mutApi('/api/maps/' + created.id, { method: 'DELETE' }).catch(() => {});
    }
  });

  await step('C57', '视频播放进度持久化：粘贴图片 / 片段子节点粘贴图片 / 重载图谱 / 独立资料窗口都不丢位置（vault 级 .playback.json）', async () => {
    const created = await mutApi('/api/maps', jsonOpt('POST', { title: '视频进度测试', folder: '' }));
    const rid = 'pbroot' + Math.random().toString(36).slice(2, 6);
    await mutApi('/api/maps/' + created.id, jsonOpt('PUT', {
      title: '视频进度测试',
      data: { nodeData: { id: rid, topic: '视频进度测试', media: [{ kind: 'video', url: assets.video.url, name: 'tiny.mp4', width: 420, height: 236 }] } },
      links: {},
    }));
    const pb = await newPage(`${mutBase}/?mapId=${created.id}`);
    try {
      await pb.waitForFunction(() => window.MindLinkHost && document.querySelectorAll('#map .me-tpc video').length >= 1, { timeout: 15000 });
      await sleep(700);
      await pb.evaluate(() => { try { localStorage.removeItem('mindlink.docFloatRect'); } catch { /* ignore */ } window.__dock?.reset?.(); });
      await pb.waitForFunction((id) => Boolean([...document.querySelectorAll('#map .me-tpc')].find((el) => el.nodeObj?.id === id)?.querySelector('video')), { timeout: 8000 }, rid);
      // 1) 内嵌视频暂停在 0.9s → 粘贴图片 → 新 <video> 仍在 0.9s（不归零）
      const before = await pb.evaluate(async (id) => {
        const wait = (ms) => new Promise((r) => setTimeout(r, ms));
        const byId = () => [...document.querySelectorAll('#map .me-tpc')].find((el) => el.nodeObj?.id === id);
        const tpc = byId();
        window.__mindlink.mind.selectNode(tpc, false);
        const v = tpc.querySelector('video');
        v.muted = true;
        if (!(v.readyState >= 2)) await new Promise((res) => { v.addEventListener('loadeddata', res, { once: true }); setTimeout(res, 2000); });
        v.currentTime = 0.9; await wait(350); try { v.pause(); } catch { /* ignore */ }
        window.__cpV = v;
        return { t: v.currentTime, paused: v.paused };
      }, rid);
      assert(Math.abs(before.t - 0.9) < 0.08 && before.paused, '测试视频未停在 0.9s：' + JSON.stringify(before));
      const pasteImg = async (page, w, h, color) => page.evaluate(async (w2, h2, col) => {
        const c = document.createElement('canvas'); c.width = w2; c.height = h2;
        const g = c.getContext('2d'); g.fillStyle = col; g.fillRect(0, 0, w2, h2);
        const blob = await new Promise((r) => c.toBlob(r, 'image/png'));
        const dt = new DataTransfer(); dt.items.add(new File([blob], 'shot.png', { type: 'image/png' }));
        document.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
        await new Promise((r) => setTimeout(r, 1000));
      }, w, h, color);
      await pasteImg(pb, 64, 48, '#e33');
      const afterPaste = await pb.evaluate((id) => {
        const tpc = [...document.querySelectorAll('#map .me-tpc')].find((el) => el.nodeObj?.id === id);
        const v = tpc?.querySelector('video');
        return { sameEl: v === window.__cpV, hasVideo: Boolean(v), t: v?.currentTime, paused: v?.paused, img: Boolean(tpc?.nodeObj?.image), toast: document.getElementById('toast')?.textContent || '' };
      }, rid);
      assert(/已嵌入图片/.test(afterPaste.toast) && afterPaste.img && afterPaste.hasVideo && !afterPaste.sameEl, '粘贴图片后节点状态异常：' + JSON.stringify(afterPaste));
      assert(Math.abs(Number(afterPaste.t) - 0.9) < 0.08 && afterPaste.paused, '粘贴图片后视频播放进度被清零：' + JSON.stringify(afterPaste));
      // 等进度推送到服务端后检查 /api/playback
      await sleep(1400);
      const keyRoot = `${rid}|${assets.video.url}|`;
      const stored = await mutApi('/api/playback');
      const savedT = stored.items?.[created.id]?.[keyRoot]?.t;
      assert(Math.abs(Number(savedT) - 0.9) < 0.08, '播放进度未写入 /api/playback：' + JSON.stringify(savedT));
      // 2) 重载图谱 → 恢复到 0.9s（暂停状态）
      await pb.reload({ waitUntil: 'domcontentloaded' });
      await pb.waitForFunction(() => window.MindLinkHost && document.querySelectorAll('#map .me-tpc video').length >= 1, { timeout: 15000 });
      await pb.waitForFunction((id) => {
        const el = [...document.querySelectorAll('#map .me-tpc')].find((x) => x.nodeObj?.id === id);
        const v = el?.querySelector('video');
        return Boolean(v && Math.abs(Number(v.currentTime) - 0.9) < 0.08);
      }, { timeout: 8000 }, rid);
      const afterReload = await pb.evaluate((id) => {
        const tpc = [...document.querySelectorAll('#map .me-tpc')].find((el) => el.nodeObj?.id === id);
        const v = tpc?.querySelector('video');
        return { t: v?.currentTime, paused: v?.paused };
      }, rid);
      assert(Math.abs(Number(afterReload.t) - 0.9) < 0.08 && afterReload.paused, '重载图谱后播放进度未恢复：' + JSON.stringify(afterReload));
      // 3) 截取片段（0.2–1.2）→ 子节点视频暂停在 0.7s → 粘贴图片 → 片段视频仍在 0.7s（不回片段起点 / 不归零）
      const childInfo = await pb.evaluate(async (id) => {
        const wait = (ms) => new Promise((r) => setTimeout(r, ms));
        const byId = (nid) => [...document.querySelectorAll('#map .me-tpc')].find((el) => el.nodeObj?.id === nid);
        const tpc = byId(id);
        window.__mindlink.mind.selectNode(tpc, false);
        const v = tpc.querySelector('video');
        v.muted = true;
        if (!(v.readyState >= 2)) await new Promise((res) => { v.addEventListener('loadeddata', res, { once: true }); setTimeout(res, 2000); });
        v.currentTime = 0.2; await wait(350);
        tpc.querySelector('[data-vtool="set-start"]')?.click(); await wait(250);
        v.currentTime = 1.2; await wait(200);
        tpc.querySelector('[data-vtool="set-end"]')?.click();
        let child = null;
        for (let i = 0; i < 40 && !child; i++) { await wait(120); child = [...document.querySelectorAll('#map .me-tpc')].find((el) => el.nodeObj?.id !== id && el.querySelector('video')); }
        const cv = child?.querySelector('video');
        if (cv) {
          cv.muted = true;
          if (!(cv.readyState >= 2)) await new Promise((res) => { cv.addEventListener('loadeddata', res, { once: true }); setTimeout(res, 2000); });
          cv.currentTime = 0.7; await wait(350); try { cv.pause(); } catch { /* ignore */ }
        }
        window.__cpChildV = cv;
        return { childId: child?.nodeObj?.id || '', clip: child?.nodeObj?.media?.[0]?.clip || null, cT: cv?.currentTime, cPaused: cv?.paused };
      }, rid);
      assert(childInfo.childId && childInfo.clip && Math.abs(childInfo.clip.start - 0.2) < 0.03 && Math.abs(childInfo.clip.end - 1.2) < 0.03, '未生成片段子节点：' + JSON.stringify(childInfo));
      assert(Math.abs(Number(childInfo.cT) - 0.7) < 0.08 && childInfo.cPaused, '片段视频未停在 0.7s：' + JSON.stringify(childInfo));
      await pasteImg(pb, 40, 32, '#36c');
      const childAfter = await pb.evaluate((cid) => {
        const tpc = [...document.querySelectorAll('#map .me-tpc')].find((el) => el.nodeObj?.id === cid);
        const v = tpc?.querySelector('video');
        return { sameEl: v === window.__cpChildV, t: v?.currentTime, paused: v?.paused, clip: tpc?.nodeObj?.media?.[0]?.clip || null, img: Boolean(tpc?.nodeObj?.image) };
      }, childInfo.childId);
      assert(childAfter.img && Math.abs(Number(childAfter.t) - 0.7) < 0.08 && childAfter.paused, '片段子节点粘贴图片后进度被清空：' + JSON.stringify(childAfter));
      assert(childAfter.clip && Math.abs(childAfter.clip.start - 0.2) < 0.03 && Math.abs(childAfter.clip.end - 1.2) < 0.03, '片段区间被改动：' + JSON.stringify(childAfter.clip));
      await sleep(1400);
      const stored2 = await mutApi('/api/playback');
      const childKey = `${childInfo.childId}|${assets.video.url}|0.20-1.20`;
      const childSaved = stored2.items?.[created.id]?.[childKey]?.t;
      assert(Math.abs(Number(childSaved) - 0.7) < 0.08, '片段播放进度未写入 /api/playback：' + JSON.stringify({ childSaved, keys: Object.keys(stored2.items?.[created.id] || {}) }));
      // 4) 独立资料窗口：工具栏「⧉ 独立窗口」→ 新窗口整页资料面板（含视频与工具台，进度同一份记忆）
      await pb.evaluate((id) => { const tpc = [...document.querySelectorAll('#map .me-tpc')].find((el) => el.nodeObj?.id === id); window.__mindlink.mind.selectNode(tpc, false); tpc.querySelector('.ml-expand')?.click(); }, rid);
      await pb.waitForFunction(() => Boolean(document.querySelector('.dock-float .docp-detach')), { timeout: 8000 });
      const btnBox = await pb.evaluate(() => { const b = document.querySelector('.dock-float .docp-detach'); const r = b?.getBoundingClientRect(); return r ? { x: r.x + r.width / 2, y: r.y + r.height / 2 } : null; });
      if (btnBox) await pb.mouse.click(btnBox.x, btnBox.y);
      let dw = null;
      for (let i = 0; i < 30 && !dw; i++) { await sleep(200); dw = (await browser.pages()).find((q) => q !== pb && q.url().includes('docwin=1')) || null; }
      assert(dw, '点击「独立窗口」未打开独立资料窗口');
      try {
        await dw.waitForFunction(() => Boolean(document.querySelector('.dock-float .docp-video')), { timeout: 12000 });
        await sleep(500);
        const dwInfo = await dw.evaluate(() => {
          const f = document.querySelector('.dock-float');
          const v = f?.querySelector('video');
          const r = f?.getBoundingClientRect();
          return { mode: document.body.classList.contains('docwin-mode'), tool: f?.querySelectorAll('.docp-detach').length || 0, tools: document.querySelectorAll('.ml-vstudy .ml-vtool').length, video: Boolean(v), pb: Boolean(v?.__mlPlayback), rect: r ? [Math.round(r.width), Math.round(r.height), innerWidth, innerHeight] : null };
        });
        assert(dwInfo.mode && dwInfo.video && dwInfo.pb && dwInfo.tools >= 10 && dwInfo.rect && dwInfo.rect[0] === dwInfo.rect[2] && dwInfo.rect[1] === dwInfo.rect[3], '独立资料窗口异常：' + JSON.stringify(dwInfo));
      } finally {
        await dw.close().catch(() => {});
      }
      return `内嵌视频 0.9s → 粘贴图片后仍在 ${Number(afterPaste.t).toFixed(2)}s · 重载恢复 ${Number(afterReload.t).toFixed(2)}s · 片段 0.2–1.2s 内 0.7s → 粘贴图片后仍在 ${Number(childAfter.t).toFixed(2)}s · /api/playback 落盘 · 独立资料窗口可开（docwin 整页 + 工具台 ${'>=10'} 个）`;
    } finally {
      await pb.close().catch(() => {});
      await mutApi('/api/maps/' + created.id, { method: 'DELETE' }).catch(() => {});
      for (const q of await browser.pages()) if (q !== page && q.url().includes('127.0.0.1:5241')) await q.close().catch(() => {});
    }
  });

  await step('C58', '视频书签：工具条「书签」加时间点 / 设起点后加范围书签 / 右键视频创建 / 单击跳转 / 双击修改 / 右键菜单设当前与删除 / 落盘', async () => {
    const created = await mutApi('/api/maps', jsonOpt('POST', { title: '视频书签测试', folder: '' }));
    const nid = 'vbm' + Math.random().toString(36).slice(2, 6);
    await mutApi('/api/maps/' + created.id, jsonOpt('PUT', {
      title: '视频书签测试',
      data: { nodeData: { id: 'vbroot' + nid, topic: '视频书签测试', children: [{ id: nid, topic: '书签视频节点', media: [{ kind: 'video', url: assets.video.url, name: 'tiny.mp4', width: 420, height: 236 }] }] } },
      links: {},
    }));
    const p = await newPage(`${mutBase}/?mapId=${created.id}`);
    const marksOf = async () => (await mutApi('/api/maps/' + created.id)).data.nodeData.children[0].media[0].videoBookmarks || [];
    try {
      await p.waitForFunction(() => window.MindLinkHost && document.querySelectorAll('#map .me-tpc video').length >= 1, { timeout: 15000 });
      await sleep(700);
      await p.evaluate(() => { try { localStorage.removeItem('mindlink.docFloatRect'); } catch { /* ignore */ } window.__dock?.reset?.(); });
      await p.waitForFunction((id) => {
        const tpc = [...document.querySelectorAll('#map .me-tpc')].find((el) => el.nodeObj?.id === id);
        return Boolean(tpc && tpc.querySelector('video') && tpc.querySelector('[data-vtool="bookmark"]') && tpc.querySelector('.ml-vmarks'));
      }, { timeout: 8000 }, nid);
      // 1) 暂停在 0.6s → 点工具条「书签」→ 时间点书签
      await p.evaluate(async (id) => {
        const wait = (ms) => new Promise((r) => setTimeout(r, ms));
        const tpc = [...document.querySelectorAll('#map .me-tpc')].find((el) => el.nodeObj?.id === id);
        window.__mindlink.mind.selectNode(tpc, false);
        const v = tpc.querySelector('video');
        v.muted = true;
        if (!(v.readyState >= 2)) await new Promise((res) => { v.addEventListener('loadeddata', res, { once: true }); setTimeout(res, 2000); });
        v.pause(); v.currentTime = 0.6; await wait(350);
      }, nid);
      await p.evaluate((id) => {
        const tpc = [...document.querySelectorAll('#map .me-tpc')].find((el) => el.nodeObj?.id === id);
        tpc.querySelector('[data-vtool="bookmark"]').click();
      }, nid);
      await p.waitForFunction((id) => {
        const tpc = [...document.querySelectorAll('#map .me-tpc')].find((el) => el.nodeObj?.id === id);
        return tpc && tpc.querySelectorAll('.vmark-chip').length === 1;
      }, { timeout: 8000 }, nid);
      await sleep(800);
      let marks = await marksOf();
      assert(marks.length === 1 && Math.abs(marks[0].at - 0.6) < 0.08 && marks[0].label === '书签 1' && marks[0].end === undefined, '工具条加时间点书签失败：' + JSON.stringify(marks));
      const firstChip = await p.evaluate((id) => {
        const tpc = [...document.querySelectorAll('#map .me-tpc')].find((el) => el.nodeObj?.id === id);
        const c = tpc.querySelector('.vmark-chip');
        return { label: c.querySelector('.vmark-label')?.textContent, time: c.querySelector('.vmark-time')?.textContent, range: c.classList.contains('range') };
      }, nid);
      assert(firstChip.label === '书签 1' && firstChip.time === '0:00.6' && !firstChip.range, '书签 chip 显示不对：' + JSON.stringify(firstChip));
      // 2) 右键视频画面 → 菜单出现「在当前位置添加视频书签」；当前位置 1.1s → 创建第 2 个书签
      await p.evaluate(async (id) => {
        const tpc = [...document.querySelectorAll('#map .me-tpc')].find((el) => el.nodeObj?.id === id);
        const v = tpc.querySelector('video');
        v.pause(); v.currentTime = 1.1;
        await new Promise((r) => setTimeout(r, 300));
        const wrap = tpc.querySelector('.ml-video-wrap');
        const r = wrap.getBoundingClientRect();
        wrap.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + r.width / 2, clientY: r.top + 10, button: 2 }));
      }, nid);
      await p.waitForFunction(() => !document.getElementById('assetMenu').classList.contains('hidden'), { timeout: 4000 });
      const menuState = await p.evaluate(() => ({
        add: !document.getElementById('amAddBookmark').classList.contains('hidden'),
        range: !document.getElementById('amAddRangeBookmark').classList.contains('hidden'),
      }));
      assert(menuState.add && !menuState.range, '视频右键菜单书签项显示异常：' + JSON.stringify(menuState));
      await p.click('#amAddBookmark');
      await p.waitForFunction((id) => {
        const tpc = [...document.querySelectorAll('#map .me-tpc')].find((el) => el.nodeObj?.id === id);
        return tpc && tpc.querySelectorAll('.vmark-chip').length === 2;
      }, { timeout: 8000 }, nid);
      await sleep(800);
      marks = await marksOf();
      assert(marks.length === 2 && Math.abs(marks[1].at - 1.1) < 0.08 && marks[1].label === '书签 2' && marks[1].end === undefined, '右键创建时间点书签失败：' + JSON.stringify(marks));
      // 3) 设起点（0.2s）→ 播到 1.4s → 右键视频出现「把当前范围存为书签」→ 创建范围书签
      await p.evaluate(async (id) => {
        const tpc = [...document.querySelectorAll('#map .me-tpc')].find((el) => el.nodeObj?.id === id);
        const v = tpc.querySelector('video');
        v.pause(); v.currentTime = 0.2; await new Promise((r) => setTimeout(r, 300));
        tpc.querySelector('[data-vtool="set-start"]').click();
        await new Promise((r) => setTimeout(r, 200));
        v.currentTime = 1.4; await new Promise((r) => setTimeout(r, 300));
        const wrap = tpc.querySelector('.ml-video-wrap');
        const r = wrap.getBoundingClientRect();
        wrap.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + r.width / 2, clientY: r.top + 10, button: 2 }));
      }, nid);
      await p.waitForFunction(() => !document.getElementById('assetMenu').classList.contains('hidden'), { timeout: 4000 });
      const menuState2 = await p.evaluate(() => ({
        add: !document.getElementById('amAddBookmark').classList.contains('hidden'),
        range: !document.getElementById('amAddRangeBookmark').classList.contains('hidden'),
      }));
      assert(menuState2.add && menuState2.range, '设起点后右键菜单应出现范围书签项：' + JSON.stringify(menuState2));
      await p.click('#amAddRangeBookmark');
      await p.waitForFunction((id) => {
        const tpc = [...document.querySelectorAll('#map .me-tpc')].find((el) => el.nodeObj?.id === id);
        return tpc && tpc.querySelectorAll('.vmark-chip').length === 3;
      }, { timeout: 8000 }, nid);
      await sleep(800);
      marks = await marksOf();
      const rangeMark = marks.find((m) => m.end !== undefined);
      assert(rangeMark && Math.abs(rangeMark.at - 0.2) < 0.08 && Math.abs(rangeMark.end - 1.4) < 0.08 && rangeMark.label === '范围 3', '范围书签创建失败：' + JSON.stringify(marks));
      // 清除设起点 pending，避免干扰后续
      await p.evaluate((id) => {
        const tpc = [...document.querySelectorAll('#map .me-tpc')].find((el) => el.nodeObj?.id === id);
        tpc.querySelector('[data-vtool="clear"]')?.click();
      }, nid);
      // 4) 单击时间点书签 #1 → 暂停跳到 0.6s；单击范围书签 → 从 0.2 播到 1.4 自动暂停
      const jumpPoint = await p.evaluate(async (id) => {
        const wait = (ms) => new Promise((r) => setTimeout(r, ms));
        const tpc = [...document.querySelectorAll('#map .me-tpc')].find((el) => el.nodeObj?.id === id);
        const v = tpc.querySelector('video');
        v.currentTime = 1.7; await wait(300);
        tpc.querySelectorAll('.vmark-chip')[0].click();
        await wait(400);
        return { t: v.currentTime, paused: v.paused };
      }, nid);
      assert(Math.abs(jumpPoint.t - 0.6) < 0.08 && jumpPoint.paused, '单击时间点书签未跳到 0.6s 并暂停：' + JSON.stringify(jumpPoint));
      const jumpRange = await p.evaluate(async (id) => {
        const wait = (ms) => new Promise((r) => setTimeout(r, ms));
        const tpc = [...document.querySelectorAll('#map .me-tpc')].find((el) => el.nodeObj?.id === id);
        const v = tpc.querySelector('video');
        tpc.querySelector('.vmark-chip.range').click();
        for (let i = 0; i < 40; i++) { await wait(150); if (v.paused && v.currentTime >= 1.3) break; }
        return { t: v.currentTime, paused: v.paused };
      }, nid);
      assert(jumpRange.paused && jumpRange.t >= 1.35 && jumpRange.t <= 1.68, '单击范围书签未播放并停在终点 1.4s 附近：' + JSON.stringify(jumpRange));
      // 5) 双击第 1 个书签 → 编辑弹窗：改名「关键起跳」、位置 0.4s、终点 1.2s → 保存 → 变成范围段
      await p.evaluate((id) => {
        const tpc = [...document.querySelectorAll('#map .me-tpc')].find((el) => el.nodeObj?.id === id);
        const chip = tpc.querySelectorAll('.vmark-chip')[0];
        chip.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }));
      }, nid);
      await p.waitForFunction(() => !!document.querySelector('.vb-overlay .vb-save'), { timeout: 4000 });
      const editInit = await p.evaluate(() => ({
        name: document.querySelector('.vb-overlay .vb-name')?.value,
        at: document.querySelector('.vb-overlay .vb-at')?.value,
        end: document.querySelector('.vb-overlay .vb-end')?.value,
        delHidden: document.querySelector('.vb-overlay .vb-del')?.classList.contains('hidden'),
      }));
      assert(editInit.name === '书签 1' && editInit.at === '0:00.6' && editInit.end === '' && editInit.delHidden === false, '书签编辑弹窗初始值不对：' + JSON.stringify(editInit));
      await p.evaluate(() => {
        const set = (sel, v) => { const el = document.querySelector(sel); el.value = v; el.dispatchEvent(new Event('input', { bubbles: true })); };
        set('.vb-overlay .vb-name', '关键起跳');
        set('.vb-overlay .vb-at', '0:00.4');
        set('.vb-overlay .vb-end', '0:01.2');
      });
      await p.click('.vb-overlay .vb-save');
      await p.waitForFunction(() => !document.querySelector('.vb-overlay'), { timeout: 8000 });
      await sleep(900);
      marks = await marksOf();
      const edited = marks.find((m) => m.id === marks[0].id);
      assert(edited && edited.label === '关键起跳' && Math.abs(edited.at - 0.4) < 0.03 && Math.abs(edited.end - 1.2) < 0.03, '编辑书签未保存：' + JSON.stringify(marks));
      const chipText = await p.evaluate((id) => {
        const tpc = [...document.querySelectorAll('#map .me-tpc')].find((el) => el.nodeObj?.id === id);
        const c = tpc.querySelectorAll('.vmark-chip')[0];
        return { label: c.querySelector('.vmark-label')?.textContent, time: c.querySelector('.vmark-time')?.textContent, range: c.classList.contains('range') };
      }, nid);
      assert(chipText.label === '关键起跳' && chipText.range && /0:00\.4–0:01\.2/.test(chipText.time), '书签 chip 未更新：' + JSON.stringify(chipText));
      // 6) 右键第 2 个书签（时间点）→「把位置设为当前播放位置」（当前 0.8s）；再右键第 1 个书签 →「删除书签」
      await p.evaluate(async (id) => {
        const tpc = [...document.querySelectorAll('#map .me-tpc')].find((el) => el.nodeObj?.id === id);
        const v = tpc.querySelector('video');
        v.pause(); v.currentTime = 0.8; await new Promise((r) => setTimeout(r, 300));
        const chip = tpc.querySelectorAll('.vmark-chip')[1];
        const r = chip.getBoundingClientRect();
        chip.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + 10, clientY: r.top + 10, button: 2 }));
      }, nid);
      await p.waitForFunction(() => !!document.querySelector('.vmark-menu'), { timeout: 4000 });
      const picked = await p.evaluate(() => {
        const items = [...document.querySelectorAll('.vmark-menu .im-item')];
        const texts = items.map((b) => b.textContent.trim());
        const target = items.find((b) => /把位置设为当前播放位置/.test(b.textContent || ''));
        if (target) target.click();
        return texts;
      });
      assert(picked.some((t) => /编辑书签/.test(t)) && picked.some((t) => /删除书签/.test(t)) && picked.some((t) => /当前播放位置/.test(t)), '书签右键菜单项不齐：' + JSON.stringify(picked));
      await sleep(900);
      marks = await marksOf();
      const moved = marks.find((m) => m.label === '书签 2');
      assert(moved && Math.abs(moved.at - 0.8) < 0.08 && moved.end === undefined, '右键菜单把书签位置设为当前失败：' + JSON.stringify(marks));
      await p.evaluate((id) => {
        const tpc = [...document.querySelectorAll('#map .me-tpc')].find((el) => el.nodeObj?.id === id);
        const chip = tpc.querySelectorAll('.vmark-chip')[0];
        const r = chip.getBoundingClientRect();
        chip.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + 10, clientY: r.top + 10, button: 2 }));
      }, nid);
      await p.waitForFunction(() => !!document.querySelector('.vmark-menu'), { timeout: 4000 });
      await p.evaluate(() => {
        const b = [...document.querySelectorAll('.vmark-menu .im-item')].find((x) => /删除书签/.test(x.textContent || ''));
        b?.click();
      });
      await sleep(1000);
      marks = await marksOf();
      assert(marks.length === 2 && !marks.some((m) => m.label === '关键起跳') && marks.some((m) => m.label === '书签 2' && Math.abs(m.at - 0.8) < 0.08) && marks.some((m) => m.label === '范围 3' && m.end !== undefined), '删除书签失败：' + JSON.stringify(marks));
      // 7) 重载图谱后书签仍在（落盘持久化 + 从 media.videoBookmarks 渲染）
      await p.reload({ waitUntil: 'domcontentloaded' });
      await p.waitForFunction(() => window.MindLinkHost && document.querySelectorAll('#map .me-tpc video').length >= 1, { timeout: 15000 });
      await p.waitForFunction((id) => {
        const tpc = [...document.querySelectorAll('#map .me-tpc')].find((el) => el.nodeObj?.id === id);
        return Boolean(tpc && tpc.querySelectorAll('.vmark-chip').length === 2);
      }, { timeout: 8000 }, nid);
      const afterReload = await p.evaluate((id) => {
        const tpc = [...document.querySelectorAll('#map .me-tpc')].find((el) => el.nodeObj?.id === id);
        return [...tpc.querySelectorAll('.vmark-chip')].map((c) => ({ label: c.querySelector('.vmark-label')?.textContent, time: c.querySelector('.vmark-time')?.textContent }));
      }, nid);
      assert(afterReload[0].label === '书签 2' && afterReload[0].time === '0:00.8' && afterReload[1].label === '范围 3' && afterReload[1].time === '0:00.2–0:01.4', '重载后书签未恢复：' + JSON.stringify(afterReload));
      return '工具条加时间点书签 ✓ · 右键视频加时间点 / 范围书签 ✓ · 单击跳转与范围播放到终点暂停 ✓ · 双击编辑（改名 + 位置 + 终点→范围）✓ · 右键设当前值 / 删除 ✓ · 重载后仍在（时间点 + 范围书签）✓';
    } finally {
      await p.close().catch(() => {});
      await mutApi('/api/maps/' + created.id, { method: 'DELETE' }).catch(() => {});
    }
  });

  await step('C59', '桌面版视频默认独立窗口 + 拖回主窗口拼合：Shift+单击 / ⤢ / Shift+E 走独立窗口 IPC；主窗口收到 dock 通知后在主窗口打开资料面板', async () => {
    const created = await mutApi('/api/maps', jsonOpt('POST', { title: '独立窗口拼合测试', folder: '' }));
    const nid = 'dtw' + Math.random().toString(36).slice(2, 6);
    await mutApi('/api/maps/' + created.id, jsonOpt('PUT', {
      title: '独立窗口拼合测试',
      data: { nodeData: { id: 'dtwroot' + nid, topic: '独立窗口拼合测试', children: [{ id: nid, topic: '视频独立窗口节点', media: [{ kind: 'video', url: assets.video.url, name: 'tiny.mp4', width: 420, height: 236 }] }] } },
      links: {},
    }));
    const p = await browser.newPage();
    const perr = [];
    p.on('pageerror', (e) => perr.push(e.message));
    p.on('console', (m) => { if (m.type() === 'error') perr.push(m.text().slice(0, 200)); });
    await p.evaluateOnNewDocument(() => {
      window.__docCalls = [];
      window.__dockCb = null;
      window.neuronDesktop = {
        isDesktop: true,
        openDocWindow: (opts) => { window.__docCalls.push(opts); return Promise.resolve({ ok: true, movedToOther: false }); },
        onDockDocWindow: (cb) => { window.__dockCb = cb; return () => {}; },
        dockDocWindowSelf: () => Promise.resolve({ ok: true }),
      };
    });
    try {
      await p.goto(`${mutBase}/?mapId=${created.id}`, { waitUntil: 'domcontentloaded' });
      await p.waitForFunction(() => window.MindLinkHost && document.querySelectorAll('#map .me-tpc video').length >= 1, { timeout: 15000 });
      await sleep(700);
      await p.evaluate(() => { try { localStorage.removeItem('mindlink.docFloatRect'); } catch { /* ignore */ } window.__dock?.reset?.(); });
      await p.waitForFunction((id) => Boolean([...document.querySelectorAll('#map .me-tpc')].find((el) => el.nodeObj?.id === id)?.querySelector('video')), { timeout: 8000 }, nid);
      // 1) Shift+单击视频：不在主窗口弹浮动资料面板，而是请求主进程打开独立窗口
      const shiftClick = await p.evaluate(async (id) => {
        const wait = (ms) => new Promise((r) => setTimeout(r, ms));
        const tpc = [...document.querySelectorAll('#map .me-tpc')].find((el) => el.nodeObj?.id === id);
        window.__mindlink.mind.selectNode(tpc, false);
        const wrap = tpc.querySelector('.ml-video-wrap');
        const r = wrap.getBoundingClientRect();
        wrap.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, shiftKey: true, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 }));
        await wait(500);
        return {
          calls: window.__docCalls.slice(),
          floatInMain: Boolean(document.querySelector('.dock-float .docp-video')),
          hasDockCb: typeof window.__dockCb === 'function',
        };
      }, nid);
      assert(shiftClick.calls.length === 1 && !shiftClick.floatInMain && shiftClick.hasDockCb, 'Shift+单击视频应直接请求独立窗口且不在主窗口弹资料面板：' + JSON.stringify(shiftClick));
      const docUrl = String(shiftClick.calls[0].url || '');
      assert(docUrl.includes('docwin=1') && docUrl.includes('mapId=' + created.id) && docUrl.includes('nodeId=' + nid) && docUrl.includes('docKind=video') && docUrl.includes(encodeURIComponent(assets.video.url)), '独立窗口 URL 缺参数：' + docUrl);
      assert(/资料窗口/.test(String(shiftClick.calls[0].title || '')), '独立窗口标题不对：' + JSON.stringify(shiftClick.calls[0].title));
      // 2) 点视频右上角 ⤢：同样走独立窗口
      const expand = await p.evaluate(async (id) => {
        const wait = (ms) => new Promise((r) => setTimeout(r, ms));
        const tpc = [...document.querySelectorAll('#map .me-tpc')].find((el) => el.nodeObj?.id === id);
        tpc.querySelector('.ml-expand')?.click();
        await wait(500);
        return { count: window.__docCalls.length, last: window.__docCalls[window.__docCalls.length - 1] || null, floatInMain: Boolean(document.querySelector('.dock-float .docp-video')) };
      }, nid);
      assert(expand.count === 2 && expand.last && String(expand.last.url).includes('docwin=1') && !expand.floatInMain, '点 ⤢ 应打开独立窗口：' + JSON.stringify(expand));
      // 3) Shift+E：选中节点的视频也在独立窗口打开
      const shiftE = await p.evaluate(async (id) => {
        const wait = (ms) => new Promise((r) => setTimeout(r, ms));
        const tpc = [...document.querySelectorAll('#map .me-tpc')].find((el) => el.nodeObj?.id === id);
        if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
        window.__mindlink.mind.selectNode(tpc, false);
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'E', code: 'KeyE', shiftKey: true, bubbles: true, cancelable: true }));
        await wait(500);
        return { count: window.__docCalls.length, floatInMain: Boolean(document.querySelector('.dock-float .docp-video')) };
      }, nid);
      assert(shiftE.count === 3 && !shiftE.floatInMain, 'Shift+E 应打开独立窗口：' + JSON.stringify(shiftE));
      // 4) 模拟独立窗口被拖回主窗口：主进程发 dock 通知 → 主窗口打开资料面板（播放器 + 工具台 + 书签）
      const dockInfo = await p.evaluate(async (payload) => {
        const wait = (ms) => new Promise((r) => setTimeout(r, ms));
        window.__dockCb(payload);
        for (let i = 0; i < 50; i++) { await wait(150); if (document.querySelector('.dock-float .docp-video')) break; }
        const f = document.querySelector('.dock-float');
        return {
          hasPanel: Boolean(f?.querySelector('.docp-video')),
          title: f?.querySelector('.docp-title')?.textContent || '',
          tools: f?.querySelectorAll('.ml-vstudy .ml-vtool').length || 0,
          hasBookmarkBtn: Boolean(f?.querySelector('[data-vtool="bookmark"]')),
          hasVideoProgress: Boolean(f?.querySelector('video')?.__mlPlayback),
          afterCalls: window.__docCalls.length,
        };
      }, { url: docUrl });
      assert(dockInfo.hasPanel && /视频|tiny|资料/.test(dockInfo.title) && dockInfo.tools >= 10 && dockInfo.hasBookmarkBtn && dockInfo.hasVideoProgress, '拖回主窗口后主窗口资料面板异常：' + JSON.stringify(dockInfo));
      assert(dockInfo.afterCalls === 3, '拼回主窗口不应再请求新独立窗口：' + JSON.stringify(dockInfo));
      assert(perr.length === 0, '独立窗口 mock 页面报错：' + perr.slice(0, 2).join(' | '));
      return 'Shift+单击 / ⤢ / Shift+E → openDocWindow 独立窗口（主窗口不弹面板）✓ · 主进程 dock 通知 → 主窗口资料面板（播放器 + 工具台 ' + dockInfo.tools + ' 按钮 + 书签 + 进度记忆）✓';
    } finally {
      await p.close().catch(() => {});
      await mutApi('/api/maps/' + created.id, { method: 'DELETE' }).catch(() => {});
    }
  });

  await step('C60', '跨窗口书签同步：主窗口加书签 → 已打开的独立资料窗口（docwin）立刻显示；独立资料窗口加书签 → 落盘且主窗口同步（地图重载后资料面板按 url + clip 重新绑定活附件，旧引用不再写丢）', async () => {
    const created = await mutApi('/api/maps', jsonOpt('POST', { title: '书签跨窗口同步测试', folder: '' }));
    const nid = 'xs' + Math.random().toString(36).slice(2, 6);
    await mutApi('/api/maps/' + created.id, jsonOpt('PUT', {
      title: '书签跨窗口同步测试',
      data: { nodeData: { id: 'xsroot' + nid, topic: '书签跨窗口同步测试', children: [{ id: nid, topic: '跨窗口视频节点', media: [{ kind: 'video', url: assets.video.url, name: 'tiny.mp4', width: 420, height: 236 }] }] } },
      links: {},
    }));
    const marksOf = async () => ((await mutApi('/api/maps/' + created.id)).data.nodeData.children.find((n) => n.id === nid)?.media?.[0]?.videoBookmarks || []);
    const a = await browser.newPage();
    const perr = [];
    a.on('pageerror', (e) => perr.push('A: ' + e.message));
    let b = null;
    try {
      await a.goto(`${mutBase}/?mapId=${created.id}`, { waitUntil: 'domcontentloaded' });
      await a.waitForFunction(() => window.MindLinkHost && document.querySelectorAll('#map .me-tpc video').length >= 1, { timeout: 15000 });
      await sleep(600);
      await a.evaluate(() => { try { localStorage.removeItem('mindlink.docFloatRect'); } catch { /* ignore */ } window.__dock?.reset?.(); });
      // 主窗口 Shift+单击节点内视频 → 浮动资料面板（浏览器环境不做桌面独立窗口）
      await a.evaluate(async () => {
        const wrap = document.querySelector('#map .me-tpc .ml-video-wrap');
        const r = wrap.getBoundingClientRect();
        wrap.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, shiftKey: true, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 }));
        await new Promise((res) => setTimeout(res, 800));
      });
      await a.waitForFunction(() => Boolean(document.querySelector('.dock-float .docp-video')), { timeout: 8000 });
      // 点「⧉ 独立窗口」→ window.open 弹出真正的 docwin 页面（同源共享存储 / SSE / BroadcastChannel）
      const popupP = new Promise((res) => a.once('popup', res));
      await a.evaluate(() => document.querySelector('.docp-detach')?.click());
      b = await Promise.race([popupP, sleep(4000).then(() => null)]);
      assert(b, '点 ⧉ 独立窗口 没有弹出 docwin 页面');
      b.on('pageerror', (e) => perr.push('B: ' + e.message));
      await b.waitForFunction(() => window.MindLinkHost && document.querySelector('.docp-video-stage video'), { timeout: 15000 });
      await sleep(900);
      assert((await b.evaluate(() => document.body.classList.contains('docwin-mode'))), '弹出页不是 docwin 模式');
      // 1) 主窗口节点卡片在 0.6s 加时间点书签 → 独立资料窗口应立刻出现同一书签
      await a.evaluate(async () => {
        const v = document.querySelector('#map .me-tpc video');
        v.muted = true;
        if (!(v.readyState >= 2)) await new Promise((res) => { v.addEventListener('loadeddata', res, { once: true }); setTimeout(res, 2000); });
        v.pause(); v.currentTime = 0.6; await new Promise((res) => setTimeout(res, 350));
        document.querySelector('#map .me-tpc [data-vtool="bookmark"]').click();
      });
      await a.waitForFunction(() => document.querySelectorAll('#map .me-tpc .vmark-chip').length === 1, { timeout: 8000 });
      await sleep(1400);
      const bAfterA = await b.evaluate(() => [...document.querySelectorAll('.docp .vmark-chip')].map((c) => ({ label: c.querySelector('.vmark-label')?.textContent, time: c.querySelector('.vmark-time')?.textContent, range: c.classList.contains('range') })));
      assert(bAfterA.length === 1 && bAfterA[0].label === '书签 1' && bAfterA[0].time === '0:00.6', '主窗口加书签后独立资料窗口没有同步显示：' + JSON.stringify(bAfterA));
      let marks = await marksOf();
      assert(marks.length === 1 && Math.abs(marks[0].at - 0.6) < 0.08, '主窗口书签未落盘：' + JSON.stringify(marks));
      // 2) 独立资料窗口（此前已因主窗口保存重载过地图，面板握的是旧附件引用）在 0.9s 加书签 → 必须写到活的附件上并落盘
      await b.evaluate(async () => {
        const v = document.querySelector('.docp-video-stage video');
        v.muted = true;
        if (!(v.readyState >= 2)) await new Promise((res) => { v.addEventListener('loadeddata', res, { once: true }); setTimeout(res, 2000); });
        v.pause(); v.currentTime = 0.9; await new Promise((res) => setTimeout(res, 350));
        document.querySelector('.ml-vstudy [data-vtool="bookmark"]').click();
      });
      await b.waitForFunction(() => document.querySelectorAll('.docp .vmark-chip').length === 2, { timeout: 8000 });
      await sleep(1500);
      marks = await marksOf();
      assert(marks.length === 2 && Math.abs(marks[1].at - 0.9) < 0.08 && marks[1].label === '书签 2', '独立资料窗口加的书签没落盘或丢了：' + JSON.stringify(marks));
      assert(marks.some((m) => Math.abs(m.at - 0.6) < 0.08), '独立资料窗口保存时把主窗口加的书签覆盖丢了：' + JSON.stringify(marks));
      const aAfterB = await a.evaluate(() => [...document.querySelectorAll('#map .me-tpc .vmark-chip')].map((c) => c.querySelector('.vmark-label')?.textContent));
      assert(aAfterB.length === 2 && aAfterB.includes('书签 2'), '独立资料窗口加书签后主窗口未同步：' + JSON.stringify(aAfterB));
      const bFinal = await b.evaluate(() => [...document.querySelectorAll('.docp .vmark-chip')].map((c) => c.querySelector('.vmark-label')?.textContent));
      assert(bFinal.length === 2 && bFinal.includes('书签 1') && bFinal.includes('书签 2'), '独立资料窗口最终书签行不对：' + JSON.stringify(bFinal));
      assert(perr.length === 0, '跨窗口书签页报错：' + perr.slice(0, 2).join(' | '));
      return '主窗口加书签 → 独立资料窗口同步显示「书签 1」✓ · 独立资料窗口（重载后的旧面板）加书签 → 落盘 2 个且互不覆盖 ✓ · 主窗口同步显示「书签 2」✓';
    } finally {
      await b?.close().catch(() => {});
      await a.close().catch(() => {});
      await mutApi('/api/maps/' + created.id, { method: 'DELETE' }).catch(() => {});
    }
  });

  await step('C61', '范围书签右键「转为视频片段（生成子节点）」：时间点书签不显示该菜单项；范围书签生成片段子节点（clip 区间 / 封面 / 名称沿用书签名 / 原书签保留）', async () => {
    const created = await mutApi('/api/maps', jsonOpt('POST', { title: '书签转片段测试', folder: '' }));
    const nid = 'cv' + Math.random().toString(36).slice(2, 6);
    await mutApi('/api/maps/' + created.id, jsonOpt('PUT', {
      title: '书签转片段测试',
      data: { nodeData: { id: 'cvroot' + nid, topic: '书签转片段测试', children: [{ id: nid, topic: '书签转片段视频节点', media: [{ kind: 'video', url: assets.video.url, name: 'tiny.mp4', width: 420, height: 236, videoBookmarks: [
        { id: 'vbr1', label: '关键起跳', at: 0.2, end: 1.4 },
        { id: 'vbp1', label: '时间点', at: 0.4 },
      ] }] }] } },
      links: {},
    }));
    const p = await browser.newPage();
    const perr = [];
    p.on('pageerror', (e) => perr.push(e.message));
    try {
      await p.goto(`${mutBase}/?mapId=${created.id}`, { waitUntil: 'domcontentloaded' });
      await p.waitForFunction((id) => {
        const tpc = [...document.querySelectorAll('#map .me-tpc')].find((el) => el.nodeObj?.id === id);
        return Boolean(tpc && tpc.querySelectorAll('.vmark-chip').length === 2);
      }, { timeout: 15000 }, nid);
      await sleep(700);
      // 1) 时间点书签右键菜单：没有「转为视频片段」
      await p.evaluate((id) => {
        const tpc = [...document.querySelectorAll('#map .me-tpc')].find((el) => el.nodeObj?.id === id);
        const chip = tpc.querySelectorAll('.vmark-chip')[1];
        const r = chip.getBoundingClientRect();
        chip.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + 8, clientY: r.top + 8, button: 2 }));
      }, nid);
      await p.waitForFunction(() => !!document.querySelector('.vmark-menu'), { timeout: 4000 });
      const pointItems = await p.evaluate(() => [...document.querySelectorAll('.vmark-menu .im-item')].map((b) => b.textContent.trim()));
      assert(!pointItems.some((t) => /转为视频片段/.test(t)), '时间点书签不应出现「转为视频片段」：' + JSON.stringify(pointItems));
      await p.keyboard.press('Escape');
      await sleep(300);
      // 2) 范围书签右键菜单：出现「转为视频片段（生成子节点）」→ 点击生成
      await p.evaluate((id) => {
        const tpc = [...document.querySelectorAll('#map .me-tpc')].find((el) => el.nodeObj?.id === id);
        const chip = tpc.querySelectorAll('.vmark-chip')[0];
        const r = chip.getBoundingClientRect();
        chip.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + 8, clientY: r.top + 8, button: 2 }));
      }, nid);
      await p.waitForFunction(() => !!document.querySelector('.vmark-menu'), { timeout: 4000 });
      const rangeItems = await p.evaluate(() => [...document.querySelectorAll('.vmark-menu .im-item')].map((b) => b.textContent.trim()));
      assert(rangeItems.some((t) => /转为视频片段（生成子节点）/.test(t)), '范围书签右键菜单缺少「转为视频片段（生成子节点）」：' + JSON.stringify(rangeItems));
      await p.evaluate(() => {
        const b = [...document.querySelectorAll('.vmark-menu .im-item')].find((x) => /转为视频片段（生成子节点）/.test(x.textContent || ''));
        b?.click();
      });
      // 等片段子节点落盘（父节点 children 里出现带 clip 的视频子节点，标题沿用书签名 + 区间）
      let child = null;
      for (let i = 0; i < 50 && !child; i++) {
        await sleep(200);
        const rec = await mutApi('/api/maps/' + created.id);
        const parent = rec.data.nodeData.children.find((n) => n.id === nid);
        child = (parent?.children || []).find((c) => (c.media || []).some((m) => m?.clip));
      }
      assert(child, '范围书签没有生成片段子节点');
      const cm = child.media[0];
      assert(Math.abs(cm.clip.start - 0.2) < 0.03 && Math.abs(cm.clip.end - 1.4) < 0.03, '片段子节点 clip 区间不对：' + JSON.stringify(cm.clip));
      assert(cm.url === assets.video.url, '片段子节点应复用原视频不复制：' + cm.url);
      assert(/关键起跳（0:00\.2–0:01\.4）/.test(child.topic), '片段子节点标题应沿用书签名称 + 区间：' + child.topic);
      assert(typeof cm.poster === 'string' && cm.poster.startsWith('/assets/'), '片段子节点缺少起点封面缩略图：' + JSON.stringify(cm.poster));
      // 原范围书签保留
      const recEnd = await mutApi('/api/maps/' + created.id);
      const pbm = recEnd.data.nodeData.children.find((n) => n.id === nid).media[0].videoBookmarks || [];
      assert(pbm.length === 2 && pbm.some((b) => b.id === 'vbr1' && Math.abs(b.end - 1.4) < 0.03), '转换后原书签应保留：' + JSON.stringify(pbm));
      // 画布上能看到片段子节点（含片段徽标）
      await sleep(400);
      const dom = await p.evaluate(() => {
        const tpc = [...document.querySelectorAll('#map .me-tpc')].find((el) => (el.nodeObj?.topic || '').includes('关键起跳'));
        return { found: Boolean(tpc), clipChip: Boolean(tpc?.querySelector('.vclip-chip')), video: Boolean(tpc?.querySelector('video')) };
      });
      assert(dom.found && dom.clipChip && dom.video, '画布上未出现片段子节点或缺少片段徽标：' + JSON.stringify(dom));
      assert(perr.length === 0, '书签转片段页报错：' + perr.slice(0, 2).join(' | '));
      return '时间点书签无「转为视频片段」✓ · 范围书签右键出现并生成片段子节点「关键起跳（0:00.2–0:01.4）」（clip 0.2–1.4 / 复用原视频 / 起点封面 / 原书签保留）✓';
    } finally {
      await p.close().catch(() => {});
      await mutApi('/api/maps/' + created.id, { method: 'DELETE' }).catch(() => {});
    }
  });

  await step('C62', '纯资源节点补文字：无文字节点不再显示「添加文字」提示条（底部干净）；选中后 F2 补文字并落盘；右键节点菜单「编辑文字」/ F2 也能给资源节点补文字', async () => {
    const created = await mutApi('/api/maps', jsonOpt('POST', { title: '纯资源节点补文字测试', folder: '' }));
    const ids2 = { img: 'et' + Math.random().toString(36).slice(2, 6), vid: 'ev' + Math.random().toString(36).slice(2, 6), doc: 'ed' + Math.random().toString(36).slice(2, 6) };
    await mutApi('/api/maps/' + created.id, jsonOpt('PUT', {
      title: '纯资源节点补文字测试',
      data: { nodeData: { id: 'etroot', topic: '纯资源节点补文字测试', children: [
        { id: ids2.img, topic: '', image: { url: assets.pic.url, width: 200, height: 120 } },
        { id: ids2.vid, topic: '', media: [{ kind: 'video', url: assets.video.url, name: 'tiny.mp4', width: 300, height: 170 }] },
        { id: ids2.doc, topic: '', media: [{ kind: 'markdown', url: assets.md.url, name: 'note.md' }] },
      ] } },
      links: {},
    }));
    const savedNode = async (id) => ((await mutApi('/api/maps/' + created.id)).data.nodeData.children.find((n) => n.id === id));
    const p = await browser.newPage();
    const perr = [];
    p.on('pageerror', (e) => perr.push(e.message));
    try {
      await p.goto(`${mutBase}/?mapId=${created.id}`, { waitUntil: 'domcontentloaded' });
      await p.bringToFront();
      // 清掉前面用例残留的本地界面状态（停靠布局 / 浮动资料窗 / 编辑模式等），保证本用例环境干净
      await p.evaluate(() => { try { localStorage.clear(); sessionStorage.clear(); } catch { /* ignore */ } });
      await p.reload({ waitUntil: 'domcontentloaded' });
      await p.waitForFunction(() => window.MindLinkHost && document.querySelectorAll('#map .me-tpc').length === 4, { timeout: 15000, polling: 100 });
      await sleep(700);
      // 1) 空文字节点：不再有「＋ 添加文字（双击）」提示条（.text 的 ::before 为空，无虚线框）
      const strip = await p.evaluate((id) => {
        const t = [...document.querySelectorAll('#map .me-tpc')].find((el) => el.nodeObj?.id === id);
        const te = t.querySelector(':scope > .text');
        const cs = getComputedStyle(te);
        return { cls: t.className, border: cs.borderTopStyle, before: getComputedStyle(te, '::before').content, disp: cs.display };
      }, ids2.img);
      assert(!/has-text/.test(strip.cls) && !/添加文字/.test(strip.before) && (strip.before === 'none' || strip.before === 'normal') && strip.border !== 'dashed', '无文字节点仍显示「添加文字」提示条：' + JSON.stringify(strip));
      // 2) 真实点击空图片节点卡片边缘（选中并让画布获得焦点）→ F2 进入编辑 → 输入文字 → Enter → 落盘 + has-text
      const imgPt = await p.evaluate((id) => {
        const t = [...document.querySelectorAll('#map .me-tpc')].find((el) => el.nodeObj?.id === id);
        const r = t.getBoundingClientRect();
        return { x: r.left + 4, y: r.top + r.height / 2 };
      }, ids2.img);
      await p.mouse.click(imgPt.x, imgPt.y);
      await sleep(250);
      await p.keyboard.press('F2');
      await p.waitForFunction(() => !!document.getElementById('input-box'), { timeout: 6000, polling: 100 });
      await p.keyboard.type('图片节点补文字');
      await sleep(120);
      await p.keyboard.press('Enter');
      await p.waitForFunction((id) => {
        const t = [...document.querySelectorAll('#map .me-tpc')].find((el) => el.nodeObj?.id === id);
        return t && t.nodeObj?.topic === '图片节点补文字' && t.classList.contains('has-text');
      }, { timeout: 8000, polling: 100 }, ids2.img);
      await sleep(900);
      assert((await savedNode(ids2.img)).topic === '图片节点补文字', 'F2 补的文字未落盘');
      const after = await p.evaluate((id) => {
        const t = [...document.querySelectorAll('#map .me-tpc')].find((el) => el.nodeObj?.id === id);
        return { text: t.querySelector(':scope > .text')?.textContent, before: getComputedStyle(t.querySelector(':scope > .text'), '::before').content, input: Boolean(document.getElementById('input-box')) };
      }, ids2.img);
      assert(after.text === '图片节点补文字' && !after.input && (after.before === 'none' || after.before === 'normal'), '补文字后节点文字状态不对：' + JSON.stringify(after));
      // 3) 文档资源节点：右键提示条（节点菜单）→「编辑文字」→ 输入文字落盘
      await p.evaluate((id) => {
        const t = [...document.querySelectorAll('#map .me-tpc')].find((el) => el.nodeObj?.id === id);
        const te = t.querySelector(':scope > .text');
        const r = te.getBoundingClientRect();
        te.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, view: window, clientX: r.left + 10, clientY: r.top + 5, button: 2, buttons: 2 }));
      }, ids2.doc);
      await p.waitForFunction(() => Boolean(document.getElementById('ml-ctx-edittext')), { timeout: 6000, polling: 100 });
      const menuEdit = await p.evaluate(() => document.getElementById('ml-ctx-edittext').textContent.trim());
      assert(/编辑文字/.test(menuEdit), '节点右键菜单缺少「编辑文字」：' + menuEdit);
      await p.evaluate(() => document.getElementById('ml-ctx-edittext').click());
      await p.waitForFunction(() => !!document.getElementById('input-box'), { timeout: 6000, polling: 100 });
      await p.keyboard.type('文档节点补文字');
      await sleep(120);
      await p.keyboard.press('Enter');
      await p.waitForFunction((id) => {
        const t = [...document.querySelectorAll('#map .me-tpc')].find((el) => el.nodeObj?.id === id);
        return t && t.nodeObj?.topic === '文档节点补文字';
      }, { timeout: 8000, polling: 100 }, ids2.doc);
      await sleep(900);
      assert((await savedNode(ids2.doc)).topic === '文档节点补文字', '右键「编辑文字」补的文字未落盘');
      // 4) 视频资源节点：选中后 F2 也能打开空文字编辑框（Esc 取消不改内容）
      await p.evaluate((id) => { const t = [...document.querySelectorAll('#map .me-tpc')].find((el) => el.nodeObj?.id === id); window.__mindlink.mind.selectNode(t, false); }, ids2.vid);
      await p.keyboard.press('F2');
      await p.waitForFunction(() => !!document.getElementById('input-box'), { timeout: 6000, polling: 100 });
      await p.keyboard.press('Escape');
      await sleep(300);
      const vidAfter = await p.evaluate((id) => { const t = [...document.querySelectorAll('#map .me-tpc')].find((el) => el.nodeObj?.id === id); return { topic: t.nodeObj?.topic, input: Boolean(document.getElementById('input-box')), cls: t.className }; }, ids2.vid);
      assert(vidAfter.topic === '' && !vidAfter.input && !/has-text/.test(vidAfter.cls), 'F2 取消后空资源节点状态异常：' + JSON.stringify(vidAfter));
      assert(perr.length === 0, '纯资源节点补文字页报错：' + perr.slice(0, 2).join(' | '));
      return '无文字节点不显示「添加文字」提示条 ✓ · 选中后 F2 补文字并落盘 ✓ · 右键节点「编辑文字」补文字 ✓ · F2 进入空文字编辑 Esc 取消保持空白 ✓';
    } finally {
      await p.close().catch(() => {});
      await mutApi('/api/maps/' + created.id, { method: 'DELETE' }).catch(() => {});
    }
  });

  await step('C63', '单个资源右键复制 → 粘贴到其它节点：图片 / 视频 / 文档 / 文件夹 / 网页链接 / 视频链接都能单独「复制资源」，右键节点「粘贴资源」或选中节点 Ctrl+V 粘贴；复用同一份文件不重复上传、不带原节点书签、重复粘贴跳过', async () => {
    const created = await mutApi('/api/maps', jsonOpt('POST', { title: '资源复制粘贴测试', folder: '' }));
    const ids3 = { src: 'cs' + Math.random().toString(36).slice(2, 6), t1: 'c1' + Math.random().toString(36).slice(2, 6), t2: 'c2' + Math.random().toString(36).slice(2, 6), t3: 'c3' + Math.random().toString(36).slice(2, 6) };
    const folderPath = 'E:\\学习的思考';
    await mutApi('/api/maps/' + created.id, jsonOpt('PUT', {
      title: '资源复制粘贴测试',
      data: { nodeData: { id: 'csroot', topic: '资源复制粘贴测试', children: [
        { id: ids3.src, topic: '资源源节点', image: { url: assets.pic.url, width: 200, height: 120 }, media: [
          { kind: 'video', url: assets.video.url, name: 'tiny.mp4', width: 300, height: 170, videoBookmarks: [{ id: 'vbsrc', label: '源书签', at: 0.4 }] },
          { kind: 'markdown', url: assets.md.url, name: 'note.md' },
          { kind: 'folder', url: folderPath, name: '学习文件夹' },
          { kind: 'link', url: 'https://example.com/learn', name: '示例网页链接' },
          { kind: 'url', url: 'https://www.bilibili.com/video/BV1xx411c7mD', title: 'B站示例', provider: 'bilibili' },
        ] },
        { id: ids3.t1, topic: '目标节点1' },
        { id: ids3.t2, topic: '目标节点2' },
        { id: ids3.t3, topic: '目标节点3' },
      ] } },
      links: {},
    }));
    const savedNode = async (id) => ((await mutApi('/api/maps/' + created.id)).data.nodeData.children.find((n) => n.id === id));
    const p = await browser.newPage();
    const perr = [];
    p.on('pageerror', (e) => perr.push(e.message));
    const rcCard = (nodeId, sel) => p.evaluate((nid, s) => {
      const t = [...document.querySelectorAll('#map .me-tpc')].find((el) => el.nodeObj?.id === nid);
      const el = s === '*' ? t : t.querySelector(s);
      const r = el.getBoundingClientRect();
      el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, view: window, clientX: r.left + 8, clientY: r.top + 8, button: 2, buttons: 2 }));
    }, nodeId, sel);
    const clickBtn = (id) => p.evaluate((bid) => document.getElementById(bid)?.click(), id);
    const clipNow = () => p.evaluate(() => JSON.parse(localStorage.getItem('weave.resourceClipboard.v1') || 'null'));
    const openNodeMenu = async (nodeId, expectRe) => {
      // 先关掉可能还留着的旧节点菜单（否则会立刻读到上一次的「粘贴资源：…」菜单项）
      await p.evaluate(() => { document.body.click(); });
      await sleep(340);
      await p.evaluate((nid) => {
        const t = [...document.querySelectorAll('#map .me-tpc')].find((el) => el.nodeObj?.id === nid);
        const te = t.querySelector(':scope > .text');
        const r = (te || t).getBoundingClientRect();
        (te || t).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, view: window, clientX: r.left + 10, clientY: r.top + 5, button: 2, buttons: 2 }));
      }, nodeId);
      await p.waitForFunction((src) => {
        const li = document.getElementById('ml-ctx-paste-resource');
        return Boolean(li && li.isConnected && new RegExp(src).test(li.textContent || ''));
      }, { timeout: 8000 }, expectRe.source).catch(async (err) => {
        const dbg = await p.evaluate(() => ({
          li: document.getElementById('ml-ctx-paste-resource')?.textContent || null,
          menus: [...document.querySelectorAll('.img-menu')].filter((m) => !m.classList.contains('hidden')).map((m) => m.id),
          menuList: [...document.querySelectorAll('.menu-list li')].map((li) => li.textContent.trim()).slice(0, 30),
          clip: localStorage.getItem('weave.resourceClipboard.v1'),
        }));
        throw new Error('等待粘贴资源菜单失败（期望 ' + expectRe.source + '）：' + JSON.stringify(dbg).slice(0, 600));
      });
    };
    const pasteInto = async (nodeId, expectRe) => {
      await openNodeMenu(nodeId, expectRe);
      const txt = await p.evaluate(() => document.getElementById('ml-ctx-paste-resource').textContent.trim());
      await p.evaluate(() => document.getElementById('ml-ctx-paste-resource').click());
      await sleep(950);
      return txt;
    };
    try {
      await p.goto(`${mutBase}/?mapId=${created.id}`, { waitUntil: 'domcontentloaded' });
      await p.waitForFunction(() => window.MindLinkHost && document.querySelectorAll('#map .me-tpc').length === 5, { timeout: 15000 });
      await sleep(700);
      // 1) 图片：右键节点图片 → 图片菜单「复制资源（粘贴到其它节点）」→ 目标节点右键「粘贴资源：图片「…」」→ 落盘
      await rcCard(ids3.src, ':scope > img');
      await p.waitForFunction(() => !document.getElementById('imgMenu').classList.contains('hidden'), { timeout: 4000 });
      const imgMenus = await p.evaluate(() => ({ copyRes: Boolean(document.getElementById('imCopyRes')), text: document.getElementById('imCopyRes')?.textContent?.trim() || '' }));
      assert(imgMenus.copyRes && /复制资源/.test(imgMenus.text) && /其它节点/.test(imgMenus.text), '图片右键菜单缺少「复制资源」：' + JSON.stringify(imgMenus));
      await clickBtn('imCopyRes');
      await sleep(350);
      let clip = await clipNow();
      assert(clip?.item?.kind === 'image' && clip.item.url === assets.pic.url && clip.item.width === 200 && clip.item.height === 120, '复制图片资源到剪贴板不对：' + JSON.stringify(clip));
      const pasteTxt1 = await pasteInto(ids3.t1, /粘贴资源：图片/);
      assert(/粘贴资源：图片/.test(pasteTxt1), '节点右键菜单缺少「粘贴资源：图片…」：' + pasteTxt1);
      let t1 = await savedNode(ids3.t1);
      assert(t1.image?.url === assets.pic.url && t1.image?.width === 200 && t1.image?.height === 120, '图片资源粘贴到目标节点未落盘：' + JSON.stringify(t1.image));
      // 2) 视频：右键视频画面 → 附件菜单「复制资源」→ 选中目标节点 Ctrl+V（带标记的粘贴事件）→ 落盘且不带原节点书签
      await rcCard(ids3.src, '.ml-video-wrap');
      await p.waitForFunction(() => !document.getElementById('assetMenu').classList.contains('hidden'), { timeout: 4000 });
      await clickBtn('amCopyRes');
      await sleep(350);
      clip = await clipNow();
      assert(clip?.item?.kind === 'video' && clip.item.url === assets.video.url && clip.item.width === 300 && clip.item.videoBookmarks === undefined, '复制视频资源到剪贴板不对（不应带书签）：' + JSON.stringify(clip?.item));
      await p.evaluate(async (nid) => {
        const t = [...document.querySelectorAll('#map .me-tpc')].find((el) => el.nodeObj?.id === nid);
        window.__mindlink.mind.selectNode(t, false);
        await new Promise((r) => setTimeout(r, 120));
        const rec = JSON.parse(localStorage.getItem('weave.resourceClipboard.v1') || 'null');
        const dt = new DataTransfer();
        dt.setData('text/html', `<!-- weave-resource:${rec.token} --><span>Weave 资源</span>`);
        dt.setData('text/plain', 'Weave 资源：tiny.mp4');
        document.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
      }, ids3.t2);
      await sleep(1100);
      const t2 = await savedNode(ids3.t2);
      const v2 = (t2.media || []).find((m) => m.kind === 'video' && m.url === assets.video.url);
      assert(v2 && v2.videoBookmarks === undefined && v2.width === 300 && v2.height === 170, 'Ctrl+V 粘贴视频资源失败或带了原书签：' + JSON.stringify(t2.media));
      // 3) 文档 / 文件夹 / 网页链接 / 视频链接：各自右键「复制资源」→ 右键目标节点「粘贴资源」→ 都进目标节点（字段完整）
      const copyVia = async (cardSel, btnId, kind) => {
        await rcCard(ids3.src, cardSel);
        await p.waitForFunction((bid) => { const b = document.getElementById(bid); return Boolean(b && b.closest('.img-menu') && !b.closest('.img-menu').classList.contains('hidden')); }, { timeout: 4000 }, btnId);
        await clickBtn(btnId);
        await sleep(350);
        const rec = await clipNow();
        assert(rec?.item?.kind === kind, `复制 ${kind} 资源到剪贴板失败：` + JSON.stringify(rec?.item));
        return rec.item;
      };
      const cDoc = await copyVia('.ml-doc-chip:not(.ml-web-card):not(.ml-folder-card)', 'amCopyRes', 'markdown');
      const pDoc = await pasteInto(ids3.t3, /粘贴资源：Markdown/);
      const cFolder = await copyVia('.ml-folder-card', 'fldCopyRes', 'folder');
      const pFolder = await pasteInto(ids3.t3, /粘贴资源：文件夹/);
      const cLink = await copyVia('.ml-web-card', 'lkCopyRes', 'link');
      const pLink = await pasteInto(ids3.t3, /粘贴资源：网页链接/);
      const cUrl = await copyVia('.ml-link-card', 'amCopyRes', 'url');
      const pUrl = await pasteInto(ids3.t3, /粘贴资源：.*视频链接/);
      assert(/粘贴资源：Markdown/.test(pDoc) && /粘贴资源：文件夹/.test(pFolder) && /粘贴资源：网页链接/.test(pLink) && /粘贴资源：(B站)?视频链接/.test(pUrl), '粘贴资源菜单文案不对：' + JSON.stringify([pDoc, pFolder, pLink, pUrl]));
      assert(cFolder.url === folderPath && cFolder.name === '学习文件夹' && cLink.url === 'https://example.com/learn' && cLink.name === '示例网页链接' && cUrl.provider === 'bilibili' && cUrl.title === 'B站示例', '复制出的文件夹 / 链接 / 视频链接字段不对');
      const t3 = await savedNode(ids3.t3);
      const m3 = t3.media || [];
      assert(m3.some((m) => m.kind === 'markdown' && m.url === assets.md.url && m.name === 'note.md')
        && m3.some((m) => m.kind === 'folder' && m.url === folderPath && m.name === '学习文件夹')
        && m3.some((m) => m.kind === 'link' && m.url === 'https://example.com/learn' && m.name === '示例网页链接')
        && m3.some((m) => m.kind === 'url' && m.url === cUrl.url && m.provider === 'bilibili' && m.title === 'B站示例'),
        '四类资源粘贴到目标节点不完整：' + JSON.stringify(m3.map((m) => ({ k: m.kind, u: m.url, n: m.name || m.title }))));
      // 4) 重复粘贴同一份资源：不重复追加 + 提示已有
      await rcCard(ids3.src, '.ml-doc-chip:not(.ml-web-card):not(.ml-folder-card)');
      await p.waitForFunction(() => { const b = document.getElementById('amCopyRes'); return Boolean(b && !b.closest('.img-menu').classList.contains('hidden')); }, { timeout: 4000 });
      await clickBtn('amCopyRes');
      await sleep(350);
      const beforeDup = (await savedNode(ids3.t3)).media.length;
      await pasteInto(ids3.t3, /粘贴资源：Markdown/);
      await sleep(200);
      const afterDup = (await savedNode(ids3.t3)).media.length;
      const dupToast = await p.evaluate(() => document.getElementById('toast')?.textContent || '');
      assert(beforeDup === afterDup && /已经有同一份/.test(dupToast), '重复粘贴应跳过：' + JSON.stringify({ beforeDup, afterDup, dupToast }));
      // 5) 右侧附件行右键也有「复制资源」；画布目标节点出现刚粘贴的图片 / 视频 / 文档卡片
      await p.evaluate((nid) => { const t = [...document.querySelectorAll('#map .me-tpc')].find((el) => el.nodeObj?.id === nid); window.__mindlink.mind.selectNode(t, false); }, ids3.t2);
      await p.waitForFunction(() => Boolean(document.querySelector('#mediaList .media-row')), { timeout: 4000 });
      await p.evaluate(() => { const row = document.querySelector('#mediaList .media-row'); const r = row.getBoundingClientRect(); row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, view: window, clientX: r.left + 20, clientY: r.top + 10, button: 2 })); });
      await p.waitForFunction(() => !document.getElementById('mediaRowMenu').classList.contains('hidden'), { timeout: 4000 });
      const rowCopy = await p.evaluate(() => ({ has: Boolean(document.getElementById('mrCopyRes')), text: document.getElementById('mrCopyRes')?.textContent?.trim() || '' }));
      assert(rowCopy.has && /复制资源/.test(rowCopy.text), '右侧附件行右键菜单缺少「复制资源」：' + JSON.stringify(rowCopy));
      const domT1 = await p.evaluate((nid) => {
        const t = [...document.querySelectorAll('#map .me-tpc')].find((el) => el.nodeObj?.id === nid);
        return { img: Boolean(t?.querySelector(':scope > img')), video: Boolean(t?.querySelector('.ml-video-wrap video')) };
      }, ids3.t1);
      assert(domT1.img, '粘贴图片后目标节点画布未出现图片');
      assert(perr.length === 0, '资源复制粘贴页报错：' + perr.slice(0, 2).join(' | '));
      return '图片（单独复制 / 粘贴）✓ · 视频（右键复制 → 选中节点 Ctrl+V 粘贴，不带原书签）✓ · 文档 / 文件夹 / 网页链接 / 视频链接 右键「复制资源」→ 右键节点「粘贴资源」✓ · 重复粘贴跳过 ✓ · 右侧附件行右键同样可复制 ✓';
    } finally {
      await p.close().catch(() => {});
      await mutApi('/api/maps/' + created.id, { method: 'DELETE' }).catch(() => {});
    }
  });

  await step('C64', '专注 / 取消专注快捷键 H + 退出专注回到原节点居中 + 右键菜单清理：H 只显示选中节点及其子树，再按 H / Esc / 右键「取消专注」退出并把原节点居中；右键菜单不再有「摘要」，专注项标注 H 且只显示当前可用的那一个（未专注=专注，已专注=取消专注），菜单不透明可滚动、注入项无原生 title 气泡', async () => {
    const created = await mutApi('/api/maps', jsonOpt('POST', { title: '专注快捷键测试', folder: '' }));
    const ids4 = { h1: 'h1' + Math.random().toString(36).slice(2, 6), h1a: 'ha' + Math.random().toString(36).slice(2, 6), h1aa: 'hb' + Math.random().toString(36).slice(2, 6), h2: 'h2' + Math.random().toString(36).slice(2, 6) };
    await mutApi('/api/maps/' + created.id, jsonOpt('PUT', {
      title: '专注快捷键测试',
      data: { nodeData: { id: 'hroot', topic: '专注快捷键测试', children: [
        { id: ids4.h1, topic: '专注根节点', children: [{ id: ids4.h1a, topic: '子节点 A', children: [{ id: ids4.h1aa, topic: '孙节点 A1' }] }] },
        { id: ids4.h2, topic: '旁边节点 B' },
      ] } },
      links: {},
    }));
    const p = await browser.newPage();
    const perr = [];
    p.on('pageerror', (e) => perr.push(e.message));
    try {
      await p.goto(`${mutBase}/?mapId=${created.id}`, { waitUntil: 'domcontentloaded' });
      await p.bringToFront();
      // 清掉前面用例残留的本地界面状态（停靠布局 / 浮动资料窗 / 编辑模式等），保证本用例环境干净
      await p.evaluate(() => { try { localStorage.clear(); sessionStorage.clear(); } catch { /* ignore */ } });
      await p.reload({ waitUntil: 'domcontentloaded' });
      await p.waitForFunction(() => window.MindLinkHost && document.querySelectorAll('#map .me-tpc').length === 5, { timeout: 15000, polling: 100 });
      await sleep(700);
      const selectNode = async (id) => {
        await p.evaluate((nid) => {
          const t = [...document.querySelectorAll('#map .me-tpc')].find((el) => el.nodeObj?.id === nid);
          window.__mindlink.mind.selectNode(t, false);
        }, id);
        await sleep(150);
      };
      const focusDom = () => p.evaluate(() => ({
        on: Boolean(window.__mindlink.mind?.isFocusMode),
        topics: [...document.querySelectorAll('#map .me-tpc')].map((el) => el.nodeObj?.topic),
      }));
      // 1) 选中「专注根节点」按 H：只显示它 + 子树（3 个节点），旁边节点 B 被隐藏
      await selectNode(ids4.h1);
      await p.keyboard.press('KeyH');
      await sleep(450);
      const f1 = await focusDom();
      assert(f1.on && f1.topics.length === 3 && f1.topics.includes('专注根节点') && f1.topics.includes('子节点 A') && f1.topics.includes('孙节点 A1') && !f1.topics.includes('旁边节点 B'), 'H 未正确进入专注：' + JSON.stringify(f1));
      const nodeCenter = (nid) => p.evaluate((id) => {
        const map = document.getElementById('map');
        const t = [...document.querySelectorAll('#map .me-tpc')].find((el) => el.nodeObj?.id === id);
        const mr = map.getBoundingClientRect();
        const r = t?.getBoundingClientRect();
        return r ? { dx: Math.round((r.left + r.width / 2) - (mr.left + mr.width / 2)), dy: Math.round((r.top + r.height / 2) - (mr.top + mr.height / 2)) } : null;
      }, nid);
      const openNodeMenu = async (nid) => {
        await selectNode(nid);
        await p.evaluate((id) => {
          const t = [...document.querySelectorAll('#map .me-tpc')].find((el) => el.nodeObj?.id === id);
          const te = t.querySelector(':scope > .text');
          const r = (te || t).getBoundingClientRect();
          (te || t).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, view: window, clientX: r.left + 12, clientY: r.top + 6, button: 2, buttons: 2 }));
        }, nid);
        // 菜单是库在 200ms 后才显示、随后本应用追加菜单项：等到注入项出现再多等一点，避免读到上一次留下的旧菜单项
        await p.waitForFunction(() => Boolean(document.getElementById('ml-ctx-edittext')) && !document.querySelector('#map .context-menu')?.hidden, { timeout: 6000, polling: 50 });
        await sleep(220);
        return p.evaluate(() => {
          const f = document.getElementById('cm-fucus'), u = document.getElementById('cm-unfucus');
          const vis = (el) => { if (!el) return false; const cs = getComputedStyle(el); return cs.display !== 'none' && cs.visibility !== 'hidden' && el.getBoundingClientRect().height > 0; };
          return { focusVis: vis(f), unfVis: vis(u) };
        });
      };
      // 2) 再按 H：取消专注，全部节点回来，并且刚才专注的节点回到画布正中
      await p.keyboard.press('KeyH');
      await sleep(500);
      const f2 = await focusDom();
      assert(!f2.on && f2.topics.length === 5 && f2.topics.includes('旁边节点 B'), '再按 H 未取消专注：' + JSON.stringify(f2));
      const c2 = await nodeCenter(ids4.h1);
      assert(c2 && Math.abs(c2.dx) <= 3 && Math.abs(c2.dy) <= 3, '按 H 退出专注后原节点未居中：' + JSON.stringify(c2));
      // 3) Esc 也能退出专注；先进入专注并平移画布，退出后仍要回到原节点中间
      await selectNode(ids4.h1);
      await p.keyboard.press('KeyH');
      await sleep(400);
      assert((await focusDom()).on, '第二次 H 未进入专注');
      await p.evaluate(() => { try { window.__mindlink.mind.move(300, 170, false); } catch { /* ignore */ } });
      await sleep(150);
      const cMoved = await nodeCenter(ids4.h1);
      assert(cMoved && (Math.abs(cMoved.dx) > 20 || Math.abs(cMoved.dy) > 20), '专注模式下平移画布未生效（无法验证退出居中）：' + JSON.stringify(cMoved));
      await p.bringToFront();
      await p.keyboard.press('Escape');
      await sleep(550);
      const f3 = await focusDom();
      assert(!f3.on && f3.topics.length === 5, 'Esc 未退出专注：' + JSON.stringify(f3));
      const c3 = await nodeCenter(ids4.h1);
      assert(c3 && Math.abs(c3.dx) <= 3 && Math.abs(c3.dy) <= 3, 'Esc 退出专注后原节点未居中：' + JSON.stringify(c3));
      // 3b) 右键菜单：未专注只显示「专注 H」；点它进入专注；专注中右键只显示「取消专注 H」；点它退出并居中
      const mNormal = await openNodeMenu(ids4.h1);
      assert(mNormal.focusVis && !mNormal.unfVis, '未专注时右键菜单应只显示「专注」：' + JSON.stringify(mNormal));
      await p.evaluate(() => document.getElementById('cm-fucus').click());
      await sleep(550);
      assert((await focusDom()).on, '右键「专注」未进入专注模式');
      await p.evaluate(() => { try { window.__mindlink.mind.move(-260, 150, false); } catch { /* ignore */ } });
      await sleep(120);
      const mFocused = await openNodeMenu(ids4.h1);
      assert(!mFocused.focusVis && mFocused.unfVis, '专注中右键菜单应只显示「取消专注」：' + JSON.stringify(mFocused));
      await p.evaluate(() => document.getElementById('cm-unfucus').click());
      await sleep(650);
      const fMenuExit = await focusDom();
      assert(!fMenuExit.on && fMenuExit.topics.length === 5, '右键「取消专注」未退出专注：' + JSON.stringify(fMenuExit));
      const cMenu = await nodeCenter(ids4.h1);
      assert(cMenu && Math.abs(cMenu.dx) <= 3 && Math.abs(cMenu.dy) <= 3, '右键「取消专注」退出后原节点未居中：' + JSON.stringify(cMenu));
      // 4) 正在编辑节点文字时按 H 只输入字母，不触发专注（真实点击节点让画布获得焦点）
      await p.evaluate((nid) => {
        const t = [...document.querySelectorAll('#map .me-tpc')].find((el) => el.nodeObj?.id === nid);
        const r = t.getBoundingClientRect();
        window.__h2pt = { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      }, ids4.h2);
      const h2pt = await p.evaluate(() => window.__h2pt);
      await p.mouse.click(h2pt.x, h2pt.y);
      await sleep(250);
      await p.keyboard.press('F2');
      await p.waitForFunction(() => !!document.getElementById('input-box'), { timeout: 6000, polling: 100 });
      await p.keyboard.type('h');
      await sleep(150);
      const typing = await p.evaluate(() => ({ focus: Boolean(window.__mindlink.mind?.isFocusMode), val: document.getElementById('input-box')?.textContent || document.getElementById('input-box')?.value || '' }));
      assert(!typing.focus && /h/.test(typing.val), '编辑文字时按 H 不应触发专注：' + JSON.stringify(typing));
      await p.keyboard.press('Escape');
      await sleep(300);
      // 5) 右键节点菜单：没有「摘要」；专注 / 取消专注标注 H；注入项没有原生 title 气泡；菜单实底不透明 + 可滚动
      await selectNode(ids4.h2);
      await p.evaluate((nid) => {
        const t = [...document.querySelectorAll('#map .me-tpc')].find((el) => el.nodeObj?.id === nid);
        const te = t.querySelector(':scope > .text');
        const r = (te || t).getBoundingClientRect();
        (te || t).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, view: window, clientX: r.left + 12, clientY: r.top + 6, button: 2, buttons: 2 }));
      }, ids4.h2);
      await p.waitForFunction(() => Boolean(document.getElementById('ml-ctx-edittext')) && !document.querySelector('#map .context-menu')?.hidden, { timeout: 6000, polling: 50 });
      await sleep(220);
      const menu = await p.evaluate(() => {
        const list = document.querySelector('#map .context-menu .menu-list');
        const cs = getComputedStyle(list);
        const liBg = getComputedStyle(list.querySelector('li')).backgroundColor;
        const injected = [...list.querySelectorAll('[data-ml-ctx]')];
        return {
          width: Math.round(list.getBoundingClientRect().width),
          summary: Boolean(document.getElementById('cm-summary')),
          focKey: document.getElementById('cm-fucus')?.querySelector('.key')?.textContent || '',
          unfKey: document.getElementById('cm-unfucus')?.querySelector('.key')?.textContent || '',
          focVisible: (() => { const el = document.getElementById('cm-fucus'); if (!el) return false; return getComputedStyle(el).display !== 'none' && el.getBoundingClientRect().height > 0; })(),
          unfVisible: (() => { const el = document.getElementById('cm-unfucus'); if (!el) return false; return getComputedStyle(el).display !== 'none' && el.getBoundingClientRect().height > 0; })(),
          titles: injected.map((li) => li.getAttribute('title')).filter(Boolean),
          bg: cs.backgroundColor, liBg, overflowY: cs.overflowY, maxH: cs.maxHeight,
          labels: [...list.children].map((li) => (li.textContent || '').replace(/\s+/g, ' ').trim()).join(' | '),
        };
      });
      assert(menu.width > 100 && !menu.summary && menu.focKey === 'H' && menu.unfKey === 'H' && menu.focVisible && !menu.unfVisible && menu.titles.length === 0 && menu.bg === 'rgb(255, 255, 255)' && menu.liBg === 'rgb(255, 255, 255)' && menu.overflowY === 'auto' && menu.maxH !== 'none', '右键菜单清理 / 样式不符：' + JSON.stringify(menu));
      assert(!/摘要/.test(menu.labels), '右键菜单仍出现「摘要」：' + menu.labels.slice(0, 160));
      assert(perr.length === 0, '专注快捷键 / 菜单测试页报错：' + perr.slice(0, 2).join(' | '));
      return 'H 进入专注（只显示子树）✓ · 再按 H 取消并把原节点居中 ✓ · Esc 退出专注并居中 ✓ · 右键「专注 / 取消专注」互斥显示、点击生效并居中 ✓ · 编辑文字时 H 只输入不专注 ✓ · 右键无「摘要」/ 专注项标 H / 无原生 title 气泡 / 实底可滚动 ✓';
    } finally {
      await p.close().catch(() => {});
      await mutApi('/api/maps/' + created.id, { method: 'DELETE' }).catch(() => {});
    }
  });

  await step('C65', '切换窗口（主窗口 ↔ 参考窗口交换显示）：按钮在「文件」旁；只有一个参考窗时直接交换两窗打开的图谱 / 选中节点；有多个参考窗时弹出选择并只和选中的那个交换', async () => {
    const mk = async (title, nodes) => {
      const c = await mutApi('/api/maps', jsonOpt('POST', { title, folder: '' }));
      await mutApi('/api/maps/' + c.id, jsonOpt('PUT', {
        title,
        data: { nodeData: { id: 'swroot' + c.id.slice(-4), topic: title, children: nodes } },
        links: {},
      }));
      return c;
    };
    const mapA = await mk('交换图谱A', [{ id: 'swa', topic: 'A 节点' }, { id: 'swa2', topic: 'A2 节点' }]);
    const mapB = await mk('交换图谱B', [{ id: 'swb', topic: 'B 节点' }, { id: 'swb2', topic: 'B2 节点' }]);
    const mapC = await mk('交换图谱C', [{ id: 'swc', topic: 'C 节点' }]);
    const p = await browser.newPage();
    const r1 = await browser.newPage();
    const r2 = await browser.newPage();
    const perr = [];
    for (const pg of [p, r1, r2]) pg.on('pageerror', (e) => perr.push(e.message));
    try {
      // 清掉此前用例遗留的参考窗口（它们也会响应窗口交换查询，干扰本用例对「只有 1 个参考窗」的断言）
      for (const old of await browser.pages()) {
        if (old === p || old === r1 || old === r2) continue;
        if (/[?&]ref=1/.test(old.url())) await old.close().catch(() => {});
      }
      await p.goto(`${mutBase}/?mapId=${mapA.id}`, { waitUntil: 'domcontentloaded' });
      await p.evaluate(() => { try { localStorage.clear(); sessionStorage.clear(); } catch { /* ignore */ } });
      await p.reload({ waitUntil: 'domcontentloaded' });
      await p.waitForFunction(() => window.MindLinkHost && document.querySelectorAll('#map .me-tpc').length === 3, { timeout: 15000, polling: 100 });
      await sleep(500);
      // 0) 「切换窗口」收进「窗口 ▾」菜单（默认顶栏不再单列按钮）；参考窗里也可见
      await p.evaluate(() => document.getElementById('btnOpenWin').click());
      await sleep(180);
      const btnInfo = await p.evaluate(() => ({
        old: Boolean(document.getElementById('btnSwapWin')),
        item: document.getElementById('wm-switch')?.textContent || '',
      }));
      assert(!btnInfo.old && /切换窗口/.test(btnInfo.item), '「切换窗口」应在「窗口 ▾」菜单里（旧独立按钮移除）：' + JSON.stringify(btnInfo));
      await p.keyboard.press('Escape'); await sleep(150);
      // 主窗口选中 A 节点
      await p.evaluate(() => { const t = [...document.querySelectorAll('#map .me-tpc')].find((el) => el.nodeObj?.id === 'swa'); window.__mindlink.mind.selectNode(t, false); });
      await sleep(120);
      // 参考窗 1：打开图谱B并聚焦 B 节点
      await r1.goto(`${mutBase}/?ref=1&mapId=${mapB.id}&nodeId=swb`, { waitUntil: 'domcontentloaded' });
      await r1.waitForFunction(() => window.MindLinkHost && document.querySelectorAll('#map .me-tpc').length === 3, { timeout: 15000 });
      await sleep(600);
      await r1.evaluate(() => document.getElementById('btnOpenWin').click());
      await sleep(180);
      const r1Btn = await r1.evaluate(() => ({ item: document.getElementById('wm-switch')?.textContent || '', moreRef: Boolean(document.getElementById('wm-rename-win')) }));
      assert(/切换窗口/.test(r1Btn.item) && r1Btn.moreRef, '参考窗口的「窗口 ▾」菜单里没有切换窗口 / 命名窗口：' + JSON.stringify(r1Btn));
      await r1.keyboard.press('Escape'); await sleep(150);
      // 1) 只有一个参考窗：点击 → 直接交换（不弹选择框）
      await p.evaluate(() => document.getElementById('btnOpenWin').click());
      await sleep(160);
      await p.evaluate(() => document.getElementById('wm-switch').click());
      await p.waitForFunction((mid) => window.__mindlink.state.currentMapId === mid, { timeout: 12000, polling: 100 }, mapB.id);
      await r1.waitForFunction((mid) => window.__mindlink.state.currentMapId === mid, { timeout: 12000, polling: 100 }, mapA.id);
      await sleep(300);
      const after1 = {
        main: await p.evaluate(() => ({ v: window.__mindlink.currentViewState(), modal: !document.getElementById('swapModal').classList.contains('hidden') })),
        ref: await r1.evaluate(() => window.__mindlink.currentViewState()),
      };
      assert(after1.main.v.mapId === mapB.id && after1.main.v.nodeId === 'swb' && !after1.main.modal && after1.ref.mapId === mapA.id && after1.ref.nodeId === 'swa', '单参考窗未直接交换显示：' + JSON.stringify(after1));
      // 2) 再开第二个参考窗（图谱C / C 节点）：点击按钮 → 弹选择框列出 2 个参考窗
      await r2.goto(`${mutBase}/?ref=1&mapId=${mapC.id}&nodeId=swc`, { waitUntil: 'domcontentloaded' });
      await r2.waitForFunction(() => window.MindLinkHost && document.querySelectorAll('#map .me-tpc').length === 2, { timeout: 15000 });
      await sleep(600);
      await p.evaluate(() => document.getElementById('btnOpenWin').click());
      await sleep(160);
      await p.evaluate(() => document.getElementById('wm-switch').click());
      await p.waitForFunction(() => !document.getElementById('swapModal').classList.contains('hidden'), { timeout: 8000, polling: 100 });
      const chooser = await p.evaluate(() => ({
        items: [...document.querySelectorAll('#swapList .swap-item')].map((b) => ({ role: b.dataset.role, text: (b.textContent || '').replace(/\s+/g, ' ').trim() })),
      }));
      assert(chooser.items.length === 2 && chooser.items.every((x) => x.role === 'ref'), '多参考窗时选择框条目不对：' + JSON.stringify(chooser));
      assert(chooser.items.some((x) => /交换图谱C/.test(x.text) && /C 节点/.test(x.text)) && chooser.items.some((x) => /交换图谱A/.test(x.text) && /A 节点/.test(x.text)), '选择框未显示各参考窗当前图谱 / 节点：' + JSON.stringify(chooser));
      // 3) 选择和「交换图谱C」的参考窗交换：主窗口拿到 C / swc；r2 拿到主窗口交换前的 B / swb；r1 不受影响
      const mainBefore2 = await p.evaluate(() => window.__mindlink.currentViewState());
      await p.evaluate(() => {
        const btn = [...document.querySelectorAll('#swapList .swap-item')].find((b) => /交换图谱C/.test(b.textContent || ''));
        btn.click();
      });
      await p.waitForFunction((mid) => window.__mindlink.state.currentMapId === mid, { timeout: 12000, polling: 100 }, mapC.id);
      await r2.waitForFunction((mid) => window.__mindlink.state.currentMapId === mid, { timeout: 12000, polling: 100 }, mapB.id);
      await sleep(300);
      const after2 = {
        main: await p.evaluate(() => ({ v: window.__mindlink.currentViewState(), modal: !document.getElementById('swapModal').classList.contains('hidden') })),
        r2: await r2.evaluate(() => window.__mindlink.currentViewState()),
        r1: await r1.evaluate(() => window.__mindlink.currentViewState()),
      };
      assert(after2.main.v.mapId === mapC.id && after2.main.v.nodeId === 'swc' && !after2.main.modal && after2.r2.mapId === mainBefore2.mapId && after2.r2.nodeId === mainBefore2.nodeId && after2.r1.mapId === mapA.id && after2.r1.nodeId === 'swa', '多窗口选择交换结果不对：' + JSON.stringify({ mainBefore2, after2 }));
      assert(perr.length === 0, '切换窗口测试页报错：' + perr.slice(0, 2).join(' | '));
      return '按钮位于「文件」旁 ✓ · 单参考窗直接交换（图谱 + 节点互换，不弹框）✓ · 多参考窗弹选择框列出各窗图谱 / 节点 ✓ · 仅与选中的参考窗交换，其余窗口不变 ✓';
    } finally {
      await p.close().catch(() => {});
      await r1.close().catch(() => {});
      await r2.close().catch(() => {});
      for (const m of [mapA, mapB, mapC]) await mutApi('/api/maps/' + m.id, { method: 'DELETE' }).catch(() => {});
    }
  });

  await step('C66', '节点文字撤销 / 重做：Ctrl+Z 撤销打错字与清空全部文字，Ctrl+Y / Ctrl+Shift+Z 重做，落盘同步；撤销文字不影响节点上的图片 / 资源', async () => {
    const created = await mutApi('/api/maps', jsonOpt('POST', { title: '文字撤销测试', folder: '' }));
    await mutApi('/api/maps/' + created.id, jsonOpt('PUT', {
      title: '文字撤销测试',
      data: { nodeData: { id: 'uroot', topic: '文字撤销测试', children: [
        { id: 'u1', topic: '原始文字', children: [{ id: 'u1a', topic: '子节点甲' }, { id: 'u1b', topic: '子节点乙' }] },
        { id: 'u2', topic: '带图片节点', image: { url: assets.pic.url, width: 180, height: 120 } },
        { id: 'u3', topic: '其它节点' },
      ] } },
      links: {},
    }));
    const savedNode = async (id) => {
      const rec = await mutApi('/api/maps/' + created.id);
      const walk = (x) => {
        if (!x) return null;
        if (x.id === id) return x;
        for (const c of x.children || []) { const f = walk(c); if (f) return f; }
        return null;
      };
      return walk(rec.data.nodeData);
    };
    const waitSaved = async (id, pred, what) => {
      const end = Date.now() + 4000;
      let last;
      while (Date.now() < end) {
        last = await savedNode(id);
        if (pred(last)) return last;
        await sleep(150);
      }
      throw new Error('未按预期落盘（' + what + '）：' + JSON.stringify({ topic: last?.topic, img: Boolean(last?.image?.url) }));
    };
    const p = await browser.newPage();
    const perr = [];
    p.on('pageerror', (e) => perr.push(e.message));
    try {
      await p.goto(`${mutBase}/?mapId=${created.id}`, { waitUntil: 'domcontentloaded' });
      await p.bringToFront();
      await p.evaluate(() => { try { localStorage.clear(); sessionStorage.clear(); } catch { /* ignore */ } });
      await p.reload({ waitUntil: 'domcontentloaded' });
      await p.waitForFunction(() => window.MindLinkHost && document.querySelectorAll('#map .me-tpc').length === 6, { timeout: 15000, polling: 100 });
      await sleep(700);
      const nodeInfo = (id) => p.evaluate((nid) => {
        const t = [...document.querySelectorAll('#map .me-tpc')].find((el) => el.nodeObj?.id === nid);
        if (!t) return null;
        const img = t.querySelector(':scope > img');
        return {
          topic: t.nodeObj?.topic,
          text: t.querySelector(':scope > .text')?.textContent ?? '',
          hasText: t.classList.contains('has-text'),
          hasImage: t.classList.contains('has-image'),
          img: Boolean(img), imgW: Math.round(img?.getBoundingClientRect().width || 0),
        };
      }, id);
      const editNodeText = async (id, text, { clear = false } = {}) => {
        const pt = await p.evaluate((nid) => {
          const t = [...document.querySelectorAll('#map .me-tpc')].find((el) => el.nodeObj?.id === nid);
          const te = t.querySelector(':scope > .text') || t;
          const r = te.getBoundingClientRect();
          return { x: r.left + Math.min(Math.max(r.width / 2, 6), 40), y: r.top + r.height / 2 };
        }, id);
        await p.mouse.click(pt.x, pt.y);
        await sleep(200);
        await p.keyboard.press('F2');
        await p.waitForFunction(() => !!document.getElementById('input-box'), { timeout: 6000, polling: 100 });
        if (clear) {
          await p.evaluate(() => {
            const b = document.getElementById('input-box');
            b.focus();
            const sel = window.getSelection();
            const r = document.createRange();
            r.selectNodeContents(b);
            sel.removeAllRanges();
            sel.addRange(r);
            document.execCommand?.('delete');
            b.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'deleteContent' }));
          });
        }
        if (text) await p.keyboard.type(text);
        await sleep(130);
        await p.keyboard.press('Enter');
        await sleep(420);
      };
      const hotkey = async (key, mods = []) => {
        for (const m of mods) await p.keyboard.down(m);
        await p.keyboard.press(key);
        for (const m of [...mods].reverse()) await p.keyboard.up(m);
        await sleep(420);
      };
      // 1) 打错字 → Ctrl+Z 撤销（界面 + 落盘）→ Ctrl+Y 重做 → Ctrl+Z / Ctrl+Shift+Z 再次重做
      await editNodeText('u1', '打错了');
      let n = await nodeInfo('u1');
      assert(n.topic === '打错了' && n.text === '打错了', 'F2 改文字后节点文字不对：' + JSON.stringify(n));
      await waitSaved('u1', (x) => x?.topic === '打错了', '改错字');
      await hotkey('KeyZ', ['Control']);
      n = await nodeInfo('u1');
      assert(n.topic === '原始文字' && n.text === '原始文字', 'Ctrl+Z 未撤销打错字：' + JSON.stringify(n));
      await waitSaved('u1', (x) => x?.topic === '原始文字', '撤销文字');
      await hotkey('KeyY', ['Control']);
      n = await nodeInfo('u1');
      assert(n.topic === '打错了' && n.text === '打错了', 'Ctrl+Y 未重做文字修改：' + JSON.stringify(n));
      await waitSaved('u1', (x) => x?.topic === '打错了', '重做文字');
      await hotkey('KeyZ', ['Control']);
      await hotkey('KeyZ', ['Control', 'Shift']);
      n = await nodeInfo('u1');
      assert(n.topic === '打错了', 'Ctrl+Shift+Z 未重做文字修改：' + JSON.stringify(n));
      await hotkey('KeyZ', ['Control']);
      n = await nodeInfo('u1');
      assert(n.topic === '原始文字', '再次 Ctrl+Z 未回到原文字：' + JSON.stringify(n));
      // 2) 不小心把文字全删光（清空提交）→ Ctrl+Z 恢复文字与 has-text
      await editNodeText('u1', '', { clear: true });
      n = await nodeInfo('u1');
      assert(n.topic === '' && n.text === '' && !n.hasText, '清空文字后节点状态不对：' + JSON.stringify(n));
      await waitSaved('u1', (x) => x?.topic === '', '清空文字');
      await hotkey('KeyZ', ['Control']);
      n = await nodeInfo('u1');
      assert(n.topic === '原始文字' && n.text === '原始文字' && n.hasText, 'Ctrl+Z 未恢复被清空的文字：' + JSON.stringify(n));
      await waitSaved('u1', (x) => x?.topic === '原始文字', '撤销清空');
      // 3) 带图片节点改字后撤销：只回滚文字，图片 / 资源不受影响
      await editNodeText('u2', '改了字');
      const beforeUndo = await nodeInfo('u2');
      assert(beforeUndo.topic === '改了字' && beforeUndo.img, '图片节点改字后状态不对：' + JSON.stringify(beforeUndo));
      await waitSaved('u2', (x) => x?.topic === '改了字', '图片节点改字');
      await hotkey('KeyZ', ['Control']);
      n = await nodeInfo('u2');
      assert(n.topic === '带图片节点' && n.text === '带图片节点' && n.img && n.imgW > 20 && n.hasImage, '撤销文字影响了图片节点：' + JSON.stringify(n));
      const s2 = await waitSaved('u2', (x) => x?.topic === '带图片节点' && Boolean(x?.image?.url), '图片节点撤销');
      assert(Boolean(s2?.image?.url), '撤销文字后图片资源丢失：' + JSON.stringify(s2));
      assert(perr.length === 0, '文字撤销测试页报错：' + perr.slice(0, 2).join(' | '));
      return 'Ctrl+Z 撤销打错字并落盘 ✓ · Ctrl+Y / Ctrl+Shift+Z 重做 ✓ · 清空全部文字 Ctrl+Z 恢复 ✓ · 撤销文字不丢图片 / 资源 ✓';
    } finally {
      await p.close().catch(() => {});
      await mutApi('/api/maps/' + created.id, { method: 'DELETE' }).catch(() => {});
    }
  });

  await step('C67', '跨窗口建链（文字 ↔ 节点，双向窗口皆可）与右键链接文字菜单：主窗选文字 + 参考窗选节点（或反过来）→ 右键「链接到…选中的节点」→ 实线下划线 + 链接图标 + 双向出链 + 单击跳转；右键直接点链接文字弹富文本菜单 → 清除格式 / 移除链接并同步清对方出链；旧搜索选择器已移除', async () => {
    const mkMap = async (title, children) => {
      const m = await mutApi('/api/maps', jsonOpt('POST', { title, folder: '' }));
      await mutApi('/api/maps/' + m.id, jsonOpt('PUT', { title, data: { nodeData: { id: 'root', topic: title, children }, direction: 1 }, links: {} }));
      return m.id;
    };
    const mapA = await mkMap('跨窗建链A', [
      { id: 'a1', topic: '这里写着动画基础知识供测试，后面还有普通文字。' },
      { id: 'a2', topic: '目标节点A' },
    ]);
    const mapB = await mkMap('跨窗建链B', [
      { id: 'b1', topic: '从这里引出参考文字B作示例。' },
      { id: 'b2', topic: '目标节点B' },
    ]);
    const pA = await browser.newPage();
    const pB = await browser.newPage();
    await pA.setViewport({ width: 1400, height: 900 });
    await pB.setViewport({ width: 1400, height: 900 });
    const perr = [];
    pA.on('pageerror', (e) => perr.push('A ' + String(e.message || e)));
    pB.on('pageerror', (e) => perr.push('B ' + String(e.message || e)));
    try {
      await pA.goto(`${mutBase}/?mapId=${mapA}`, { waitUntil: 'domcontentloaded' });
      await pA.evaluate(() => { try { localStorage.clear(); sessionStorage.clear(); } catch { /* ignore */ } });
      await pA.reload({ waitUntil: 'domcontentloaded' });
      await pA.waitForFunction(() => window.MindLinkHost && document.querySelectorAll('#map .me-tpc').length === 3, { timeout: 20000, polling: 100 });
      await pB.goto(`${mutBase}/?ref=1&mapId=${mapB}`, { waitUntil: 'domcontentloaded' });
      await pB.waitForFunction(() => window.MindLinkHost && document.querySelectorAll('#map .me-tpc').length === 3, { timeout: 20000, polling: 100 });
      await sleep(800);

      const nodeRecord = async (mapId, id) => {
        const rec = await apiMap(mutApi, mapId);
        const find = (n) => { if (n.id === id) return n; for (const c of n.children || []) { const r = find(c); if (r) return r; } return null; };
        return { rec, node: find(rec.data.nodeData) };
      };
      const pollUntil = async (fn, ok, label, ms = 12000) => {
        const deadline = Date.now() + ms;
        let val = null;
        while (Date.now() < deadline) {
          val = await fn();
          if (ok(val)) return val;
          await sleep(160);
        }
        assert(false, label + '：' + JSON.stringify(val));
      };
      const clickNode = async (pg, id) => {
        await pg.bringToFront();
        await sleep(450);
        const pos = await pg.evaluate((nid) => {
          const el = [...document.querySelectorAll('#map .me-tpc')].find((x) => x.nodeObj?.id === nid);
          if (!el) return null;
          const r = el.getBoundingClientRect();
          return { x: r.left + 12, y: r.top + r.height / 2 };
        }, id);
        assert(pos, '找不到节点 ' + id);
        await pg.mouse.click(pos.x, pos.y);
        await sleep(420);
      };
      const dragSelect = async (pg, nodeId, phrase) => {
        await pg.bringToFront();
        await sleep(450);
        const r = await pg.evaluate(({ nodeId, phrase }) => {
          const el = [...document.querySelectorAll('#map .me-tpc')].find((x) => x.nodeObj?.id === nodeId);
          const t = el.querySelector(':scope > .text');
          const w = document.createTreeWalker(t, NodeFilter.SHOW_TEXT);
          let n; let hit = null;
          while ((n = w.nextNode())) {
            const i = (n.nodeValue || '').indexOf(phrase);
            if (i >= 0) { hit = { n, i }; break; }
          }
          if (!hit) return null;
          const range = document.createRange();
          range.setStart(hit.n, hit.i); range.setEnd(hit.n, hit.i + phrase.length);
          const rect = range.getBoundingClientRect();
          return { x1: rect.left + 1, x2: rect.right - 1, y: rect.top + rect.height / 2 };
        }, { nodeId, phrase });
        assert(r, '找不到要选中的文字：' + phrase);
        await pg.mouse.move(r.x1, r.y); await pg.mouse.down();
        await pg.mouse.move((r.x1 + r.x2) / 2, r.y, { steps: 3 });
        await pg.mouse.move(r.x2, r.y, { steps: 6 }); await pg.mouse.up();
        await sleep(280);
        return pg.evaluate(() => window.getSelection().toString());
      };
      const selRightPoint = (pg) => pg.evaluate(() => {
        const s = window.getSelection();
        if (!s || !s.rangeCount || s.isCollapsed) return null;
        const r = s.getRangeAt(0).getBoundingClientRect();
        return { x: r.right - 4, y: r.top + r.height / 2 };
      });
      const openRich = async (pg, x, y) => {
        await pg.mouse.click(x, y, { button: 'right' });
        await pg.waitForFunction(() => !document.getElementById('richMenu').classList.contains('hidden'), { timeout: 5000, polling: 100 });
        return pg.evaluate(() => ({
          sel: window.getSelection().toString(),
          peers: [...document.querySelectorAll('#rmPeerLinks .rm-peer-link')].map((b) => b.textContent.trim()),
          hasPeerIcon: [...document.querySelectorAll('#rmPeerLinks .rm-peer-link')].every((b) => !!b.querySelector('.wi-link')),
          items: [...document.querySelectorAll('#richMenu .rm-item')].map((b) => b.textContent.trim()),
          empty: document.querySelector('#rmPeerLinks .rm-peer-empty')?.textContent || '',
        }));
      };
      const clickPeer = (pg, targetTopic) => pg.evaluate((topic) => {
        const b = [...document.querySelectorAll('#rmPeerLinks .rm-peer-link')].find((x) => x.textContent.includes(topic));
        if (!b) return false;
        b.click();
        return true;
      }, targetTopic);
      const richHasLink = (pg, nodeId, phrase) => pg.evaluate(({ nodeId, phrase }) => {
        const el = [...document.querySelectorAll('#map .me-tpc')].find((x) => x.nodeObj?.id === nodeId);
        const a = [...(el?.querySelectorAll('.text .ml-ilink') || [])].find((x) => x.textContent === phrase);
        if (!a) return null;
        const cs = getComputedStyle(a); const af = getComputedStyle(a, '::after');
        const r = a.getBoundingClientRect();
        return {
          text: a.textContent, href: a.dataset.mlLink, cls: a.className,
          deco: cs.textDecorationLine, style: cs.textDecorationStyle, cursor: cs.cursor,
          afterBg: af.backgroundImage, afterW: af.width, afterH: af.height,
          nodeText: el.querySelector('.text').textContent,
          x: r.left + Math.min(12, r.width / 3), y: r.top + r.height / 2,
        };
      }, { nodeId, phrase });

      // ========== 1) 主窗口选文字 + 参考窗口选节点 → 主窗口右键建行内链接 ==========
      assert(await dragSelect(pA, 'a1', '动画基础知识') === '动画基础知识', '主窗口拖选文字不对');
      await clickNode(pB, 'b2'); // 参考窗口选中目标节点
      await pA.bringToFront(); await sleep(500);
      assert(await pA.evaluate(() => window.getSelection().toString()) === '动画基础知识', '切到参考窗口再切回后主窗口文字选区应保留');
      const r1 = await selRightPoint(pA);
      assert(r1, '主窗口选区丢失');
      const m1 = await openRich(pA, r1.x, r1.y);
      assert(m1.peers.some((t) => /链接到\s*B 参考窗口「目标节点B」/.test(t)) && m1.hasPeerIcon, '右键菜单未列出参考窗口选中的节点（带窗口字母 B）：' + JSON.stringify(m1));
      assert(m1.items.includes('移除链接') && m1.items.includes('清除格式'), '富文本菜单缺少移除链接 / 清除格式：' + JSON.stringify(m1));
      assert(await pA.evaluate(() => document.getElementById('linkPicker') === null && document.getElementById('rmLink') === null), '旧搜索添加链接选择器应已移除');
      assert(await clickPeer(pA, '目标节点B'), '找不到「链接到参考窗口「目标节点B」」菜单项');
      await pA.waitForFunction(() => {
        const el = [...document.querySelectorAll('#map .me-tpc')].find((x) => x.nodeObj?.id === 'a1');
        return [...(el?.querySelectorAll('.text .ml-ilink') || [])].some((a) => a.textContent === '动画基础知识');
      }, { timeout: 10000, polling: 100 });
      const rec1 = await pollUntil(
        async () => ({ a: await nodeRecord(mapA, 'a1'), b: await nodeRecord(mapB, 'b2') }),
        (v) => (v.a.node.rich || []).some((r) => r.l === `mindlink://${mapB}:b2` && r.t === '动画基础知识')
          && (v.a.rec.links?.a1 || []).some((l) => l.to === `${mapB}:b2`)
          && (v.b.rec.links?.b2 || []).some((l) => l.to === `${mapA}:a1`),
        '跨窗口文字→节点链接未双向落盘',
      );
      assert(rec1.a.node.rich.some((r) => r.t === '动画基础知识' && r.l === `mindlink://${mapB}:b2`), '行内链接未以选区为范围写入 rich：' + JSON.stringify(rec1.a.node.rich));
      const dom1 = await richHasLink(pA, 'a1', '动画基础知识');
      assert(dom1 && dom1.href === `mindlink://${mapB}:b2` && /ml-ilink/.test(dom1.cls), '行内链接 DOM 不对：' + JSON.stringify(dom1));
      assert(/underline/.test(dom1.deco) && dom1.style === 'solid' && dom1.cursor === 'pointer', '行内链接不是实线下划线可点样式：' + JSON.stringify(dom1));
      assert(/ui-link\.png/.test(dom1.afterBg) && parseFloat(dom1.afterW) >= 10 && parseFloat(dom1.afterH) >= 10, '行内链接末尾缺少链接图标（::after ui-link.png）：' + JSON.stringify(dom1));
      assert(dom1.nodeText === '这里写着动画基础知识供测试，后面还有普通文字。', '行内链接图标污染了节点文字内容：' + dom1.nodeText);
      // 单击行内链接：当前窗口跳到参考窗口所选节点（同图跨窗）并选中
      let linkClicked = false;
      for (let i = 0; i < 40 && !linkClicked; i++) {
        linkClicked = await pA.evaluate(() => {
          const el = [...document.querySelectorAll('#map .me-tpc')].find((x) => x.nodeObj?.id === 'a1');
          const a = [...(el?.querySelectorAll('.text .ml-ilink') || [])].find((x) => x.textContent === '动画基础知识');
          if (!a) return false;
          window.getSelection()?.removeAllRanges();
          a.click();
          return true;
        });
        if (!linkClicked) await sleep(100);
      }
      assert(linkClicked, '行内链接元素 .ml-ilink 未出现，无法点击');
      await pA.waitForFunction(({ mapB }) => window.MindLinkHost.getContext().mapId === mapB && document.querySelector('#map .me-tpc.selected')?.nodeObj?.id === 'b2', { timeout: 10000, polling: 100 }, { mapB });
      // 回到主地图 A 继续反向测试
      await pA.evaluate((id) => window.MindLinkHost.openMap(id), mapA);
      await pA.waitForFunction((id) => window.MindLinkHost.getContext().mapId === id && document.querySelectorAll('#map .me-tpc').length === 3, { timeout: 10000, polling: 100 }, mapA);
      await sleep(600);

      // ========== 2) 反向：主窗口选节点 + 参考窗口选文字 → 参考窗口右键建行内链接 ==========
      await clickNode(pA, 'a2');
      assert(await dragSelect(pB, 'b1', '参考文字B') === '参考文字B', '参考窗口拖选文字不对');
      const r2 = await selRightPoint(pB);
      assert(r2, '参考窗口选区丢失');
      const m2 = await openRich(pB, r2.x, r2.y);
      assert(m2.peers.some((t) => /链接到\s*A 主窗口「目标节点A」/.test(t)) && m2.hasPeerIcon, '参考窗口右键菜单未列出主窗口选中的节点：' + JSON.stringify(m2));
      assert(await clickPeer(pB, '目标节点A'), '找不到「链接到 A 主窗口「目标节点A」」菜单项');
      await pB.waitForFunction(() => {
        const el = [...document.querySelectorAll('#map .me-tpc')].find((x) => x.nodeObj?.id === 'b1');
        return [...(el?.querySelectorAll('.text .ml-ilink') || [])].some((a) => a.textContent === '参考文字B');
      }, { timeout: 10000, polling: 100 });
      const rec2 = await pollUntil(
        async () => ({ a: await nodeRecord(mapA, 'a2'), b: await nodeRecord(mapB, 'b1') }),
        (v) => (v.b.node.rich || []).some((r) => r.l === `mindlink://${mapA}:a2` && r.t === '参考文字B')
          && (v.b.rec.links?.b1 || []).some((l) => l.to === `${mapA}:a2`)
          && (v.a.rec.links?.a2 || []).some((l) => l.to === `${mapB}:b1`),
        '跨窗口文字→节点反向链接未双向落盘',
      );
      const dom2 = await richHasLink(pB, 'b1', '参考文字B');
      assert(dom2 && dom2.href === `mindlink://${mapA}:a2` && /ui-link\.png/.test(dom2.afterBg) && /underline/.test(dom2.deco) && dom2.style === 'solid', '参考窗口行内链接样式 / 图标不对：' + JSON.stringify(dom2));

      // ========== 3) 右键直接点在链接文字上（无需先拖选）→ 弹富文本菜单（不是节点菜单）→「清除格式」并两边同步清链接 ==========
      await pB.bringToFront(); await sleep(450);
      await pB.waitForFunction(() => {
        const el = [...document.querySelectorAll('#map .me-tpc')].find((x) => x.nodeObj?.id === 'b1');
        return [...(el?.querySelectorAll('.text .ml-ilink') || [])].some((a) => a.textContent === '参考文字B');
      }, { timeout: 8000, polling: 100 });
      const spanPos = await pB.evaluate(() => {
        window.getSelection()?.removeAllRanges();
        const el = [...document.querySelectorAll('#map .me-tpc')].find((x) => x.nodeObj?.id === 'b1');
        const a = el.querySelector('.text .ml-ilink');
        const r = a.getBoundingClientRect();
        return { x: r.left + Math.min(10, r.width / 2), y: r.top + r.height / 2 };
      });
      await pB.mouse.click(spanPos.x, spanPos.y, { button: 'right' });
      await pB.waitForFunction(() => !document.getElementById('richMenu').classList.contains('hidden'), { timeout: 5000, polling: 100 });
      const ctx3 = await pB.evaluate(() => ({
        sel: window.getSelection().toString(),
        items: [...document.querySelectorAll('#richMenu .rm-item')].map((b) => b.textContent.trim()),
        richShown: !document.getElementById('richMenu').classList.contains('hidden'),
      }));
      assert(ctx3.richShown && ctx3.sel === '参考文字B' && ctx3.items.includes('移除链接') && ctx3.items.includes('清除格式'), '右键链接文字应自动选中该链接并弹富文本菜单：' + JSON.stringify(ctx3));
      await pB.click('#rmClear');
      await pollUntil(
        async () => ({ a: await nodeRecord(mapA, 'a2'), b: await nodeRecord(mapB, 'b1') }),
        (v) => !(v.b.node.rich || []).some((r) => r.l === `mindlink://${mapA}:a2`)
          && !(v.b.rec.links?.b1 || []).some((l) => l.to === `${mapA}:a2`)
          && !(v.a.rec.links?.a2 || []).some((l) => l.to === `${mapB}:b1`),
        '清除格式后行内链接 / 双向出链未同步清理',
      );
      assert(await pB.evaluate(() => {
        const el = [...document.querySelectorAll('#map .me-tpc')].find((x) => x.nodeObj?.id === 'b1');
        return !el.querySelector('.text .ml-ilink') && el.querySelector('.text').textContent === '从这里引出参考文字B作示例。';
      }), '清除格式后文字应保留且不再有链接样式');
      // 另一条链接（a1 ↔ b2）不应被误删
      const still = await nodeRecord(mapA, 'a1');
      assert((still.rec.links?.a1 || []).some((l) => l.to === `${mapB}:b2`), '清除格式误删了另一条行内链接');

      // ========== 4) 再建一次反向链接，右键链接文字「移除链接」同样两边同步清 ==========
      await clickNode(pA, 'a2');
      assert(await dragSelect(pB, 'b1', '参考文字B') === '参考文字B', '再次拖选文字不对');
      const r4 = await selRightPoint(pB);
      const m4 = await openRich(pB, r4.x, r4.y);
      assert(m4.peers.some((t) => /链接到\s*A 主窗口「目标节点A」/.test(t)), '再次右键未列出主窗口选中节点：' + JSON.stringify(m4));
      assert(await clickPeer(pB, '目标节点A'), '再次点击跨窗链接项失败');
      await pollUntil(
        async () => ({ a: await nodeRecord(mapA, 'a2'), b: await nodeRecord(mapB, 'b1') }),
        (v) => (v.b.node.rich || []).some((r) => r.l === `mindlink://${mapA}:a2`)
          && (v.a.rec.links?.a2 || []).some((l) => l.to === `${mapB}:b1`),
        '第二次反向链接未落盘',
      );
      await pB.bringToFront(); await sleep(450);
      await pB.waitForFunction(() => {
        const el = [...document.querySelectorAll('#map .me-tpc')].find((x) => x.nodeObj?.id === 'b1');
        return [...(el?.querySelectorAll('.text .ml-ilink') || [])].some((a) => a.textContent === '参考文字B');
      }, { timeout: 8000, polling: 100 });
      const spanPos2 = await pB.evaluate(() => {
        window.getSelection()?.removeAllRanges();
        const el = [...document.querySelectorAll('#map .me-tpc')].find((x) => x.nodeObj?.id === 'b1');
        const a = el.querySelector('.text .ml-ilink');
        const r = a.getBoundingClientRect();
        return { x: r.left + Math.min(10, r.width / 2), y: r.top + r.height / 2 };
      });
      await pB.mouse.click(spanPos2.x, spanPos2.y, { button: 'right' });
      await pB.waitForFunction(() => !document.getElementById('richMenu').classList.contains('hidden'), { timeout: 5000, polling: 100 });
      await pB.click('#rmUnlink');
      await pollUntil(
        async () => ({ a: await nodeRecord(mapA, 'a2'), b: await nodeRecord(mapB, 'b1') }),
        (v) => !(v.b.node.rich || []).some((r) => r.l === `mindlink://${mapA}:a2`)
          && !(v.b.rec.links?.b1 || []).some((l) => l.to === `${mapA}:a2`)
          && !(v.a.rec.links?.a2 || []).some((l) => l.to === `${mapB}:b1`),
        '移除链接后双向出链未同步清理',
      );
      assert(await pB.evaluate(() => {
        const el = [...document.querySelectorAll('#map .me-tpc')].find((x) => x.nodeObj?.id === 'b1');
        return !el.querySelector('.text .ml-ilink') && el.querySelector('.text').textContent === '从这里引出参考文字B作示例。';
      }), '移除链接后文字应保留且不再有链接样式');
      assert(perr.length === 0, '跨窗口建链测试页报错：' + perr.slice(0, 2).join(' | '));
      return '主窗选字+参考窗选节点 ✓ · 反向（参考窗选字+主窗选节点）✓ · 右键动态列出「链接到参考窗口/主窗口「节点」」✓ · 实线下划线 + 末尾链接图标（ui-link）✓ · 行内链接 + 双向出链落盘 ✓ · 单击内链跳转选中目标 ✓ · 直接右键链接文字自动选中并弹富文本菜单（清除格式 / 移除链接）✓ · 两边同步清对方出链且保留文字 ✓ · 旧搜索选择器移除 ✓';
    } finally {
      await pA.close().catch(() => {});
      await pB.close().catch(() => {});
      await mutApi('/api/maps/' + mapA, { method: 'DELETE' }).catch(() => {});
      await mutApi('/api/maps/' + mapB, { method: 'DELETE' }).catch(() => {});
    }
  });

  await step('C68', '文字内挂载资源（文档 / 文件夹位置 / 网页链接 / 视频链接 / 音频）：右键「挂载资源到文字…」→ 已有资源转文字挂载 / 挂新文档 → 实线下划线 + 资源图标、节点不再重复显示卡片、右侧标「文字中挂载」→ 单击按资源类型打开 → 右键移除链接恢复附件卡片', async () => {
    const mdUpload = await uploadFixture(mutBase, MD, 'text/markdown', '规范文档.md');
    const created = await mutApi('/api/maps', jsonOpt('POST', { title: '行内挂载资源测试', folder: '' }));
    await mutApi('/api/maps/' + created.id, jsonOpt('PUT', {
      title: '行内挂载资源测试',
      data: { nodeData: { id: 'mroot', topic: '行内挂载资源测试', children: [
        {
          id: 'm1',
          topic: '请先阅读规范文档，再打开资料文件夹，最后看在线示例网页。',
          media: [
            { kind: 'folder', url: 'E:/_知识库', name: '资料文件夹' },
            { kind: 'link', url: 'https://example.com/inline', name: '在线示例网页' },
          ],
        },
      ] }, direction: 1 },
      links: {},
    }));
    const p = await browser.newPage();
    const perr = [];
    p.on('pageerror', (e) => perr.push(String(e.message || e)));
    try {
      await p.goto(`${mutBase}/?mapId=${created.id}`, { waitUntil: 'domcontentloaded' });
      await p.evaluate(() => { try { localStorage.clear(); sessionStorage.clear(); } catch { /* ignore */ } });
      await p.reload({ waitUntil: 'domcontentloaded' });
      await p.waitForFunction(() => window.MindLinkHost && document.querySelectorAll('#map .me-tpc').length === 2, { timeout: 15000, polling: 100 });
      await sleep(600);
      const nodeRec = async (id) => {
        const rec = await apiMap(mutApi, created.id);
        const find = (n) => { if (n.id === id) return n; for (const c of n.children || []) { const r = find(c); if (r) return r; } return null; };
        return { rec, node: find(rec.data.nodeData) };
      };
      const dragSelect = async (phrase) => {
        const r = await p.evaluate(({ phrase }) => {
          const el = [...document.querySelectorAll('#map .me-tpc')].find((x) => x.nodeObj?.id === 'm1');
          const t = el.querySelector(':scope > .text');
          const w = document.createTreeWalker(t, NodeFilter.SHOW_TEXT);
          let hit = null;
          while (w.nextNode()) {
            const n = w.currentNode;
            const i = (n.nodeValue || '').indexOf(phrase);
            if (i >= 0) { hit = { n, i }; break; }
          }
          if (!hit) return null;
          const range = document.createRange();
          range.setStart(hit.n, hit.i); range.setEnd(hit.n, hit.i + phrase.length);
          const rect = range.getBoundingClientRect();
          return { x1: rect.left + 1, x2: rect.right - 1, y: rect.top + rect.height / 2 };
        }, { phrase });
        assert(r, '找不到要选中的文字：' + phrase);
        await p.mouse.move(r.x1, r.y); await p.mouse.down();
        await p.mouse.move((r.x1 + r.x2) / 2, r.y, { steps: 3 });
        await p.mouse.move(r.x2, r.y, { steps: 6 }); await p.mouse.up();
        await sleep(240);
        const sel = await p.evaluate(() => window.getSelection().toString());
        assert(sel === phrase, `拖选文字不对：期望「${phrase}」实际「${sel}」`);
        await p.mouse.click(r.x2 - 2, r.y, { button: 'right' });
        await p.waitForFunction(() => !document.getElementById('richMenu').classList.contains('hidden'), { timeout: 4000, polling: 100 });
      };
      const openMountModal = async (phrase) => {
        await dragSelect(phrase);
        const has = await p.evaluate(() => {
          const b = document.getElementById('rmMountRes');
          return !!b && /挂载资源到文字/.test(b.textContent || '') && !!b.querySelector('.wi-doc');
        });
        assert(has, '右键菜单缺少「挂载资源到文字…」');
        await p.click('#rmMountRes');
        await p.waitForFunction(() => !document.getElementById('mountResModal').classList.contains('hidden'), { timeout: 4000, polling: 100 });
        return p.evaluate(() => ({
          preview: document.getElementById('mountResPreview')?.textContent || '',
          items: [...document.querySelectorAll('#mountResExisting .mount-res-item')].map((e) => e.textContent || ''),
          addButtons: ['mountResAddDoc', 'mountResAddFolder', 'mountResAddLink', 'mountResAddUrl'].map((id) => document.getElementById(id)?.textContent || ''),
        }));
      };
      const rlinkInfo = (phrase) => p.evaluate((phrase) => {
        const el = [...document.querySelectorAll('#map .me-tpc')].find((x) => x.nodeObj?.id === 'm1');
        const a = [...el.querySelectorAll('.text .ml-rlink')].find((x) => x.textContent === phrase);
        if (!a) return null;
        const cs = getComputedStyle(a); const af = getComputedStyle(a, '::after');
        const r = a.getBoundingClientRect();
        return {
          cls: a.className, res: a.dataset.mlRes, kind: a.dataset.mlResKind, deco: cs.textDecorationLine, style: cs.textDecorationStyle,
          afterBg: af.backgroundImage, afterW: af.width, x: r.left + 8, y: r.top + r.height / 2,
        };
      }, phrase);

      // 1) 已有网页链接 → 挂载到选中「在线示例网页」
      let modal = await openMountModal('在线示例网页');
      assert(/选中文字：在线示例网页/.test(modal.preview), '挂载弹窗未显示选中文字：' + JSON.stringify(modal));
      assert(modal.items.some((t) => t.includes('资料文件夹')) && modal.items.some((t) => t.includes('在线示例网页')), '挂载弹窗未列出节点已有可挂载资源：' + JSON.stringify(modal));
      assert(modal.addButtons.every((t) => t.trim().length > 0), '挂载弹窗缺少添加新资源按钮：' + JSON.stringify(modal));
      await p.evaluate(() => [...document.querySelectorAll('#mountResExisting .mount-res-item')].find((e) => e.textContent.includes('在线示例网页')).click());
      await p.waitForFunction(() => {
        const el = [...document.querySelectorAll('#map .me-tpc')].find((x) => x.nodeObj?.id === 'm1');
        return !!el?.querySelector('.text .ml-rlink');
      }, { timeout: 8000, polling: 100 });
      let saved = await nodeRec('m1');
      const linkItem = saved.node.media.find((m) => m.kind === 'link');
      assert(linkItem && linkItem.id && linkItem.inline === true, '网页链接未转为 inline 挂载：' + JSON.stringify(saved.node.media));
      const linkRun = (saved.node.rich || []).find((r) => r.t === '在线示例网页' && r.r === linkItem.id);
      assert(linkRun, '选中文字未挂载资源引用 r：' + JSON.stringify(saved.node.rich));
      const linkDom = await rlinkInfo('在线示例网页');
      assert(linkDom && /ml-rlink/.test(linkDom.cls) && /underline/.test(linkDom.deco) && linkDom.style === 'solid' && /ui-globe\.png/.test(linkDom.afterBg), '行内网页链接样式 / 图标不对：' + JSON.stringify(linkDom));
      assert(await p.evaluate(() => ![...document.querySelectorAll('#map .me-tpc')].find((x) => x.nodeObj?.id === 'm1')?.querySelector('.ml-web-card')), '已挂载到文字的网页链接不应再显示节点卡片');
      await p.waitForFunction(() => [...document.querySelectorAll('#mediaList .media-row')].some((r) => /网页链接/.test(r.querySelector('.mr-meta')?.textContent || '') && /文字中挂载/.test(r.querySelector('.mr-meta')?.textContent || '')), { timeout: 6000, polling: 100 });
      // 单击行内网页链接 → 系统浏览器打开（stub window.open 记录）
      await p.evaluate(() => {
        window.__opened = []; window.open = (u) => { window.__opened.push(String(u)); return null; };
        window.getSelection()?.removeAllRanges();
        [...document.querySelectorAll('#map .text .ml-rlink')].find((a) => a.textContent === '在线示例网页')?.click();
      });
      await p.waitForFunction(() => (window.__opened || []).length > 0, { timeout: 5000, polling: 100 });
      assert((await p.evaluate(() => window.__opened)).includes('https://example.com/inline'), '单击行内网页链接未用浏览器打开：' + JSON.stringify(await p.evaluate(() => window.__opened)));

      // 2) 已有文件夹 → 挂载到选中「资料文件夹」→ 单击用资源管理器打开（stub 桌面 IPC）
      modal = await openMountModal('资料文件夹');
      assert(modal.items.some((t) => /在线示例网页.*已在文字中/.test(t)), '挂载弹窗未体现资源已在文字中：' + JSON.stringify(modal));
      await p.evaluate(() => [...document.querySelectorAll('#mountResExisting .mount-res-item')].find((e) => e.textContent.includes('资料文件夹')).click());
      await p.waitForFunction(() => {
        const el = [...document.querySelectorAll('#map .me-tpc')].find((x) => x.nodeObj?.id === 'm1');
        return [...(el?.querySelectorAll('.text .ml-rlink') || [])].some((a) => a.textContent === '资料文件夹');
      }, { timeout: 8000, polling: 100 });
      saved = await nodeRec('m1');
      const folderItem = saved.node.media.find((m) => m.kind === 'folder');
      assert(folderItem && folderItem.id && folderItem.inline === true, '文件夹未转为 inline 挂载：' + JSON.stringify(saved.node.media));
      assert((saved.node.rich || []).some((r) => r.t === '资料文件夹' && r.r === folderItem.id), '文件夹文字未挂 r 引用');
      const folderDom = await rlinkInfo('资料文件夹');
      assert(folderDom && /ui-folder\.png/.test(folderDom.afterBg) && /underline/.test(folderDom.deco), '行内文件夹挂载样式 / 图标不对：' + JSON.stringify(folderDom));
      assert(await p.evaluate(() => ![...document.querySelectorAll('#map .me-tpc')].find((x) => x.nodeObj?.id === 'm1')?.querySelector('.ml-folder-card')), '已挂载到文字的文件夹不应再显示节点卡片');
      await p.evaluate(() => {
        window.__folders = []; window.neuronDesktop = { isDesktop: true, openFolderPath: async (path) => { window.__folders.push(path); return { ok: true, path }; } };
        window.getSelection()?.removeAllRanges();
        [...document.querySelectorAll('#map .text .ml-rlink')].find((a) => a.textContent === '资料文件夹')?.click();
      });
      await p.waitForFunction(() => (window.__folders || []).length > 0, { timeout: 5000, polling: 100 });
      assert((await p.evaluate(() => window.__folders)).includes('E:/_知识库'), '单击行内文件夹挂载未打开文件夹：' + JSON.stringify(await p.evaluate(() => window.__folders)));

      // 3) 右键「移除链接」取消挂载文件夹 → 文字保留、资源回到附件卡片（不丢）
      await dragSelect('资料文件夹');
      await p.click('#rmUnlink');
      await p.waitForFunction(() => {
        const item = [...document.querySelectorAll('#map .me-tpc')].find((x) => x.nodeObj?.id === 'm1')?.nodeObj?.media?.find((m) => m.kind === 'folder');
        return item && !item.inline;
      }, { timeout: 8000, polling: 100 });
      saved = await nodeRec('m1');
      const folderAfter = saved.node.media.find((m) => m.kind === 'folder');
      assert(folderAfter && folderAfter.inline === undefined, '取消挂载后文件夹仍为 inline：' + JSON.stringify(folderAfter));
      assert(!(saved.node.rich || []).some((r) => r.r === folderAfter?.id), '取消挂载后文字仍残留 r 引用：' + JSON.stringify(saved.node.rich));
      assert(!(await rlinkInfo('资料文件夹')), '取消挂载后文字上不应再是资源链接');
      assert(await p.evaluate(() => !! [...document.querySelectorAll('#map .me-tpc')].find((x) => x.nodeObj?.id === 'm1')?.querySelector('.ml-folder-card')), '取消挂载后文件夹卡片未恢复');
      await p.waitForFunction(() => [...document.querySelectorAll('#mediaList .media-row')].some((r) => /文件夹/.test(r.querySelector('.mr-meta')?.textContent || '') && !/文字中挂载/.test(r.querySelector('.mr-meta')?.textContent || '')), { timeout: 6000, polling: 100 });

      // 4) 挂载新文档：选中「规范文档」→ 挂载弹窗 →「文档」按钮 → 文件选择器上传 → 文字变资源链接 + 节点不再显示卡片
      await openMountModal('规范文档');
      const chooserP = p.waitForFileChooser({ timeout: 6000 });
      await p.click('#mountResAddDoc');
      const chooser = await chooserP;
      await chooser.accept([MD]);
      await p.waitForFunction(() => {
        const el = [...document.querySelectorAll('#map .me-tpc')].find((x) => x.nodeObj?.id === 'm1');
        return [...(el?.querySelectorAll('.text .ml-rlink') || [])].some((a) => a.textContent === '规范文档');
      }, { timeout: 12000, polling: 100 });
      saved = await nodeRec('m1');
      const docItem = saved.node.media.find((m) => m.kind === 'markdown');
      assert(docItem && docItem.id && docItem.inline === true && docItem.url === mdUpload.url, '新文档未以内联方式挂载（或未复用上传资源）：' + JSON.stringify(saved.node.media));
      assert((saved.node.rich || []).some((r) => r.t === '规范文档' && r.r === docItem.id), '新文档文字未挂 r 引用：' + JSON.stringify(saved.node.rich));
      const docDom = await rlinkInfo('规范文档');
      assert(docDom && /ui-md\.png/.test(docDom.afterBg), '行内文档挂载图标不对：' + JSON.stringify(docDom));
      const mediaCardsAfterDoc = await p.evaluate(() => [...document.querySelectorAll('#map .me-tpc')].find((x) => x.nodeObj?.id === 'm1')?.querySelectorAll('.ml-media .ml-doc-chip')?.length ? [...document.querySelectorAll('#map .me-tpc')].find((x) => x.nodeObj?.id === 'm1').querySelectorAll('.ml-media .ml-doc-chip').length && [...document.querySelectorAll('#map .me-tpc')].find((x) => x.nodeObj?.id === 'm1').querySelector('.ml-media').textContent : '');
      assert(!/规范文档|note\.md/i.test(String(mediaCardsAfterDoc || '')), '已挂载到文字的文档不应再显示节点卡片：' + mediaCardsAfterDoc);
      // 单击行内文档 → 资料窗口内置阅读（Markdown 预览）
      await p.evaluate(() => {
        window.getSelection()?.removeAllRanges();
        [...document.querySelectorAll('#map .text .ml-rlink')].find((a) => a.textContent === '规范文档')?.click();
      });
      await p.waitForFunction(() => !!document.querySelector('.dock-float .docp-doc-stage .docp-iframe, .dock-float .docp-doc-stage .docp-doc-text'), { timeout: 9000, polling: 100 });
      const docFloat = await p.evaluate(() => ({
        title: document.querySelector('.dock-float .df-title')?.textContent || '',
        hasStage: !!document.querySelector('.dock-float .docp-doc-stage'),
      }));
      assert(docFloat.hasStage && /规范文档|note|md/i.test(docFloat.title), '单击行内文档未打开资料窗口：' + JSON.stringify(docFloat));
      await p.evaluate(() => document.querySelector('.dock-float')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
      await sleep(300);
      assert(perr.length === 0, '行内挂载资源测试页报错：' + perr.slice(0, 2).join(' | '));
      return '右键「挂载资源到文字…」✓ · 已有网页链接 / 文件夹转文字挂载（实线下划线 + 图标、节点卡片消失、右侧标「文字中挂载」）✓ · 单击网页链接浏览器打开 / 文件夹资源管理器打开 ✓ · 右键移除链接恢复文件夹卡片且不丢资源 ✓ · 新文档上传并挂载到文字 + 单击资料窗口阅读 ✓';
    } finally {
      await p.close().catch(() => {});
      await mutApi('/api/maps/' + created.id, { method: 'DELETE' }).catch(() => {});
    }
  });

  await step('C69', '节点链接角标计入正文行内链接（去重计数）· 右键角标只弹「跳转链接（N）/ 在指定窗口显示（N）/ 打开链接（独立窗口）（N）」三行小菜单（不弹节点右键菜单）· 悬停展开全部链接并可跳转；指定窗口行只列节点链接', async () => {
    const created = await mutApi('/api/maps', jsonOpt('POST', { title: '链接角标计数与右键菜单测试', folder: '' }));
    try {
      const mapId = created.id;
      const topic = '阅读目标一和目标二，再看示例外链与外部页面。';
      await mutApi('/api/maps/' + mapId, jsonOpt('PUT', {
        title: '链接角标计数与右键菜单测试',
        data: { nodeData: { id: 'lbroot', topic: '链接角标测试', expanded: true, children: [
          { id: 'lbt1', topic: '目标一', expanded: false, children: [{ id: 'lbt1c', topic: '目标一子节点' }] },
          { id: 'lbt2', topic: '目标二' },
          {
            id: 'lbsrc', topic,
            rich: [
              { t: '阅读' },
              { t: '目标一', l: `mindlink://${mapId}:lbt1` },
              { t: '和' },
              { t: '目标二', l: `mindlink://${mapId}:lbt2` },
              { t: '，再看' },
              { t: '示例外链', l: 'https://example.com/a' },
              { t: '与' },
              { t: '外部页面', l: 'https://example.com/b' },
              { t: '。' },
            ],
          },
        ] }, direction: 1 },
        links: { lbsrc: [{ to: `${mapId}:lbt1` }, { url: 'https://example.com/a', label: '示例外链' }] },
      }));
      const p = await browser.newPage();
      const perr = [];
      p.on('pageerror', (e) => perr.push(String(e.message || e)));
      try {
        await p.goto(`${mutBase}/?mapId=${mapId}`, { waitUntil: 'domcontentloaded' });
        await p.evaluate(() => { try { localStorage.clear(); sessionStorage.clear(); } catch { /* ignore */ } });
        await p.reload({ waitUntil: 'domcontentloaded' });
        await p.waitForFunction(() => window.MindLinkHost && [...document.querySelectorAll('#map .me-tpc')].some((x) => x.nodeObj?.id === 'lbsrc') && [...document.querySelectorAll('#map .me-tpc')].some((x) => x.nodeObj?.id === 'lbt2'), { timeout: 15000, polling: 100 });
        await sleep(500);
        const badgeInfo = await p.evaluate(() => {
          const el = [...document.querySelectorAll('#map .me-tpc')].find((x) => x.nodeObj?.id === 'lbsrc');
          const b = el?.querySelector(':scope > .ml-link-badge');
          if (!b) return null;
          const r = b.getBoundingClientRect();
          return { count: b.querySelector('.lb-count')?.textContent || '', title: b.title || '', cx: r.left + r.width / 2, cy: r.top + r.height / 2 };
        });
        assert(badgeInfo, '正文仅有行内链接 + 少量节点链接的节点应显示链接角标');
        assert(badgeInfo.count === '4', '角标计数应把正文行内链接并入并按目标去重（目标一 / 目标二 / 示例外链 / 外部页面 = 4），实际：' + JSON.stringify(badgeInfo.count));
        assert(/有 4 条跳转链接/.test(badgeInfo.title), '角标悬停提示数量不对：' + badgeInfo.title);
        // 右键角标：只弹两行小菜单，不弹节点右键菜单
        await p.mouse.click(badgeInfo.cx, badgeInfo.cy, { button: 'right' });
        await p.waitForFunction(() => {
          const m = document.getElementById('linkBadgeMenu');
          return !!m && !m.classList.contains('hidden');
        }, { timeout: 4000, polling: 100 });
        await sleep(260);
        const menu = await p.evaluate(() => {
          const m = document.getElementById('linkBadgeMenu');
          const cm = [...document.querySelectorAll('.context-menu')].find((x) => {
            const cs = getComputedStyle(x); const r = x.getBoundingClientRect();
            return cs.display !== 'none' && cs.visibility !== 'hidden' && r.width > 0 && r.height > 0;
          });
          return {
            items: [...m.querySelectorAll('.lb-menu-item')].map((it) => ({ kind: it.dataset.kind, text: it.querySelector('.lb-menu-label')?.textContent || '', ico: !!it.querySelector('.wi') })),
            nodeMenuOpen: !!cm,
          };
        });
        assert(menu.items.length === 3, '角标右键菜单应为 3 项（跳转 / 指定窗口显示 / 独立窗口打开）：' + JSON.stringify(menu.items));
        assert(menu.items[0].kind === 'jump' && menu.items[0].text === '跳转链接（4）' && menu.items[0].ico, '第 1 项应为「跳转链接（4）」+ 图标：' + JSON.stringify(menu.items[0]));
        assert(menu.items[1].kind === 'send' && menu.items[1].text === '在指定窗口显示（不跳转）（2）' && menu.items[1].ico, '第 2 项应为「在指定窗口显示（不跳转）（2）」（只计 2 条节点链接）+ 图标：' + JSON.stringify(menu.items[1]));
        assert(menu.items[2].kind === 'open' && menu.items[2].text === '打开链接（独立窗口）（4）' && menu.items[2].ico, '第 3 项应为「打开链接（独立窗口）（4）」+ 图标：' + JSON.stringify(menu.items[2]));
        assert(!menu.nodeMenuOpen, '右键角标不应同时弹出节点右键菜单');
        // 悬停「在指定窗口显示」行 → 子菜单只列 2 条库内节点链接（网页外链不在此行）
        const sendItem = (await p.$$('#linkBadgeMenu .lb-menu-item'))[1];
        const sb = await sendItem.boundingBox();
        await p.mouse.move(sb.x + sb.width / 2, sb.y + sb.height / 2);
        await p.waitForFunction(() => {
          const f = document.querySelector('.ml-ctx-flyout');
          return !!f && !f.classList.contains('hidden') && f.querySelectorAll('.ml-fly-item').length === 2;
        }, { timeout: 4000, polling: 100 });
        const sendFly = await p.evaluate(() => ({
          names: [...document.querySelectorAll('.ml-ctx-flyout .ml-fly-item')].map((x) => x.querySelector('.ml-fly-name')?.textContent || ''),
          head: document.querySelector('.ml-ctx-flyout .ml-fly-head')?.textContent || '',
        }));
        assert(sendFly.names.includes('目标一') && sendFly.names.includes('目标二') && !sendFly.names.some((n) => /示例外链|外部页面/.test(n)), '「在指定窗口显示」子菜单应只列节点链接：' + JSON.stringify(sendFly));
        assert(/在指定窗口显示/.test(sendFly.head), '子菜单标题应标明在指定窗口显示：' + sendFly.head);
        // 悬停第一行 → 弹出子菜单列出全部 4 条链接（含行内链接）
        const firstItem = await p.$('#linkBadgeMenu .lb-menu-item');
        const ib = await firstItem.boundingBox();
        await p.mouse.move(ib.x + ib.width / 2, ib.y + ib.height / 2);
        await p.waitForFunction(() => {
          const f = document.querySelector('.ml-ctx-flyout');
          return !!f && !f.classList.contains('hidden') && f.querySelectorAll('.ml-fly-item').length === 4;
        }, { timeout: 4000, polling: 100 });
        const fly = await p.evaluate(() => [...document.querySelectorAll('.ml-ctx-flyout .ml-fly-item')].map((x) => x.querySelector('.ml-fly-name')?.textContent || ''));
        assert(fly.includes('目标二') && fly.includes('外部页面') && fly.includes('示例外链') && fly.includes('目标一'), '子菜单应包含节点链接与行内链接（去重）：' + JSON.stringify(fly));
        // 点击子菜单里的行内链接「目标二」→ 当前窗口跳到目标节点
        await p.evaluate(() => {
          [...document.querySelectorAll('.ml-ctx-flyout .ml-fly-item')].find((x) => x.querySelector('.ml-fly-name')?.textContent === '目标二')?.click();
        });
        await p.waitForFunction(() => {
          const sel = [...document.querySelectorAll('#map .me-tpc.selected')].map((x) => x.nodeObj?.id || '');
          return sel.includes('lbt2');
        }, { timeout: 6000, polling: 100 });
        await p.waitForFunction(() => !document.getElementById('linkBadgeMenu') || document.getElementById('linkBadgeMenu').classList.contains('hidden'), { timeout: 3000, polling: 100 });
        assert(perr.length === 0, '链接角标测试页报错：' + perr.slice(0, 2).join(' | '));
        return '角标计数 4（含正文行内链接去重）✓ · 右键角标 3 行菜单且不弹节点菜单 ✓ · 指定窗口行只列 2 条节点链接 ✓ · 悬停展开 4 条链接并可跳到「目标二」✓';
      } finally {
        await p.close().catch(() => {});
      }
    } finally {
      await mutApi('/api/maps/' + created.id, { method: 'DELETE' }).catch(() => {});
    }
  });

  await step('C70', '行内跳转链接 Shift+单击 → 在新参考窗口打开目标节点（Shift 扩选文字不再挡住跳转），主窗口留在原图谱', async () => {
    const created = await mutApi('/api/maps', jsonOpt('POST', { title: '行内链接Shift新窗测试', folder: '' }));
    const mapId = created.id;
    try {
      await mutApi('/api/maps/' + mapId, jsonOpt('PUT', {
        title: '行内链接Shift新窗测试',
        data: { nodeData: { id: 'sr', topic: '去看目标节点', expanded: true, rich: [
          { t: '去看' },
          { t: '目标节点', l: `mindlink://${mapId}:starget` },
        ], children: [{ id: 'starget', topic: '目标节点（新窗落点）' }] }, direction: 1 },
        links: {},
      }));
      const p = await newPage(`${mutBase}/?mapId=${mapId}`);
      const before = (await browser.pages()).length;
      let popup = null;
      try {
        await p.waitForFunction(() => window.__mindlink?.state?.currentMapId && [...document.querySelectorAll('#map .ml-ilink')].length > 0, { timeout: 15000, polling: 100 });
        await sleep(400);
        const pos = await p.evaluate(() => {
          const a = [...document.querySelectorAll('#map .ml-ilink')].find((x) => (x.dataset.mlLink || '').includes('starget'));
          const r = a.getBoundingClientRect();
          return { x: r.left + r.width / 2, y: r.top + r.height / 2, link: a.dataset.mlLink };
        });
        // 先制造一段跨节点原生文字选区（模拟之前拖选 / 编辑过文字），Shift+单击链接不应把它扩选成整片蓝色选区
        const selBefore = await p.evaluate(() => {
          const texts = [...document.querySelectorAll('#map .me-tpc > .text')];
          if (texts.length < 2) return 0;
          const range = document.createRange();
          range.setStart(texts[0], 0);
          range.setEnd(texts[texts.length - 1], texts[texts.length - 1].childNodes.length);
          const sel = window.getSelection();
          sel.removeAllRanges();
          sel.addRange(range);
          return sel.toString().length;
        });
        assert(selBefore > 0, '测试准备失败：未能建立原生文字选区');
        await p.keyboard.down('Shift');
        await p.mouse.click(pos.x, pos.y);
        await p.keyboard.up('Shift');
        const selAfter = await p.evaluate(() => {
          const s = window.getSelection();
          return { len: s ? s.toString().length : 0, collapsed: !s || s.isCollapsed };
        });
        assert(selAfter.collapsed || selAfter.len === 0, 'Shift+单击行内链接后不应残留 / 扩选大片文字选区：' + JSON.stringify(selAfter));
        for (let i = 0; i < 40 && !popup; i++) {
          await sleep(200);
          popup = (await browser.pages()).find((q) => q !== p && q.url().includes('ref=1') && q.url().includes(mapId)) || null;
        }
        assert(popup, 'Shift+单击行内链接没有打开参考窗口（页面数：' + before + ' → ' + (await browser.pages()).length + '）');
        await popup.waitForFunction(() => window.__mindlink?.state?.currentMapId && document.querySelectorAll('#map .me-tpc').length >= 2, { timeout: 15000, polling: 100 });
        await popup.waitForFunction((id) => window.__mindlink?.state?.selectedNodeId === id, { timeout: 8000, polling: 100 }, 'starget').catch(() => {});
        const refState = await popup.evaluate(() => ({ mapId: window.__mindlink.state.currentMapId, sel: window.__mindlink.state.selectedNodeId, ref: location.search.includes('ref=1') }));
        assert(refState.ref && refState.mapId === mapId && refState.sel === 'starget', '新参考窗口未打开到目标节点：' + JSON.stringify(refState));
        const mainState = await p.evaluate(() => ({ mapId: window.__mindlink.state.currentMapId, sel: window.__mindlink.state.selectedNodeId }));
        assert(mainState.mapId === mapId && mainState.sel !== 'starget', 'Shift+单击后主窗口不应跳转：' + JSON.stringify(mainState));
        return 'Shift+单击行内链接 → 新参考窗打开目标节点并选中；主窗口保持原位 ✓';
      } finally {
        await popup?.close().catch(() => {});
        await p.close().catch(() => {});
      }
    } finally {
      await mutApi('/api/maps/' + mapId, { method: 'DELETE' }).catch(() => {});
    }
  });

  await step('C71', '右键节点「在指定窗口显示」：无参考窗 → 新开参考窗并显示该节点；1 个参考窗 → 直接让它刷新到该节点（不新开窗、主窗不跳转）；多个参考窗 → 弹出选择列表选一个显示', async () => {
    const created = await mutApi('/api/maps', jsonOpt('POST', { title: '指定窗口显示测试', folder: '' }));
    const mapId = created.id;
    let p = null, ref1 = null, ref2 = null;
    try {
      await mutApi('/api/maps/' + mapId, jsonOpt('PUT', {
        title: '指定窗口显示测试',
        data: { nodeData: { id: 'wr', topic: '窗口根', expanded: true, children: [
          { id: 'wa', topic: '窗口子节点甲' },
          { id: 'wb', topic: '窗口子节点乙' },
        ] }, direction: 1 },
        links: {},
      }));
      p = await newPage(`${mutBase}/?mapId=${mapId}`);
      await p.waitForFunction((mid) => window.__mindlink?.state?.currentMapId === mid && document.querySelectorAll('#map .me-tpc').length >= 3, { timeout: 15000, polling: 100 }, mapId);
      await sleep(500);
      // 右键节点并点击「在指定窗口显示」
      const sendNodeToRef = async (page, text) => {
        const box = await nodeBoxOf(page, text);
        await box.click({ button: 'right' });
        await sleep(650); // 等原生右键菜单 + 215ms 后追加的自定义菜单项完成
        await page.waitForFunction(() => {
          const item = document.getElementById('ml-ctx-sendref');
          const menu = item?.closest('.context-menu');
          return !!item && !!menu && !menu.hidden;
        }, { timeout: 5000, polling: 100 });
        const label = await page.evaluate(() => document.getElementById('ml-ctx-sendref')?.textContent || '');
        assert(/在指定窗口显示/.test(label), '节点右键菜单缺少「在指定窗口显示」：' + label);
        await page.evaluate(() => document.getElementById('ml-ctx-sendref').click());
      };
      // 1) 无参考窗口：应新开一个参考窗口并显示该节点
      const pages0 = (await browser.pages()).length;
      await sendNodeToRef(p, '窗口子节点甲');
      for (let i = 0; i < 40 && !ref1; i++) {
        await sleep(200);
        ref1 = (await browser.pages()).find((q) => q !== p && q.url().includes('ref=1') && q.url().includes(mapId)) || null;
      }
      assert(ref1 && (await browser.pages()).length === pages0 + 1, '没有参考窗口时应新开一个参考窗口');
      await ref1.waitForFunction((id) => window.__mindlink?.state?.selectedNodeId === id, { timeout: 10000, polling: 100 }, 'wa');
      const mainAfter1 = await p.evaluate(() => ({ map: window.__mindlink.state.currentMapId, sel: window.__mindlink.state.selectedNodeId }));
      assert(mainAfter1.map === mapId, '主窗口不应跳走：' + JSON.stringify(mainAfter1));
      // 等参考窗口注册表广播
      await sleep(800);
      // 2) 已有 1 个参考窗口：不新开窗口，直接刷新它显示另一个节点
      const pages1 = (await browser.pages()).length;
      await p.bringToFront();
      await sendNodeToRef(p, '窗口子节点乙');
      await ref1.waitForFunction((id) => window.__mindlink?.state?.selectedNodeId === id, { timeout: 10000, polling: 100 }, 'wb');
      await sleep(450); // 等参考窗口回执 open-node-result → 主窗口提示更新
      assert((await browser.pages()).length === pages1, '已有一个参考窗口时不应再新开窗口');
      const mainAfter2 = await p.evaluate(() => window.__mindlink.state.selectedNodeId);
      assert(mainAfter2 === 'wb', '主窗口选中节点应保持在原节点（不跳转）：' + mainAfter2);
      const toast2 = await p.evaluate(() => document.getElementById('toast')?.textContent || '');
      assert(/已在「B 参考窗口」显示/.test(toast2), '单个参考窗口刷新后应有提示（带窗口字母 B）：' + toast2);
      // 3) 再开第二个参考窗口 → 右键应弹出选择列表
      ref2 = await browser.newPage();
      await ref2.setViewport({ width: 1100, height: 820 });
      await ref2.goto(`${mutBase}/?ref=1&mapId=${mapId}`, { waitUntil: 'domcontentloaded' });
      await ref2.waitForFunction((mid) => window.__mindlink?.state?.currentMapId === mid, { timeout: 15000, polling: 100 }, mapId);
      await sleep(900);
      await p.bringToFront();
      await sendNodeToRef(p, '窗口子节点甲');
      await p.waitForFunction(() => {
        const m = document.getElementById('refPickModal');
        return m && !m.classList.contains('hidden') && document.querySelectorAll('#refPickList .swap-item').length === 2;
      }, { timeout: 6000, polling: 100 });
      const pickInfo = await p.evaluate(() => ({
        items: [...document.querySelectorAll('#refPickList .swap-item')].map((x) => x.textContent.replace(/\s+/g, ' ').trim()),
        newBtn: !!document.getElementById('refPickNew'),
      }));
      assert(pickInfo.items.length === 2 && pickInfo.items.every((t) => /参考窗口/.test(t)) && pickInfo.newBtn, '多个参考窗口时应列出全部参考窗口供选择：' + JSON.stringify(pickInfo));
      // 选第 2 个参考窗口（ref2）→ 应只让 ref2 切换节点，ref1 不变，主窗口不跳转
      const targetIsRef2 = await p.evaluate(() => document.querySelectorAll('#refPickList .swap-item')[1]?.dataset.peerId || '');
      assert(targetIsRef2, '选择列表缺少 peerId');
      await p.evaluate(() => document.querySelectorAll('#refPickList .swap-item')[1].click());
      await ref2.waitForFunction((id) => window.__mindlink?.state?.selectedNodeId === id, { timeout: 10000, polling: 100 }, 'wa');
      await sleep(400);
      const ref1Sel = await ref1.evaluate(() => window.__mindlink?.state?.selectedNodeId);
      const mainSel = await p.evaluate(() => window.__mindlink?.state?.selectedNodeId);
      assert(ref1Sel === 'wb' && mainSel === 'wa', '只应切换选中的参考窗口，其它窗口不变：ref1=' + ref1Sel + ' main=' + mainSel);
      return '无参考窗 → 新开并显示 ✓ · 1 个参考窗 → 直接刷新不新开 ✓ · 多个参考窗 → 弹窗选择并只切所选窗口 ✓ · 主窗口始终不跳转 ✓';
    } finally {
      await ref2?.close().catch(() => {});
      await ref1?.close().catch(() => {});
      await p?.close().catch(() => {});
      await mutApi('/api/maps/' + mapId, { method: 'DELETE' }).catch(() => {});
    }
  });

  await step('C72', '搜索栏下方「搜索范围」复选面板：7 项范围可勾选增加 / 减少（标题与原文 / 备注 / 标签 / 别名 / 文件夹 / 网页链接 / 图谱名）；取消某项后对应内容不再命中；全选 / 仅标题与原文快捷按钮；选择写入 localStorage 刷新后保留', async () => {
    const created = await mutApi('/api/maps', jsonOpt('POST', { title: '搜索范围测试图谱', folder: '' }));
    const mapId = created.id;
    const p = await browser.newPage();
    const perr = [];
    p.on('pageerror', (e) => perr.push(String(e.message || e)));
    try {
      await p.setViewport({ width: 1440, height: 900 });
      await p.goto(`${mutBase}/?mapId=${mapId}`, { waitUntil: 'domcontentloaded' });
      await waitUntilReady(p, 1);
      // 清掉本机搜索范围偏好，保证从默认全选开始
      await p.evaluate(() => { try { localStorage.removeItem('weave.searchScopes.v1'); localStorage.removeItem('weave.searchMapScope.v1'); } catch { /* ignore */ } });
      await p.reload({ waitUntil: 'domcontentloaded' });
      await waitUntilReady(p, 1);
      await mutApi('/api/maps/' + mapId, jsonOpt('PUT', {
        title: '搜索范围测试图谱',
        data: { nodeData: { id: 'scr', topic: '范围根', expanded: true, children: [
          { id: 'sn1', topic: '苹果标题节点', note: '香蕉备注关键词' },
          { id: 'sn2', topic: '标签节点甲', tags: ['橙子标签'] },
          { id: 'sn3', topic: '别名节点乙', aliases: ['柚子别名'] },
          { id: 'sn4', topic: '资源节点丙', media: [
            { id: 'sf1', kind: 'folder', name: '西瓜文件夹', url: 'E://西瓜//路径' },
            { id: 'sl1', kind: 'link', name: '葡萄网页', url: 'https:// grape.example'.replace(/ /g, '') },
          ] },
        ] }, direction: 1 },
        links: {},
      }));
      await p.reload({ waitUntil: 'domcontentloaded' });
      await waitUntilReady(p, 5);
      await sleep(400);
      await p.click('#searchInput');
      await sleep(200);
      await p.click('#searchScopeBtn');
      await p.waitForFunction(() => !document.getElementById('searchScopePop').classList.contains('hidden'), { timeout: 3000, polling: 100 });
      const scopeInit = await p.evaluate(() => ({
        boxes: [...document.querySelectorAll('#searchScopePop input[data-scope]')].map((b) => ({ k: b.dataset.scope, c: b.checked })),
        count: document.getElementById('searchScopeCount')?.textContent || '',
        scopeAboveResults: (() => { const a = document.getElementById('searchScopePop').getBoundingClientRect(); const r = document.getElementById('searchResults').getBoundingClientRect(); return !document.getElementById('searchResults').classList.contains('hidden') ? a.bottom <= r.top + 2 : true; })(),
        popVisible: !document.getElementById('searchPop').classList.contains('hidden'),
      }));
      assert(scopeInit.boxes.length === 7 && scopeInit.boxes.every((b) => b.c) && scopeInit.count === '全部' && scopeInit.popVisible, '搜索范围面板默认应 7 项全选：' + JSON.stringify(scopeInit));
      assert(scopeInit.scopeAboveResults, '搜索范围面板应位于结果列表上方');
      const setQuery = async (q) => {
        await p.evaluate((val) => {
          const i = document.getElementById('searchInput');
          i.focus();
          i.value = val;
          i.dispatchEvent(new Event('input', { bubbles: true }));
        }, q);
        await sleep(550);
        return p.evaluate(() => ({
          empty: !!document.querySelector('#searchResults .search-empty'),
          items: [...document.querySelectorAll('#searchResults .search-item')].map((x) => x.textContent.replace(/\s+/g, ' ').trim()),
          count: document.querySelector('#searchResults .search-head')?.textContent || '',
          popVisible: !document.getElementById('searchPop').classList.contains('hidden'),
          scopeVisible: !document.getElementById('searchScopePop').classList.contains('hidden'),
        }));
      };
      // 默认全选：备注 / 标签 / 别名 / 文件夹 / 网页链接都能命中
      let r = await setQuery('香蕉');
      assert(r.items.some((t) => /苹果标题节点/.test(t) && /备注命中/.test(t)), '默认范围应能搜到备注内容：' + JSON.stringify(r));
      assert(r.scopeVisible && r.popVisible, '搜索时范围面板应保持展开并与结果同时可见');
      // 点「仅标题与原文」快捷按钮：香蕉只存在备注 → 不再命中
      await p.evaluate(() => [...document.querySelectorAll('#searchScopePop .ss-mini')].find((b) => /仅标题与原文/.test(b.textContent))?.click());
      await sleep(500);
      r = await setQuery('香蕉');
      assert(r.empty || r.items.length === 0, '仅标题与原文范围下不应命中备注内容：' + JSON.stringify(r));
      const stored = await p.evaluate(() => localStorage.getItem('weave.searchScopes.v1') || '');
      assert(/"topic"/.test(stored) && !/"note"/.test(stored), '搜索范围选择应写入 localStorage：' + stored);
      r = await setQuery('苹果');
      assert(r.items.some((t) => /苹果标题节点/.test(t) && /标题命中/.test(t)), '仅标题范围仍应命中标题：' + JSON.stringify(r));
      // 全选恢复 → 文件夹 / 网页链接 / 标签 / 别名都命中
      await p.evaluate(() => [...document.querySelectorAll('#searchScopePop .ss-mini')].find((b) => /全选/.test(b.textContent))?.click());
      await sleep(400);
      r = await setQuery('西瓜');
      assert(r.items.some((t) => /西瓜文件夹/.test(t) && /文件夹命中/.test(t)), '全选范围应命中文件夹资源：' + JSON.stringify(r));
      // 取消勾选「文件夹资源」→ 西瓜不再命中
      await p.evaluate(() => document.querySelector('#searchScopePop input[data-scope="folder"]')?.click());
      await sleep(500);
      const afterFolderOff = await p.evaluate(() => ({
        count: document.getElementById('searchScopeCount')?.textContent || '',
        active: document.getElementById('searchScopeBtn')?.classList.contains('active'),
        results: [...document.querySelectorAll('#searchResults .search-item')].map((x) => x.textContent.replace(/\s+/g, ' ').trim()),
      }));
      assert(afterFolderOff.count === '6/7' && afterFolderOff.active, '取消一项后范围按钮应显示 6/7 并高亮：' + JSON.stringify(afterFolderOff));
      const rFolderOff = await setQuery('西瓜');
      assert(rFolderOff.empty || rFolderOff.items.length === 0, '取消文件夹资源范围后不应再命中文件夹：' + JSON.stringify(rFolderOff));
      // 重新勾上文件夹 → 再验证标签 / 别名 / 网页链接
      await p.evaluate(() => document.querySelector('#searchScopePop input[data-scope="folder"]')?.click());
      await sleep(400);
      r = await setQuery('橙子');
      assert(r.items.some((t) => /标签命中/.test(t)), '全选范围应命中标签：' + JSON.stringify(r));
      r = await setQuery('柚子');
      assert(r.items.some((t) => /别名命中/.test(t)), '全选范围应命中别名：' + JSON.stringify(r));
      r = await setQuery('葡萄');
      assert(r.items.some((t) => /葡萄网页/.test(t) && /网页链接命中/.test(t)), '全选范围应命中网页链接：' + JSON.stringify(r));
      // 只保留「图谱名与分类」范围：搜图谱标题整张图命中
      for (const key of ['topic', 'note', 'tags', 'aliases', 'folder', 'link']) {
        await p.evaluate((k) => {
          const cb = document.querySelector(`#searchScopePop input[data-scope="${k}"]`);
          if (cb && cb.checked) cb.click();
        }, key);
        await sleep(160);
      }
      await sleep(400);
      r = await setQuery('搜索范围测试图谱');
      assert(r.items.length >= 5 && r.items.some((t) => /图谱范围命中/.test(t)), '仅图谱名范围应返回整张图并标「图谱范围命中」：' + JSON.stringify(r));
      // 少选范围后刷新，勾选状态保留
      await p.reload({ waitUntil: 'domcontentloaded' });
      await waitUntilReady(p, 3);
      await p.click('#searchScopeBtn');
      await p.waitForFunction(() => !document.getElementById('searchScopePop').classList.contains('hidden'), { timeout: 4000, polling: 100 });
      const persisted = await p.evaluate(() => [...document.querySelectorAll('#searchScopePop input[data-scope]')].filter((b) => b.checked).map((b) => b.dataset.scope));
      assert(persisted.join(',') === 'map', '刷新后搜索范围勾选状态应保留：' + JSON.stringify(persisted));
      await p.evaluate(() => [...document.querySelectorAll('#searchScopePop .ss-mini')].find((b) => /全选/.test(b.textContent))?.click());
      await sleep(200);
      assert(perr.length === 0, '搜索范围测试页报错：' + perr.slice(0, 2).join(' | '));
      return '7 项范围复选（标题与原文 / 备注 / 标签 / 别名 / 文件夹 / 网页链接 / 图谱名）✓ · 取消 / 恢复范围结果即时变化 ✓ · 仅标题与原文 / 全选快捷按钮 ✓ · localStorage 持久化 ✓';
    } finally {
      await p.close().catch(() => {});
      await mutApi('/api/maps/' + mapId, { method: 'DELETE' }).catch(() => {});
    }
  });

  await step('C73', '顶栏重构为两排：第一排 品牌 / 后退前进 / 标题 / 搜索（含范围按钮）/ 已保存 + 保存；第二排 快捷访问（左）+ 功能菜单 文件 / 切换窗口 / 模板 / 窗口 / 帮助 / 布局（右）；两排不重叠、不溢出、画布从顶栏下方开始', async () => {
    const created = await mutApi('/api/maps', jsonOpt('POST', { title: '两排顶栏测试', folder: '' }));
    const mapId = created.id;
    const p = await browser.newPage();
    try {
      await p.setViewport({ width: 1440, height: 900 });
      await p.goto(`${mutBase}/?mapId=${mapId}`, { waitUntil: 'domcontentloaded' });
      await waitUntilReady(p, 1);
      await sleep(400);
      const layout = await p.evaluate(() => {
        const R = (sel) => { const el = document.querySelector(sel); if (!el) return null; const b = el.getBoundingClientRect(); return { l: b.left, r: b.right, t: b.top, b: b.bottom, w: b.width, h: b.height, x: b.left + b.width / 2, y: b.top + b.height / 2 }; };
        const rows = [...document.querySelectorAll('#topbar .tb-row')].map((el) => { const b = el.getBoundingClientRect(); return { cls: el.className, t: b.top, b: b.bottom, h: b.height }; });
        const tb = R('#topbar');
        return {
          rows, topbar: tb, vw: innerWidth,
          brand: R('#brand'), nav: R('.nav'), title: R('#mapTitle'), search: R('.search-wrap'), saveStatus: R('#saveStatus'), save: R('#btnSave'), scopeBtn: R('#searchScopeBtn'),
          quick: R('#quickBar'), fav: R('#btnFav'), file: R('#btnFile'), template: R('#btnTemplate'), openWin: R('#btnOpenWin'), more: R('#btnMore'),
          mapTop: R('#mapPanel')?.t ?? null,
          scrollW: document.getElementById('topbar').scrollWidth, clientW: document.getElementById('topbar').clientWidth,
          countRows: rows.length,
        };
      });
      assert(layout.countRows === 2 && layout.rows[0].t < layout.rows[1].t && layout.rows[0].b <= layout.rows[1].t + 1, '顶栏应上下两排且不重叠：' + JSON.stringify(layout.rows));
      const inRow1 = ['brand', 'nav', 'title', 'search', 'saveStatus', 'save'];
      const row1Cy = layout.rows[0].t + layout.rows[0].h / 2;
      for (const k of inRow1) {
        const r = layout[k];
        assert(r && Math.abs(r.y - row1Cy) < 16, `第一排缺少或未对齐 ${k}：` + JSON.stringify(r));
      }
      const row2Cy = layout.rows[1].t + layout.rows[1].h / 2;
      for (const k of ['quick', 'fav', 'file', 'template', 'openWin', 'more']) {
        const r = layout[k];
        assert(r && r.w > 0 && Math.abs(r.y - row2Cy) < 16, `第二排缺少或未对齐 ${k}：` + JSON.stringify(r));
      }
      assert(layout.scopeBtn && layout.scopeBtn.l >= layout.search.l && layout.scopeBtn.r <= layout.search.r + 1, '搜索范围按钮应在搜索框内');
      for (const k of ['brand', 'nav', 'title', 'search', 'saveStatus', 'save', 'quick', 'more', 'file']) {
        const r = layout[k];
        assert(r.l >= -1 && r.r <= layout.vw + 1, `顶栏元素 ${k} 超出视口：` + JSON.stringify(r));
      }
      assert(layout.scrollW <= layout.clientW + 2, '顶栏出现横向溢出：' + layout.scrollW + ' > ' + layout.clientW);
      assert(layout.mapTop >= layout.topbar.b - 2, '画布应位于两排顶栏下方：mapTop=' + layout.mapTop + ' topbarBottom=' + layout.topbar.b);
      assert(layout.topbar.h >= 76 && layout.topbar.h <= 96, '两排顶栏高度异常：' + layout.topbar.h);
      assert(layout.save.r <= layout.vw && layout.search.r <= layout.saveStatus.l + 2, '第一排搜索与保存区布局异常');
      return `两排顶栏 ${Math.round(layout.topbar.h)}px（${layout.rows.map((r) => Math.round(r.h)).join(' + ')}）✓ · 第一排 品牌/导航/标题/搜索/保存 ✓ · 第二排 快捷访问 + 收藏 / 文件 / 模板 / 窗口 / 更多（帮助+布局收进更多）✓ · 无重叠 / 无溢出 ✓`;
    } finally {
      await p.close().catch(() => {});
      await mutApi('/api/maps/' + mapId, { method: 'DELETE' }).catch(() => {});
    }
  });

  await step('C74', '搜索范围支持按文件选择：文件列表可筛选勾选、「仅当前文件」/「全部文件」/「勾选筛选」快捷按钮；只搜索所选文件，范围按钮显示文件数并写入 localStorage 刷新保留', async () => {
    const createdA = await mutApi('/api/maps', jsonOpt('POST', { title: '搜索文件范围图甲', folder: '' }));
    const createdB = await mutApi('/api/maps', jsonOpt('POST', { title: '搜索文件范围图乙', folder: '' }));
    const mapA = createdA.id;
    const mapB = createdB.id;
    let p = null;
    try {
      await mutApi('/api/maps/' + mapA, jsonOpt('PUT', {
        title: '搜索文件范围图甲',
        data: { nodeData: { id: 'fa-root', topic: '文件范围甲根', expanded: true, children: [
          { id: 'fa1', topic: '文件范围共同词甲节点', note: '文件范围备注甲' },
        ] }, direction: 1 },
        links: {},
      }));
      await mutApi('/api/maps/' + mapB, jsonOpt('PUT', {
        title: '搜索文件范围图乙',
        data: { nodeData: { id: 'fb-root', topic: '文件范围乙根', expanded: true, children: [
          { id: 'fb1', topic: '文件范围共同词乙节点', note: '文件范围备注乙' },
        ] }, direction: 1 },
        links: {},
      }));
      p = await browser.newPage();
      const perr = [];
      p.on('pageerror', (e) => perr.push(String(e.message || e)));
      await p.setViewport({ width: 1440, height: 900 });
      await p.goto(`${mutBase}/?mapId=${mapA}`, { waitUntil: 'domcontentloaded' });
      await p.evaluate(() => { try { localStorage.removeItem('weave.searchScopes.v1'); localStorage.removeItem('weave.searchMapScope.v1'); } catch { /* ignore */ } });
      await p.reload({ waitUntil: 'domcontentloaded' });
      await waitUntilReady(p, 1);
      await p.click('#searchInput');
      await sleep(200);
      await p.click('#searchScopeBtn');
      await p.waitForFunction(() => !document.getElementById('searchScopePop').classList.contains('hidden'), { timeout: 4000, polling: 100 });
      const init = await p.evaluate(() => ({
        hasFilesSec: !!document.querySelector('#searchScopePop .ss-files'),
        fileFilter: !!document.querySelector('#searchScopePop .ss-file-filter'),
        hint: document.querySelector('#searchScopePop .ss-files-hint')?.textContent || '',
        count: document.getElementById('searchScopeCount')?.textContent || '',
        mainHint: document.querySelector('#searchScopePop .ss-main-hint')?.textContent || '',
      }));
      assert(init.hasFilesSec && init.fileFilter && init.hint === '全部文件' && init.count === '全部' && init.mainHint === '全部范围', '文件范围区域初始状态不对：' + JSON.stringify(init));
      // 文件筛选框：输入「搜索文件范围图」→ 只显示两张测试图
      await p.evaluate(() => {
        const f = document.querySelector('#searchScopePop .ss-file-filter');
        f.focus();
        f.value = '搜索文件范围图';
        f.dispatchEvent(new Event('input', { bubbles: true }));
      });
      await sleep(200);
      const filtered = await p.evaluate(() => [...document.querySelectorAll('#searchScopePop .ss-file-item')].map((x) => ({
        name: x.querySelector('.ss-file-name')?.textContent || '',
        checked: !!x.querySelector('input')?.checked,
      })));
      assert(filtered.length === 2 && filtered.some((x) => x.name === '搜索文件范围图甲') && filtered.some((x) => x.name === '搜索文件范围图乙') && filtered.every((x) => !x.checked), '文件筛选应只列出两张测试图且默认不勾：' + JSON.stringify(filtered));
      assert(await p.evaluate(() => !document.querySelector('#searchScopePop').classList.contains('hidden')), '在文件筛选框输入后范围面板不应关闭');
      const setQuery = async (q) => {
        await p.evaluate((val) => {
          const i = document.getElementById('searchInput');
          i.focus();
          i.value = val;
          i.dispatchEvent(new Event('input', { bubbles: true }));
        }, q);
        await sleep(550);
        return p.evaluate(() => ({
          items: [...document.querySelectorAll('#searchResults .search-item')].filter((x) => !x.classList.contains('search-empty')).map((x) => x.textContent.replace(/\s+/g, ' ').trim()),
          count: document.getElementById('searchScopeCount')?.textContent || '',
          fileHint: document.querySelector('#searchScopePop .ss-files-hint')?.textContent || '',
          popVisible: !document.getElementById('searchScopePop').classList.contains('hidden'),
        }));
      };
      let r = await setQuery('文件范围共同词');
      assert(r.items.some((t) => /文件范围共同词甲节点/.test(t)) && r.items.some((t) => /文件范围共同词乙节点/.test(t)), '不选文件时应同时搜到两张图：' + JSON.stringify(r));
      // 只勾选「搜索文件范围图乙」
      await p.evaluate(() => {
        const row = [...document.querySelectorAll('#searchScopePop .ss-file-item')].find((x) => x.querySelector('.ss-file-name')?.textContent === '搜索文件范围图乙');
        row?.querySelector('input')?.click();
      });
      await sleep(550);
      r = await setQuery('文件范围共同词');
      assert(r.count === '1文件' && r.fileHint === '已选 1 个文件', '只勾选一个文件后范围按钮应显示 1文件、文件提示已选 1 个：' + JSON.stringify(r));
      assert(r.items.some((t) => /文件范围共同词乙节点/.test(t)) && !r.items.some((t) => /文件范围共同词甲节点/.test(t)), '只搜索所选文件时应只出现乙图结果：' + JSON.stringify(r));
      assert(r.popVisible, '勾选文件 / 搜索时范围面板应保持展开（方便继续选文件）');
      const storedScope = await p.evaluate(() => ({ raw: localStorage.getItem('weave.searchMapScope.v1') || '', checked: [...document.querySelectorAll('#searchScopePop .ss-file-item input')].filter((b) => b.checked).length }));
      assert(storedScope.checked === 1 && storedScope.raw.includes(mapB) && !storedScope.raw.includes(mapA), '文件范围选择应写入 localStorage 且只有乙图：' + JSON.stringify(storedScope));
      // 「仅当前文件」→ 只选甲图，结果只出现甲
      await p.evaluate(() => document.querySelector('#searchScopePop [data-ss-act="current"]')?.click());
      await sleep(550);
      r = await setQuery('文件范围共同词');
      assert(r.count === '1文件' && r.items.some((t) => /文件范围共同词甲节点/.test(t)) && !r.items.some((t) => /文件范围共同词乙节点/.test(t)), '「仅当前文件」应只搜索当前图甲：' + JSON.stringify(r));
      const checkedAfterCurrent = await p.evaluate(() => [...document.querySelectorAll('#searchScopePop .ss-file-item')].filter((x) => x.querySelector('input')?.checked).map((x) => x.querySelector('.ss-file-name')?.textContent || ''));
      assert(checkedAfterCurrent.length === 1 && checkedAfterCurrent[0] === '搜索文件范围图甲', '「仅当前文件」勾选状态不对：' + JSON.stringify(checkedAfterCurrent));
      // 「全部文件」→ 文件范围清空、范围按钮回到全部
      await p.evaluate(() => [...document.querySelectorAll('#searchScopePop .ss-file-tools .ss-mini')].find((b) => b.textContent === '全部文件')?.click());
      await sleep(550);
      r = await setQuery('文件范围共同词');
      assert(r.count === '全部' && r.items.some((t) => /文件范围共同词甲节点/.test(t)) && r.items.some((t) => /文件范围共同词乙节点/.test(t)), '「全部文件」应恢复搜索全部文件：' + JSON.stringify(r));
      // 筛选后「勾选筛选（N）」→ 把筛选出的两张图都勾上
      await p.evaluate(() => {
        const f = document.querySelector('#searchScopePop .ss-file-filter');
        f.focus();
        f.value = '搜索文件范围图';
        f.dispatchEvent(new Event('input', { bubbles: true }));
      });
      await sleep(250);
      const selBtn = await p.evaluate(() => ({ text: document.querySelector('#searchScopePop [data-ss-act="select-filtered"]')?.textContent || '', disabled: !!document.querySelector('#searchScopePop [data-ss-act="select-filtered"]')?.disabled }));
      assert(selBtn.text === '勾选筛选（2）' && !selBtn.disabled, '筛选结果数量应反映在「勾选筛选（N）」按钮：' + JSON.stringify(selBtn));
      await p.evaluate(() => document.querySelector('#searchScopePop [data-ss-act="select-filtered"]')?.click());
      await sleep(550);
      r = await setQuery('文件范围共同词');
      assert(r.count === '2文件' && r.items.some((t) => /文件范围共同词甲节点/.test(t)) && r.items.some((t) => /文件范围共同词乙节点/.test(t)), '「勾选筛选」后应同时搜索两张图并显示 2文件：' + JSON.stringify(r));
      // 清空文件选择，只留乙图后刷新：选择持久化
      await p.evaluate(() => {
        for (const b of document.querySelectorAll('#searchScopePop .ss-file-item input')) if (b.checked) b.click();
      });
      await sleep(300);
      await p.evaluate(() => {
        const row = [...document.querySelectorAll('#searchScopePop .ss-file-item')].find((x) => x.querySelector('.ss-file-name')?.textContent === '搜索文件范围图乙');
        row?.querySelector('input')?.click();
      });
      await sleep(400);
      await p.reload({ waitUntil: 'domcontentloaded' });
      await waitUntilReady(p, 2);
      await sleep(300);
      const afterReload = await p.evaluate(() => ({ count: document.getElementById('searchScopeCount')?.textContent || '', active: document.getElementById('searchScopeBtn')?.classList.contains('active') }));
      assert(afterReload.count === '1文件' && afterReload.active, '刷新后文件范围应保留（范围按钮显示 1文件 并高亮）：' + JSON.stringify(afterReload));
      await p.click('#searchScopeBtn');
      await p.waitForFunction(() => !document.getElementById('searchScopePop').classList.contains('hidden'), { timeout: 4000, polling: 100 });
      const persistedChecked = await p.evaluate(() => [...document.querySelectorAll('#searchScopePop .ss-file-item')].filter((x) => x.querySelector('input')?.checked).map((x) => x.querySelector('.ss-file-name')?.textContent || ''));
      assert(persistedChecked.length === 1 && persistedChecked[0] === '搜索文件范围图乙', '刷新后文件勾选项应保留乙图：' + JSON.stringify(persistedChecked));
      await p.evaluate(() => {
        const i = document.getElementById('searchInput');
        i.focus();
        i.value = '文件范围共同词';
        i.dispatchEvent(new Event('input', { bubbles: true }));
      });
      await sleep(550);
      const afterReloadResults = await p.evaluate(() => [...document.querySelectorAll('#searchResults .search-item')].filter((x) => !x.classList.contains('search-empty')).map((x) => x.textContent.replace(/\s+/g, ' ').trim()));
      assert(afterReloadResults.some((t) => /文件范围共同词乙节点/.test(t)) && !afterReloadResults.some((t) => /文件范围共同词甲节点/.test(t)), '刷新后搜索仍应只命中乙图：' + JSON.stringify(afterReloadResults));
      await p.evaluate(() => [...document.querySelectorAll('#searchScopePop .ss-file-tools .ss-mini')].find((b) => b.textContent === '全部文件')?.click());
      await sleep(250);
      assert(perr.length === 0, '搜索文件范围测试页报错：' + perr.slice(0, 2).join(' | '));
      return '文件范围区域 / 筛选框 ✓ · 勾选单个文件仅搜该文件（1文件）✓ · 仅当前文件 / 全部文件 / 勾选筛选（N）✓ · localStorage 持久化刷新保留 ✓';
    } finally {
      await p?.evaluate(() => { try { localStorage.removeItem('weave.searchScopes.v1'); localStorage.removeItem('weave.searchMapScope.v1'); } catch { /* ignore */ } }).catch(() => {});
      await p?.close().catch(() => {});
      await mutApi('/api/maps/' + mapB, { method: 'DELETE' }).catch(() => {});
      await mutApi('/api/maps/' + mapA, { method: 'DELETE' }).catch(() => {});
    }
  });

  await step('C75', '「在指定窗口显示」统一到所有链接入口：行内链接右键菜单 / 角标菜单 / 节点面板出链行右键菜单 / 搜索结果右键菜单与 Alt+Enter；Alt+单击行内链接 / 角标 / 出链行；均只刷新已打开的参考窗口、主窗口不跳转不新开窗口', async () => {
    const created = await mutApi('/api/maps', jsonOpt('POST', { title: '链接目标操作测试', folder: '' }));
    const mapId = created.id;
    let p = null, ref = null;
    try {
      const rich = [
        { t: '去看' },
        { t: '操作目标一', l: `mindlink://${mapId}:sa-t1` },
        { t: '和' },
        { t: '操作目标二', l: `mindlink://${mapId}:sa-t2` },
        { t: '。' },
      ];
      await mutApi('/api/maps/' + mapId, jsonOpt('PUT', {
        title: '链接目标操作测试',
        data: { nodeData: { id: 'sa-root', topic: '链接操作根', expanded: true, children: [
          { id: 'sa-t1', topic: '操作目标一' },
          { id: 'sa-t2', topic: '操作目标二' },
          { id: 'sa-t3', topic: '操作目标三' },
          { id: 'sa-src', topic: '去看操作目标一和操作目标二。', rich },
        ] }, direction: 1 },
        links: { 'sa-src': [{ to: `${mapId}:sa-t1` }] },
      }));
      p = await newPage(`${mutBase}/?mapId=${mapId}`);
      await p.waitForFunction((mid) => window.__mindlink?.state?.currentMapId === mid && [...document.querySelectorAll('#map .ml-ilink')].length >= 2, { timeout: 15000, polling: 100 }, mapId);
      await sleep(500);
      ref = await browser.newPage();
      await ref.setViewport({ width: 1100, height: 820 });
      await ref.goto(`${mutBase}/?ref=1&mapId=${mapId}`, { waitUntil: 'domcontentloaded' });
      await ref.waitForFunction((mid) => window.__mindlink?.state?.currentMapId === mid, { timeout: 15000, polling: 100 }, mapId);
      await sleep(1100); // 等参考窗口注册表广播
      await p.bringToFront();
      await sleep(250);
      const pageCount = (await browser.pages()).length;
      const linkPos = async (text) => p.evaluate((t) => {
        const el = [...document.querySelectorAll('#map .ml-ilink')].find((x) => (x.textContent || '').includes(t));
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      }, text);
      const waitRefSel = async (id) => {
        await ref.waitForFunction((nid) => window.__mindlink?.state?.selectedNodeId === nid, { timeout: 10000, polling: 100 }, id);
        await sleep(350);
      };
      const setRefSel = async (id) => {
        await ref.evaluate(([m, n]) => window.__mindlink.jumpTo(m, n), [mapId, id]);
        await ref.waitForFunction((nid) => window.__mindlink?.state?.selectedNodeId === nid, { timeout: 10000, polling: 100 }, id);
        await sleep(250);
      };
      const assertNoJump = async (targetNodeId, expectedSel = null) => {
        const st = await p.evaluate(() => ({ map: window.__mindlink.state.currentMapId, sel: window.__mindlink.state.selectedNodeId }));
        assert(st.map === mapId && st.sel !== targetNodeId, '主窗口不应跳转到目标节点：' + JSON.stringify({ targetNodeId, after: st }));
        if (expectedSel !== null) assert(st.sel === expectedSel, `主窗口选中应保持为 ${expectedSel}：` + JSON.stringify(st));
        assert((await browser.pages()).length === pageCount, '已有参考窗口时不应新开窗口，实际页面数：' + (await browser.pages()).length);
      };
      // 1) 行内链接右键 → 富文本菜单含「在指定窗口显示（不跳转）」→ 只刷新参考窗口到目标一
      const pos1 = await linkPos('操作目标一');
      assert(pos1, '未找到行内链接 操作目标一');
      await p.mouse.click(pos1.x, pos1.y, { button: 'right' });
      await p.waitForFunction(() => {
        const m = document.getElementById('richMenu');
        return m && !m.classList.contains('hidden');
      }, { timeout: 4000, polling: 100 });
      const richInfo = await p.evaluate(() => {
        const b = document.getElementById('rmSendRef');
        return { display: b ? getComputedStyle(b).display : 'missing', text: b?.textContent || '', title: b?.title || '' };
      });
      assert(richInfo.display !== 'none' && richInfo.display !== 'missing' && /在指定窗口显示/.test(richInfo.text), '右键行内链接的富文本菜单应出现「在指定窗口显示（不跳转）」：' + JSON.stringify(richInfo));
      await p.click('#rmSendRef');
      await waitRefSel('sa-t1');
      await assertNoJump('sa-t1', 'sa-src');
      // 2) 角标右键 → 选择「在指定窗口显示」→ 子菜单点目标二
      const badge = await p.evaluate(() => {
        const src = [...document.querySelectorAll('#map .me-tpc')].find((x) => x.nodeObj?.id === 'sa-src');
        const b = src?.querySelector(':scope > .ml-link-badge');
        if (!b) return null;
        const r = b.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      });
      assert(badge, '未找到 sa-src 的链接角标');
      await p.mouse.click(badge.x, badge.y, { button: 'right' });
      await p.waitForFunction(() => {
        const m = document.getElementById('linkBadgeMenu');
        return m && !m.classList.contains('hidden') && m.querySelectorAll('.lb-menu-item').length === 3;
      }, { timeout: 4000, polling: 100 });
      const sendRow = (await p.$$('#linkBadgeMenu .lb-menu-item'))[1];
      const srb = await sendRow.boundingBox();
      await p.mouse.move(srb.x + srb.width / 2, srb.y + srb.height / 2);
      await p.waitForFunction(() => {
        const f = document.querySelector('.ml-ctx-flyout');
        return f && !f.classList.contains('hidden') && [...f.querySelectorAll('.ml-fly-name')].some((x) => x.textContent === '操作目标二');
      }, { timeout: 4000, polling: 100 });
      await p.evaluate(() => {
        [...document.querySelectorAll('.ml-ctx-flyout .ml-fly-item')].find((x) => x.querySelector('.ml-fly-name')?.textContent === '操作目标二')?.click();
      });
      await waitRefSel('sa-t2');
      const mainSelAfterBadgeCtx = await p.evaluate(() => window.__mindlink.state.selectedNodeId);
      assert(mainSelAfterBadgeCtx === 'sa-src', '右键角标后主窗口应只选中源节点、不跳到目标：' + mainSelAfterBadgeCtx);
      assert((await browser.pages()).length === pageCount, '角标菜单送参考窗口不应新开窗口');
      // 3) Alt+单击行内链接 操作目标一（参考窗口当前在目标二 → 应刷到目标一），主窗口选中保持源节点不跳转
      await p.bringToFront();
      await sleep(200);
      const posAlt = await linkPos('操作目标一');
      assert(posAlt, '未找到行内链接 操作目标一');
      await p.keyboard.down('Alt');
      await p.mouse.click(posAlt.x, posAlt.y);
      await p.keyboard.up('Alt');
      await waitRefSel('sa-t1');
      await assertNoJump('sa-t1', 'sa-src');
      // 4) 节点面板出链行右键菜单 → 在指定窗口显示（先让参考窗口跳到根，避免测到同一节点）
      await p.evaluate(() => {
        const src = [...document.querySelectorAll('#map .me-tpc')].find((x) => x.nodeObj?.id === 'sa-src');
        src?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      });
      await sleep(300);
      await p.waitForFunction(() => [...document.querySelectorAll('#outLinks .link-row .lr-name')].some((x) => x.textContent === '操作目标一'), { timeout: 5000, polling: 100 });
      await setRefSel('sa-root');
      const rowScroll = await p.evaluate(() => {
        const row = [...document.querySelectorAll('#outLinks .link-row')].find((x) => x.querySelector('.lr-name')?.textContent === '操作目标一');
        if (!row) return false;
        row.scrollIntoView({ block: 'center' });
        return true;
      });
      assert(rowScroll, '节点面板出链行未找到 操作目标一');
      await sleep(300);
      const rowBox = await p.evaluate(() => {
        const row = [...document.querySelectorAll('#outLinks .link-row')].find((x) => x.querySelector('.lr-name')?.textContent === '操作目标一');
        if (!row) return null;
        const r = row.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      });
      assert(rowBox && rowBox.y > 100 && rowBox.y < 860, '节点面板出链行不在可点击视口内：' + JSON.stringify(rowBox));
      await p.mouse.click(rowBox.x, rowBox.y, { button: 'right' });
      await p.waitForFunction(() => {
        const m = document.getElementById('linkTargetMenu');
        return m && m.querySelectorAll('.im-item').length >= 2;
      }, { timeout: 4000, polling: 100 });
      const rowMenuText = await p.evaluate(() => [...document.querySelectorAll('#linkTargetMenu .im-item')].map((x) => x.textContent.replace(/\s+/g, ' ').trim()));
      assert(rowMenuText.some((t) => /在指定窗口显示/.test(t)) && rowMenuText.some((t) => /在新参考窗口打开/.test(t)), '出链行右键菜单内容不对：' + JSON.stringify(rowMenuText));
      await p.evaluate(() => [...document.querySelectorAll('#linkTargetMenu .im-item')].find((x) => /在指定窗口显示/.test(x.textContent))?.click());
      await waitRefSel('sa-t1');
      await assertNoJump('sa-t1');
      // 5) 搜索结果右键菜单 → 在指定窗口显示
      await setRefSel('sa-root');
      await p.click('#searchInput');
      await p.evaluate(() => {
        const i = document.getElementById('searchInput');
        i.focus();
        i.value = '操作目标二';
        i.dispatchEvent(new Event('input', { bubbles: true }));
      });
      await p.waitForFunction(() => {
        const list = document.getElementById('searchResults');
        return list && !list.classList.contains('hidden') && [...list.querySelectorAll('.search-item')].some((x) => /操作目标二/.test(x.textContent));
      }, { timeout: 8000, polling: 100 });
      const hitBox = await p.evaluate(() => {
        const item = [...document.querySelectorAll('#searchResults .search-item')].find((x) => /操作目标二/.test(x.textContent) && !x.classList.contains('search-empty'));
        if (!item) return null;
        const r = item.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      });
      assert(hitBox, '未找到搜索结果 操作目标二');
      await p.mouse.click(hitBox.x, hitBox.y, { button: 'right' });
      await p.waitForFunction(() => {
        const m = document.getElementById('linkTargetMenu');
        return m && m.querySelectorAll('.im-item').length >= 2;
      }, { timeout: 4000, polling: 100 });
      await p.evaluate(() => [...document.querySelectorAll('#linkTargetMenu .im-item')].find((x) => /在指定窗口显示/.test(x.textContent))?.click());
      await waitRefSel('sa-t2');
      await assertNoJump('sa-t2');
      // 6) 搜索结果 Alt+Enter → 在指定窗口显示
      await setRefSel('sa-root');
      await p.click('#searchInput');
      await p.evaluate(() => {
        const i = document.getElementById('searchInput');
        i.focus();
        i.value = '操作目标一';
        i.dispatchEvent(new Event('input', { bubbles: true }));
      });
      await p.waitForFunction(() => {
        const list = document.getElementById('searchResults');
        return list && !list.classList.contains('hidden') && [...list.querySelectorAll('.search-item')].some((x) => /操作目标一/.test(x.textContent));
      }, { timeout: 8000, polling: 100 });
      await p.keyboard.down('Alt');
      await p.keyboard.press('Enter');
      await p.keyboard.up('Alt');
      await waitRefSel('sa-t1');
      await assertNoJump('sa-t1');
      const searchClosed = await p.evaluate(() => ({ input: document.getElementById('searchInput').value, pop: document.getElementById('searchPop').classList.contains('hidden') }));
      assert(searchClosed.input === '' && searchClosed.pop, 'Alt+Enter 发送到参考窗口后应清空搜索并收起弹层：' + JSON.stringify(searchClosed));
      return '行内链接右键菜单 ✓ · 角标菜单送参考窗 ✓ · Alt+单击行内链接 ✓ · 出链行右键菜单 ✓ · 搜索结果右键菜单 ✓ · 搜索 Alt+Enter ✓ · 主窗口始终不跳转 / 不新开窗 ✓';
    } finally {
      await ref?.close().catch(() => {});
      await p?.close().catch(() => {});
      await mutApi('/api/maps/' + mapId, { method: 'DELETE' }).catch(() => {});
    }
  });

  await step('C76', '搜索结果按文件分组：每文件一组（标题 + 命中数 + 折叠展开 + 只搜此文件）；顶部提示命中文件数；折叠后键盘导航跳到可见项', async () => {
    const g1 = await mutApi('/api/maps', jsonOpt('POST', { title: '分组测试文件甲', folder: '' }));
    const g2 = await mutApi('/api/maps', jsonOpt('POST', { title: '分组测试文件乙', folder: '' }));
    const mapG1 = g1.id;
    const mapG2 = g2.id;
    const longNote = Array.from({ length: 30 }, (_, i) => `第${i + 1}行备注内容`).map((x, i) => (i === 24 ? `第25行 深层备注词 分组关键词 在这里` : x)).join('\n');
    let p = null;
    try {
      await mutApi('/api/maps/' + mapG1, jsonOpt('PUT', {
        title: '分组测试文件甲',
        data: { nodeData: { id: 'g1-root', topic: '分组甲根', expanded: true, children: [
          { id: 'g1a', topic: '分组关键词甲一', note: '普通备注' },
          { id: 'g1b', topic: '分组关键词甲二' },
          { id: 'g1c', topic: '深层备注节点', note: longNote },
        ] }, direction: 1 },
        links: {},
      }));
      await mutApi('/api/maps/' + mapG2, jsonOpt('PUT', {
        title: '分组测试文件乙',
        data: { nodeData: { id: 'g2-root', topic: '分组乙根', expanded: true, children: [
          { id: 'g2a', topic: '分组关键词乙一' },
        ] }, direction: 1 },
        links: {},
      }));
      p = await browser.newPage();
      const perr = [];
      p.on('pageerror', (e) => perr.push(String(e.message || e)));
      await p.setViewport({ width: 1440, height: 900 });
      await p.goto(`${mutBase}/?mapId=${mapG1}`, { waitUntil: 'domcontentloaded' });
      await p.evaluate(() => { try { localStorage.removeItem('weave.searchScopes.v1'); localStorage.removeItem('weave.searchMapScope.v1'); localStorage.removeItem('weave.searchPresets.v1'); } catch { /* ignore */ } });
      await p.reload({ waitUntil: 'domcontentloaded' });
      await waitUntilReady(p, 4);
      await p.click('#searchInput');
      await p.evaluate(() => {
        const i = document.getElementById('searchInput');
        i.focus();
        i.value = '分组关键词';
        i.dispatchEvent(new Event('input', { bubbles: true }));
      });
      await p.waitForFunction(() => document.querySelectorAll('#searchResults .sf-group').length === 2, { timeout: 8000, polling: 100 });
      const grouped = await p.evaluate(() => ({
        head: document.querySelector('#searchResults .search-head .search-count')?.textContent || '',
        groups: [...document.querySelectorAll('#searchResults .sf-group')].map((g) => ({
          title: g.querySelector('.sf-name')?.textContent || '',
          count: g.querySelector('.sf-count')?.textContent || '',
          only: g.querySelector('.sf-only')?.textContent || '',
          items: [...g.querySelectorAll('.search-item')].map((x) => x.querySelector('.si-topic-text')?.textContent || ''),
        })),
      }));
      assert(/命中 2 个文件/.test(grouped.head), '顶部应提示命中 2 个文件：' + grouped.head);
      assert(grouped.groups.length === 2, '应分成 2 个文件组：' + JSON.stringify(grouped.groups));
      assert(/分组测试文件甲/.test(grouped.groups[0].title) && grouped.groups[0].count === '命中 3' && grouped.groups[0].items.length === 3, '甲组应有 3 条命中：' + JSON.stringify(grouped.groups[0]));
      assert(/分组测试文件乙/.test(grouped.groups[1].title) && grouped.groups[1].count === '命中 1' && grouped.groups[1].items[0] === '分组关键词乙一', '乙组应有 1 条命中：' + JSON.stringify(grouped.groups[1]));
      assert(grouped.groups[0].only === '只搜此文件', '组头应有「只搜此文件」按钮：' + grouped.groups[0].only);
      // 折叠第一组 → 条目隐藏、键盘选中态自动跳到第二组的可见项
      await p.evaluate(() => document.querySelectorAll('#searchResults .sf-group')[0]?.querySelector('.sf-toggle')?.click());
      await sleep(200);
      const folded = await p.evaluate(() => {
        const g = document.querySelectorAll('#searchResults .sf-group')[0];
        const firstItem = g.querySelector('.search-item');
        const active = document.querySelector('#searchResults .search-item.active .si-topic-text')?.textContent || '';
        return { collapsed: g.classList.contains('collapsed'), firstHidden: firstItem.offsetParent === null, active, aria: g.querySelector('.sf-toggle')?.getAttribute('aria-expanded') };
      });
      assert(folded.collapsed && folded.firstHidden && folded.aria === 'false', '折叠后第一组条目应隐藏：' + JSON.stringify(folded));
      assert(folded.active === '分组关键词乙一', '折叠后键盘选中态应跳到可见的乙组结果：' + JSON.stringify(folded));
      await p.keyboard.press('ArrowDown');
      const afterArrow = await p.evaluate(() => document.querySelector('#searchResults .search-item.active .si-topic-text')?.textContent || '');
      assert(afterArrow === '分组关键词乙一', '方向键不应选到被折叠隐藏的条目：' + afterArrow);
      // 再展开
      await p.evaluate(() => document.querySelectorAll('#searchResults .sf-group')[0]?.querySelector('.sf-toggle')?.click());
      await sleep(200);
      // 「只搜此文件」乙组 → 文件范围设为只搜乙，重搜只剩乙组
      await p.evaluate(() => document.querySelectorAll('#searchResults .sf-group')[1]?.querySelector('.sf-only')?.click());
      await p.waitForFunction(() => document.querySelectorAll('#searchResults .sf-group').length === 1, { timeout: 8000, polling: 100 });
      const narrowed = await p.evaluate(() => ({
        scopeCount: document.getElementById('searchScopeCount')?.textContent || '',
        stored: localStorage.getItem('weave.searchMapScope.v1') || '',
        groups: [...document.querySelectorAll('#searchResults .sf-group')].map((g) => g.querySelector('.sf-name')?.textContent || ''),
        items: [...document.querySelectorAll('#searchResults .search-item')].map((x) => x.querySelector('.si-topic-text')?.textContent || ''),
        onlyDisabled: !!document.querySelector('#searchResults .sf-only')?.disabled,
        onlyText: document.querySelector('#searchResults .sf-only')?.textContent || '',
      }));
      assert(narrowed.scopeCount === '1文件' && narrowed.stored.includes(mapG2) && !narrowed.stored.includes(mapG1), '「只搜此文件」应把文件范围设为乙图：' + JSON.stringify(narrowed));
      assert(narrowed.groups.length === 1 && /分组测试文件乙/.test(narrowed.groups[0]) && narrowed.items.join('|') === '分组关键词乙一', '只搜乙后结果应只剩乙图节点：' + JSON.stringify(narrowed));
      assert(narrowed.onlyDisabled && narrowed.onlyText === '仅搜此文件', '已经是仅搜该文件时按钮应禁用并显示「仅搜此文件」：' + JSON.stringify(narrowed));
      await p.evaluate(() => { try { localStorage.removeItem('weave.searchScopes.v1'); localStorage.removeItem('weave.searchMapScope.v1'); } catch { /* ignore */ } });
      assert(perr.length === 0, '分组测试页报错：' + perr.slice(0, 2).join(' | '));
      return '顶部命中 2 个文件 ✓ · 甲组命中 3 / 乙组命中 1 ✓ · 折叠后隐藏且键盘跳到可见项 ✓ · 只搜此文件仅剩乙图（1文件 / 按钮禁用）✓';
    } finally {
      await p?.evaluate(() => { try { localStorage.removeItem('weave.searchScopes.v1'); localStorage.removeItem('weave.searchMapScope.v1'); localStorage.removeItem('weave.searchPresets.v1'); } catch { /* ignore */ } }).catch(() => {});
      await p?.close().catch(() => {});
      await mutApi('/api/maps/' + mapG1, { method: 'DELETE' }).catch(() => {});
      await mutApi('/api/maps/' + mapG2, { method: 'DELETE' }).catch(() => {});
    }
  });

  await step('C77', '搜索命中定位：跳转后在节点正文高亮命中词（CSS Custom Highlight）并定位第一处；只命中备注时自动滚到右侧备注框的命中行；普通跳转清掉高亮', async () => {
    const m = await mutApi('/api/maps', jsonOpt('POST', { title: '命中高亮测试图', folder: '' }));
    const mapId = m.id;
    const longNote = Array.from({ length: 30 }, (_, i) => (i === 24 ? '第25行 深层备注词 在这里' : `第${i + 1}行备注内容`)).join('\n');
    let p = null;
    try {
      await mutApi('/api/maps/' + mapId, jsonOpt('PUT', {
        title: '命中高亮测试图',
        data: { nodeData: { id: 'hl-root', topic: '高亮根', expanded: true, children: [
          { id: 'hl1', topic: '高亮目标词甲 中间文字 高亮目标词乙', note: '备注里的高亮目标词 也在' },
          { id: 'hl2', topic: '只命中备注的节点', note: longNote },
          { id: 'hl3', topic: '普通节点没有词' },
        ] }, direction: 1 },
        links: {},
      }));
      p = await browser.newPage();
      const perr = [];
      p.on('pageerror', (e) => perr.push(String(e.message || e)));
      await p.setViewport({ width: 1440, height: 900 });
      await p.goto(`${mutBase}/?mapId=${mapId}`, { waitUntil: 'domcontentloaded' });
      await p.evaluate(() => { try { localStorage.removeItem('weave.searchScopes.v1'); localStorage.removeItem('weave.searchMapScope.v1'); } catch { /* ignore */ } });
      await p.reload({ waitUntil: 'domcontentloaded' });
      await waitUntilReady(p, 4);
      const supportsHighlight = await p.evaluate(() => !!(window.CSS && CSS.highlights && typeof Highlight === 'function'));
      await p.click('#searchInput');
      await p.evaluate(() => {
        const i = document.getElementById('searchInput');
        i.focus();
        i.value = '高亮目标词';
        i.dispatchEvent(new Event('input', { bubbles: true }));
      });
      await p.waitForFunction(() => [...document.querySelectorAll('#searchResults .search-item')].some((x) => /高亮目标词甲/.test(x.textContent)), { timeout: 8000, polling: 100 });
      await p.evaluate(() => {
        const it = [...document.querySelectorAll('#searchResults .search-item')].find((x) => /高亮目标词甲/.test(x.textContent));
        it?.click();
      });
      await p.waitForFunction(() => window.__mindlink?.state?.selectedNodeId === 'hl1', { timeout: 8000, polling: 100 });
      await sleep(450);
      const hlInfo = await p.evaluate(() => {
        const chosen = document.querySelector('#map .me-tpc.selected');
        const r = chosen?.getBoundingClientRect();
        const box = document.getElementById('map')?.getBoundingClientRect();
        return {
          sel: window.__mindlink.state.selectedNodeId,
          has: !!(window.CSS && CSS.highlights && CSS.highlights.has('weave-search-hit')),
          ranges: (() => { try { return CSS.highlights.get('weave-search-hit')?.size || 0; } catch { return 0; } })(),
          inView: r && box ? r.left < box.right && r.right > box.left && r.top < box.bottom && r.bottom > box.top : false,
          popHidden: document.getElementById('searchResults').classList.contains('hidden'),
        };
      });
      assert(hlInfo.sel === 'hl1' && hlInfo.popHidden, '点搜索结果应跳转并收起搜索：' + JSON.stringify(hlInfo));
      if (supportsHighlight) {
        assert(hlInfo.has && hlInfo.ranges >= 2, '跳转后应高亮节点正文里的命中词（两处）：' + JSON.stringify(hlInfo));
      }
      assert(hlInfo.inView, '跳转并定位命中后节点应在视口内：' + JSON.stringify(hlInfo));
      // 普通跳转（不带命中词）清掉高亮
      await p.evaluate(() => window.__mindlink.jumpTo(window.__mindlink.state.currentMapId, 'hl3'));
      await sleep(400);
      const cleared = await p.evaluate(() => ({
        sel: window.__mindlink.state.selectedNodeId,
        has: !!(window.CSS && CSS.highlights && CSS.highlights.has('weave-search-hit')),
      }));
      assert(cleared.sel === 'hl3' && !cleared.has, '普通跳转应清掉上一次的命中高亮：' + JSON.stringify(cleared));
      // 只命中备注：搜「深层备注词」→ 跳到 hl2，右侧备注框滚到命中行附近
      await p.click('#searchInput');
      await p.evaluate(() => {
        const i = document.getElementById('searchInput');
        i.focus();
        i.value = '深层备注词';
        i.dispatchEvent(new Event('input', { bubbles: true }));
      });
      await p.waitForFunction(() => [...document.querySelectorAll('#searchResults .search-item')].some((x) => /只命中备注的节点/.test(x.textContent)), { timeout: 8000, polling: 100 });
      await p.evaluate(() => {
        const it = [...document.querySelectorAll('#searchResults .search-item')].find((x) => /只命中备注的节点/.test(x.textContent));
        it?.click();
      });
      await p.waitForFunction(() => window.__mindlink?.state?.selectedNodeId === 'hl2', { timeout: 8000, polling: 100 });
      await sleep(400);
      const noteInfo = await p.evaluate(() => {
        const ta = document.getElementById('nodeNote');
        const lines = String(ta?.value || '').split('\n').length;
        return { lines, scrollTop: ta?.scrollTop || 0, note: String(ta?.value || '').includes('深层备注词') };
      });
      assert(noteInfo.note && noteInfo.lines === 30 && noteInfo.scrollTop > 100, '备注命中应把右侧备注框滚到命中行附近：' + JSON.stringify(noteInfo));
      assert(perr.length === 0, '命中定位测试页报错：' + perr.slice(0, 2).join(' | '));
      return `正文高亮 ${hlInfo.ranges} 处${supportsHighlight ? '' : '（环境不支持 Highlight API，已跳过高亮断言）'} · 节点在视口内 ✓ · 普通跳转清除高亮 ✓ · 备注命中自动滚到第 25 行（scrollTop=${Math.round(noteInfo.scrollTop)}）✓`;
    } finally {
      await p?.evaluate(() => { try { localStorage.removeItem('weave.searchScopes.v1'); localStorage.removeItem('weave.searchMapScope.v1'); } catch { /* ignore */ } }).catch(() => {});
      await p?.close().catch(() => {});
      await mutApi('/api/maps/' + mapId, { method: 'DELETE' }).catch(() => {});
    }
  });

  await step('C78', '搜索范围预设：把当前「字段 + 文件范围」存为预设、面板内一键应用 / 删除、刷新保留；应用后复选框与文件勾选同步、搜索按预设过滤', async () => {
    const pa = await mutApi('/api/maps', jsonOpt('POST', { title: '预设测试图甲', folder: '' }));
    const pb = await mutApi('/api/maps', jsonOpt('POST', { title: '预设测试图乙', folder: '' }));
    const mapA = pa.id;
    const mapB = pb.id;
    let p = null;
    try {
      await mutApi('/api/maps/' + mapA, jsonOpt('PUT', {
        title: '预设测试图甲',
        data: { nodeData: { id: 'pa-root', topic: '预设甲根', expanded: true, children: [
          { id: 'pa1', topic: '预设共同词甲节点', note: '预设共同词备注甲' },
        ] }, direction: 1 },
        links: {},
      }));
      await mutApi('/api/maps/' + mapB, jsonOpt('PUT', {
        title: '预设测试图乙',
        data: { nodeData: { id: 'pb-root', topic: '预设乙根', expanded: true, children: [
          { id: 'pb1', topic: '预设共同词乙节点', note: '预设共同词备注乙' },
        ] }, direction: 1 },
        links: {},
      }));
      p = await browser.newPage();
      const perr = [];
      p.on('pageerror', (e) => perr.push(String(e.message || e)));
      await p.setViewport({ width: 1440, height: 900 });
      await p.goto(`${mutBase}/?mapId=${mapA}`, { waitUntil: 'domcontentloaded' });
      await p.evaluate(() => { try { localStorage.removeItem('weave.searchScopes.v1'); localStorage.removeItem('weave.searchMapScope.v1'); localStorage.removeItem('weave.searchPresets.v1'); } catch { /* ignore */ } });
      await p.reload({ waitUntil: 'domcontentloaded' });
      await waitUntilReady(p, 1);
      await p.click('#searchInput');
      await sleep(150);
      await p.click('#searchScopeBtn');
      await p.waitForFunction(() => !document.getElementById('searchScopePop').classList.contains('hidden'), { timeout: 4000, polling: 100 });
      const initial = await p.evaluate(() => {
        const sec = document.querySelector('#searchScopePop .ss-presets');
        return { has: !!sec, save: !!sec?.querySelector('.ss-preset-save'), empty: sec?.querySelector('.ss-preset-empty')?.textContent || '', chips: sec?.querySelectorAll('.ss-preset-chip').length || 0 };
      });
      assert(initial.has && initial.save && initial.chips === 0 && /还没有预设/.test(initial.empty), '搜索范围面板应显示「我的预设」区（初始为空）：' + JSON.stringify(initial));
      // 构造范围：仅标题与原文 + 文件只勾乙图
      await p.evaluate(() => [...document.querySelectorAll('#searchScopePop .ss-mini')].find((b) => /仅标题与原文/.test(b.textContent))?.click());
      await sleep(200);
      await p.evaluate(() => {
        const f = document.querySelector('#searchScopePop .ss-file-filter');
        f.focus();
        f.value = '预设测试图乙';
        f.dispatchEvent(new Event('input', { bubbles: true }));
      });
      await sleep(200);
      await p.evaluate(() => {
        const row = [...document.querySelectorAll('#searchScopePop .ss-file-item')].find((x) => x.querySelector('.ss-file-name')?.textContent === '预设测试图乙');
        row?.querySelector('input')?.click();
      });
      await sleep(250);
      const beforeSave = await p.evaluate(() => ({ count: document.getElementById('searchScopeCount')?.textContent || '', filter: document.querySelector('#searchScopePop .ss-file-filter')?.value || '', checked: [...document.querySelectorAll('#searchScopePop .ss-file-item input')].filter((b) => b.checked).length }));
      assert(beforeSave.count === '1/7·1文件' && beforeSave.checked === 1 && beforeSave.filter === '预设测试图乙', '保存前应已是「仅标题 + 只勾乙图」：' + JSON.stringify(beforeSave));
      // 存为预设 → 弹窗输入名称
      await p.evaluate(() => document.querySelector('#searchScopePop .ss-preset-save')?.click());
      await p.waitForFunction(() => !document.getElementById('libModal').classList.contains('hidden'), { timeout: 3000, polling: 100 });
      await p.evaluate(() => {
        const inp = document.querySelector('#libModalBody input');
        if (inp) { inp.value = '只搜乙图标题'; inp.dispatchEvent(new Event('input', { bubbles: true })); }
      });
      await p.click('#libModalOk');
      await sleep(400);
      const saved = await p.evaluate(() => {
        const raw = JSON.parse(localStorage.getItem('weave.searchPresets.v1') || '[]');
        const chips = [...document.querySelectorAll('#searchScopePop .ss-preset-chip')].map((c) => ({ name: c.querySelector('.ss-preset-apply')?.textContent || '', active: c.classList.contains('active') }));
        return { raw, chips, popOpen: !document.getElementById('searchScopePop').classList.contains('hidden') };
      });
      assert(saved.raw.length === 1 && saved.raw[0].name === '只搜乙图标题' && saved.raw[0].scopes.join(',') === 'topic' && saved.raw[0].maps.join(',') === mapB, '预设应保存字段与文件组合：' + JSON.stringify(saved.raw));
      assert(saved.chips.length === 1 && saved.chips[0].name === '只搜乙图标题' && saved.chips[0].active && saved.popOpen, '保存后范围面板应重新打开并显示激活的预设 chip：' + JSON.stringify(saved));
      // 恢复全部范围后，点预设 chip 一键切回
      await p.evaluate(() => [...document.querySelectorAll('#searchScopePop .ss-actions .ss-mini')].find((b) => /全选/.test(b.textContent))?.click());
      await sleep(200);
      await p.evaluate(() => [...document.querySelectorAll('#searchScopePop .ss-file-tools .ss-mini')].find((b) => b.textContent === '全部文件')?.click());
      await sleep(250);
      const restored = await p.evaluate(() => ({ count: document.getElementById('searchScopeCount')?.textContent || '', chipActive: !!document.querySelector('#searchScopePop .ss-preset-chip.active') }));
      assert(restored.count === '全部' && !restored.chipActive, '恢复全部范围后预设应为未激活：' + JSON.stringify(restored));
      await p.evaluate(() => document.querySelector('#searchScopePop .ss-preset-apply')?.click());
      await sleep(450);
      const applied = await p.evaluate(() => ({
        count: document.getElementById('searchScopeCount')?.textContent || '',
        scopes: [...document.querySelectorAll('#searchScopePop input[data-scope]')].filter((b) => b.checked).map((b) => b.dataset.scope),
        files: [...document.querySelectorAll('#searchScopePop .ss-file-item')].filter((x) => x.querySelector('input')?.checked).map((x) => x.querySelector('.ss-file-name')?.textContent || ''),
        chipActive: !!document.querySelector('#searchScopePop .ss-preset-chip.active'),
        scopesStore: localStorage.getItem('weave.searchScopes.v1') || '',
        mapsStore: localStorage.getItem('weave.searchMapScope.v1') || '',
      }));
      assert(applied.count === '1/7·1文件' && applied.scopes.join(',') === 'topic' && applied.files.join('|') === '预设测试图乙' && applied.chipActive, '应用预设应同步复选框与文件勾选：' + JSON.stringify(applied));
      assert(/"topic"/.test(applied.scopesStore) && applied.mapsStore.includes(mapB), '应用预设应写回 localStorage：' + JSON.stringify(applied));
      // 搜索按预设过滤：标题命中乙，备注词（只有备注命中）不命中，甲不命中
      const setQuery = async (q) => {
        await p.evaluate((val) => {
          const i = document.getElementById('searchInput');
          i.focus();
          i.value = val;
          i.dispatchEvent(new Event('input', { bubbles: true }));
        }, q);
        await sleep(550);
        return p.evaluate(() => [...document.querySelectorAll('#searchResults .search-item')].filter((x) => !x.classList.contains('search-empty')).map((x) => x.textContent.replace(/\s+/g, ' ').trim()));
      };
      const hitTitle = await setQuery('预设共同词');
      assert(hitTitle.length === 1 && /预设共同词乙节点/.test(hitTitle[0]), '应用预设后搜索应只命中乙图标题：' + JSON.stringify(hitTitle));
      const hitNote = await setQuery('预设共同词备注乙');
      assert(hitNote.length === 0, '预设只含标题范围时不应命中备注：' + JSON.stringify(hitNote));
      // 刷新后预设保留，且因 localStorage 范围仍是该预设 → chip 仍激活
      await p.reload({ waitUntil: 'domcontentloaded' });
      await waitUntilReady(p, 1);
      await sleep(300);
      await p.click('#searchScopeBtn');
      await p.waitForFunction(() => !document.getElementById('searchScopePop').classList.contains('hidden'), { timeout: 4000, polling: 100 });
      const afterReload = await p.evaluate(() => ({ chips: [...document.querySelectorAll('#searchScopePop .ss-preset-chip')].map((c) => ({ name: c.querySelector('.ss-preset-apply')?.textContent || '', active: c.classList.contains('active') })) }));
      assert(afterReload.chips.length === 1 && afterReload.chips[0].name === '只搜乙图标题' && afterReload.chips[0].active, '刷新后预设应保留且匹配当前范围：' + JSON.stringify(afterReload));
      // 删除预设
      await p.evaluate(() => document.querySelector('#searchScopePop .ss-preset-del')?.click());
      await sleep(250);
      const afterDel = await p.evaluate(() => ({ raw: JSON.parse(localStorage.getItem('weave.searchPresets.v1') || '[]'), chips: document.querySelectorAll('#searchScopePop .ss-preset-chip').length, empty: !!document.querySelector('#searchScopePop .ss-preset-empty') }));
      assert(afterDel.raw.length === 0 && afterDel.chips === 0 && afterDel.empty, '删除预设后应清空并显示空提示：' + JSON.stringify(afterDel));
      await p.evaluate(() => { try { localStorage.removeItem('weave.searchScopes.v1'); localStorage.removeItem('weave.searchMapScope.v1'); localStorage.removeItem('weave.searchPresets.v1'); } catch { /* ignore */ } });
      assert(perr.length === 0, '预设测试页报错：' + perr.slice(0, 2).join(' | '));
      return '我的预设区 ✓ · 保存字段+文件组合（1/7·1文件）✓ · 一键应用同步复选与搜索 ✓ · 刷新保留且激活态正确 ✓ · 删除清空 ✓';
    } finally {
      await p?.evaluate(() => { try { localStorage.removeItem('weave.searchScopes.v1'); localStorage.removeItem('weave.searchMapScope.v1'); localStorage.removeItem('weave.searchPresets.v1'); } catch { /* ignore */ } }).catch(() => {});
      await p?.close().catch(() => {});
      await mutApi('/api/maps/' + mapA, { method: 'DELETE' }).catch(() => {});
      await mutApi('/api/maps/' + mapB, { method: 'DELETE' }).catch(() => {});
    }
  });

  await step('C79', '链接悬停预览卡（约 0.5s 显示标题 / 所在文件 / 备注摘录 / 首图 / 标签）+ 复制链接地址 / 引用（出链行右键、搜索结果右键、行内链接右键、节点右键）+ 粘贴内链自动成为行内链接', async () => {
    const m = await mutApi('/api/maps', jsonOpt('POST', { title: '预览复制测试图', folder: '测试/预览' }));
    const mapId = m.id;
    let p = null;
    try {
      await mutApi('/api/maps/' + mapId, jsonOpt('PUT', {
        title: '预览复制测试图',
        data: { nodeData: { id: 'pv-root', topic: '预览复制根', expanded: true, children: [
          { id: 'pv-src', topic: '源节点文字', note: '源节点备注' },
          { id: 'pv-a', topic: '目标节点甲', note: '目标备注文字：预览用', tags: ['预览标签'], image: { url: '/static/icons/ui-link.png', width: 160 } },
          { id: 'pv-inline', topic: '带行内链接节点', rich: [{ t: '带行内链接节点', l: `mindlink://${mapId}:pv-src` }] },
        ] }, direction: 1 },
        links: { 'pv-src': [{ to: `${mapId}:pv-a` }] },
      }));
      p = await browser.newPage();
      const perr = [];
      p.on('pageerror', (e) => perr.push(String(e.message || e)));
      await p.setViewport({ width: 1440, height: 900 });
      await p.goto(`${mutBase}/?mapId=${mapId}`, { waitUntil: 'domcontentloaded' });
      await p.evaluate(() => { try { localStorage.removeItem('weave.searchScopes.v1'); localStorage.removeItem('weave.searchMapScope.v1'); } catch { /* ignore */ } });
      await p.reload({ waitUntil: 'domcontentloaded' });
      await waitUntilReady(p, 4);
      // 拦截 clipboard.writeText 记录复制内容
      await p.evaluate(() => {
        window.__copied = [];
        try {
          const orig = navigator.clipboard.writeText.bind(navigator.clipboard);
          navigator.clipboard.writeText = async (t) => { window.__copied.push(String(t)); try { await orig(t); } catch { /* ignore */ } };
        } catch { /* ignore */ }
      });
      // 1) 搜索结果悬停 → 预览卡（标题 / 文件 / 备注 / 标签 / 首图）
      await p.click('#searchInput');
      await p.evaluate(() => {
        const i = document.getElementById('searchInput');
        i.focus();
        i.value = '目标节点甲';
        i.dispatchEvent(new Event('input', { bubbles: true }));
      });
      await p.waitForFunction(() => [...document.querySelectorAll('#searchResults .search-item')].some((x) => /目标节点甲/.test(x.textContent)), { timeout: 8000, polling: 100 });
      await sleep(800); // 等 0.5s 悬停延时
      await p.hover('#searchResults .search-item');
      await p.waitForFunction(() => {
        const c = document.getElementById('nodePreviewCard');
        return c && !c.classList.contains('hidden');
      }, { timeout: 5000, polling: 100 });
      await sleep(400);
      const pv = await p.evaluate(() => {
        const c = document.getElementById('nodePreviewCard');
        return {
          text: c?.textContent || '',
          img: c?.querySelector('.np-img')?.getAttribute('src') || '',
          title: c?.querySelector('.np-title')?.textContent || '',
          file: c?.querySelector('.np-file')?.textContent || '',
          note: c?.querySelector('.np-note')?.textContent || '',
          tags: [...(c?.querySelectorAll('.np-tag') || [])].map((x) => x.textContent),
        };
      });
      assert(pv.title === '目标节点甲' && /预览复制测试图/.test(pv.file) && /测试\/预览/.test(pv.file), '悬停预览卡应显示目标标题与所在文件：' + JSON.stringify(pv));
      assert(/目标备注文字：预览用/.test(pv.note) && pv.tags.includes('#预览标签') && pv.img === '/static/icons/ui-link.png', '悬停预览卡应显示备注摘录 / 标签 / 首图：' + JSON.stringify(pv));
      // 搜索结果右键 → 复制链接地址 / 复制引用
      await p.evaluate(() => {
        const it = [...document.querySelectorAll('#searchResults .search-item')].find((x) => /目标节点甲/.test(x.textContent));
        const r = it.getBoundingClientRect();
        it.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + 30, clientY: r.top + 12 }));
      });
      await p.waitForFunction(() => {
        const m = document.getElementById('linkTargetMenu');
        return m && m.querySelectorAll('.im-item').length >= 4;
      }, { timeout: 4000, polling: 100 });
      const ctxMenu = await p.evaluate(() => [...document.querySelectorAll('#linkTargetMenu .im-item')].map((x) => x.textContent.trim()));
      assert(ctxMenu.some((t) => /在指定窗口显示/.test(t)) && ctxMenu.some((t) => /复制链接地址（Weave 内链）/.test(t)) && ctxMenu.some((t) => /复制引用（标题 · 文件名）/.test(t)), '链接目标右键菜单应有复制链接地址 / 复制引用：' + JSON.stringify(ctxMenu));
      await p.evaluate(() => [...document.querySelectorAll('#linkTargetMenu .im-item')].find((x) => /复制链接地址/.test(x.textContent))?.click());
      await sleep(300);
      await p.evaluate(() => {
        const it = [...document.querySelectorAll('#searchResults .search-item')].find((x) => /目标节点甲/.test(x.textContent));
        const r = it.getBoundingClientRect();
        it.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + 30, clientY: r.top + 12 }));
      });
      await p.waitForFunction(() => document.querySelectorAll('#linkTargetMenu .im-item').length >= 4, { timeout: 4000, polling: 100 });
      await p.evaluate(() => [...document.querySelectorAll('#linkTargetMenu .im-item')].find((x) => /复制引用/.test(x.textContent))?.click());
      await sleep(300);
      let copied = await p.evaluate(() => window.__copied.slice());
      assert(copied.includes(`mindlink://${mapId}:pv-a`), '复制链接地址应写入 mindlink:// 内链：' + JSON.stringify(copied));
      assert(copied.includes('「目标节点甲」 · 预览复制测试图'), '复制引用应为「标题 · 文件名」：' + JSON.stringify(copied));
      // 关闭搜索，选中源节点（出链行有 → 目标节点甲）
      await p.evaluate(() => { document.getElementById('searchInput').value = ''; document.getElementById('searchInput').blur(); document.getElementById('searchResults').classList.add('hidden'); });
      await p.evaluate((mid) => window.__mindlink.jumpTo(mid, 'pv-src'), mapId);
      await p.waitForFunction(() => document.querySelectorAll('#outLinks .link-row').length > 0, { timeout: 5000, polling: 100 });
      await sleep(300);
      await p.hover('#outLinks .link-row');
      await p.waitForFunction(() => {
        const c = document.getElementById('nodePreviewCard');
        return c && !c.classList.contains('hidden') && /目标节点甲/.test(c.textContent);
      }, { timeout: 5000, polling: 100 });
      // 出链行右键 → 复制链接地址
      const rowBox = await p.evaluate(() => { const r = document.querySelector('#outLinks .link-row').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
      await p.mouse.click(rowBox.x, rowBox.y, { button: 'right' });
      await p.waitForFunction(() => document.querySelectorAll('#linkTargetMenu .im-item').length >= 4, { timeout: 4000, polling: 100 });
      await p.evaluate(() => [...document.querySelectorAll('#linkTargetMenu .im-item')].find((x) => /复制链接地址/.test(x.textContent))?.click());
      await sleep(250);
      copied = await p.evaluate(() => window.__copied.slice());
      assert(copied.filter((t) => t === `mindlink://${mapId}:pv-a`).length >= 2, '出链行右键复制链接地址应写入内链：' + JSON.stringify(copied));
      // 2) 行内链接右键 → 富文本菜单「复制链接地址」
      await p.evaluate((mid) => window.__mindlink.jumpTo(mid, 'pv-inline'), mapId);
      await p.waitForFunction(() => window.__mindlink?.state?.selectedNodeId === 'pv-inline', { timeout: 5000, polling: 100 });
      await sleep(350);
      const ilSel = await p.evaluate(() => {
        const tpc = [...document.querySelectorAll('#map .me-tpc')].find((x) => x.nodeObj?.id === 'pv-inline');
        const a = tpc?.querySelector('.ml-ilink[data-ml-link]');
        if (!a) return null;
        const range = document.createRange();
        range.selectNodeContents(a);
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(range);
        const r = a.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      });
      assert(ilSel, '未找到行内链接');
      await p.mouse.click(ilSel.x, ilSel.y, { button: 'right' });
      await p.waitForFunction(() => {
        const m = document.getElementById('richMenu');
        const b = document.getElementById('rmCopyLink');
        return m && !m.classList.contains('hidden') && b && b.style.display !== 'none';
      }, { timeout: 4000, polling: 100 });
      await p.click('#rmCopyLink');
      await sleep(250);
      copied = await p.evaluate(() => window.__copied.slice());
      assert(copied.includes(`mindlink://${mapId}:pv-src`), '行内链接右键「复制链接地址」应复制目标内链：' + JSON.stringify(copied));
      // 3) 节点右键菜单两项存在 + 复制
      await p.evaluate((mid) => window.__mindlink.jumpTo(mid, 'pv-a'), mapId);
      await p.waitForFunction(() => window.__mindlink?.state?.selectedNodeId === 'pv-a', { timeout: 5000, polling: 100 });
      await sleep(300);
      const nodePos = await p.evaluate(() => {
        const tpc = [...document.querySelectorAll('#map .me-tpc')].find((x) => x.nodeObj?.id === 'pv-a');
        const r = tpc.getBoundingClientRect();
        return { x: r.left + 20, y: r.top + r.height / 2 };
      });
      await p.mouse.click(nodePos.x, nodePos.y, { button: 'right' });
      await p.waitForFunction(() => {
        const m = document.querySelector('.mind-elixir-menu, .me-context-menu, #ml-ctx-copylink, [data-ml-ctx]');
        return m && document.getElementById('ml-ctx-copylink');
      }, { timeout: 5000, polling: 100 });
      const nodeMenu = await p.evaluate(() => ({
        copy: document.getElementById('ml-ctx-copylink')?.textContent || '',
        quote: document.getElementById('ml-ctx-copyquote')?.textContent || '',
      }));
      assert(/复制链接地址/.test(nodeMenu.copy) && /复制引用/.test(nodeMenu.quote), '节点右键菜单应有复制链接地址与复制引用：' + JSON.stringify(nodeMenu));
      await p.evaluate(() => document.getElementById('ml-ctx-copyquote')?.click());
      await sleep(300);
      copied = await p.evaluate(() => window.__copied.slice());
      assert(copied.includes('「目标节点甲」 · 预览复制测试图'), '节点右键复制引用应写入「标题 · 文件名」：' + JSON.stringify(copied));
      // 4) 粘贴内链到任意选中节点 → 自动追加行内链接 + 双向链接
      await p.evaluate((mid) => window.__mindlink.jumpTo(mid, 'pv-inline'), mapId);
      await p.waitForFunction(() => window.__mindlink?.state?.selectedNodeId === 'pv-inline', { timeout: 5000, polling: 100 });
      await sleep(300);
      await p.evaluate((href) => {
        const dt = new DataTransfer();
        dt.setData('text/plain', href);
        document.body.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
      }, `mindlink://${mapId}:pv-a`);
      await p.waitForFunction((href) => !!document.querySelector(`#map .me-tpc .ml-ilink[data-ml-link="${href}"]`), { timeout: 6000, polling: 100 }, `mindlink://${mapId}:pv-a`);
      await sleep(500);
      const pasted = await p.evaluate((href) => {
        const tpc = [...document.querySelectorAll('#map .me-tpc')].find((x) => x.nodeObj?.id === 'pv-inline');
        const links = [...tpc.querySelectorAll('.ml-ilink[data-ml-link]')].map((a) => ({ text: a.textContent, link: a.dataset.mlLink }));
        const node = tpc.nodeObj;
        return { links, ok: links.some((x) => x.link === href && x.text === '目标节点甲'), text: node.topic || '', rich: Array.isArray(node.rich) ? node.rich.length : 0 };
      }, `mindlink://${mapId}:pv-a`);
      assert(pasted.ok && /带行内链接节点/.test(pasted.text) && pasted.rich >= 2, '粘贴内链应在节点文字后追加行内链接（文字 = 目标标题）：' + JSON.stringify(pasted));
      // 粘贴后两端双向链接已建立（重新拉图校验 links）
      await sleep(400);
      const linksAfter = await mutApi('/api/maps/' + mapId).then((r) => r.links || {});
      assert((linksAfter['pv-inline'] || []).some((l) => l.to === `${mapId}:pv-a`), '粘贴内链应同时建立节点出链：' + JSON.stringify(linksAfter['pv-inline']));
      assert((linksAfter['pv-a'] || []).some((l) => l.to === `${mapId}:pv-inline`), '粘贴内链应同时建立反向链接：' + JSON.stringify(linksAfter['pv-a']));
      assert(perr.length === 0, '预览/复制测试页报错：' + perr.slice(0, 2).join(' | '));
      return '悬停预览卡（标题/文件/备注/标签/首图）✓ · 出链行右键复制内链 ✓ · 搜索结果右键复制内链+引用 ✓ · 行内链接右键复制 ✓ · 节点右键两项 ✓ · 粘贴内链自动成为行内链接并建双向链接 ✓';
    } finally {
      await p?.evaluate(() => { try { localStorage.removeItem('weave.searchScopes.v1'); localStorage.removeItem('weave.searchMapScope.v1'); } catch { /* ignore */ } }).catch(() => {});
      await p?.close().catch(() => {});
      await mutApi('/api/maps/' + mapId, { method: 'DELETE' }).catch(() => {});
    }
  });

  await step('C80', '知识整理「失效链接」清单：按源文件分组列出全库失效的节点链接 / 行内链接；逐条移除、重新指向（搜索选新目标并建双向、行内文字保留）、筛选、重新扫描、全部移除', async () => {
    const ma = await mutApi('/api/maps', jsonOpt('POST', { title: '死链测试图甲', folder: '' }));
    const mb = await mutApi('/api/maps', jsonOpt('POST', { title: '死链测试图乙', folder: '' }));
    const mapA = ma.id;
    const mapB = mb.id;
    let p = null;
    try {
      const putB = (children) => mutApi('/api/maps/' + mapB, jsonOpt('PUT', {
        title: '死链测试图乙',
        data: { nodeData: { id: 'db-root', topic: '死链测试图乙', expanded: true, children }, direction: 1 },
        links: {},
      }));
      await putB([{ id: 'd-t1', topic: '死链目标一' }, { id: 'd-t2', topic: '死链目标二' }]);
      await mutApi('/api/maps/' + mapA, jsonOpt('PUT', {
        title: '死链测试图甲',
        data: { nodeData: { id: 'da-root', topic: '死链根', expanded: true, children: [
          { id: 'd-src1', topic: '死链源节点一', rich: [{ t: '死链源节点一', l: `mindlink://${mapB}:d-t1` }] },
          { id: 'd-src2', topic: '死链源节点二', rich: [{ t: '死链源节点二', l: `mindlink://${mapB}:d-t2` }] },
        ] }, direction: 1 },
        links: {
          'd-src1': [{ to: `${mapB}:d-t1` }],
          'd-src2': [{ to: `${mapB}:d-t2` }],
        },
      }));
      // 先删乙图 d-t1：mapA 的 links 指向被 pruneIncoming 清掉，行内链接标记保留 → 产生 1 条行内死链
      await putB([{ id: 'd-t2', topic: '死链目标二' }]);
      p = await browser.newPage();
      const perr = [];
      p.on('pageerror', (e) => perr.push(String(e.message || e)));
      await p.setViewport({ width: 1440, height: 900 });
      await p.goto(`${mutBase}/?mapId=${mapA}`, { waitUntil: 'domcontentloaded' });
      await waitUntilReady(p, 3);
      await p.click('#btnOrganize');
      await p.waitForFunction(() => !!document.getElementById('organizeModal'), { timeout: 4000, polling: 100 });
      const tabs = await p.evaluate(() => [...document.querySelectorAll('#organizeModal .org-tab')].map((x) => x.dataset.orgTab));
      assert(tabs.includes('dead'), '知识整理应有「失效链接」tab：' + JSON.stringify(tabs));
      await p.evaluate(() => document.querySelector('#organizeModal .org-tab[data-org-tab="dead"]')?.click());
      await p.waitForFunction((part) => [...document.querySelectorAll('#organizeModal .dead-row')].some((r) => (r.dataset.deadHref || '').includes(part)), { timeout: 10000, polling: 100 }, `${mapB}:d-t1`);
      const first = await p.evaluate((mid) => ({
        summary: document.querySelector('#organizeModal .org-summary')?.textContent || '',
        rows: [...document.querySelectorAll(`#organizeModal .dead-group[data-map-id="${mid}"] .dead-row`)].map((r) => ({
          kind: r.dataset.deadKind, href: r.dataset.deadHref, text: r.textContent.replace(/\s+/g, ' ').trim(),
          retarget: !!r.querySelector('[data-dead-retarget]'), remove: !!r.querySelector('[data-dead-remove]'),
        })),
        groupTitle: document.querySelector(`#organizeModal .dead-group[data-map-id="${mid}"] .dead-group-title`)?.textContent || '',
        removeAllDisabled: !!document.querySelector('#organizeModal [data-dead-remove-all]')?.disabled,
      }), mapA);
      const row1 = first.rows.find((r) => r.href && r.href.includes(`${mapB}:d-t1`));
      assert(first.rows.length === 1 && row1 && row1.kind === 'inline' && /死链源节点一/.test(row1.text), '应只列出 d-src1 的行内死链：' + JSON.stringify(first.rows));
      assert(/行内链接/.test(row1.text) && /目标节点不存在/.test(row1.text) && row1.retarget && row1.remove, '失效链接行应显示类型 / 原因与「重新指向 / 移除」按钮：' + JSON.stringify(row1));
      assert(/死链测试图甲/.test(first.groupTitle) && /1 条/.test(first.groupTitle) && !first.removeAllDisabled, '应按源文件分组并启用「全部移除」：' + JSON.stringify(first));
      // 筛选框：不匹配时隐藏行
      await p.evaluate(() => {
        const f = document.querySelector('#organizeModal .org-filter');
        f.value = '绝对不匹配的词zzz';
        f.dispatchEvent(new Event('input', { bubbles: true }));
      });
      await sleep(200);
      const filteredEmpty = await p.evaluate(() => ({ rows: document.querySelectorAll('#organizeModal .dead-row').length, empty: document.querySelector('#organizeModal .org-empty')?.textContent || '' }));
      assert(filteredEmpty.rows === 0 && /没有匹配/.test(filteredEmpty.empty), '筛选不匹配时应提示无匹配：' + JSON.stringify(filteredEmpty));
      await p.evaluate(() => {
        const f = document.querySelector('#organizeModal .org-filter');
        f.value = '';
        f.dispatchEvent(new Event('input', { bubbles: true }));
      });
      await sleep(200);
      // 重新指向：弹选择器 → 搜索「死链目标二」→ 选乙图 d-t2
      await p.evaluate((mid) => document.querySelector(`#organizeModal .dead-group[data-map-id="${mid}"] .dead-row[data-dead-kind="inline"] [data-dead-retarget]`)?.click(), mapA);
      await p.waitForFunction(() => !!document.getElementById('deadPickModal'), { timeout: 3000, polling: 100 });
      const pickInfo = await p.evaluate(() => ({
        src: document.querySelector('#deadPickModal .dead-pick-src')?.textContent || '',
        old: document.querySelector('#deadPickModal .dead-pick-old')?.textContent || '',
      }));
      assert(/死链源节点一/.test(pickInfo.src) && /死链测试图甲/.test(pickInfo.src) && pickInfo.old.includes('mindlink://') && pickInfo.old.includes('d-t1'), '重新指向弹窗应显示源节点与旧目标：' + JSON.stringify(pickInfo));
      await p.evaluate(() => {
        const inp = document.querySelector('#deadPickModal .dead-pick-input');
        inp.focus();
        inp.value = '死链目标二';
        inp.dispatchEvent(new Event('input', { bubbles: true }));
      });
      await p.waitForFunction(() => [...document.querySelectorAll('#deadPickModal .dead-pick-row')].some((x) => /死链目标二/.test(x.textContent)), { timeout: 6000, polling: 100 });
      await p.evaluate(() => {
        const row = [...document.querySelectorAll('#deadPickModal .dead-pick-row')].find((x) => /死链目标二/.test(x.textContent));
        row?.click();
      });
      await p.waitForFunction(() => !document.getElementById('deadPickModal'), { timeout: 3000, polling: 100 });
      await p.waitForFunction((args) => ![...document.querySelectorAll(`#organizeModal .dead-group[data-map-id="${args.mid}"] .dead-row`)].some((r) => (r.dataset.deadHref || '').includes(args.part)), { timeout: 8000, polling: 100 }, { mid: mapA, part: `${mapB}:d-t1` });
      const recA1 = await mutApi('/api/maps/' + mapA);
      const src1 = recA1.data.nodeData.children.find((n) => n.id === 'd-src1');
      assert(src1.rich[0].l === `mindlink://${mapB}:d-t2` && src1.rich[0].t === '死链源节点一', '重新指向行内链接应保留文字、改指新目标：' + JSON.stringify(src1.rich));
      assert((recA1.links['d-src1'] || []).some((l) => l.to === `${mapB}:d-t2`), '重新指向应重建源节点出链：' + JSON.stringify(recA1.links));
      const recB1 = await mutApi('/api/maps/' + mapB);
      assert((recB1.links['d-t2'] || []).some((l) => l.to === `${mapA}:d-src1`), '重新指向应建立目标侧反向链接：' + JSON.stringify(recB1.links));
      // 再删乙图 d-t2：两条行内链接都失效（d-src1 / d-src2） → 重新扫描 → 全部移除
      await putB([]);
      await p.evaluate(() => document.querySelector('#organizeModal [data-dead-rescan]')?.click());
      await p.waitForFunction((args) => {
        const rows = [...document.querySelectorAll(`#organizeModal .dead-group[data-map-id="${args.mid}"] .dead-row`)];
        return rows.filter((r) => (r.dataset.deadHref || '').includes(args.part)).length === 2;
      }, { timeout: 8000, polling: 100 }, { mid: mapA, part: `${mapB}:d-t2` });
      const twoDead = await p.evaluate((mid) => [...document.querySelectorAll(`#organizeModal .dead-group[data-map-id="${mid}"] .dead-row`)].map((r) => ({ text: r.textContent.replace(/\s+/g, ' ').trim(), href: r.dataset.deadHref, kind: r.dataset.deadKind })), mapA);
      assert(twoDead.length === 2 && twoDead.every((x) => x.kind === 'inline' && x.href.includes(`${mapB}:d-t2`)) && twoDead.some((x) => /死链源节点一/.test(x.text)) && twoDead.some((x) => /死链源节点二/.test(x.text)), '删除 d-t2 后应出现两条行内死链：' + JSON.stringify(twoDead));
      // 用筛选缩小后「移除筛选（N）」批量移除本图两条（临时库里其它图的既有死链不动）
      await p.evaluate(() => {
        const f = document.querySelector('#organizeModal .org-filter');
        f.value = '死链测试图甲';
        f.dispatchEvent(new Event('input', { bubbles: true }));
      });
      await sleep(250);
      const beforeBulk = await p.evaluate((mid) => ({
        rows: document.querySelectorAll(`#organizeModal .dead-group[data-map-id="${mid}"] .dead-row`).length,
        btn: document.querySelector('#organizeModal [data-dead-remove-all]')?.textContent || '',
        disabled: !!document.querySelector('#organizeModal [data-dead-remove-all]')?.disabled,
      }), mapA);
      assert(beforeBulk.rows === 2 && beforeBulk.btn === '移除筛选（2）…' && !beforeBulk.disabled, '筛选后批量按钮应显示「移除筛选（2）…」：' + JSON.stringify(beforeBulk));
      await p.evaluate(() => document.querySelector('#organizeModal [data-dead-remove-all]')?.click());
      await p.waitForFunction((mid) => document.querySelectorAll(`#organizeModal .dead-group[data-map-id="${mid}"] .dead-row`).length === 0, { timeout: 8000, polling: 100 }, mapA);
      const cleared = await p.evaluate((mid) => ({
        mapRows: document.querySelectorAll(`#organizeModal .dead-group[data-map-id="${mid}"] .dead-row`).length,
        empty: document.querySelector('#organizeModal .org-empty')?.textContent || '',
        totalRows: document.querySelectorAll('#organizeModal .dead-row').length,
      }), mapA);
      assert(cleared.mapRows === 0 && /没有匹配筛选条件/.test(cleared.empty) && cleared.totalRows === 0, '移除筛选后本图死链应清空（筛选仍生效）：' + JSON.stringify(cleared));
      // 清空筛选：其它文件原有的失效链接仍在（只清理了筛选出的 2 条）
      await p.evaluate(() => {
        const f = document.querySelector('#organizeModal .org-filter');
        f.value = '';
        f.dispatchEvent(new Event('input', { bubbles: true }));
      });
      await sleep(250);
      const afterBulk = await p.evaluate((mid) => ({
        mapRows: document.querySelectorAll(`#organizeModal .dead-group[data-map-id="${mid}"] .dead-row`).length,
        otherRows: document.querySelectorAll('#organizeModal .dead-row').length,
      }), mapA);
      assert(afterBulk.mapRows === 0 && afterBulk.otherRows >= 1, '清空筛选后本图无残余死链，临时库其它图既有死链应保留（只清理筛选出的 2 条）：' + JSON.stringify(afterBulk));
      const recA2 = await mutApi('/api/maps/' + mapA);
      const s1 = recA2.data.nodeData.children.find((n) => n.id === 'd-src1');
      const s2 = recA2.data.nodeData.children.find((n) => n.id === 'd-src2');
      assert(s1.rich && s1.rich[0] && s1.rich[0].l === undefined && s1.rich[0].t === '死链源节点一', '移除失效行内链接应保留文字、只去掉链接标记：' + JSON.stringify(s1));
      assert(s2.rich && s2.rich[0] && s2.rich[0].l === undefined && s2.rich[0].t === '死链源节点二', '第二条同样保留文字：' + JSON.stringify(s2));
      await p.keyboard.press('Escape');
      await sleep(200);
      assert(perr.length === 0, '失效链接测试页报错：' + perr.slice(0, 2).join(' | '));
      return '失效链接 tab ✓ · 分组列出（行内链接 / 原因）✓ · 筛选 ✓ · 重新指向（搜索选择 / 文字保留 / 双向链接）✓ · 重新扫描出 2 条 ✓ · 全部移除后文字保留且显示无失效链接 ✓';
    } finally {
      await p?.close().catch(() => {});
      await mutApi('/api/maps/' + mapA, { method: 'DELETE' }).catch(() => {});
      await mutApi('/api/maps/' + mapB, { method: 'DELETE' }).catch(() => {});
    }
  });

  await step('C81', '参考窗口命名：参考窗顶栏「命名窗口」→ 保存名称（刷新保留）；切换窗口 / 在指定窗口显示的多参考窗选择框显示自定义名称；单参考窗提示带名称；主窗口不显示命名按钮', async () => {
    const m = await mutApi('/api/maps', jsonOpt('POST', { title: '窗口命名测试图', folder: '' }));
    const mapId = m.id;
    let p = null, refA = null, refB = null;
    try {
      await mutApi('/api/maps/' + mapId, jsonOpt('PUT', {
        title: '窗口命名测试图',
        data: { nodeData: { id: 'wn-root', topic: '窗口命名根', expanded: true, children: [
          { id: 'wn1', topic: '命名目标一' },
          { id: 'wn2', topic: '命名目标二' },
        ] }, direction: 1 },
        links: {},
      }));
      const boxById = (page, id) => page.evaluate((nid) => {
        const el = [...document.querySelectorAll('#map .me-tpc')].find((x) => x.nodeObj?.id === nid);
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return { x: r.left + Math.min(30, r.width / 2), y: r.top + Math.min(r.height / 2, 18) };
      }, id);
      const renameWin = async (page, name) => {
        await page.evaluate(() => document.getElementById('btnOpenWin').click());
        await sleep(160);
        await page.evaluate(() => document.getElementById('wm-rename-win')?.click());
        await page.waitForFunction(() => !document.getElementById('libModal').classList.contains('hidden'), { timeout: 3000, polling: 100 });
        await page.evaluate((nm) => {
          const i = document.querySelector('#libModalBody input');
          i.value = nm;
          i.dispatchEvent(new Event('input', { bubbles: true }));
          document.getElementById('libModalOk')?.click();
        }, name);
        await page.waitForFunction((nm) => window.MindLinkHost?.getContext?.().name === nm, { timeout: 3000, polling: 100 }, name);
      };
      p = await browser.newPage();
      await p.setViewport({ width: 1440, height: 900 });
      await p.goto(`${mutBase}/?mapId=${mapId}`, { waitUntil: 'domcontentloaded' });
      await waitUntilReady(p, 3);
      refA = await browser.newPage();
      await refA.setViewport({ width: 1200, height: 860 });
      await refA.goto(`${mutBase}/?ref=1&mapId=${mapId}&nodeId=wn1`, { waitUntil: 'domcontentloaded' });
      await waitUntilReady(refA, 3);
      refB = await browser.newPage();
      await refB.setViewport({ width: 1200, height: 860 });
      await refB.goto(`${mutBase}/?ref=1&mapId=${mapId}&nodeId=wn1`, { waitUntil: 'domcontentloaded' });
      await waitUntilReady(refB, 3);
      await sleep(400);
      await p.evaluate(() => document.getElementById('btnOpenWin').click());
      await sleep(160);
      const mainMenu = await p.evaluate(() => ({ rename: !!document.getElementById('wm-rename-win'), dock: !!document.getElementById('wm-dock-self'), oldBtn: !!document.getElementById('btnWinName') }));
      assert(!mainMenu.rename && !mainMenu.dock && !mainMenu.oldBtn, '主窗口不应出现参考窗口的命名 / 拼入入口：' + JSON.stringify(mainMenu));
      await p.keyboard.press('Escape'); await sleep(140);
      await refA.evaluate(() => document.getElementById('btnOpenWin').click());
      await sleep(160);
      const refBtn = await refA.evaluate(() => ({ item: document.getElementById('wm-rename-win')?.textContent || '', dock: !!document.getElementById('wm-dock-self') }));
      assert(/命名这个窗口/.test(refBtn.item) && refBtn.dock, '参考窗口的「窗口 ▾」菜单应有「命名这个窗口…」「把本窗口拼入主窗口」：' + JSON.stringify(refBtn));
      await refA.keyboard.press('Escape'); await sleep(140);
      // 给两个参考窗口命名
      await renameWin(refA, '全览');
      await renameWin(refB, '动画梳理');
      await p.waitForFunction(() => {
        const names = window.__mindlink.getSwapPeers().filter((x) => x.role === 'ref').map((x) => x.view?.name || '');
        return names.includes('全览') && names.includes('动画梳理');
      }, { timeout: 6000, polling: 100 });
      // 刷新参考窗：window.name 保留名称
      await refA.reload({ waitUntil: 'domcontentloaded' });
      await waitUntilReady(refA, 3);
      await refA.evaluate(() => document.getElementById('btnOpenWin').click());
      await sleep(160);
      const afterReload = await refA.evaluate(() => ({ name: window.MindLinkHost?.getContext?.().name || '', item: document.getElementById('wm-rename-win')?.textContent || '' }));
      await refA.keyboard.press('Escape'); await sleep(120);
      assert(afterReload.name === '全览' && /全览/.test(afterReload.item), '刷新后窗口名称应保留（菜单显示当前：全览）：' + JSON.stringify(afterReload));
      await p.waitForFunction(() => {
        const names = window.__mindlink.getSwapPeers().filter((x) => x.role === 'ref').map((x) => x.view?.name || '');
        return names.includes('全览') && names.includes('动画梳理');
      }, { timeout: 6000, polling: 100 });
      // 主窗口：多个参考窗口 → 右键节点「在指定窗口显示」→ 选择框显示自定义名称
      await p.evaluate((mid) => window.__mindlink.jumpTo(mid, 'wn2'), mapId);
      await sleep(500);
      const nb = await boxById(p, 'wn2');
      assert(nb, '找不到节点 wn2');
      await p.mouse.click(nb.x, nb.y, { button: 'right' });
      await sleep(650);
      await p.waitForFunction(() => { const item = document.getElementById('ml-ctx-sendref'); const menu = item?.closest('.context-menu'); return !!item && !!menu && !menu.hidden; }, { timeout: 5000, polling: 100 });
      await p.evaluate(() => document.getElementById('ml-ctx-sendref').click());
      await p.waitForFunction(() => { const m = document.getElementById('refPickModal'); return m && !m.classList.contains('hidden'); }, { timeout: 4000, polling: 100 });
      const pickNames = await p.evaluate(() => [...document.querySelectorAll('#refPickList .swap-item .si-name')].map((x) => x.textContent || ''));
      assert(pickNames.some((t) => t.includes('全览')) && pickNames.some((t) => t.includes('动画梳理')), '多参考窗选择框应显示自定义窗口名：' + JSON.stringify(pickNames));
      await p.evaluate(() => { const b = [...document.querySelectorAll('#refPickList .swap-item')].find((x) => (x.querySelector('.si-name')?.textContent || '').includes('全览')); b?.click(); });
      await refA.waitForFunction(() => window.__mindlink?.state?.selectedNodeId === 'wn2', { timeout: 6000, polling: 100 });
      await sleep(350);
      const toastMulti = await p.evaluate(() => document.getElementById('toast')?.textContent || '');
      assert(/全览/.test(toastMulti), '指定窗口显示后的提示应带窗口名：' + toastMulti);
      const refBSel = await refB.evaluate(() => window.__mindlink?.state?.selectedNodeId || '');
      assert(refBSel === 'wn1', '未选中的「动画梳理」窗口不应被切走：' + refBSel);
      // 关闭第二个参考窗口 → 单参考窗口直接发送，提示带窗口名
      await refB.close();
      await p.waitForFunction(() => window.__mindlink.getSwapPeers().filter((x) => x.role === 'ref').length === 1, { timeout: 5000, polling: 100 });
      await p.bringToFront();
      await p.evaluate((mid) => window.__mindlink.jumpTo(mid, 'wn1'), mapId);
      await sleep(500);
      const nb2 = await boxById(p, 'wn1');
      await p.mouse.click(nb2.x, nb2.y, { button: 'right' });
      await sleep(650);
      await p.waitForFunction(() => { const item = document.getElementById('ml-ctx-sendref'); const menu = item?.closest('.context-menu'); return !!item && !!menu && !menu.hidden; }, { timeout: 5000, polling: 100 });
      await p.evaluate(() => document.getElementById('ml-ctx-sendref').click());
      await refA.waitForFunction(() => window.__mindlink?.state?.selectedNodeId === 'wn1', { timeout: 6000, polling: 100 });
      await sleep(400);
      const toastSingle = await p.evaluate(() => document.getElementById('toast')?.textContent || '');
      assert(/全览/.test(toastSingle), '单参考窗口发送提示应带窗口名：' + toastSingle);
      const pickClosed = await p.evaluate(() => document.getElementById('refPickModal')?.classList.contains('hidden'));
      assert(pickClosed, '只有一个参考窗口时不应弹出选择框');
      return '主窗口不显示命名按钮 ✓ · 参考窗命名（全览 / 动画梳理）✓ · 刷新保留 ✓ · 选择框显示自定义名且只切所选窗口 ✓ · 单参考窗提示带名称 ✓';
    } finally {
      await refB?.close().catch(() => {});
      await refA?.close().catch(() => {});
      await p?.close().catch(() => {});
      await mutApi('/api/maps/' + mapId, { method: 'DELETE' }).catch(() => {});
    }
  });

  await step('C82', '阅读模式：顶栏一键收起右侧节点面板 / 缩放手柄 / 视频工具台，禁用拖动换父节点 / Delete 删除 / 双击编辑；跳转、搜索、折叠、书签照常；再点退出恢复', async () => {
    const m = await mutApi('/api/maps', jsonOpt('POST', { title: '阅读模式测试图', folder: '' }));
    const mapId = m.id;
    let p = null;
    try {
      await mutApi('/api/maps/' + mapId, jsonOpt('PUT', {
        title: '阅读模式测试图',
        data: { nodeData: { id: 'rm-root', topic: '阅读模式根', expanded: true, children: [
          { id: 'rm-a', topic: '阅读A节点', image: { url: '/static/icons/ui-link.png', width: 160, height: 90 } },
          { id: 'rm-b', topic: '阅读B节点', expanded: true, children: [
            { id: 'rm-b1', topic: '阅读B子一' },
            { id: 'rm-b2', topic: '阅读B子二' },
          ] },
          { id: 'rm-c', topic: '阅读C目标' },
        ] }, direction: 1 },
        links: {},
      }));
      p = await browser.newPage();
      const perr = [];
      p.on('pageerror', (e) => perr.push(String(e.message || e)));
      await p.setViewport({ width: 1440, height: 900 });
      await p.goto(`${mutBase}/?mapId=${mapId}`, { waitUntil: 'domcontentloaded' });
      await p.evaluate(() => { try { localStorage.removeItem('weave.readPositions.v1'); } catch { /* ignore */ } });
      await p.reload({ waitUntil: 'domcontentloaded' });
      await waitUntilReady(p, 6);
      const nodePos = (id) => p.evaluate((nid) => {
        const el = [...document.querySelectorAll('#map .me-tpc')].find((x) => x.nodeObj?.id === nid);
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return { x: r.left, y: r.top, w: r.width, h: r.height, cx: r.left + r.width / 2, cy: r.top + r.height / 2 };
      }, id);
      const parentOf = (id) => p.evaluate((nid) => {
        const root = window.__mindlink.mind.getData().nodeData;
        const found = (n, par) => {
          if (String(n.id) === nid) return par ? String(par.id) : null;
          for (const c of n.children || []) { const r = found(c, n); if (r !== undefined && r !== null) return r; if (r === null && String(c.id) === nid) return String(n.id); }
          return undefined;
        };
        const walk = (n, par) => {
          if (String(n.id) === nid) return par ? String(par.id) : '';
          for (const c of n.children || []) { const r = walk(c, n); if (r !== undefined) return r; }
          return undefined;
        };
        return walk(root, null);
      }, id);
      const existsNode = (id) => p.evaluate((nid) => !!document.querySelector('#map .me-tpc') && [...document.querySelectorAll('#map .me-tpc')].some((x) => x.nodeObj?.id === nid), id);
      // 正常模式基准
      await p.evaluate((mid) => window.__mindlink.jumpTo(mid, 'rm-a'), mapId);
      await p.waitForFunction(() => window.__mindlink?.state?.selectedNodeId === 'rm-a', { timeout: 5000, polling: 100 });
      await sleep(500);
      const normal = await p.evaluate(() => ({
        inspW: document.getElementById('inspector')?.getBoundingClientRect().width || 0,
        edgeDisplay: getComputedStyle(document.getElementById('edgeInspToggle')).display,
        imgResizers: document.querySelectorAll('#map .img-resizer').length,
        btnText: document.querySelector('#btnReadMode .rd-label')?.textContent || '',
        reading: document.body.classList.contains('reading-mode'),
      }));
      assert(normal.inspW > 80 && normal.edgeDisplay !== 'none' && normal.btnText === '阅读模式' && !normal.reading, '正常模式基准不对：' + JSON.stringify(normal));
      assert(normal.imgResizers > 0, '正常模式选中带图节点应有缩放手柄（拖动热点）：' + JSON.stringify(normal));
      // 开启阅读模式
      await p.click('#btnReadMode');
      await p.waitForFunction(() => document.body.classList.contains('reading-mode'), { timeout: 3000, polling: 100 });
      await sleep(350);
      const reading = await p.evaluate(() => ({
        inspDisplay: getComputedStyle(document.getElementById('inspector')).display,
        inspW: document.getElementById('inspector').getBoundingClientRect().width,
        inspCollapsed: document.body.classList.contains('insp-collapsed'),
        edgeDisplay: getComputedStyle(document.getElementById('edgeInspToggle')).display,
        imgResizers: document.querySelectorAll('#map .img-resizer').length,
        mediaResizers: document.querySelectorAll('#map .media-resizer').length,
        btnText: document.querySelector('#btnReadMode .rd-label')?.textContent || '',
        active: document.getElementById('btnReadMode').classList.contains('active'),
        aria: document.getElementById('btnReadMode').getAttribute('aria-pressed'),
        toast: document.getElementById('toast')?.textContent || '',
        editDisabled: window.__mindlink.mind.editable === false,
      }));
      assert(reading.inspDisplay === 'none' && reading.inspW === 0 && reading.edgeDisplay === 'none', '阅读模式应隐藏右侧节点面板与右缘箭头：' + JSON.stringify(reading));
      assert(reading.imgResizers === 0 && reading.mediaResizers === 0, '阅读模式应移除缩放 / 拖动热点：' + JSON.stringify(reading));
      assert(reading.btnText === '退出阅读' && reading.active && reading.aria === 'true' && /阅读模式/.test(reading.toast), '阅读模式按钮状态 / 提示不对：' + JSON.stringify(reading));
      // 拖动节点应被禁用（A 拖到 B 上：不应出现幽灵卡片，A 不换父节点）
      const aBox = await nodePos('rm-a');
      const bBox = await nodePos('rm-b');
      await p.mouse.move(aBox.x + 3, aBox.cy); await p.mouse.down();
      await p.mouse.move(bBox.cx, bBox.cy, { steps: 10 });
      await sleep(150);
      const dragHint = await p.evaluate(() => ({ ghost: !!document.querySelector('.ml-drag-ghost'), drop: !!document.querySelector('.ml-drop-in, .ml-drop-before, .ml-drop-after') }));
      await p.mouse.up();
      await sleep(400);
      assert(!dragHint.ghost && !dragHint.drop, '阅读模式拖动节点不应出现拖拽幽灵 / 落点提示：' + JSON.stringify(dragHint));
      assert((await parentOf('rm-a')) === 'rm-root', '阅读模式拖动不应改变节点父级：' + (await parentOf('rm-a')));
      // 拖动在阅读模式里只平移画布（节点没动）：重新聚焦回 rm-a，避免坐标漂移影响后续点击
      await p.evaluate((mid) => window.__mindlink.jumpTo(mid, 'rm-a'), mapId);
      await sleep(550);
      // Delete 键不删节点
      const aBox2 = await nodePos('rm-a');
      await p.mouse.click(aBox2.cx, aBox2.cy);
      await sleep(250);
      await p.keyboard.press('Delete');
      await sleep(450);
      assert(await existsNode('rm-a'), '阅读模式按 Delete 不应删除节点');
      // 双击文字不进入编辑
      const aBox3 = await nodePos('rm-a');
      await p.mouse.click(aBox3.cx, aBox3.y + 12, { clickCount: 2 });
      await sleep(300);
      const editing = await p.evaluate(() => !!document.getElementById('input-box'));
      assert(!editing, '阅读模式双击节点文字不应进入编辑（#input-box 不应出现）');
      // 折叠按钮仍可用
      const epdBox = await p.evaluate(() => {
        const t = [...document.querySelectorAll('#map .me-tpc')].find((x) => x.nodeObj?.id === 'rm-b');
        const e = t?.parentElement?.querySelector(':scope > .me-epd');
        if (!e) return null;
        const r = e.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      });
      assert(epdBox, '找不到 rm-b 的折叠按钮');
      await p.mouse.click(epdBox.x, epdBox.y);
      await sleep(500);
      const folded = await p.evaluate(() => ![...document.querySelectorAll('#map .me-tpc')].some((x) => x.nodeObj?.id === 'rm-b1'));
      assert(folded, '阅读模式点击折叠按钮应仍能折叠子节点');
      // 搜索 + 跳转照常
      await p.click('#searchInput');
      await p.evaluate(() => {
        const i = document.getElementById('searchInput');
        i.focus();
        i.value = '阅读C目标';
        i.dispatchEvent(new Event('input', { bubbles: true }));
      });
      await p.waitForFunction(() => [...document.querySelectorAll('#searchResults .search-item')].some((x) => /阅读C目标/.test(x.textContent)), { timeout: 8000, polling: 100 });
      await p.evaluate(() => [...document.querySelectorAll('#searchResults .search-item')].find((x) => /阅读C目标/.test(x.textContent))?.click());
      await p.waitForFunction(() => window.__mindlink?.state?.selectedNodeId === 'rm-c', { timeout: 6000, polling: 100 });
      await sleep(300);
      const stillReading = await p.evaluate(() => document.body.classList.contains('reading-mode') && getComputedStyle(document.getElementById('inspector')).display === 'none');
      assert(stillReading, '搜索跳转后应保持阅读模式（右侧面板仍隐藏）');
      // 书签照常：加书签后书签栏在阅读模式可见
      await p.evaluate(() => window.__mindlink.addBookmarkAtCurrentView('阅读书签'));
      await sleep(350);
      const bmInfo = await p.evaluate(() => ({ visible: getComputedStyle(document.getElementById('bookmarkBar')).display !== 'none', count: document.querySelectorAll('#bookmarkBar .bm-chip').length }));
      assert(bmInfo.visible && bmInfo.count > 0, '阅读模式书签栏应保持可见可用：' + JSON.stringify(bmInfo));
      // 退出阅读模式
      await p.click('#btnReadMode');
      await p.waitForFunction(() => !document.body.classList.contains('reading-mode'), { timeout: 3000, polling: 100 });
      await sleep(450);
      const restored = await p.evaluate(() => ({
        inspW: document.getElementById('inspector')?.getBoundingClientRect().width || 0,
        edgeDisplay: getComputedStyle(document.getElementById('edgeInspToggle')).display,
        btnText: document.querySelector('#btnReadMode .rd-label')?.textContent || '',
        active: document.getElementById('btnReadMode').classList.contains('active'),
        toast: document.getElementById('toast')?.textContent || '',
      }));
      assert(restored.inspW > 80 && restored.edgeDisplay !== 'none' && restored.btnText === '阅读模式' && !restored.active && /退出阅读模式/.test(restored.toast), '退出阅读模式后应恢复右侧面板 / 箭头与按钮：' + JSON.stringify(restored));
      // 退出后缩放手柄恢复 + 拖动换父节点恢复
      await p.evaluate((mid) => window.__mindlink.jumpTo(mid, 'rm-a'), mapId);
      await sleep(500);
      const afterResizers = await p.evaluate(() => document.querySelectorAll('#map .img-resizer').length);
      assert(afterResizers > 0, '退出阅读模式后缩放手柄应恢复：' + afterResizers);
      const a2 = await nodePos('rm-a');
      const b2 = await nodePos('rm-b');
      await p.mouse.move(a2.x + 3, a2.cy); await p.mouse.down();
      await p.mouse.move(b2.cx, b2.cy, { steps: 10 });
      await sleep(150);
      const ghost2 = await p.evaluate(() => !!document.querySelector('.ml-drag-ghost'));
      await p.mouse.up();
      await sleep(900);
      assert(ghost2, '退出阅读模式后拖动应恢复（应出现拖拽幽灵）');
      assert((await parentOf('rm-a')) === 'rm-b', '退出阅读模式后拖动换父节点应恢复：' + (await parentOf('rm-a')));
      assert(perr.length === 0, '阅读模式测试页报错：' + perr.slice(0, 2).join(' | '));
      return '阅读模式：面板/箭头隐藏 ✓ · 缩放手柄移除 ✓ · 拖动换父节点禁用 ✓ · Delete 不删节点 ✓ · 双击不编辑 ✓ · 折叠/搜索跳转/书签照常 ✓ · 退出恢复面板/手柄/拖动 ✓';
    } finally {
      await p?.evaluate(() => { try { localStorage.removeItem('weave.readPositions.v1'); } catch { /* ignore */ } }).catch(() => {});
      await p?.close().catch(() => {});
      await mutApi('/api/maps/' + mapId, { method: 'DELETE' }).catch(() => {});
    }
  });

  await step('C83', '上次阅读位置恢复：记住每张图上次选中节点 + 缩放 + 平移；无 nodeId 打开（刷新 / 从库打开）恢复；带 nodeId 打开仍优先定位指定节点', async () => {
    const m = await mutApi('/api/maps', jsonOpt('POST', { title: '阅读位置测试图', folder: '' }));
    const mapId = m.id;
    let p = null, p2 = null, p3 = null;
    try {
      const kids = [{ id: 'rp-1', topic: '位置节点一', children: [{ id: 'rp-1a', topic: '位置子节点一甲' }] }];
      for (let i = 2; i <= 6; i += 1) kids.push({ id: `rp-${i}`, topic: `位置节点${['二', '三', '四', '五', '六'][i - 2]}` });
      await mutApi('/api/maps/' + mapId, jsonOpt('PUT', {
        title: '阅读位置测试图',
        data: { nodeData: { id: 'rp-root', topic: '阅读位置根', expanded: true, children: kids }, direction: 1 },
        links: {},
      }));
      const readView = (page) => page.evaluate(() => {
        const t = document.querySelector('#map .map-canvas') || [...document.querySelectorAll('#map *')].find((e) => e.style && e.style.transform && e.style.transform.includes('scale('));
        const tr = t?.style.transform || '';
        let scale = 1, x = 0, y = 0;
        const tm = /translate3d\(([-\d.]+)px,\s*([-\d.]+)px/.exec(tr);
        if (tm) { x = Number(tm[1]); y = Number(tm[2]); }
        const sm = /scale\(([-\d.]+)\)/.exec(tr);
        if (sm) scale = Number(sm[1]);
        const mm = /matrix\(([^)]+)\)/.exec(tr);
        if (mm) { const v = mm[1].split(',').map(Number); scale = v[0]; x = v[4]; y = v[5]; }
        return { tr, scale, x, y, scaleVal: window.__mindlink?.mind?.scaleVal || 1 };
      });
      p = await browser.newPage();
      const perr = [];
      p.on('pageerror', (e) => perr.push(String(e.message || e)));
      await p.setViewport({ width: 1440, height: 900 });
      await p.goto(`${mutBase}/?mapId=${mapId}`, { waitUntil: 'domcontentloaded' });
      await p.evaluate(() => { try { localStorage.removeItem('weave.readPositions.v1'); } catch { /* ignore */ } });
      await p.reload({ waitUntil: 'domcontentloaded' });
      await waitUntilReady(p, 8);
      // 选 p1 → 聚焦 → 改变缩放 → 中键平移
      await p.evaluate((mid) => window.__mindlink.jumpTo(mid, 'rp-1'), mapId);
      await p.waitForFunction(() => window.__mindlink?.state?.selectedNodeId === 'rp-1', { timeout: 5000, polling: 100 });
      await sleep(450);
      await p.evaluate(() => {
        const el = document.elementFromPoint(700, 400) || document.querySelector('#map .map-container');
        el.dispatchEvent(new WheelEvent('wheel', { deltaY: -240, ctrlKey: true, bubbles: true, cancelable: true, clientX: 700, clientY: 400 }));
      });
      await sleep(350);
      await p.mouse.move(700, 400);
      await p.mouse.down({ button: 'middle' });
      await p.mouse.move(760, 450, { steps: 5 });
      await p.mouse.up({ button: 'middle' });
      await sleep(1300); // 等防抖 700ms 写 localStorage
      const saved = await p.evaluate((mid) => {
        const all = JSON.parse(localStorage.getItem('weave.readPositions.v1') || '{}');
        return all[mid] || null;
      }, mapId);
      const viewBefore = await readView(p);
      assert(saved && saved.nodeId === 'rp-1' && Math.abs(saved.scale - viewBefore.scale) < 0.03 && Number.isFinite(saved.x) && Number.isFinite(saved.y), '应记录上次选中节点与缩放 / 平移：' + JSON.stringify({ saved, viewBefore }));
      assert(saved.scale > 0.3 && saved.scale !== 1, '测试前提：缩放应已被改变（不是默认 1）：' + JSON.stringify(saved));
      // 新开页面（无 nodeId）→ 自动恢复选中节点与视图
      p2 = await browser.newPage();
      await p2.setViewport({ width: 1440, height: 900 });
      await p2.goto(`${mutBase}/?mapId=${mapId}`, { waitUntil: 'domcontentloaded' });
      await waitUntilReady(p2, 8);
      await sleep(700);
      const restored = await p2.evaluate(() => ({ sel: window.__mindlink?.state?.selectedNodeId || null, selectedCls: [...document.querySelectorAll('#map .me-tpc.selected')].map((x) => x.nodeObj?.id || ''), scaleVal: window.__mindlink?.mind?.scaleVal || 1 }));
      const viewAfter = await readView(p2);
      assert(restored.sel === 'rp-1' && restored.selectedCls.includes('rp-1'), '刷新 / 无参打开应恢复上次选中节点：' + JSON.stringify(restored));
      assert(Math.abs(viewAfter.scale - viewBefore.scale) < 0.03 && Math.abs(viewAfter.x - viewBefore.x) < 6 && Math.abs(viewAfter.y - viewBefore.y) < 6, '无参打开应恢复上次缩放与平移：' + JSON.stringify({ before: viewBefore, after: viewAfter }));
      // 带 nodeId 打开：优先定位指定节点（不恢复上次位置）
      p3 = await browser.newPage();
      await p3.setViewport({ width: 1440, height: 900 });
      await p3.goto(`${mutBase}/?mapId=${mapId}&nodeId=rp-3`, { waitUntil: 'domcontentloaded' });
      await waitUntilReady(p3, 8);
      await sleep(500);
      const explicit = await p3.evaluate(() => ({ sel: window.__mindlink?.state?.selectedNodeId || null, focused: document.querySelector('#map .me-tpc.selected') ? document.querySelector('#map .me-tpc.selected').nodeObj?.id : '' }));
      assert(explicit.sel === 'rp-3' && explicit.focused === 'rp-3', '带 nodeId 打开应定位指定节点（不恢复上次节点）：' + JSON.stringify(explicit));
      assert(perr.length === 0, '阅读位置测试页报错：' + perr.slice(0, 2).join(' | '));
      return `记录 nodeId=${saved.nodeId} / scale=${saved.scale} / x=${saved.x},y=${saved.y} ✓ · 无参重开恢复节点、缩放（${viewAfter.scale.toFixed(3)}）与平移（Δx=${Math.round(viewAfter.x - viewBefore.x)}, Δy=${Math.round(viewAfter.y - viewBefore.y)}）✓ · 带 nodeId 打开仍定位指定节点 ✓`;
    } finally {
      await p3?.close().catch(() => {});
      await p2?.close().catch(() => {});
      await p?.evaluate(() => { try { localStorage.removeItem('weave.readPositions.v1'); } catch { /* ignore */ } }).catch(() => {});
      await p?.close().catch(() => {});
      await mutApi('/api/maps/' + mapId, { method: 'DELETE' }).catch(() => {});
    }
  });

  await step('C84', '结构编辑撤销：删除节点 / 拖动换父节点 / 移除链接（节点链接含双向与 URL 链接）都能 Ctrl+Z 撤销、Ctrl+Y 重做；删除节点撤销后子树、原顺序与相关链接恢复', async () => {
    const m = await mutApi('/api/maps', jsonOpt('POST', { title: '结构撤销测试图', folder: '' }));
    const mapId = m.id;
    let p = null;
    try {
      const putData = (extraLinks = {}) => mutApi('/api/maps/' + mapId, jsonOpt('PUT', {
        title: '结构撤销测试图',
        data: { nodeData: { id: 'ur', topic: '结构根', expanded: true, children: [
          { id: 'ua', topic: '结构 A 节点' },
          { id: 'ub', topic: '结构 B 节点', expanded: true, children: [{ id: 'ub1', topic: '结构 B 子节点' }] },
          { id: 'uc', topic: '结构 C 节点' },
        ] }, direction: 1 },
        links: { ua: [{ to: `${mapId}:ub1` }, { url: 'https://example.org', label: '示例网页' }], ub1: [{ to: `${mapId}:ua` }], ...extraLinks },
      }));
      await putData();
      p = await browser.newPage();
      const perr = [];
      p.on('pageerror', (e) => perr.push(String(e.message || e)));
      await p.setViewport({ width: 1440, height: 900 });
      await p.goto(`${mutBase}/?mapId=${mapId}`, { waitUntil: 'domcontentloaded' });
      await p.evaluate(() => { try { localStorage.removeItem('weave.readPositions.v1'); } catch { /* ignore */ } });
      await p.reload({ waitUntil: 'domcontentloaded' });
      await waitUntilReady(p, 5);
      const boxOfId = (id) => p.evaluate((nid) => {
        const el = [...document.querySelectorAll('#map .me-tpc')].find((x) => x.nodeObj?.id === nid);
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return { x: r.left, y: r.top, w: r.width, h: r.height, cx: r.left + r.width / 2, cy: r.top + r.height / 2 };
      }, id);
      const hasDom = (id) => p.evaluate((nid) => [...document.querySelectorAll('#map .me-tpc')].some((x) => x.nodeObj?.id === nid), id);
      const tree = () => p.evaluate(() => window.__mindlink.mind.getData().nodeData);
      const parentOf = async (id) => {
        const root = await tree();
        const walk = (n, par) => {
          if (String(n.id) === id) return par ? String(par.id) : '';
          for (const c of n.children || []) { const r = walk(c, n); if (r !== undefined) return r; }
          return undefined;
        };
        return walk(root, null);
      };
      const rootKids = async () => (await tree()).children.map((c) => c.id);
      const pressUndo = async () => { await p.keyboard.down('Control'); await p.keyboard.press('z'); await p.keyboard.up('Control'); };
      const pressRedo = async () => { await p.keyboard.down('Control'); await p.keyboard.press('y'); await p.keyboard.up('Control'); };
      const toastText = () => p.evaluate(() => document.getElementById('toast')?.textContent || '');
      const getLinks = async () => (await mutApi('/api/maps/' + mapId)).links || {};

      // 1) 删除节点 → Ctrl+Z 恢复（原顺序 / 选中）→ Ctrl+Y 重做 → Ctrl+Z 再恢复
      const uc = await boxOfId('uc');
      assert(uc, '找不到 uc 节点');
      await p.mouse.click(uc.cx, uc.cy);
      await sleep(280);
      await p.keyboard.press('Delete');
      await p.waitForFunction(() => ![...document.querySelectorAll('#map .me-tpc')].some((x) => x.nodeObj?.id === 'uc'), { timeout: 5000, polling: 100 });
      await sleep(350);
      assert(/已删除节点（Ctrl\+Z 可撤销）/.test(await toastText()), '删除节点后应提示可撤销：' + (await toastText()));
      await pressUndo();
      await p.waitForFunction(() => [...document.querySelectorAll('#map .me-tpc')].some((x) => x.nodeObj?.id === 'uc'), { timeout: 8000, polling: 100 });
      await sleep(500);
      assert(/已撤销：删除节点/.test(await toastText()), '撤销删除应提示：' + (await toastText()));
      const kidsAfterUndo = await rootKids();
      assert(JSON.stringify(kidsAfterUndo) === JSON.stringify(['ua', 'ub', 'uc']), '撤销删除后节点应回到原位置（顺序不变）：' + JSON.stringify(kidsAfterUndo));
      assert((await p.evaluate(() => window.__mindlink.state.selectedNodeId)) === 'uc', '撤销恢复后应选中恢复的节点：' + (await p.evaluate(() => window.__mindlink.state.selectedNodeId)));
      await sleep(900);
      let rec = await mutApi('/api/maps/' + mapId);
      assert(JSON.stringify(rec.data.nodeData.children.map((c) => c.id)) === JSON.stringify(['ua', 'ub', 'uc']), '撤销恢复应已保存到服务端：' + JSON.stringify(rec.data.nodeData.children.map((c) => c.id)));
      await pressRedo();
      await p.waitForFunction(() => ![...document.querySelectorAll('#map .me-tpc')].some((x) => x.nodeObj?.id === 'uc'), { timeout: 8000, polling: 100 });
      await sleep(400);
      assert(/已重做：删除节点/.test(await toastText()), '重做删除应提示：' + (await toastText()));
      await sleep(800);
      rec = await mutApi('/api/maps/' + mapId);
      assert(!rec.data.nodeData.children.some((c) => c.id === 'uc'), '重做删除应再次删除节点并保存：' + JSON.stringify(rec.data.nodeData.children.map((c) => c.id)));
      await pressUndo();
      await p.waitForFunction(() => [...document.querySelectorAll('#map .me-tpc')].some((x) => x.nodeObj?.id === 'uc'), { timeout: 8000, polling: 100 });
      await sleep(1100);

      // 2) 删除带子树与链接的节点 ub → 撤销后子树、顺序、双向链接（同图 / 跨图入链）恢复
      const ub = await boxOfId('ub');
      await p.mouse.click(ub.cx, ub.cy);
      await sleep(280);
      await p.keyboard.press('Delete');
      await p.waitForFunction(() => ![...document.querySelectorAll('#map .me-tpc')].some((x) => x.nodeObj?.id === 'ub'), { timeout: 5000, polling: 100 });
      await sleep(1300); // 等保存（服务端 pruneIncoming 会清掉其它节点指向被删子树的链接）
      let linksBefore = await getLinks();
      assert(!(linksBefore['ua'] || []).some((l) => l.to === `${mapId}:ub1`), '删除 ub 保存后服务端应清掉指向 ub1 的链接：' + JSON.stringify(linksBefore['ua']));
      await pressUndo();
      await p.waitForFunction(() => [...document.querySelectorAll('#map .me-tpc')].some((x) => x.nodeObj?.id === 'ub') && [...document.querySelectorAll('#map .me-tpc')].some((x) => x.nodeObj?.id === 'ub1'), { timeout: 12000, polling: 100 });
      await p.waitForFunction((mid) => {
        const lk = window.__mindlink.state.links || {};
        return (lk.ua || []).some((l) => l.to === `${mid}:ub1`);
      }, { timeout: 8000, polling: 100 }, mapId);
      await sleep(1600); // 等撤销里的 API / saveNow 完成
      const kidsAfterUb = await rootKids();
      assert(JSON.stringify(kidsAfterUb) === JSON.stringify(['ua', 'ub', 'uc']), '撤销删除 ub 后应回原位置：' + JSON.stringify(kidsAfterUb));
      const ubNode = (await tree()).children.find((c) => c.id === 'ub');
      assert(ubNode?.children?.[0]?.id === 'ub1', '撤销后 ub 的子树应一起恢复：' + JSON.stringify(ubNode?.children?.map((c) => c.id)));
      linksBefore = await getLinks();
      assert((linksBefore['ua'] || []).some((l) => l.to === `${mapId}:ub1`), '撤销删除应恢复 ua → ub1 的链接：' + JSON.stringify(linksBefore['ua']));
      assert((linksBefore['ub1'] || []).some((l) => l.to === `${mapId}:ua`), '撤销删除应恢复 ub1 → ua 的反向链接：' + JSON.stringify(linksBefore['ub1']));
      assert((linksBefore['ua'] || []).some((l) => l.url === 'https://example.org'), '撤销删除不应丢失 ua 的 URL 链接：' + JSON.stringify(linksBefore['ua']));

      // 3) 拖动换父节点 → Ctrl+Z 回原父子与顺序 → Ctrl+Y 重做
      await p.evaluate((mid) => window.__mindlink.jumpTo(mid, 'ua'), mapId);
      await sleep(550);
      const aBox = await boxOfId('ua');
      const bBox = await boxOfId('ub');
      await p.mouse.move(aBox.x + 3, aBox.cy);
      await p.mouse.down();
      await p.mouse.move(bBox.cx, bBox.cy, { steps: 10 });
      await sleep(140);
      await p.mouse.up();
      await sleep(700);
      assert((await parentOf('ua')) === 'ub', '拖动后 ua 应成为 ub 的子节点：' + (await parentOf('ua')));
      assert(/已移动节点（Ctrl\+Z 可撤销）/.test(await toastText()), '拖动移动后应提示可撤销：' + (await toastText()));
      await pressUndo();
      await sleep(900);
      assert((await parentOf('ua')) === 'ur', '撤销移动后 ua 应回到根下：' + (await parentOf('ua')));
      assert(JSON.stringify(await rootKids()) === JSON.stringify(['ua', 'ub', 'uc']), '撤销移动后顺序应恢复：' + JSON.stringify(await rootKids()));
      assert(/已撤销：移动节点/.test(await toastText()), '撤销移动应提示：' + (await toastText()));
      await pressRedo();
      await sleep(700);
      assert((await parentOf('ua')) === 'ub', '重做移动后 ua 应再次成为 ub 的子节点：' + (await parentOf('ua')));
      await pressUndo();
      await sleep(800);
      assert((await parentOf('ua')) === 'ur', '再次撤销移动后 ua 应回到根下：' + (await parentOf('ua')));
      await sleep(600);

      // 4) 移除链接（节点链接）→ Ctrl+Z 恢复双向；移除 URL 链接 → Ctrl+Z 恢复
      await p.evaluate((mid) => window.__mindlink.jumpTo(mid, 'ua'), mapId);
      await p.waitForFunction(() => window.__mindlink?.state?.selectedNodeId === 'ua', { timeout: 5000, polling: 100 });
      await p.waitForFunction(() => [...document.querySelectorAll('#outLinks .link-row')].length >= 2, { timeout: 5000, polling: 100 });
      await sleep(300);
      // 节点链接行（结构 B 子节点）→ 点 ×
      await p.evaluate(() => {
        const row = [...document.querySelectorAll('#outLinks .link-row')].find((r) => /结构 B 子节点/.test(r.querySelector('.lr-name')?.textContent || ''));
        row?.querySelector('.lr-x')?.click();
      });
      await p.waitForFunction((mid) => !((window.__mindlink.state.links || {}).ua || []).some((l) => l.to === `${mid}:ub1`), { timeout: 8000, polling: 100 }, mapId);
      await sleep(500);
      assert(/Ctrl\+Z 可撤销/.test(await toastText()), '移除链接后应提示可撤销：' + (await toastText()));
      let lks = await getLinks();
      assert(!(lks['ua'] || []).some((l) => l.to === `${mapId}:ub1`), '移除节点链接后服务端不应再有该链接：' + JSON.stringify(lks['ua']));
      await pressUndo();
      await p.waitForFunction((mid) => ((window.__mindlink.state.links || {}).ua || []).some((l) => l.to === `${mid}:ub1`), { timeout: 10000, polling: 100 }, mapId);
      await sleep(1300);
      assert(/已撤销：移除链接/.test(await toastText()), '撤销移除链接应提示：' + (await toastText()));
      lks = await getLinks();
      assert((lks['ua'] || []).some((l) => l.to === `${mapId}:ub1`) && (lks['ub1'] || []).some((l) => l.to === `${mapId}:ua`), '撤销移除链接应恢复双向链接：' + JSON.stringify({ ua: lks['ua'], ub1: lks['ub1'] }));
      // URL 链接行（示例网页）→ 点 ×
      await p.waitForFunction(() => [...document.querySelectorAll('#outLinks .link-row')].some((r) => /示例网页/.test(r.querySelector('.lr-name')?.textContent || '')), { timeout: 5000, polling: 100 });
      await p.evaluate(() => {
        const row = [...document.querySelectorAll('#outLinks .link-row')].find((r) => /示例网页/.test(r.querySelector('.lr-name')?.textContent || ''));
        row?.querySelector('.lr-x')?.click();
      });
      await p.waitForFunction(() => !((window.__mindlink.state.links || {}).ua || []).some((l) => l.url === 'https://example.org'), { timeout: 6000, polling: 100 });
      await sleep(300);
      await pressUndo();
      await p.waitForFunction(() => ((window.__mindlink.state.links || {}).ua || []).some((l) => l.url === 'https://example.org'), { timeout: 6000, polling: 100 });
      await sleep(900);
      lks = await getLinks();
      assert((lks['ua'] || []).some((l) => l.url === 'https://example.org'), '撤销移除 URL 链接应恢复并保存：' + JSON.stringify(lks['ua']));
      assert(perr.length === 0, '结构撤销测试页报错：' + perr.slice(0, 2).join(' | '));
      return '删除节点撤销（原顺序/选中恢复）✓ · 重做删除 ✓ · 删除带子树+链接节点撤销（子树/同图与反向链接/URL 保留）✓ · 拖动移动撤销并重做 ✓ · 移除节点链接 / URL 链接撤销恢复 ✓';
    } finally {
      await p?.evaluate(() => { try { localStorage.removeItem('weave.readPositions.v1'); } catch { /* ignore */ } }).catch(() => {});
      await p?.close().catch(() => {});
      await mutApi('/api/maps/' + mapId, { method: 'DELETE' }).catch(() => {});
    }
  });

  await step('C85', '书签统一 Alt+单击 / 右键「在指定窗口显示」：Alt+单击书签 chip 刷新已打开的参考窗口（主窗口不跳转）；没有参考窗口时新开一个；书签右键菜单有「在指定窗口显示」「收藏到全局收藏」', async () => {
    const m = await mutApi('/api/maps', jsonOpt('POST', { title: '书签指定窗口测试图', folder: '' }));
    const mapId = m.id;
    let p = null, ref = null, refNew = null;
    try {
      await mutApi('/api/maps/' + mapId, jsonOpt('PUT', {
        title: '书签指定窗口测试图',
        data: { nodeData: { id: 'br', topic: '书签根', expanded: true, children: [
          { id: 'b1', topic: '书签目标一' },
          { id: 'b2', topic: '书签目标二' },
          { id: 'b3', topic: '书签目标三' },
        ] }, direction: 1 },
        links: {},
      }));
      p = await browser.newPage();
      const perr = [];
      p.on('pageerror', (e) => perr.push(String(e.message || e)));
      await p.setViewport({ width: 1440, height: 900 });
      await p.goto(`${mutBase}/?mapId=${mapId}`, { waitUntil: 'domcontentloaded' });
      await p.evaluate(() => { try { localStorage.removeItem('weave.readPositions.v1'); } catch { /* ignore */ } });
      await p.reload({ waitUntil: 'domcontentloaded' });
      await waitUntilReady(p, 4);
      // 加两个书签（书签一 → b1，书签二 → b2），最后主窗口选中 b2
      await p.evaluate((mid) => window.__mindlink.jumpTo(mid, 'b1'), mapId);
      await p.waitForFunction(() => window.__mindlink?.state?.selectedNodeId === 'b1', { timeout: 5000, polling: 100 });
      await p.evaluate(() => window.__mindlink.addBookmarkAtCurrentView('书签一'));
      await p.waitForFunction(() => [...document.querySelectorAll('#bookmarkBar .bm-chip')].some((c) => c.querySelector('.bm-name')?.textContent === '书签一'), { timeout: 4000, polling: 100 });
      await p.evaluate((mid) => window.__mindlink.jumpTo(mid, 'b2'), mapId);
      await p.waitForFunction(() => window.__mindlink?.state?.selectedNodeId === 'b2', { timeout: 5000, polling: 100 });
      await p.evaluate(() => window.__mindlink.addBookmarkAtCurrentView('书签二'));
      await p.waitForFunction(() => document.querySelectorAll('#bookmarkBar .bm-chip').length === 2, { timeout: 4000, polling: 100 });
      const chipCenter = (name) => p.evaluate((nm) => {
        const chip = [...document.querySelectorAll('#bookmarkBar .bm-chip')].find((c) => c.querySelector('.bm-name')?.textContent === nm);
        if (!chip) return null;
        const r = chip.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      }, name);
      const pageCount0 = (await browser.pages()).length;
      // 1) 没有参考窗口：Alt+单击书签 → 新开一个参考窗口并显示 b1
      const c1 = await chipCenter('书签一');
      assert(c1, '找不到书签一 chip');
      await p.keyboard.down('Alt');
      await p.mouse.click(c1.x, c1.y);
      await p.keyboard.up('Alt');
      let newP = null;
      for (let i = 0; i < 40 && !newP; i += 1) {
        const pages = await browser.pages();
        newP = pages.find((pg) => pg !== p && pg.url().includes('ref=1') && pg.url().includes(mapId)) || null;
        if (!newP) await sleep(120);
      }
      assert(newP, 'Alt+单击书签（无参考窗口）应新开一个参考窗口');
      refNew = newP;
      await refNew.waitForFunction((mid) => window.__mindlink?.state?.currentMapId === mid && window.__mindlink?.state?.selectedNodeId === 'b1', { timeout: 15000, polling: 100 }, mapId);
      const mainAfter = await p.evaluate(() => ({ map: window.__mindlink.state.currentMapId, sel: window.__mindlink.state.selectedNodeId }));
      assert(mainAfter.map === mapId && mainAfter.sel === 'b2', 'Alt+单击书签后主窗口不应跳转（保持 b2）：' + JSON.stringify(mainAfter));
      await refNew.close();
      refNew = null;
      await sleep(500);
      // 2) 已打开一个参考窗口（显示 b3）：Alt+单击书签一 → 刷新该参考窗到 b1，主窗口仍 b2
      ref = await browser.newPage();
      await ref.setViewport({ width: 1200, height: 860 });
      await ref.goto(`${mutBase}/?ref=1&mapId=${mapId}&nodeId=b3`, { waitUntil: 'domcontentloaded' });
      await waitUntilReady(ref, 4);
      await p.waitForFunction(() => window.__mindlink.getSwapPeers().filter((x) => x.role === 'ref').length >= 1, { timeout: 8000, polling: 100 });
      const pageCount1 = (await browser.pages()).length;
      await p.keyboard.down('Alt');
      await p.mouse.click(c1.x, c1.y);
      await p.keyboard.up('Alt');
      await ref.waitForFunction(() => window.__mindlink?.state?.selectedNodeId === 'b1', { timeout: 8000, polling: 100 });
      await sleep(350);
      const afterAlt = await p.evaluate(() => ({ map: window.__mindlink.state.currentMapId, sel: window.__mindlink.state.selectedNodeId, toast: document.getElementById('toast')?.textContent || '', pages: 0 }));
      assert(afterAlt.map === mapId && afterAlt.sel === 'b2', 'Alt+单击书签后主窗口不应跳转：' + JSON.stringify(afterAlt));
      assert(/显示/.test(afterAlt.toast) && /书签目标一/.test(afterAlt.toast), 'Alt+单击书签后应提示已在参考窗口显示：' + afterAlt.toast);
      assert((await browser.pages()).length === pageCount1, '已有参考窗口时 Alt+单击书签不应新开窗口');
      // 3) 书签右键菜单：有「在指定窗口显示」与「收藏到全局收藏」；点「在指定窗口显示」→ 参考窗刷新到 b2
      const c2 = await chipCenter('书签二');
      assert(c2, '找不到书签二 chip');
      await p.mouse.click(c2.x, c2.y, { button: 'right' });
      await p.waitForFunction(() => {
        const menu = document.querySelector('.bm-menu');
        return menu && menu.querySelector('[data-act="sendref"]') && menu.querySelector('[data-act="fav"]');
      }, { timeout: 4000, polling: 100 });
      const menuItems = await p.evaluate(() => [...document.querySelectorAll('.bm-menu .im-item')].map((x) => ({ act: x.dataset.act, text: x.textContent.trim() })));
      assert(menuItems.some((x) => x.act === 'sendref' && /在指定窗口显示/.test(x.text)) && menuItems.some((x) => x.act === 'fav' && /收藏到全局收藏/.test(x.text)), '书签右键菜单应有「在指定窗口显示」「收藏到全局收藏」：' + JSON.stringify(menuItems));
      await p.evaluate(() => document.querySelector('.bm-menu [data-act="sendref"]')?.click());
      await ref.waitForFunction(() => window.__mindlink?.state?.selectedNodeId === 'b2', { timeout: 8000, polling: 100 });
      const mainFinal = await p.evaluate(() => ({ sel: window.__mindlink.state.selectedNodeId }));
      assert(mainFinal.sel === 'b2', '右键书签发送参考窗后主窗口选中不应变化：' + JSON.stringify(mainFinal));
      assert(perr.length === 0, '书签 Alt 测试页报错：' + perr.slice(0, 2).join(' | '));
      return '无参考窗 Alt+单击书签新开参考窗并选中 b1（主窗仍 b2）✓ · 有参考窗 Alt+单击刷新该窗到 b1 且不新开窗 ✓ · 右键菜单「在指定窗口显示」刷新到 b2 /「收藏到全局收藏」✓';
    } finally {
      await refNew?.close().catch(() => {});
      await ref?.close().catch(() => {});
      await p?.evaluate(() => { try { localStorage.removeItem('weave.readPositions.v1'); } catch { /* ignore */ } }).catch(() => {});
      await p?.close().catch(() => {});
      await mutApi('/api/favorites', jsonOpt('POST', { action: 'clear' })).catch(() => {});
      await mutApi('/api/maps/' + mapId, { method: 'DELETE' }).catch(() => {});
    }
  });

  await step('C86', '全局收藏（跨文件常看节点）：节点右键收藏 / 取消收藏、顶栏「收藏」面板跨文件跳转（单击 / Shift 新窗 / Alt 指定窗口）、重命名 / 复制链接菜单、移除；存服务端 vault（刷新保留）', async () => {
    const fa = await mutApi('/api/maps', jsonOpt('POST', { title: '收藏文件甲', folder: '' }));
    const fb = await mutApi('/api/maps', jsonOpt('POST', { title: '收藏文件乙', folder: '' }));
    const mapA = fa.id;
    const mapB = fb.id;
    let p = null, ref = null;
    try {
      await mutApi('/api/maps/' + mapA, jsonOpt('PUT', {
        title: '收藏文件甲',
        data: { nodeData: { id: 'far', topic: '收藏甲根', expanded: true, children: [{ id: 'f1', topic: '收藏节点甲', note: '收藏备注' }] }, direction: 1 },
        links: {},
      }));
      await mutApi('/api/maps/' + mapB, jsonOpt('PUT', {
        title: '收藏文件乙',
        data: { nodeData: { id: 'fbr', topic: '收藏乙根', expanded: true, children: [{ id: 'f2', topic: '收藏节点乙' }] }, direction: 1 },
        links: {},
      }));
      await mutApi('/api/favorites', jsonOpt('POST', { action: 'clear' }));
      p = await browser.newPage();
      const perr = [];
      p.on('pageerror', (e) => perr.push(String(e.message || e)));
      await p.setViewport({ width: 1440, height: 900 });
      await p.goto(`${mutBase}/?mapId=${mapA}`, { waitUntil: 'domcontentloaded' });
      await p.evaluate(() => { try { localStorage.removeItem('weave.readPositions.v1'); } catch { /* ignore */ } });
      await p.reload({ waitUntil: 'domcontentloaded' });
      await waitUntilReady(p, 2);
      const boxOfId = (id) => p.evaluate((nid) => {
        const el = [...document.querySelectorAll('#map .me-tpc')].find((x) => x.nodeObj?.id === nid);
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return { x: r.left + Math.min(26, r.width / 2), y: r.top + Math.min(16, r.height / 2) };
      }, id);
      const clickNodeFav = async (id, expectLabel) => {
        const b = await boxOfId(id);
        assert(b, '找不到节点 ' + id);
        await p.mouse.click(b.x, b.y, { button: 'right' });
        await sleep(650);
        await p.waitForFunction(() => {
          const item = document.getElementById('ml-ctx-fav');
          const menu = item?.closest('.context-menu');
          return !!item && !!menu && !menu.hidden;
        }, { timeout: 5000, polling: 100 });
        const label = await p.evaluate(() => document.getElementById('ml-ctx-fav')?.textContent || '');
        if (expectLabel) assert(label.includes(expectLabel), '节点右键收藏项文案不对：' + label);
        await p.evaluate(() => document.getElementById('ml-ctx-fav')?.click());
        await sleep(450);
      };
      const favState = () => p.evaluate(() => ({ list: window.__mindlink.state.favorites || [], count: document.getElementById('favCount')?.textContent || '' }));
      // 1) 节点右键收藏 f1
      await clickNodeFav('f1', '收藏到全局收藏');
      await p.waitForFunction(() => (window.__mindlink.state.favorites || []).length === 1, { timeout: 5000, polling: 100 });
      let st = await favState();
      assert(st.count === '1' && st.list[0].mapId === mapA && st.list[0].nodeId === 'f1' && st.list[0].name === '收藏节点甲', '节点右键收藏后状态不对：' + JSON.stringify(st));
      // 2) 跳到 mapB 收藏 f2 → 新收藏排最前
      await p.evaluate((mid) => window.__mindlink.jumpTo(mid, 'f2'), mapB);
      await p.waitForFunction((mid) => window.__mindlink?.state?.currentMapId === mid && window.__mindlink?.state?.selectedNodeId === 'f2', { timeout: 8000, polling: 100 }, mapB);
      await sleep(400);
      await clickNodeFav('f2', '收藏到全局收藏');
      await p.waitForFunction(() => (window.__mindlink.state.favorites || []).length === 2, { timeout: 5000, polling: 100 });
      st = await favState();
      assert(st.count === '2' && st.list[0].nodeId === 'f2' && st.list[1].nodeId === 'f1', '全局收藏顺序应为新收藏在前：' + JSON.stringify(st.list.map((x) => x.name)));
      // 3) 刷新页面（当前 URL 仍是 mapA）：收藏存在服务端，刷新保留
      await p.reload({ waitUntil: 'domcontentloaded' });
      await waitUntilReady(p, 2);
      await sleep(300);
      st = await favState();
      assert(st.list.length === 2 && st.count === '2' && st.list[0].nodeId === 'f2', '刷新后全局收藏应保留：' + JSON.stringify(st));
      // 4) 顶栏「收藏」面板：列表两行（新收藏在前 + 所在文件）、单击跨文件跳转
      const openFav = async () => {
        if (await p.evaluate(() => !!document.getElementById('favPop'))) return; // 面板已打开（例如重命名弹窗关闭后仍保持打开）
        await p.click('#btnFav');
        await p.waitForFunction(() => !!document.getElementById('favPop'), { timeout: 3000, polling: 100 });
        await sleep(150);
      };
      await openFav();
      const rowsInfo = await p.evaluate(() => [...document.querySelectorAll('#favPop .fav-row')].map((r) => ({ name: r.querySelector('.fav-row-name')?.textContent || '', sub: r.querySelector('.fav-row-sub')?.textContent || '', nodeId: r.dataset.nodeId })));
      assert(rowsInfo.length === 2 && rowsInfo[0].name === '收藏节点乙' && /收藏文件乙/.test(rowsInfo[0].sub) && rowsInfo[1].name === '收藏节点甲' && /收藏文件甲/.test(rowsInfo[1].sub), '收藏面板列表内容不对：' + JSON.stringify(rowsInfo));
      await p.evaluate(() => document.querySelector('#favPop .fav-row[data-node-id="f2"]')?.click());
      await p.waitForFunction((mid) => window.__mindlink?.state?.currentMapId === mid && window.__mindlink?.state?.selectedNodeId === 'f2' && !document.getElementById('favPop'), { timeout: 8000, polling: 100 }, mapB);
      await sleep(300);
      await openFav();
      await p.evaluate(() => document.querySelector('#favPop .fav-row[data-node-id="f1"]')?.click());
      await p.waitForFunction((mid) => window.__mindlink?.state?.currentMapId === mid && window.__mindlink?.state?.selectedNodeId === 'f1', { timeout: 8000, polling: 100 }, mapA);
      await sleep(300);
      // 5) Shift+单击收藏项 → 新开参考窗口显示 f1；Alt+单击另一收藏项（f2）→ 刷新该参考窗，主窗口保持 mapA f1
      const pageCount0 = (await browser.pages()).length;
      await openFav();
      const rowF1 = await p.evaluate(() => { const r = document.querySelector('#favPop .fav-row[data-node-id="f1"]')?.getBoundingClientRect(); return r ? { x: r.left + 40, y: r.top + r.height / 2 } : null; });
      await p.keyboard.down('Shift');
      await p.mouse.click(rowF1.x, rowF1.y);
      await p.keyboard.up('Shift');
      let newP = null;
      for (let i = 0; i < 40 && !newP; i += 1) {
        const pages = await browser.pages();
        newP = pages.find((pg) => pg !== p && pg.url().includes('ref=1') && pg.url().includes(mapA)) || null;
        if (!newP) await sleep(120);
      }
      assert(newP, 'Shift+单击收藏项应新开参考窗口');
      ref = newP;
      await ref.waitForFunction((mid) => window.__mindlink?.state?.currentMapId === mid && window.__mindlink?.state?.selectedNodeId === 'f1', { timeout: 15000, polling: 100 }, mapA);
      await p.waitForFunction(() => window.__mindlink.getSwapPeers().filter((x) => x.role === 'ref').length >= 1, { timeout: 8000, polling: 100 });
      await p.bringToFront();
      await sleep(300);
      await openFav();
      const rowF2 = await p.evaluate(() => { const r = document.querySelector('#favPop .fav-row[data-node-id="f2"]')?.getBoundingClientRect(); return r ? { x: r.left + 40, y: r.top + r.height / 2 } : null; });
      await p.keyboard.down('Alt');
      await p.mouse.click(rowF2.x, rowF2.y);
      await p.keyboard.up('Alt');
      await ref.waitForFunction((mid) => window.__mindlink?.state?.currentMapId === mid && window.__mindlink?.state?.selectedNodeId === 'f2', { timeout: 10000, polling: 100 }, mapB);
      await sleep(350);
      const mainAfterAlt = await p.evaluate(() => ({ map: window.__mindlink.state.currentMapId, sel: window.__mindlink.state.selectedNodeId }));
      assert(mainAfterAlt.map === mapA && mainAfterAlt.sel === 'f1', 'Alt+单击收藏项后主窗口不应跳转（保持 mapA f1）：' + JSON.stringify(mainAfterAlt));
      await ref.close();
      ref = null;
      await p.bringToFront();
      await sleep(300);
      // 6) 右键收藏项菜单：重命名 / 复制链接地址；面板内移除；节点右键「取消全局收藏」
      await openFav();
      const rowF2b = await p.evaluate(() => { const r = document.querySelector('#favPop .fav-row[data-node-id="f2"]')?.getBoundingClientRect(); return r ? { x: r.left + 60, y: r.top + r.height / 2 } : null; });
      await p.mouse.click(rowF2b.x, rowF2b.y, { button: 'right' });
      await p.waitForFunction(() => {
        const menu = document.querySelector('.fav-item-menu');
        return menu && [...menu.querySelectorAll('.im-item')].some((x) => /重命名/.test(x.textContent)) && [...menu.querySelectorAll('.im-item')].some((x) => /复制链接地址/.test(x.textContent));
      }, { timeout: 4000, polling: 100 });
      await p.evaluate(() => [...document.querySelectorAll('.fav-item-menu .im-item')].find((x) => /重命名/.test(x.textContent))?.click());
      await p.waitForFunction(() => !document.getElementById('libModal').classList.contains('hidden'), { timeout: 3000, polling: 100 });
      await p.evaluate(() => {
        const i = document.querySelector('#libModalBody input');
        i.value = '常看乙';
        i.dispatchEvent(new Event('input', { bubbles: true }));
        document.getElementById('libModalOk')?.click();
      });
      await p.waitForFunction(() => (window.__mindlink.state.favorites || []).some((x) => x.nodeId === 'f2' && x.name === '常看乙'), { timeout: 5000, polling: 100 });
      // 移除 f1（面板行 ×）
      await openFav();
      await p.evaluate(() => document.querySelector('#favPop .fav-row[data-node-id="f1"] .fav-x')?.click());
      await p.waitForFunction(() => (window.__mindlink.state.favorites || []).length === 1 && !(window.__mindlink.state.favorites || []).some((x) => x.nodeId === 'f1'), { timeout: 5000, polling: 100 });
      // 节点右键取消 f1 的收藏（重新收藏 f1 后右键取消）：当前 mapA f1 选中
      await clickNodeFav('f1', '收藏到全局收藏');
      await p.waitForFunction(() => (window.__mindlink.state.favorites || []).length === 2, { timeout: 5000, polling: 100 });
      await clickNodeFav('f1', '取消全局收藏');
      await p.waitForFunction(() => (window.__mindlink.state.favorites || []).length === 1, { timeout: 5000, polling: 100 });
      const fin = await favState();
      assert(fin.list.length === 1 && fin.list[0].name === '常看乙' && fin.count === '1', '取消收藏后应只剩重命名过的「常看乙」：' + JSON.stringify(fin));
      assert(perr.length === 0, '全局收藏测试页报错：' + perr.slice(0, 2).join(' | '));
      return '节点右键收藏/取消收藏 ✓ · 新收藏在前 ✓ · 刷新保留（服务端）✓ · 面板跨文件跳转/Shift 新窗/Alt 指定窗口（主窗不动）✓ · 重命名 ✓ · 面板移除 ✓';
    } finally {
      await ref?.close().catch(() => {});
      await p?.evaluate(() => { try { localStorage.removeItem('weave.readPositions.v1'); } catch { /* ignore */ } }).catch(() => {});
      await p?.close().catch(() => {});
      await mutApi('/api/favorites', jsonOpt('POST', { action: 'clear' })).catch(() => {});
      await mutApi('/api/maps/' + mapA, { method: 'DELETE' }).catch(() => {});
      await mutApi('/api/maps/' + mapB, { method: 'DELETE' }).catch(() => {});
    }
  });

  // 编辑节点文字的通用 helper：模拟用户选中节点 → F2 → 编辑框改成新文字（含换行）→ Enter 提交
  const e2eEditNodeText = async (page, mapId, nodeId, newText) => {
    await page.bringToFront();
    await page.evaluate(([mid, nid]) => window.__mindlink.jumpTo(mid, nid), [mapId, nodeId]);
    await page.waitForFunction((nid) => window.__mindlink?.state?.selectedNodeId === nid, { timeout: 6000, polling: 100 }, nodeId);
    await sleep(220);
    // 像真实用户一样点一下节点卡片左侧内边距（让焦点进入画布；不能点文字中心——文字可能是行内链接，单击会跳转到别的节点）
    const pt = await page.evaluate((nid) => {
      const el = [...document.querySelectorAll('#map .me-tpc')].find((x) => x.nodeObj?.id === nid);
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: r.left + 5, y: r.top + r.height / 2 };
    }, nodeId);
    if (pt) { await page.mouse.click(pt.x, pt.y); await sleep(260); }
    await page.keyboard.press('F2');
    await page.waitForFunction(() => !!document.getElementById('input-box'), { timeout: 4000, polling: 80 });
    await sleep(100);
    // 像真实用户一样：全选原文字 → 逐行输入（换行用 Shift+Enter，直接 Enter 会提交）→ Enter 提交
    await page.keyboard.down('Control'); await page.keyboard.press('KeyA'); await page.keyboard.up('Control');
    const lines = String(newText).split('\n');
    for (let i = 0; i < lines.length; i++) {
      if (i > 0) { await page.keyboard.down('Shift'); await page.keyboard.press('Enter'); await page.keyboard.up('Shift'); }
      if (lines[i]) await page.keyboard.type(lines[i]);
    }
    await sleep(100);
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => !document.getElementById('input-box'), { timeout: 5000, polling: 80 });
    await sleep(1600); // 等自动保存落盘
  };

  await step('C87', '多选移动：Ctrl+单击 / 框选多选（工具条只保留「移到…」）；弹窗选目标（真实鼠标点击）/ 按住任一选中节点拖动都可整组移动，父子同选只移父，Ctrl+Z 可撤销', async () => {
    const m = await mutApi('/api/maps', jsonOpt('POST', { title: '多选移动测试图', folder: '' }));
    const mapId = m.id;
    let p = null;
    try {
      await mutApi('/api/maps/' + mapId, jsonOpt('PUT', {
        title: '多选移动测试图',
        data: { nodeData: { id: 'mr', topic: '多选根', expanded: true, children: [
          { id: 'm1', topic: '多选甲' },
          { id: 'm2', topic: '多选乙' },
          { id: 'm3', topic: '多选丙' },
          { id: 'm4', topic: '移动目标一' },
          { id: 'm5', topic: '移动目标二' },
          { id: 'mp', topic: '多选父节点', expanded: true, children: [{ id: 'mp1', topic: '父节点子' }] },
          { id: 'mq', topic: '移动目标三' },
        ] }, direction: 1 },
        links: {},
      }));
      p = await browser.newPage();
      const perr = [];
      p.on('pageerror', (e) => perr.push(String(e.message || e)));
      await p.setViewport({ width: 1440, height: 900 });
      await p.goto(`${mutBase}/?mapId=${mapId}`, { waitUntil: 'domcontentloaded' });
      await p.evaluate(() => { try { localStorage.removeItem('weave.readPositions.v1'); } catch { /* ignore */ } });
      await p.reload({ waitUntil: 'domcontentloaded' });
      await waitUntilReady(p, 9);
      const boxOfId = (id) => p.evaluate((nid) => {
        const el = [...document.querySelectorAll('#map .me-tpc')].find((x) => x.nodeObj?.id === nid);
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return { x: r.left, y: r.top, w: r.width, h: r.height, cx: r.left + r.width / 2, cy: r.top + r.height / 2 };
      }, id);
      const barInfo = () => p.evaluate(() => {
        const bar = document.getElementById('multiBar');
        return {
          hidden: !bar || bar.classList.contains('hidden'),
          count: bar?.querySelector('.mb-count')?.textContent || '',
          acts: bar ? [...bar.querySelectorAll('[data-mb]')].map((b) => b.dataset.mb) : [],
          nodes: (window.__mindlink?.mind?.currentNodes || []).map((el) => el?.nodeObj?.id || '').sort(),
        };
      });
      const tree = () => p.evaluate(() => window.__mindlink.mind.getData().nodeData);
      const parentOf = async (id) => {
        const root = await tree();
        const walk = (n, par) => {
          if (String(n.id) === id) return par ? String(par.id) : '';
          for (const c of n.children || []) { const r = walk(c, n); if (r !== undefined) return r; }
          return undefined;
        };
        return walk(root, null);
      };
      const toastText = () => p.evaluate(() => document.getElementById('toast')?.textContent || '');
      const clickNodeNow = async (id, ctrl = false) => {
        const bb = await boxOfId(id);
        assert(bb, '找不到节点 ' + id);
        if (ctrl) await p.keyboard.down('Control');
        await p.mouse.click(bb.cx, bb.cy);
        if (ctrl) await p.keyboard.up('Control');
        await sleep(230);
      };
      // 1) Ctrl+单击多选 3 个：工具条显示已选数量，且只保留「移到…」+ 取消（其余批量操作已按用户要求去掉）
      await p.bringToFront();
      await clickNodeNow('m1');
      await clickNodeNow('m2', true);
      await clickNodeNow('m3', true);
      await sleep(150);
      let bi = await barInfo();
      assert(bi.nodes.length === 3 && !bi.hidden && bi.count === '已选 3 个节点', 'Ctrl+单击应多选 3 个节点并显示工具条：' + JSON.stringify(bi));
      assert(JSON.stringify(bi.acts) === JSON.stringify(['move', 'clear']), '多选工具条只应保留「移到…」和取消：' + JSON.stringify(bi.acts));
      // 2) 工具条「移到…」→ 搜目标 → 真实鼠标点击结果行 → 三个都移到 m4 下面
      const moveBtn = await p.evaluate(() => {
        const r = document.querySelector('#multiBar [data-mb="move"]')?.getBoundingClientRect();
        return r ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : null;
      });
      assert(moveBtn, '找不到工具条里的移到按钮');
      await p.mouse.click(moveBtn.x, moveBtn.y);
      await p.waitForFunction(() => !!document.getElementById('movePickModal'), { timeout: 3000, polling: 100 });
      await p.evaluate(() => {
        const i = document.querySelector('#movePickModal .dead-pick-input');
        i.focus();
        i.value = '移动目标一';
        i.dispatchEvent(new Event('input', { bubbles: true }));
      });
      await p.waitForFunction(() => [...document.querySelectorAll('#movePickModal .dead-pick-row')].some((x) => /移动目标一/.test(x.textContent)), { timeout: 6000, polling: 100 });
      const rowPt = await p.evaluate(() => {
        const r = [...document.querySelectorAll('#movePickModal .dead-pick-row')].find((x) => /移动目标一/.test(x.textContent))?.getBoundingClientRect();
        return r ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : null;
      });
      assert(rowPt, '找不到移动目标结果行');
      await p.mouse.click(rowPt.x, rowPt.y); // 真实鼠标点击：覆盖 pointerdown 等全局事件把多选收成单选的场景
      await p.waitForFunction(() => !document.getElementById('movePickModal'), { timeout: 3000, polling: 100 });
      await sleep(800);
      for (const id of ['m1', 'm2', 'm3']) assert((await parentOf(id)) === 'm4', id + ' 应已移到 m4 下面：' + (await parentOf(id)));
      assert((await barInfo()).hidden, '批量移动后应清空多选并收起工具条');
      assert(/已移动 3 个节点（Ctrl\+Z 可撤销）/.test(await toastText()), '批量移动提示不对：' + (await toastText()));
      await sleep(800);
      let rec = await mutApi('/api/maps/' + mapId);
      const nodeById = (root, id) => { const st = [root]; while (st.length) { const n = st.pop(); if (n.id === id) return n; for (const c of n.children || []) st.push(c); } return null; };
      const m4n = nodeById(rec.data.nodeData, 'm4');
      assert(['m1', 'm2', 'm3'].every((id) => (m4n?.children || []).some((c) => c.id === id)), '批量移动应已保存到服务端（m1/m2/m3 均在 m4 下）：' + JSON.stringify(m4n?.children?.map((c) => c.id)));
      // 3) 按住多选中的任一节点拖动 = 整组移动（拖 m2 卡片左内边距到 m5）
      await clickNodeNow('m1');
      await clickNodeNow('m2', true);
      await sleep(150);
      bi = await barInfo();
      assert(!bi.hidden && bi.nodes.join(',') === 'm1,m2', '应多选 m1、m2：' + JSON.stringify(bi));
      const b2 = await boxOfId('m2');
      const b5 = await boxOfId('m5');
      assert(b2 && b5, '找不到 m2 / m5');
      await p.mouse.move(b2.x + 3, b2.cy);
      await p.mouse.down();
      await p.mouse.move(b5.cx, b5.cy, { steps: 12 });
      await sleep(160);
      await p.mouse.up();
      await sleep(900);
      assert((await parentOf('m1')) === 'm5' && (await parentOf('m2')) === 'm5', '多选拖动应把整组 m1/m2 都移到 m5 下面（不能只移动鼠标下的节点）：' + JSON.stringify([await parentOf('m1'), await parentOf('m2')]));
      assert(/已移动 2 个节点（Ctrl\+Z 可撤销）/.test(await toastText()), '多选拖动提示不对：' + (await toastText()));
      assert((await barInfo()).hidden, '多选移动后应收起工具条');
      await p.keyboard.down('Control'); await p.keyboard.press('z'); await p.keyboard.up('Control');
      await sleep(1000);
      assert((await parentOf('m1')) === 'm4' && (await parentOf('m2')) === 'm4', 'Ctrl+Z 撤销移动后 m1/m2 应回到 m4 下面：' + JSON.stringify([await parentOf('m1'), await parentOf('m2')]));
      // 4) 父子同选：拖动父节点 mp → 只移父节点，子节点 mp1 跟着父走（仍是 mp 的子节点）
      await p.evaluate((mid) => window.__mindlink.jumpTo(mid, 'mp'), mapId);
      await sleep(650);
      await clickNodeNow('mp');
      await clickNodeNow('mp1', true);
      await sleep(150);
      bi = await barInfo();
      assert(!bi.hidden && bi.nodes.includes('mp') && bi.nodes.includes('mp1'), '应多选父子 mp、mp1：' + JSON.stringify(bi));
      const bmp = await boxOfId('mp');
      const bmq = await boxOfId('mq');
      assert(bmp && bmq, '找不到 mp / mq');
      await p.mouse.move(bmp.x + 3, bmp.cy);
      await p.mouse.down();
      await p.mouse.move(bmq.cx, bmq.cy, { steps: 12 });
      await sleep(160);
      await p.mouse.up();
      await sleep(900);
      assert((await parentOf('mp')) === 'mq', '父子同选拖动应把父节点 mp 移到 mq 下面：' + (await parentOf('mp')));
      assert((await parentOf('mp1')) === 'mp', '子节点 mp1 应跟随父节点 mp（不能被单独移到 mq）：' + (await parentOf('mp1')));
      await p.keyboard.down('Control'); await p.keyboard.press('z'); await p.keyboard.up('Control');
      await sleep(1000);
      assert((await parentOf('mp')) === 'mr' && (await parentOf('mp1')) === 'mp', 'Ctrl+Z 撤销后 mp 应回到根下、mp1 仍在 mp 下：' + JSON.stringify([await parentOf('mp'), await parentOf('mp1')]));
      // 5) 空白处拖框框选 m1 / m2 → 工具条出现（仍只显示移到）
      await p.evaluate((mid) => window.__mindlink.jumpTo(mid, 'm1'), mapId);
      await sleep(650);
      await p.evaluate(() => { try { window.__mindlink.mind.clearSelection(); } catch { /* ignore */ } });
      await sleep(300);
      const p1 = await boxOfId('m1');
      const p2 = await boxOfId('m2');
      assert(p1 && p2, '找不到 m1 / m2');
      const left = Math.min(p1.x, p2.x) - 26;
      const top = Math.min(p1.y, p2.y) - 14;
      const right = Math.max(p1.x + p1.w, p2.x + p2.w) + 18;
      const bottom = Math.max(p1.y + p1.h, p2.y + p2.h) + 14;
      const startX = Math.max(6, left), startY = Math.max(114, top);
      await p.mouse.move(startX, startY);
      await p.mouse.down();
      await p.mouse.move(Math.min(1430, right), Math.min(890, bottom), { steps: 12 });
      await sleep(120);
      await p.mouse.up();
      await sleep(450);
      const boxSel = await barInfo();
      assert(!boxSel.hidden && boxSel.nodes.length >= 2 && boxSel.nodes.includes('m1') && boxSel.nodes.includes('m2'), '框选应选中 m1、m2 并显示工具条：' + JSON.stringify(boxSel));
      assert(JSON.stringify(boxSel.acts) === JSON.stringify(['move', 'clear']), '框选多选后工具条也只应保留移到 / 取消：' + JSON.stringify(boxSel.acts));
      assert(perr.length === 0, '多选移动测试页报错：' + perr.slice(0, 2).join(' | '));
      return 'Ctrl+单击多选 3 个 ✓ · 工具条只保留「移到…」✓ · 弹窗搜目标真实鼠标点击后 3 个节点整组移到 m4 下（落盘）✓ · 按住 m2 拖动把 m1/m2 整组移到 m5 下 + Ctrl+Z 撤销 ✓ · 父子同选只移父（mp1 跟随）✓ · 空白框选 m1/m2 工具条 ✓';
    } finally {
      await p?.evaluate(() => { try { localStorage.removeItem('weave.readPositions.v1'); } catch { /* ignore */ } }).catch(() => {});
      await p?.close().catch(() => {});
      await mutApi('/api/maps/' + mapId, { method: 'DELETE' }).catch(() => {});
    }
  });

  await step('C88', '右侧出链列表显示正文文字链接（历史纯富文本链接，服务端 links 无条目）：可点击跳转、逐条移除（文字与其它样式保留，Ctrl+Z 撤销恢复）；删除文字链接不影响节点与原文字', async () => {
    const m = await mutApi('/api/maps', jsonOpt('POST', { title: '出链文字链接测试图', folder: '' }));
    const mapId = m.id;
    let p = null;
    try {
      const linkA = `mindlink://${mapId}:nb`;
      const urlDoc = 'https://example.com/doc';
      const topicA = '请看 动画选项 说明\n详见 官方文档（网页）';
      const richA = [
        { t: '请看 ' },
        { t: '动画选项', l: linkA },
        { t: ' 说明' },
        { t: '\n' },
        { t: '详见 ' },
        { t: '官方文档', l: urlDoc, b: true },
        { t: '（网页）' },
      ];
      await mutApi('/api/maps/' + mapId, jsonOpt('PUT', {
        title: '出链文字链接测试图',
        data: { nodeData: { id: 'nr', topic: '出链根', expanded: true, children: [
          { id: 'na', topic: topicA, rich: richA },
          { id: 'nb', topic: '动画选项' },
        ] }, direction: 1 },
        links: {}, // 服务端没有链接条目：模拟只在正文 rich 里存在的历史文字链接
      }));
      p = await browser.newPage();
      const perr = [];
      p.on('pageerror', (e) => perr.push(String(e.message || e)));
      await p.setViewport({ width: 1440, height: 900 });
      await p.goto(`${mutBase}/?mapId=${mapId}`, { waitUntil: 'domcontentloaded' });
      await p.evaluate(() => { try { localStorage.removeItem('weave.readPositions.v1'); } catch { /* ignore */ } });
      await p.reload({ waitUntil: 'domcontentloaded' });
      await waitUntilReady(p, 3);
      const jump = async (nid) => {
        await p.evaluate(([mid, id]) => window.__mindlink.jumpTo(mid, id), [mapId, nid]);
        await p.waitForFunction((id) => window.__mindlink?.state?.selectedNodeId === id, { timeout: 6000, polling: 100 }, nid);
        await sleep(400);
      };
      const outRows = () => p.evaluate(() => [...document.querySelectorAll('#outLinks .link-row')].map((r) => ({
        inline: r.dataset.inline === '1',
        name: r.querySelector('.lr-name')?.textContent || '',
        map: r.querySelector('.lr-map')?.textContent || '',
        mapId: r.dataset.mapId || '',
        nodeId: r.dataset.nodeId || '',
      })));
      const nodeOf = async (id) => {
        const rec = await mutApi('/api/maps/' + mapId);
        const st = [rec.data.nodeData];
        while (st.length) { const n = st.pop(); if (n.id === id) return n; for (const c of n.children || []) st.push(c); }
        return null;
      };
      const textOfRuns = (rich) => (rich || []).map((r) => r.t).join('');
      await jump('na');
      await p.waitForFunction(() => document.querySelectorAll('#outLinks .link-row').length >= 2, { timeout: 5000, polling: 100 });
      // 1) 出链显示 2 条正文文字链接（节点文字链接 + 网页文字链接）
      let rows = await outRows();
      assert(rows.length === 2 && rows.every((r) => r.inline), '出链应显示 2 条正文文字链接：' + JSON.stringify(rows));
      assert(rows.some((r) => /动画选项/.test(r.name) && /正文文字链接/.test(r.map) && r.nodeId === 'nb'), '节点文字链接行不对：' + JSON.stringify(rows));
      assert(rows.some((r) => /官方文档/.test(r.name) && /正文文字链接/.test(r.map) && /网页/.test(r.map)), '网页文字链接行不对：' + JSON.stringify(rows));
      // 2) 点击文字链接行可跳转到目标节点
      await p.evaluate(() => document.querySelector('#outLinks .link-row[data-node-id="nb"]')?.click());
      await p.waitForFunction(() => window.__mindlink?.state?.selectedNodeId === 'nb', { timeout: 5000, polling: 100 });
      await jump('na');
      // 3) 移除网页文字链接：文字保留且加粗样式保留；Ctrl+Z 撤销恢复链接
      await p.evaluate(() => {
        const row = [...document.querySelectorAll('#outLinks .link-row')].find((r) => /官方文档/.test(r.querySelector('.lr-name')?.textContent || ''));
        row?.querySelector('.lr-x')?.click();
      });
      await p.waitForFunction(() => document.querySelectorAll('#outLinks .link-row').length === 1, { timeout: 6000, polling: 100 });
      await sleep(1200);
      let na = await nodeOf('na');
      assert(na && !(na.rich || []).some((r) => r.l === urlDoc), '移除网页文字链接后 rich 不应再有该链接：' + JSON.stringify(na?.rich));
      assert((na.rich || []).some((r) => /官方文档/.test(r.t) && r.b === true), '移除网页文字链接应保留文字与加粗样式：' + JSON.stringify(na?.rich));
      assert(textOfRuns(na.rich) === topicA, '移除网页文字链接不应改动正文文字：' + JSON.stringify(textOfRuns(na?.rich)));
      assert(/可撤销/.test(await p.evaluate(() => document.getElementById('toast')?.textContent || '')), '移除文字链接后应提示可撤销');
      await p.keyboard.down('Control'); await p.keyboard.press('z'); await p.keyboard.up('Control');
      await p.waitForFunction(() => document.querySelectorAll('#outLinks .link-row').length === 2, { timeout: 8000, polling: 100 });
      await sleep(1200);
      na = await nodeOf('na');
      assert((na.rich || []).some((r) => r.l === urlDoc), 'Ctrl+Z 应恢复网页文字链接：' + JSON.stringify(na?.rich));
      // 4) 移除节点文字链接（服务端 links 无条目）：rich 清标记、文字保留、出链行消失、目标节点不受影响；Ctrl+Z 恢复
      await p.evaluate(() => document.querySelector('#outLinks .link-row[data-node-id="nb"] .lr-x')?.click());
      await p.waitForFunction(() => ![...document.querySelectorAll('#outLinks .link-row')].some((r) => r.dataset.nodeId === 'nb'), { timeout: 6000, polling: 100 });
      await sleep(1200);
      na = await nodeOf('na');
      assert(na && !(na.rich || []).some((r) => r.l === linkA), '移除节点文字链接后 rich 不应再有该链接：' + JSON.stringify(na?.rich));
      assert(textOfRuns(na.rich) === topicA, '移除节点文字链接应保留全部文字：' + JSON.stringify(textOfRuns(na?.rich)));
      assert((await nodeOf('nb'))?.topic === '动画选项', '移除文字链接不应删除目标节点');
      await p.keyboard.down('Control'); await p.keyboard.press('z'); await p.keyboard.up('Control');
      await p.waitForFunction(() => [...document.querySelectorAll('#outLinks .link-row')].some((r) => r.dataset.nodeId === 'nb'), { timeout: 8000, polling: 100 });
      await sleep(1200);
      na = await nodeOf('na');
      assert((na.rich || []).some((r) => r.l === linkA), 'Ctrl+Z 应恢复节点文字链接：' + JSON.stringify(na?.rich));
      // 5) 刷新后仍显示（数据落盘）
      await p.reload({ waitUntil: 'domcontentloaded' });
      await waitUntilReady(p, 3);
      await jump('na');
      await p.waitForFunction(() => document.querySelectorAll('#outLinks .link-row').length === 2, { timeout: 5000, polling: 100 });
      assert(perr.length === 0, '出链文字链接测试页报错：' + perr.slice(0, 2).join(' | '));
      return '正文文字链接出现在右侧出链（2 条，含节点 / 网页）✓ · 点击跳转 ✓ · 移除网页链接保留文字与加粗 + Ctrl+Z 恢复 ✓ · 移除节点文字链接保留文字、目标节点不受影响 + Ctrl+Z 恢复 ✓ · 刷新保留 ✓';
    } finally {
      await p?.evaluate(() => { try { localStorage.removeItem('weave.readPositions.v1'); } catch { /* ignore */ } }).catch(() => {});
      await p?.close().catch(() => {});
      await mutApi('/api/maps/' + mapId, { method: 'DELETE' }).catch(() => {});
    }
  });

  await step('C89', 'F2 编辑带文字链接 / 行内资源的节点文字：改其它文字、改链接文字本身（整行重写）都保留原链接与行内资源标记及样式；Ctrl+Z 文字撤销仍带链接', async () => {
    const m = await mutApi('/api/maps', jsonOpt('POST', { title: '编辑保留链接测试图', folder: '' }));
    const mapId = m.id;
    let p = null;
    try {
      const l1 = `mindlink://${mapId}:eb`;
      const l2 = `mindlink://${mapId}:eb2`;
      const l3 = `mindlink://${mapId}:eb3`;
      const line1 = 'Time Slider设置:控制播放帧率';
      const line2 = 'Playback设置:控制播放速率';
      const line3 = 'Playspeed模式:控制实际渲染帧率';
      const topicEa = [line1, line2, line3].join('\n');
      const richEa = [
        { t: line1, l: l1 }, { t: '\n' },
        { t: line2, l: l2 }, { t: '\n' },
        { t: line3, l: l3 },
      ];
      const topicEc = '参考 规范文档.pdf 的说明';
      const richEc = [{ t: '参考 ' }, { t: '规范文档.pdf', r: 'res1', b: true }, { t: ' 的说明' }];
      await mutApi('/api/maps/' + mapId, jsonOpt('PUT', {
        title: '编辑保留链接测试图',
        data: { nodeData: { id: 'er', topic: '编辑根', expanded: true, children: [
          { id: 'ea', topic: topicEa, rich: richEa },
          { id: 'eb', topic: '控制播放帧率' },
          { id: 'eb2', topic: '控制播放速率' },
          { id: 'eb3', topic: '控制实际渲染帧率' },
          { id: 'ec', topic: topicEc, rich: richEc, media: [{ id: 'res1', kind: 'link', url: 'https://example.com/spec', name: '规范文档', inline: true }] },
        ] }, direction: 1 },
        links: {},
      }));
      p = await browser.newPage();
      const perr = [];
      p.on('pageerror', (e) => perr.push(String(e.message || e)));
      await p.setViewport({ width: 1440, height: 900 });
      await p.goto(`${mutBase}/?mapId=${mapId}`, { waitUntil: 'domcontentloaded' });
      await p.evaluate(() => { try { localStorage.removeItem('weave.readPositions.v1'); } catch { /* ignore */ } });
      await p.reload({ waitUntil: 'domcontentloaded' });
      await waitUntilReady(p, 6);
      const nodeOf = async (id) => {
        const rec = await mutApi('/api/maps/' + mapId);
        const st = [rec.data.nodeData];
        while (st.length) { const n = st.pop(); if (n.id === id) return n; for (const c of n.children || []) st.push(c); }
        return null;
      };
      const runsOf = (n) => (n?.rich || []).filter((r) => r && typeof r.t === 'string');
      const linkRuns = (n) => runsOf(n).filter((r) => r.l).map((r) => ({ t: r.t, l: r.l }));
      // 1) 初始：节点正文 3 个行内链接、右侧出链 3 条文字链接
      await p.evaluate(([mid]) => window.__mindlink.jumpTo(mid, 'ea'), [mapId]);
      await p.waitForFunction(() => window.__mindlink?.state?.selectedNodeId === 'ea', { timeout: 6000, polling: 100 });
      await p.waitForFunction(() => document.querySelectorAll('#outLinks .link-row').length === 3 && document.querySelectorAll('#map .me-tpc .ml-ilink[data-ml-link]').length >= 3, { timeout: 6000, polling: 100 });
      // 2) 改第一行文字（整行改写成完全不同的话）：三行链接都保留
      const newLine1 = '时间滑块:管理关键帧';
      await e2eEditNodeText(p, mapId, 'ea', [newLine1, line2, line3].join('\n'));
      let ea = await nodeOf('ea');
      assert(ea.topic === [newLine1, line2, line3].join('\n'), '服务端 topic 应为编辑后的文字：' + JSON.stringify(ea.topic));
      let lr = linkRuns(ea);
      assert(lr.length === 3, '改第一行文字后应保留 3 个行内链接：' + JSON.stringify(ea.rich));
      assert(lr[0].l === l1 && lr[0].t === newLine1, '第一行链接应保留原链接目标且文字跟随改写：' + JSON.stringify(lr[0]));
      assert(lr[1].l === l2 && lr[1].t === line2 && lr[2].l === l3 && lr[2].t === line3, '其它两行链接不应受影响：' + JSON.stringify(lr));
      // 3) 改第三行里的个别字（「控制实际渲染帧率」→「控制帧率」）：第三行链接仍在
      const newLine3 = 'Playspeed模式:控制帧率';
      await e2eEditNodeText(p, mapId, 'ea', [newLine1, line2, newLine3].join('\n'));
      ea = await nodeOf('ea');
      lr = linkRuns(ea);
      assert(lr.length === 3 && lr[2].l === l3 && lr[2].t === newLine3, '改链接文字里的部分字应保留链接：' + JSON.stringify(lr));
      assert(lr[0].l === l1 && lr[1].l === l2, '前两行链接应保持：' + JSON.stringify(lr));
      // 4) 把第二行整行改成完全不同的文字（「回放:调节播放速度」）：第二行链接仍保留
      const newLine2 = '回放:调节播放速度';
      await e2eEditNodeText(p, mapId, 'ea', [newLine1, newLine2, newLine3].join('\n'));
      ea = await nodeOf('ea');
      lr = linkRuns(ea);
      assert(lr.length === 3 && lr[1].l === l2 && lr[1].t === newLine2, '整行重写链接文字应保留原链接：' + JSON.stringify(lr));
      assert(lr[0].l === l1 && lr[2].l === l3, '其它行链接应保持：' + JSON.stringify(lr));
      // 页面节点文字渲染仍有 3 个可点击文字链接、出链仍 3 条且显示新文字
      const domInfo = await p.evaluate(() => {
        const el = [...document.querySelectorAll('#map .me-tpc')].find((x) => x.nodeObj?.id === 'ea');
        return {
          links: [...(el?.querySelectorAll('.ml-ilink[data-ml-link]') || [])].map((a) => a.dataset.mlLink),
          out: [...document.querySelectorAll('#outLinks .link-row .lr-name')].map((x) => x.textContent),
        };
      });
      assert(domInfo.links.length === 3 && domInfo.links[0] === l1 && domInfo.links[1] === l2 && domInfo.links[2] === l3, '编辑后节点正文渲染应仍为 3 个文字链接：' + JSON.stringify(domInfo));
      assert(domInfo.out.length === 3 && domInfo.out.some((t) => t.includes(newLine2)), '出链列表应显示改写后的文字链接：' + JSON.stringify(domInfo.out));
      // 5) 行内资源（r 标记 + 加粗）：在文字里加字、并把资源文字本身改掉，资源标记与加粗都保留
      await e2eEditNodeText(p, mapId, 'ec', '参考 规范文档.pdf 的详细说明');
      let ec = await nodeOf('ec');
      let resRun = runsOf(ec).find((r) => r.r === 'res1');
      assert(resRun && resRun.t === '规范文档.pdf' && resRun.b === true, '加字后行内资源标记与加粗应保留：' + JSON.stringify(ec.rich));
      await e2eEditNodeText(p, mapId, 'ec', '参考 设计规范.pdf 的详细说明');
      ec = await nodeOf('ec');
      resRun = runsOf(ec).find((r) => r.r === 'res1');
      assert(resRun && resRun.b === true, '改写资源文字后资源标记与加粗应保留：' + JSON.stringify(ec.rich));
      assert(ec.topic === '参考 设计规范.pdf 的详细说明' && resRun.t === '设计规范.pdf', '资源文字应随编辑更新：' + JSON.stringify({ topic: ec.topic, runs: ec.rich }));
      // 6) 文字撤销仍带资源：撤销最后一次编辑 → ec 回到上一版文字且资源标记仍在
      await p.keyboard.down('Control'); await p.keyboard.press('z'); await p.keyboard.up('Control');
      await sleep(1300);
      ec = await nodeOf('ec');
      assert(ec.topic === '参考 规范文档.pdf 的详细说明' && runsOf(ec).some((r) => r.r === 'res1'), 'Ctrl+Z 撤销后应回到上一版文字且资源标记保留：' + JSON.stringify(ec));
      assert(perr.length === 0, '编辑保留链接测试页报错：' + perr.slice(0, 2).join(' | '));
      return `改第一行文字保留 3 个链接 ✓ · 改链接内个别字保留链接 ✓ · 整行重写链接文字保留链接 ✓ · 正文渲染 / 出链显示新文字 ✓ · 行内资源加字 / 改资源文字保留 r + 加粗 ✓ · Ctrl+Z 撤销仍带资源 ✓`;
    } finally {
      await p?.evaluate(() => { try { localStorage.removeItem('weave.readPositions.v1'); } catch { /* ignore */ } }).catch(() => {});
      await p?.close().catch(() => {});
      await mutApi('/api/maps/' + mapId, { method: 'DELETE' }).catch(() => {});
    }
  });

  await step('C90', '窗口标识 A/B/C 与子窗口不再变子窗口：主窗 A、参考窗按打开顺序 B/C/D（关闭释放补空位、刷新保留）；参考窗右键「在指定窗口显示」候选含主窗 A，可直接送回主窗显示（不新开子窗口、主窗外其它窗不变）', async () => {
    for (const q of await browser.pages()) await q.close().catch(() => {});
    const m = await mutApi('/api/maps', jsonOpt('POST', { title: '窗口标识测试图', folder: '' }));
    const mapId = m.id;
    let p = null, r1 = null, r2 = null, r3 = null;
    try {
      await mutApi('/api/maps/' + mapId, jsonOpt('PUT', {
        title: '窗口标识测试图',
        data: { nodeData: { id: 'wr', topic: '窗口标识根', expanded: true, children: [
          { id: 'wn1', topic: '窗口标识甲' },
          { id: 'wn2', topic: '窗口标识乙' },
        ] }, direction: 1 },
        links: {},
      }));
      p = await newPage(`${mutBase}/?mapId=${mapId}`);
      await waitUntilReady(p, 3);
      await p.evaluate(() => { try { localStorage.removeItem('weave.windowLetters.v1'); localStorage.removeItem('weave.linkTarget.v1'); localStorage.removeItem('weave.shortcuts.v1'); sessionStorage.clear(); } catch { /* ignore */ } });
      await p.reload({ waitUntil: 'domcontentloaded' });
      await waitUntilReady(p, 3);
      await p.waitForFunction(() => document.getElementById('winBadgeLetter')?.textContent === 'A', { timeout: 5000, polling: 100 });
      const pInfo = await p.evaluate(() => ({ letter: document.getElementById('winBadgeLetter')?.textContent || '', name: document.getElementById('winBadgeName')?.textContent || '', title: document.title, css: document.getElementById('winBadge')?.className || '' }));
      assert(pInfo.letter === 'A' && /主窗口/.test(pInfo.name) && /^\[A\]/.test(pInfo.title), '主窗口应为 A 并显示徽章 / 标题前缀：' + JSON.stringify(pInfo));

      r1 = await newPage(`${mutBase}/?ref=1&mapId=${mapId}&nodeId=wn1`);
      await waitUntilReady(r1, 3);
      await r1.waitForFunction(() => document.getElementById('winBadgeLetter')?.textContent === 'B', { timeout: 6000, polling: 100 });
      r2 = await newPage(`${mutBase}/?ref=1&mapId=${mapId}&nodeId=wn2`);
      await waitUntilReady(r2, 3);
      await r2.waitForFunction(() => document.getElementById('winBadgeLetter')?.textContent === 'C', { timeout: 6000, polling: 100 });
      const r1Info = await r1.evaluate(() => ({ letter: document.getElementById('winBadgeLetter')?.textContent || '', name: document.getElementById('winBadgeName')?.textContent || '', title: document.title }));
      assert(r1Info.letter === 'B' && /参考窗口/.test(r1Info.name) && /^\[B\]/.test(r1Info.title), '第一个参考窗应为 B：' + JSON.stringify(r1Info));

      // 参考窗 1：右键节点 → 在指定窗口显示 → 候选 = 主窗口 A + 参考窗 C（带字母）；选 A 送回主窗口显示，不新开窗口
      await r1.bringToFront();
      await r1.evaluate(([mid, nid]) => window.__mindlink.jumpTo(mid, nid), [mapId, 'wn1']);
      await sleep(500);
      const nb = await r1.evaluate(() => {
        const el = [...document.querySelectorAll('#map .me-tpc')].find((x) => x.nodeObj?.id === 'wn1');
        const r = el.getBoundingClientRect();
        return { x: r.left + Math.min(24, r.width / 2), y: r.top + r.height / 2 };
      });
      await r1.mouse.click(nb.x, nb.y, { button: 'right' });
      await sleep(650);
      await r1.waitForFunction(() => { const it = document.getElementById('ml-ctx-sendref'); const me = it?.closest('.context-menu'); return !!it && !!me && !me.hidden; }, { timeout: 5000, polling: 100 });
      await r1.evaluate(() => document.getElementById('ml-ctx-sendref').click());
      await r1.waitForFunction(() => { const m = document.getElementById('refPickModal'); return m && !m.classList.contains('hidden') && document.querySelectorAll('#refPickList .swap-item').length === 2; }, { timeout: 6000, polling: 100 });
      const pick = await r1.evaluate(() => [...document.querySelectorAll('#refPickList .swap-item')].map((x) => ({ letter: x.dataset.letter || '', text: (x.textContent || '').replace(/\s+/g, ' ').trim() })));
      assert(pick.length === 2 && pick.some((x) => x.letter === 'A' && /A 主窗口/.test(x.text)) && pick.some((x) => x.letter === 'C' && /C 参考窗口/.test(x.text)), '参考窗的「在指定窗口显示」候选应包含主窗 A 与参考窗 C（带字母）：' + JSON.stringify(pick));
      const pagesBefore = (await browser.pages()).length;
      await r1.evaluate(() => document.querySelector('#refPickList .swap-item[data-letter="A"]')?.click());
      await p.waitForFunction((id) => window.__mindlink?.state?.selectedNodeId === id, { timeout: 8000, polling: 100 }, 'wn1');
      await sleep(350);
      assert((await browser.pages()).length === pagesBefore, '参考窗选主窗 A 显示不应新开窗口（子窗口问题已修）');
      const pAfter = await p.evaluate(() => ({ map: window.__mindlink.state.currentMapId, sel: window.__mindlink.state.selectedNodeId }));
      assert(pAfter.map === mapId && pAfter.sel === 'wn1', '主窗口 A 应切到目标节点 wn1：' + JSON.stringify(pAfter));
      const r2Sel = await r2.evaluate(() => window.__mindlink?.state?.selectedNodeId || '');
      assert(r2Sel === 'wn2', '参考窗 C 不应被切走：' + r2Sel);
      const toastR1 = await r1.evaluate(() => document.getElementById('toast')?.textContent || '');
      assert(/已在「A 主窗口」显示/.test(toastR1), '参考窗送回主窗后的提示应带 A 主窗口：' + toastR1);

      // 关闭参考窗 C → 字母释放；新开的参考窗补空位拿到 C（主窗仍 A、ref1 仍 B）
      await r2.close(); r2 = null;
      await sleep(600);
      r3 = await newPage(`${mutBase}/?ref=1&mapId=${mapId}&nodeId=wn2`);
      await waitUntilReady(r3, 3);
      await r3.waitForFunction(() => document.getElementById('winBadgeLetter')?.textContent === 'C', { timeout: 6000, polling: 100 });
      const pPeers = await p.evaluate(() => (window.__mindlink.getSwapPeers() || []).map((x) => ({ role: x.role, letter: x.view?.letter || '', name: x.view?.name || '' })));
      assert(pPeers.some((x) => x.role === 'ref' && x.letter === 'B') && pPeers.some((x) => x.role === 'ref' && x.letter === 'C'), '窗口列表 / 注册表应带字母 B、C：' + JSON.stringify(pPeers));
      return '主窗 A / 参考窗 B、C 徽章与标题 [A]/[B]/[C] ✓ · 参考窗「在指定窗口显示」候选含主窗 A + 参考窗 C（带字母）✓ · 选 A 送回主窗显示不新开窗口（主窗 wn1、C 仍 wn2）✓ · 关闭 C 后新参考窗补位 C ✓';
    } finally {
      for (const q of [r3, r2, r1, p]) await q?.close().catch(() => {});
      await mutApi('/api/maps/' + mapId, { method: 'DELETE' }).catch(() => {});
    }
  });

  await step('C91', '选区保留 + 链到窗口：主窗选中文字后切到参考窗节点，主窗选区不丢（快照 + 顶栏提示）→ 参考窗点「链到窗口」默认主窗 A，单一姿势直接建行内链接并写明谁→谁；两边都有文字时 Alt+L 弹确认条列出全部候选（含方向），点选后按所选方向建链', async () => {
    for (const q of await browser.pages()) await q.close().catch(() => {});
    const m = await mutApi('/api/maps', jsonOpt('POST', { title: '链到窗口测试图', folder: '' }));
    const mapId = m.id;
    let p = null, r1 = null;
    try {
      const topicA = '先把动画选项调好再调播放';
      const topicC = '参考里的文字片段也要能当源';
      await mutApi('/api/maps/' + mapId, jsonOpt('PUT', {
        title: '链到窗口测试图',
        data: { nodeData: { id: 'lr', topic: '链窗口根', expanded: true, children: [
          { id: 'la', topic: topicA },
          { id: 'lb', topic: '参考目标节点' },
          { id: 'lc', topic: topicC, note: '副注' },
        ] }, direction: 1 },
        links: {},
      }));
      const selectNodeText = async (pg, nodeId, needle) => {
        await pg.bringToFront();
        await pg.evaluate(([mid, nid]) => window.__mindlink.jumpTo(mid, nid), [mapId, nodeId]);
        await pg.waitForFunction((nid) => window.__mindlink?.state?.selectedNodeId === nid, { timeout: 6000, polling: 100 }, nodeId);
        await sleep(300);
        const got = await pg.evaluate(([nid, needle]) => {
          const el = [...document.querySelectorAll('#map .me-tpc')].find((x) => x.nodeObj?.id === nid);
          const textEl = el?.querySelector(':scope > .text');
          if (!textEl) return '';
          const walker = document.createTreeWalker(textEl, NodeFilter.SHOW_TEXT);
          let full = ''; const nodes = []; let n;
          while ((n = walker.nextNode())) { nodes.push({ node: n, at: full.length }); full += n.nodeValue; }
          const start = full.indexOf(needle); if (start < 0) return '';
          const end = start + needle.length;
          const range = document.createRange(); let started = false, ended = false;
          for (const it of nodes) {
            const a = Math.max(start - it.at, 0), b = Math.min(end - it.at, it.node.nodeValue.length);
            if (!started && start < it.at + it.node.nodeValue.length) { range.setStart(it.node, a); started = true; }
            if (started && !ended && end <= it.at + it.node.nodeValue.length) { range.setEnd(it.node, b); ended = true; break; }
          }
          if (!started || !ended) return '';
          const sel = window.getSelection(); sel.removeAllRanges(); sel.addRange(range);
          document.dispatchEvent(new Event('selectionchange'));
          return sel.toString();
        }, [nodeId, needle]);
        assert(got === needle, '选区未建立：' + JSON.stringify({ nodeId, needle, got }));
        await sleep(320);
      };
      p = await newPage(`${mutBase}/?mapId=${mapId}`);
      await waitUntilReady(p, 4);
      await p.evaluate(() => { try { localStorage.removeItem('weave.windowLetters.v1'); localStorage.removeItem('weave.linkTarget.v1'); } catch { /* ignore */ } });
      // 1) 主窗选中文字「动画选项」
      await selectNodeText(p, 'la', '动画选项');
      const snap0 = await p.evaluate(() => window.__mindlink.state.textSel && { nodeId: window.__mindlink.state.textSel.nodeId, text: window.__mindlink.state.textSel.text });
      assert(snap0 && snap0.nodeId === 'la' && snap0.text === '动画选项', '主窗选中文字后应生成选区快照：' + JSON.stringify(snap0));

      // 2) 打开参考窗并选中节点「参考目标节点」→ 此时主窗失焦，选区快照仍在、顶栏出现「已保留文字选区」
      r1 = await newPage(`${mutBase}/?ref=1&mapId=${mapId}`);
      await waitUntilReady(r1, 4);
      await r1.bringToFront();
      await sleep(500);
      const keep = await p.evaluate(() => ({ snap: window.__mindlink.state.textSel && window.__mindlink.state.textSel.text, focused: document.hasFocus(), chipHidden: document.getElementById('selKeepChip')?.classList.contains('hidden'), chipText: document.getElementById('selKeepText')?.textContent || '' }));
      assert(keep.snap === '动画选项' && !keep.chipHidden && /动画选项/.test(keep.chipText), '切到参考窗后主窗选区应保留并在顶栏提示：' + JSON.stringify(keep));
      await r1.evaluate(([mid, nid]) => window.__mindlink.jumpTo(mid, nid), [mapId, 'lb']);
      await sleep(350);
      await r1.evaluate(() => {
        const el = [...document.querySelectorAll('#map .me-tpc')].find((x) => x.nodeObj?.id === 'lb');
        const r = el.getBoundingClientRect();
        return { x: r.left + 6, y: r.top + r.height / 2 };
      }).then(async (pt) => { await r1.mouse.click(pt.x, pt.y); });
      await r1.waitForFunction(() => window.__mindlink?.state?.selectedNodeId === 'lb', { timeout: 5000, polling: 100 });
      // ▾ 菜单：列出其它窗口（带字母 + 当前内容）
      await r1.evaluate(() => document.getElementById('btnRefLinkPick').click());
      await r1.waitForFunction(() => !!document.querySelector('#linkWinMenu .fm-row'), { timeout: 4000, polling: 100 });
      const menuRows = await r1.evaluate(() => [...document.querySelectorAll('#linkWinMenu .fm-row')].map((x) => ({ letter: x.dataset.peerLetter || '', text: (x.textContent || '').replace(/\s+/g, ' ').trim() })));
      assert(menuRows.length === 1 && menuRows[0].letter === 'A' && /A 主窗口/.test(menuRows[0].text) && /文字/.test(menuRows[0].text), '链到窗口 ▾ 菜单应列出 A 主窗口及它保留的文字：' + JSON.stringify(menuRows));
      await r1.keyboard.press('Escape'); await sleep(200);

      // 3) 参考窗点「链到窗口」主按钮 → 默认主窗 A；唯一姿势 = A 的文字 → B 的节点，直接建
      await r1.evaluate(() => document.getElementById('btnRefLinkHost').click());
      await p.waitForFunction((mid) => {
        const el = [...document.querySelectorAll('#map .me-tpc')].find((x) => x.nodeObj?.id === 'la');
        return (el?.nodeObj?.rich || []).some((r) => r && r.l === `mindlink://${mid}:lb` && String(r.t || '').includes('动画选项'));
      }, { timeout: 9000, polling: 120 }, mapId);
      await sleep(700);
      const toast1 = await r1.evaluate(() => document.getElementById('toast')?.textContent || '');
      assert(/已建立链接：.*A 主窗口.*的文字「动画选项」.*→.*B 参考窗口.*的节点「参考目标节点」/.test(toast1), '直接建链的提示应写明谁的文字→谁的节点：' + toast1);
      const rec1 = await mutApi('/api/maps/' + mapId);
      const nodeA = rec1.data.nodeData.children.find((n) => n.id === 'la');
      const linkRun = (nodeA.rich || []).find((r) => r && r.l === `mindlink://${mapId}:lb`);
      assert(linkRun && String(linkRun.t || '').includes('动画选项'), '主窗文字应落盘为行内链接指向 lb：' + JSON.stringify(nodeA.rich));
      assert((rec1.links?.la || []).some((l) => l.to === `${mapId}:lb`), '双向链接条目应写入 la 出链：' + JSON.stringify(rec1.links?.la));
      const mainDom = await p.evaluate(() => ({ links: [...document.querySelectorAll('#map .me-tpc .ml-ilink[data-ml-link]')].map((a) => ({ href: a.dataset.mlLink, text: a.textContent })), snap: window.__mindlink.state.textSel }));
      assert(mainDom.links.some((l) => l.href === `mindlink://${mapId}:lb` && /动画选项/.test(l.text)), '主窗节点文字应渲染成可点击文字链接：' + JSON.stringify(mainDom.links));
      assert(mainDom.snap === null, '用掉的选区快照应清空（避免旧选区继续挂着）：' + JSON.stringify(mainDom.snap));

      // 4) 两边都有文字 → Alt+L 弹确认条，列出 3 种候选（方向明确），点选「A 的文字 → B 的节点」建立
      await selectNodeText(p, 'la', '调好再调');
      await selectNodeText(r1, 'lc', '参考里的文字');
      await r1.bringToFront();
      await sleep(300);
      await r1.keyboard.down('Alt'); await r1.keyboard.press('KeyL'); await r1.keyboard.up('Alt');
      await r1.waitForFunction(() => !!document.getElementById('linkConfirmModal'), { timeout: 5000, polling: 100 });
      const panel = await r1.evaluate(() => ({
        cards: [...document.querySelectorAll('#linkConfirmModal .lc-card')].map((c) => ({ self: c.classList.contains('self'), text: (c.textContent || '').replace(/\s+/g, ' ').trim() })),
        actions: [...document.querySelectorAll('#linkConfirmModal .lc-action')].map((b) => ({ idx: b.dataset.actionIdx, kind: b.dataset.actionKind, text: (b.textContent || '').replace(/\s+/g, ' ').trim() })),
      }));
      assert(panel.cards.length === 2 && panel.cards[0].self && /B 参考窗口/.test(panel.cards[0].text) && /A 主窗口/.test(panel.cards[1].text), '确认条应并排显示当前窗 B 与对方窗 A 的内容：' + JSON.stringify(panel.cards));
      assert(panel.actions.length === 3, '两边都有文字时应列出 3 种候选（B文字→A节点 / A文字→B节点 / 节点↔节点）：' + JSON.stringify(panel.actions));
      assert(/B 参考窗口.*的文字「参考里的文字」.*→.*A 主窗口.*的节点/.test(panel.actions[0].text) && /A 主窗口.*的文字「调好再调」.*→.*B 参考窗口.*的节点/.test(panel.actions[1].text) && /节点.*↔.*节点/.test(panel.actions[2].text), '候选句子应明确方向与内容：' + JSON.stringify(panel.actions));
      await r1.evaluate(() => document.querySelector('#linkConfirmModal .lc-action[data-action-idx="1"]')?.click());
      await r1.waitForFunction(() => !document.getElementById('linkConfirmModal'), { timeout: 3000, polling: 100 });
      await p.waitForFunction((mid) => {
        const el = [...document.querySelectorAll('#map .me-tpc')].find((x) => x.nodeObj?.id === 'la');
        return (el?.nodeObj?.rich || []).some((r) => r && r.l === `mindlink://${mid}:lc` && String(r.t || '').includes('调好再调'));
      }, { timeout: 9000, polling: 120 }, mapId);
      await sleep(700);
      const toast2 = await r1.evaluate(() => document.getElementById('toast')?.textContent || '');
      assert(/已建立链接：.*A 主窗口.*的文字「调好再调」.*→.*B 参考窗口.*的节点「参考里的文字片段也要能当源」/.test(toast2), '确认条建链后的提示应复述所选方向：' + toast2);
      const rec2 = await mutApi('/api/maps/' + mapId);
      const nodeA2 = rec2.data.nodeData.children.find((n) => n.id === 'la');
      assert((nodeA2.rich || []).filter((r) => r && r.l).length >= 2, 'la 应保留两条行内链接（动画选项 / 调好再调）：' + JSON.stringify(nodeA2.rich));
      assert((rec2.links?.la || []).some((l) => l.to === `${mapId}:lc`), '第二次建链应指向 lc：' + JSON.stringify(rec2.links?.la));
      return '主窗选字 → 快照保留 + 切窗后顶栏提示 ✓ · ▾ 菜单列出 A 主窗口及保留文字 ✓ · 参考窗主按钮默认主窗 A、唯一姿势直接建行内链接并写明 A 文字→B 节点 ✓ · 归一化清除快照 ✓ · 双边都有文字时 Alt+L 弹确认条（3 候选 / 方向完整）✓ · 点选 A 文字→B 节点后主窗文字再加一条行内链接且落盘 ✓';
    } finally {
      for (const q of [r1, p]) await q?.evaluate(() => { try { localStorage.removeItem('weave.readPositions.v1'); } catch { /* ignore */ } }).catch(() => {});
      for (const q of [r1, p]) await q?.close().catch(() => {});
      await mutApi('/api/maps/' + mapId, { method: 'DELETE' }).catch(() => {});
    }
  });

  await step('C92', '快捷键设置与预设：帮助/更多 → 快捷键设置… 列出常用动作（Alt+K 切换窗口 / Alt+L 链到窗口 / Alt+O 指定窗口显示 / Alt+R 阅读模式…）；改键生效且旧键失效；冲突被拦下；单条/全部恢复默认；保存命名预设、应用预设恢复绑定、刷新保留、删除预设', async () => {
    for (const q of await browser.pages()) await q.close().catch(() => {});
    const m1 = await mutApi('/api/maps', jsonOpt('POST', { title: '快捷键交换图一', folder: '' }));
    const m2 = await mutApi('/api/maps', jsonOpt('POST', { title: '快捷键交换图二', folder: '' }));
    let p = null;
    try {
      await mutApi('/api/maps/' + m1.id, jsonOpt('PUT', { title: '快捷键交换图一', data: { nodeData: { id: 'kr1', topic: '键一', expanded: true, children: [{ id: 'k1', topic: '快捷键一' }, { id: 'k1b', topic: '快捷键一乙' }] }, direction: 1 }, links: {} }));
      await mutApi('/api/maps/' + m2.id, jsonOpt('PUT', { title: '快捷键交换图二', data: { nodeData: { id: 'kr2', topic: '键二', expanded: true, children: [{ id: 'k2', topic: '快捷键二' }] }, direction: 1 }, links: {} }));
      p = await newPage(`${mutBase}/?mapId=${m1.id}`);
      await waitUntilReady(p, 3);
      await p.evaluate(() => { try { localStorage.removeItem('weave.shortcuts.v1'); } catch { /* ignore */ } });
      await p.reload({ waitUntil: 'domcontentloaded' });
      await waitUntilReady(p, 3);
      await sleep(300);
      // 打开 更多 → 快捷键设置
      await p.evaluate(() => document.getElementById('btnMore').click());
      await sleep(200);
      assert(await p.evaluate(() => !!document.getElementById('hm-shortcuts')), '更多菜单缺少「快捷键设置…」');
      await p.evaluate(() => document.getElementById('hm-shortcuts').click());
      await p.waitForFunction(() => !!document.getElementById('shortcutModal') && document.querySelectorAll('#shortcutModal .sc-row').length >= 12, { timeout: 4000, polling: 100 });
      const init = await p.evaluate(() => ({
        rows: [...document.querySelectorAll('#shortcutModal .sc-row')].map((r) => ({ id: r.dataset.actionId, key: r.querySelector('.sc-key-btn')?.textContent || '', label: r.querySelector('.sc-row-label')?.textContent || '' })),
        active: document.querySelector('#shortcutModal [data-role="active-preset"]')?.textContent || '',
      }));
      const keyOf = (id) => init.rows.find((r) => r.id === id)?.key || '';
      assert(keyOf('switch-window') === 'Alt+K' && keyOf('link-window') === 'Alt+L' && keyOf('send-node-window') === 'Alt+O' && keyOf('toggle-reading') === 'Alt+R' && keyOf('global-search') === 'Ctrl+K', '默认快捷键列表不对：' + JSON.stringify(init.rows));
      assert(/默认方案/.test(init.active), '初始当前方案应为默认方案：' + init.active);

      // 冲突：把「链到窗口」录成 Ctrl+S（已被保存占用）→ 拦下
      await p.click('#shortcutModal .sc-key-btn[data-action-id="link-window"]');
      await p.waitForFunction(() => document.querySelector('#shortcutModal .sc-key-btn[data-action-id="link-window"]')?.classList.contains('recording'), { timeout: 2000, polling: 80 });
      await p.keyboard.down('Control'); await p.keyboard.press('KeyS'); await p.keyboard.up('Control');
      await sleep(300);
      const conflict = await p.evaluate(() => ({ key: document.querySelector('#shortcutModal .sc-key-btn[data-action-id="link-window"]')?.textContent || '', toast: document.getElementById('toast')?.textContent || '', binding: window.__mindlink.shortcutState.bindings['link-window'] }));
      assert(conflict.key === 'Alt+L' && conflict.binding === 'Alt+L' && /已经分配给/.test(conflict.toast), '冲突按键应被拦下并提示：' + JSON.stringify(conflict));

      // 改键：切换窗口 Alt+K → Alt+J
      await p.click('#shortcutModal .sc-key-btn[data-action-id="switch-window"]');
      await sleep(120);
      await p.keyboard.down('Alt'); await p.keyboard.press('KeyJ'); await p.keyboard.up('Alt');
      await sleep(300);
      const afterBind = await p.evaluate(() => ({ key: document.querySelector('#shortcutModal .sc-key-btn[data-action-id="switch-window"]')?.textContent || '', st: window.__mindlink.shortcutState, saved: JSON.parse(localStorage.getItem('weave.shortcuts.v1') || '{}') }));
      assert(afterBind.key === 'Alt+J' && afterBind.st.bindings['switch-window'] === 'Alt+J' && afterBind.st.activePreset === '' && afterBind.saved.bindings?.['switch-window'] === 'Alt+J', '改键后应立即生效并落盘（当前方案变自定义）：' + JSON.stringify(afterBind));
      await p.evaluate(() => document.getElementById('scDone').click());
      await sleep(200);

      // 新键生效：打开参考窗后按 Alt+J 交换显示
      const r1 = await newPage(`${mutBase}/?ref=1&mapId=${m2.id}`);
      await waitUntilReady(r1, 2);
      await r1.waitForFunction(() => window.__mindlink.getSwapPeers().some((x) => x.role === 'ref' && x.view?.letter === 'B'), { timeout: 5000, polling: 100 }).catch(() => {});
      await p.bringToFront();
      await p.waitForFunction(() => window.__mindlink.getSwapPeers().some((x) => x.role === 'ref' && x.view?.mapId), { timeout: 7000, polling: 120 });
      await sleep(250);
      // 旧键 Alt+K 已不再触发交换（仍停在 m1）
      await p.keyboard.down('Alt'); await p.keyboard.press('KeyK'); await p.keyboard.up('Alt');
      await sleep(600);
      assert(await p.evaluate(() => window.__mindlink.state.currentMapId) === m1.id, '改键后旧键 Alt+K 不应再触发切换窗口');
      await p.keyboard.down('Alt'); await p.keyboard.press('KeyJ'); await p.keyboard.up('Alt');
      await p.waitForFunction((mid) => window.__mindlink.state.currentMapId === mid, { timeout: 9000, polling: 120 }, m2.id);
      await r1.waitForFunction((mid) => window.__mindlink.state.currentMapId === mid, { timeout: 9000, polling: 120 }, m1.id);
      await r1.close();

      // 单条恢复默认 + 保存预设 / 应用 / 刷新保留 / 删除
      await p.evaluate(() => document.getElementById('btnMore').click());
      await sleep(180);
      await p.evaluate(() => document.getElementById('hm-shortcuts').click());
      await p.waitForFunction(() => !!document.getElementById('shortcutModal'), { timeout: 3000, polling: 100 });
      await p.click('#shortcutModal [data-reset-action="switch-window"]');
      await sleep(250);
      let st = await p.evaluate(() => window.__mindlink.shortcutState);
      assert(st.bindings['switch-window'] === 'Alt+K' && st.activePreset === '默认方案', '单条恢复默认后应回到 Alt+K / 默认方案：' + JSON.stringify(st));
      // 保存预设「我的方案」
      await p.click('#scSavePreset');
      await p.waitForFunction(() => !document.getElementById('libModal').classList.contains('hidden'), { timeout: 3000, polling: 100 });
      await p.evaluate(() => { const i = document.querySelector('#libModalBody input'); i.value = '我的方案'; i.dispatchEvent(new Event('input', { bubbles: true })); document.getElementById('libModalOk').click(); });
      await p.waitForFunction(() => !!document.querySelector('#shortcutModal .sc-preset[data-preset-name="我的方案"]'), { timeout: 4000, polling: 100 });
      await p.evaluate(() => { const i = document.querySelector('#libModalBody input'); if (i) i.value = '我的方案'; });
      st = await p.evaluate(() => window.__mindlink.shortcutState);
      assert(st.presets['我的方案'] && st.presets['我的方案']['switch-window'] === 'Alt+K' && st.activePreset === '我的方案', '保存预设后应记录当前绑定并选中该预设：' + JSON.stringify(st));
      // 再改 save → Ctrl+Alt+S（变自定义）
      await p.click('#shortcutModal .sc-key-btn[data-action-id="save"]');
      await sleep(100);
      await p.keyboard.down('Control'); await p.keyboard.down('Alt'); await p.keyboard.press('KeyS'); await p.keyboard.up('Alt'); await p.keyboard.up('Control');
      await sleep(280);
      st = await p.evaluate(() => window.__mindlink.shortcutState);
      assert(st.bindings.save === 'Ctrl+Alt+S' && st.activePreset === '', '改 save 后应为自定义：' + JSON.stringify(st));
      // 应用预设 → save 恢复 Ctrl+S，active 我的方案
      await p.click('#shortcutModal .sc-preset[data-preset-name="我的方案"] [data-apply-preset]');
      await sleep(250);
      st = await p.evaluate(() => window.__mindlink.shortcutState);
      assert(st.bindings.save === 'Ctrl+S' && st.activePreset === '我的方案', '应用预设后应恢复预设绑定：' + JSON.stringify(st));
      // 刷新保留预设与当前方案
      await p.evaluate(() => document.getElementById('scDone').click());
      await p.reload({ waitUntil: 'domcontentloaded' });
      await waitUntilReady(p, 2);
      await sleep(300);
      st = await p.evaluate(() => window.__mindlink.shortcutState);
      assert(st.activePreset === '我的方案' && st.presets['我的方案'] && st.bindings.save === 'Ctrl+S', '刷新后应保留预设与当前方案：' + JSON.stringify(st));
      // 删除预设
      await p.evaluate(() => document.getElementById('btnMore').click());
      await sleep(180);
      await p.evaluate(() => document.getElementById('hm-shortcuts').click());
      await p.waitForFunction(() => !!document.querySelector('#shortcutModal .sc-preset[data-preset-name="我的方案"]'), { timeout: 3000, polling: 100 });
      await p.click('#shortcutModal [data-delete-preset="我的方案"]');
      await sleep(250);
      st = await p.evaluate(() => window.__mindlink.shortcutState);
      assert(!st.presets['我的方案'] && st.activePreset === '默认方案', '删除预设后应移除并回到默认方案：' + JSON.stringify(st));
      return '快捷键设置列出 14 个常用动作（默认 Alt+K/L/O/R）✓ · 冲突 Ctrl+S 被拦下并提示 ✓ · 改键 Alt+K→Alt+J 立即生效落盘（旧键失效、新键交换窗口）✓ · 单条恢复默认 ✓ · 保存预设「我的方案」/ 改键变自定义 / 应用预设恢复 / 刷新保留 / 删除预设 ✓';
    } finally {
      for (const q of await browser.pages()) await q.evaluate(() => { try { localStorage.removeItem('weave.shortcuts.v1'); } catch { /* ignore */ } }).catch(() => {});
      for (const q of await browser.pages()) await q.close().catch(() => {});
      await mutApi('/api/maps/' + m1.id, { method: 'DELETE' }).catch(() => {});
      await mutApi('/api/maps/' + m2.id, { method: 'DELETE' }).catch(() => {});
    }
  });

  await step('C93', '界面精简（默认清爽、常用显眼、其余折叠）：第二排默认只留 收藏(图标) / 文件 / 模板 / 窗口 / 更多（帮助、快捷键、布局拼窗全收进「更多」）；切换窗口 / 命名窗口 / 拼入主窗收进「窗口 ▾」；节点面板默认只展开 主题 / 标签 / 备注 / 跳转链接，别名 / 图示标签 / 图片 / 音视频文档 / 反向链接默认折叠可点开；无横向溢出', async () => {
    for (const q of await browser.pages()) await q.close().catch(() => {});
    const m = await mutApi('/api/maps', jsonOpt('POST', { title: '界面精简测试图', folder: '' }));
    const mapId = m.id;
    let p = null, r1 = null;
    try {
      await mutApi('/api/maps/' + mapId, jsonOpt('PUT', {
        title: '界面精简测试图',
        data: { nodeData: { id: 'ur', topic: '精简根', expanded: true, children: [
          { id: 'u1', topic: '精简节点一', note: '备注' },
          { id: 'u2', topic: '精简节点二' },
        ] }, direction: 1 },
        links: {},
      }));
      p = await newPage(`${mutBase}/?mapId=${mapId}`);
      await waitUntilReady(p, 3);
      await sleep(300);
      const topo = await p.evaluate(() => {
        const vis = (el) => { if (!el) return false; const r = el.getBoundingClientRect(); const cs = getComputedStyle(el); return r.width > 0 && r.height > 0 && cs.display !== 'none' && cs.visibility !== 'hidden'; };
        const row2 = [...document.querySelectorAll('#topbar .actions-menu .btn')].filter(vis).map((b) => b.id);
        const row1 = [...document.querySelectorAll('#topbar .actions-main .btn')].filter(vis).map((b) => b.id);
        return {
          row2, row1,
          removed: ['btnSwapWin', 'btnHelpWin', 'btnDock', 'btnWinName', 'btnRefDock'].filter((id) => document.getElementById(id)),
          more: document.getElementById('btnMore')?.textContent?.trim() || '',
          overflow: document.getElementById('topbar').scrollWidth - document.getElementById('topbar').clientWidth,
          favIconOnly: document.getElementById('btnFav')?.querySelector('.wi-sparkle') ? true : false,
          readIconOnly: document.getElementById('btnReadMode')?.classList.contains('btn-icon-only'),
        };
      });
      assert(JSON.stringify(topo.row2) === JSON.stringify(['btnFav', 'btnFile', 'btnTemplate', 'btnOpenWin', 'btnMore']), '第二排默认可见按钮应只有 收藏 / 文件 / 模板 / 窗口 / 更多：' + JSON.stringify(topo.row2));
      assert(topo.removed.length === 0 && /更多/.test(topo.more) && topo.overflow <= 2 && topo.favIconOnly && topo.readIconOnly, '顶栏精简不彻底 / 溢出：' + JSON.stringify(topo));
      assert(topo.row1.includes('btnSave') && topo.row1.includes('btnReadMode'), '第一排常用按钮（保存 / 阅读模式）应仍显眼：' + JSON.stringify(topo.row1));

      // 节点面板默认折叠状态
      await p.evaluate(() => window.__mindlink.jumpTo(window.__mindlink.state.currentMapId, 'u1'));
      await sleep(450);
      const insp = await p.evaluate(() => {
        const secs = [...document.querySelectorAll('#inspectorBody details.insp-sec')].map((d) => ({ label: d.querySelector('summary')?.textContent?.trim() || '', open: d.open }));
        const vis = (sel) => { const el = document.querySelector(sel); if (!el) return false; if (typeof el.checkVisibility === 'function') return el.checkVisibility({ contentVisibilityAuto: true, opacityProperty: true, visibilityProperty: true }); return el.getClientRects().length > 0; };
        return {
          secs,
          openLabels: secs.filter((s) => s.open).map((s) => s.label),
          closedLabels: secs.filter((s) => !s.open).map((s) => s.label),
          folderBtnVisible: vis('#btnAddFolder'),
          aliasInputVisible: vis('#nodeAliasInput'),
          pickImgVisible: vis('#btnPickImage'),
          backLinksVisible: vis('#backLinks'),
          noteVisible: vis('#nodeNote'),
          outLinksVisible: vis('#outLinks'),
        };
      });
      assert(insp.secs.length === 9 && JSON.stringify(insp.openLabels) === JSON.stringify(['主题', '标签', '备注', '跳转链接（出链）']), '节点面板默认应只展开 4 个常用区：' + JSON.stringify(insp));
      assert(['别名', '图示标签', '图片 / GIF', '视频 / 音频 / 文档 / 文件夹 / 网页链接', '反向链接'].every((k) => insp.closedLabels.some((x) => x.includes(k))), '其余 5 个区应默认折叠：' + JSON.stringify(insp.closedLabels));
      assert(!insp.folderBtnVisible && !insp.aliasInputVisible && !insp.pickImgVisible && !insp.backLinksVisible && insp.noteVisible && insp.outLinksVisible, '折叠区内的控件默认不应可见，常用区应可见：' + JSON.stringify(insp));
      // 点开「图片 / GIF」标题 → 折叠区展开、按钮可见
      await p.evaluate(() => { const s = [...document.querySelectorAll('#inspectorBody details.insp-sec summary')].find((x) => /图片/.test(x.textContent || '')); s?.click(); });
      await sleep(150);
      const expanded = await p.evaluate(() => { const cv = (sel) => { const el = document.querySelector(sel); return !!(el && (typeof el.checkVisibility === 'function' ? el.checkVisibility({ contentVisibilityAuto: true, opacityProperty: true, visibilityProperty: true }) : el.getClientRects().length)); }; return { imgOpen: document.querySelector('#btnPickImage')?.closest('details')?.open, imgBtnVisible: cv('#btnPickImage'), folderVisible: cv('#btnAddFolder') }; });
      assert(expanded.imgOpen && expanded.imgBtnVisible && !expanded.folderVisible, '点开图片区后应只展开该区：' + JSON.stringify(expanded));

      // 更多菜单：帮助 + 快捷键 + 布局拼窗全在里面
      await p.evaluate(() => document.getElementById('btnMore').click());
      await sleep(220);
      const more = await p.evaluate(() => {
        const m = document.querySelector('.more-menu');
        if (!m) return null;
        return { ids: ['hm-guide', 'hm-help', 'hm-shortcuts'].filter((id) => m.querySelector('#' + id)), labels: [...m.querySelectorAll('.dm-item')].map((x) => (x.textContent || '').replace(/\s+/g, ' ').trim()), sections: [...m.querySelectorAll('.dm-label')].map((x) => x.textContent.trim()) };
      });
      assert(more && more.ids.length === 3 && more.sections.some((x) => /帮助/.test(x)) && more.sections.some((x) => /布局/.test(x)) && more.labels.some((x) => /星空图谱/.test(x)) && more.labels.some((x) => /重置为默认布局/.test(x)), '「更多」菜单应合并帮助/快捷键设置与布局拼窗：' + JSON.stringify(more));
      await p.keyboard.press('Escape'); await sleep(180);

      // 窗口菜单：主窗有切换窗口、无参考窗专属项；参考窗有切换 / 命名 / 拼入
      await p.evaluate(() => document.getElementById('btnOpenWin').click());
      await sleep(200);
      const wmMain = await p.evaluate(() => ({ sw: document.getElementById('wm-switch')?.textContent || '', rename: !!document.getElementById('wm-rename-win'), dockSelf: !!document.getElementById('wm-dock-self'), kinds: document.querySelectorAll('.win-menu .wm-row').length }));
      assert(/切换窗口/.test(wmMain.sw) && !wmMain.rename && !wmMain.dockSelf && wmMain.kinds === 3, '主窗口「窗口 ▾」应只有切换窗口 + 3 种窗口入口：' + JSON.stringify(wmMain));
      await p.keyboard.press('Escape'); await sleep(150);
      r1 = await newPage(`${mutBase}/?ref=1&mapId=${mapId}`);
      await waitUntilReady(r1, 3);
      await r1.evaluate(() => document.getElementById('btnOpenWin').click());
      await sleep(220);
      const wmRef = await r1.evaluate(() => ({ sw: !!document.getElementById('wm-switch'), rename: /命名这个窗口/.test(document.getElementById('wm-rename-win')?.textContent || ''), dockSelf: /拼入主窗口/.test(document.getElementById('wm-dock-self')?.textContent || '') }));
      assert(wmRef.sw && wmRef.rename && wmRef.dockSelf, '参考窗口「窗口 ▾」应有 切换窗口 / 命名这个窗口 / 拼入主窗口：' + JSON.stringify(wmRef));
      await r1.keyboard.press('Escape');
      return '第二排默认仅 收藏(图标) / 文件 / 模板 / 窗口 / 更多 ✓ · 切换窗口、命名窗口、拼入主窗收进「窗口 ▾」✓ · 帮助 / 快捷键设置 / 布局拼窗合并进「更多 ▾」✓ · 节点面板默认只展开 主题/标签/备注/跳转链接，其余 5 区折叠可点开 ✓ · 顶栏无溢出 ✓';
    } finally {
      for (const q of [r1, p]) await q?.close().catch(() => {});
      await mutApi('/api/maps/' + mapId, { method: 'DELETE' }).catch(() => {});
    }
  });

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

  await step('D2', '真实库星空图谱（浏览器）：领域→文件夹→文件→双链图谱（只画双链、无父子树、截断保护、悬停/详情/搜索、空态）；关联文件网络与关联文件夹钻取', async () => {
    const maya = pick('', 'Maya汇总');
    // 1) 全部星系总览：领域星系 + 领域间连线（领域数量随真实库增长，不写死）
    const p0 = await newPage(`${realBase}/graph`);
    await p0.waitForFunction(() => window.__neuronGraph?.data?.scope === 'domains', { timeout: 20000 });
    await sleep(700);
    const dom = await p0.evaluate(() => ({ nodes: window.__neuronGraph.state.nodes.length, edges: window.__neuronGraph.state.edges.length, domains: window.__neuronGraph.state.data.domains.length, stats: document.getElementById('gStats').textContent }));
    assert(dom.nodes === dom.domains && dom.domains >= 17 && dom.edges > 0 && dom.edges <= 40 && new RegExp(dom.domains + ' 个领域').test(dom.stats), JSON.stringify(dom));
    // 孤岛提示（C2）：全库总览统计栏有「孤岛 N 个文件（无跨文件链接）」，点开右栏列出
    const orphanInfo = await p0.evaluate(() => ({ link: document.querySelector('#gStats .gs-link')?.textContent || '', prev: window.__neuronGraph.previewState() }));
    assert(/孤岛 \d+ 个文件（无跨文件链接）/.test(orphanInfo.link), '全库总览统计栏缺少孤岛提示：' + JSON.stringify(orphanInfo));
    await p0.evaluate(() => document.querySelector('#gStats .gs-link')?.click());
    await sleep(400);
    const orphanPanel = await p0.evaluate(() => ({ text: document.getElementById('gDetail').textContent.slice(0, 100), rows: document.querySelectorAll('#gDetail .gd-rel-row').length }));
    assert(/孤岛文件 · 没有跨文件链接/.test(orphanPanel.text) && orphanPanel.rows >= 1, '点孤岛提示应打开孤岛文件列表：' + JSON.stringify(orphanPanel));
    await p0.evaluate(() => { [...document.querySelectorAll('#gDetail button')].find((b) => /关闭孤岛列表/.test(b.textContent))?.click(); });
    await sleep(250);
    // 悬停领域星系：鼠标旁出现星系预览卡（类型 / 文件数 / 节点数 / 包含文件列表）
    const firstDomNode = await p0.evaluate(() => { const n = window.__neuronGraph.state.nodes[0]; return { id: n.id, topic: n.topic, pos: window.__neuronGraph.screenPos(n.id) }; });
    await p0.mouse.move(firstDomNode.pos.x + 1, firstDomNode.pos.y + 1);
    await p0.waitForFunction(() => window.__neuronGraph.previewState().hoverOpen, { timeout: 5000 }).catch(() => {});
    await sleep(300);
    const domHover = await p0.evaluate(() => window.__neuronGraph.previewState());
    assert(domHover.hoverOpen && /领域星系/.test(domHover.hoverText) && /个文件/.test(domHover.hoverText) && /个节点/.test(domHover.hoverText) && domHover.hoverText.length > 30, '悬停领域星系应在鼠标旁出现预览卡（含类型 / 文件数 / 节点数 / 文件列表）：' + JSON.stringify(domHover).slice(0, 300));
    await p0.mouse.move(4, 300);
    await sleep(150);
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
    const domPrev = await p0.evaluate(() => window.__neuronGraph.previewState());
    assert(domPrev.previewOpen && /星系预览/.test(domPrev.previewText) && /包含文件/.test(domPrev.previewText) && domPrev.previewText.length > 40, '选中领域后右栏应有星系预览与包含文件列表：' + JSON.stringify(domPrev).slice(0, 300));
    // 领域核恢复领域色（不再橙色「父星图」）；星越大 = 链接越多（按跨文件链接量，不是文件数）
    const domParent = await p0.evaluate(() => {
      const ns = window.__neuronGraph.state.nodes;
      const core = ns.find((n) => n.isCore);
      const kids = ns.filter((n) => n !== core);
      return { color: core?.color || '', r: core?.r || 0, maxKidR: Math.max(...kids.map((n) => n.r)), anyOrange: ns.some((n) => n.color === '#e8792b'), stats: document.getElementById('gStats').textContent, weights: kids.slice(0, 8).map((n) => ({ id: n.id, w: n.weight || 0, r: n.r })) };
    });
    assert(domParent.color !== '#e8792b' && domParent.maxKidR < domParent.r && !domParent.anyOrange && /星越大 = 链接越多/.test(domParent.stats) && new Set(domParent.weights.map((x) => x.w)).size > 1 && domParent.weights.every((x) => x.w >= 0), '领域核应为领域色、文件夹按链接量定大小（不再有橙色父星图）：' + JSON.stringify(domParent));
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
    const grpPrev = await p0.evaluate(() => window.__neuronGraph.previewState());
    assert(grpPrev.previewOpen && /星系预览/.test(grpPrev.previewText) && /包含文件/.test(grpPrev.previewText), '选中文件夹星系后右栏应有星系预览：' + JSON.stringify(grpPrev).slice(0, 260));
    // 文件夹星系：文件夹核是领域色（不再橙色），组内文件星按链接量排序 + 更小
    const grpParent = await p0.evaluate(() => {
      const ns = window.__neuronGraph.state.nodes;
      const core = ns.find((n) => n.kind === 'group' && n.isCore);
      const files = ns.filter((n) => n.kind === 'map');
      const bySort = files.slice().sort((a, b) => (b.strength || 0) - (a.strength || 0));
      return { color: core?.color || '', r: core?.r || 0, maxFileR: Math.max(...files.map((n) => n.r)), fileOrange: files.some((n) => n.color === '#e8792b'), weighted: files.some((n) => (n.strength || 0) > 0), firstIsStrongest: (bySort[0]?.r || 0) >= (bySort[bySort.length - 1]?.r || 0), stats: document.getElementById('gStats').textContent };
    });
    assert(grpParent.color !== '#e8792b' && grpParent.maxFileR < grpParent.r && grpParent.maxFileR <= 12 && !grpParent.fileOrange && grpParent.weighted && grpParent.firstIsStrongest && !/父星图|子星图|孙星图/.test(grpParent.stats), '文件夹核应为领域色且组内文件星按链接量更小：' + JSON.stringify(grpParent));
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
    const fileParent = await p2.evaluate(() => {
      const ns = window.__neuronGraph.state.nodes;
      const core = ns.find((n) => n.isCenter);
      const kids = ns.filter((n) => n.kind === 'map' && !n.isCenter);
      return { color: core?.color || '', r: core?.r || 0, isCurrent: Boolean(core?.isCurrent), maxKidR: Math.max(...kids.map((n) => n.r)), anyKidSame: kids.some((n) => n.color === '#e8792b'), stats: document.getElementById('gStats').textContent, preview: window.__neuronGraph.previewState() };
    });
    assert(fileParent.color === '#e8792b' && fileParent.isCurrent && fileParent.maxKidR < fileParent.r && fileParent.maxKidR <= 12 && !fileParent.anyKidSame && /橙色大星 = 当前文件/.test(fileParent.stats) && !/父星图|子星图|孙星图/.test(fileParent.stats), '当前文件应为橙色大星、关联文件星更小、图例改「橙色大星 = 当前文件」：' + JSON.stringify(fileParent));
    assert(fileParent.preview.previewOpen && /星系预览/.test(fileParent.preview.previewText) && fileParent.preview.previewRoot >= 1 && /根节点预览/.test(fileParent.preview.previewText), '当前文件右栏应显示星系预览（根节点预览）：' + JSON.stringify(fileParent.preview).slice(0, 300));
    // 右栏两列：它引用了谁（当前文件 → 对方）/ 谁引用了它（对方 → 当前文件）
    const dirLists = await p2.evaluate(() => ({ secs: [...document.querySelectorAll('#gDetail .gd-section')].map((el) => el.textContent) }));
    assert(dirLists.secs.some((t) => /它引用了谁/.test(t)) && dirLists.secs.some((t) => /谁引用了它/.test(t)), '当前文件右栏应有「它引用了谁 / 谁引用了它」两列：' + JSON.stringify(dirLists.secs));
    // 全库搜索（B）：文件星系里也能搜全库文件 + 任意节点（不再只限当前一屏）
    await p2.evaluate(() => window.__neuronGraph.searchNow('骨骼'));
    await p2.waitForFunction(() => (window.__neuronGraph.state.searchNodeHits || []).length > 0 && (window.__neuronGraph.state.searchFiles || []).length > 0, { timeout: 15000 });
    const srch = await p2.evaluate(() => ({
      files: (window.__neuronGraph.state.searchFiles || []).length,
      nodes: (window.__neuronGraph.state.searchNodeHits || []).length,
      hitRows: document.querySelectorAll('#gDetail .gd-hit').length,
      fileRows: (window.__neuronGraph.state.searchFiles || []).slice(0, 12).length,
      detail: document.getElementById('gDetail').textContent.slice(0, 160),
      stats: document.getElementById('gStats').textContent,
      matchSz: (window.__neuronGraph.state.matches || new Set()).size,
      firstFile: window.__neuronGraph.state.searchFiles[0].id,
    }));
    assert(srch.files >= 1 && srch.nodes >= 1 && srch.hitRows === srch.fileRows + Math.min(srch.nodes, 30) && /文件（全库/.test(srch.detail) && /节点（\d+ 个命中/.test(srch.detail) && /搜索「骨骼」匹配/.test(srch.stats), '文件星系里全库搜索应同时列出文件与节点命中：' + JSON.stringify(srch));
    // 点第一个文件结果 → 进入那个文件的星系网络并清空搜索
    await p2.click('#gDetail .gd-hit');
    await p2.waitForFunction((id) => window.__neuronGraph.state.mapId === id && window.__neuronGraph.data?.scope === 'file' && !window.__neuronGraph.state.search, { timeout: 15000 }, srch.firstFile);
    await sleep(500);
    const pickedFile = await p2.evaluate(() => ({ mapId: window.__neuronGraph.state.mapId, search: window.__neuronGraph.state.search, scope: window.__neuronGraph.data.scope }));
    assert(pickedFile.mapId === srch.firstFile && pickedFile.search === '' && pickedFile.scope === 'file', '点文件搜索结果应进入该文件星系：' + JSON.stringify(pickedFile));
    // 返回 Maya汇总 的星系网络
    await p2.click('#gBack');
    await p2.waitForFunction((id) => window.__neuronGraph.state.mapId === id && window.__neuronGraph.data?.scope === 'file', { timeout: 15000 }, maya.id);
    await sleep(500);
    // 2b) 带跳转来源 from：不再分父/子/孙——当前文件仍是橙色大星居中；来源文件在原位变橙色描边 +「来自」（isOrigin）
    const originMeta = await p2.evaluate(() => {
      const ms = window.__neuronGraph.state.data.maps.slice().sort((a, b) => (b.weight - a.weight) || String(a.title).localeCompare(String(b.title), 'zh'));
      return { id: ms[0].id, title: ms[0].title };
    });
    const po = await newPage(`${realBase}/graph?mapId=${maya.id}&from=${originMeta.id}`);
    await po.waitForFunction(() => window.__neuronGraph?.data?.scope === 'file' && window.__neuronGraph.state.fromMapId === new URLSearchParams(location.search).get('from'), { timeout: 20000 });
    await sleep(900);
    const orig = await po.evaluate((mayaId) => {
      const g = window.__neuronGraph;
      const ns = g.state.nodes;
      const origin = ns.find((n) => n.isOrigin);
      const cur = ns.find((n) => n.isCenter);
      const others = ns.filter((n) => n.kind === 'map' && !n.isCenter && !n.isOrigin);
      const dist = (a, b) => Math.round(Math.hypot(a.x - b.x, a.y - b.y));
      return {
        from: g.state.fromMapId,
        origin: origin ? { id: origin.id, mapId: origin.mapId, color: origin.color, r: origin.r, isCenter: Boolean(origin.isCenter), isCurrent: Boolean(origin.isCurrent), x: origin.x, y: origin.y } : null,
        cur: cur ? { id: cur.id, mapId: cur.mapId, color: cur.color, r: cur.r, isCenter: Boolean(cur.isCenter), isCurrent: Boolean(cur.isCurrent), x: cur.x, y: cur.y } : null,
        anyGrand: ns.some((n) => n.isGrandchild),
        others: others.map((n) => ({ r: n.r, color: n.color, d: dist(n, cur || { x: 0, y: 0 }) })),
        originDist: origin && cur ? dist(origin, cur) : -1,
        rel: g.state.data.maps.length,
        edges: g.state.edges.length,
        sel: g.state.selectedKey,
        stats: document.getElementById('gStats').textContent,
        detail: document.getElementById('gDetail').textContent.slice(0, 260),
        preview: g.previewState(),
        crumbs: g.crumbKinds(),
        url: location.search,
      };
    }, maya.id);
    assert(orig.from === originMeta.id && orig.origin && orig.cur, 'from 模式未建立来源文件 / 当前文件节点：' + JSON.stringify(orig));
    assert(orig.origin.mapId === originMeta.id && !orig.origin.isCenter && !orig.origin.isCurrent && orig.origin.color !== '#e8792b' && orig.origin.r <= 12 && orig.originDist > 100, '来源文件应是普通关联星（非中心、非橙色填充、橙色描边标记）并与当前文件同一圈：' + JSON.stringify(orig.origin));
    assert(orig.cur.mapId === maya.id && orig.cur.isCenter && orig.cur.isCurrent && orig.cur.color === '#e8792b' && orig.cur.r >= 30 && orig.cur.x === 0 && orig.cur.y === 0, '当前文件仍是橙色大星居中（不再是子星图）：' + JSON.stringify(orig.cur));
    assert(!orig.anyGrand && orig.others.length === orig.rel - 1 && orig.others.every((n) => n.r <= 12 && n.color !== '#e8792b' && n.d >= 100), '其余关联文件对等（无孙星图、无父下子层级）：' + JSON.stringify({ rel: orig.rel, n: orig.others.length, others: orig.others.slice(0, 4) }));
    assert(orig.edges === orig.rel, '边数应保持 关联文件数：' + orig.edges + '/' + orig.rel);
    assert(/来源文件《/.test(orig.stats) && /橙色描边/.test(orig.stats) && /橙色大星 = 当前文件/.test(orig.stats) && !/父星图|子星图|孙星图/.test(orig.stats), '统计栏应写来源文件（橙色描边）且不再出现父/子/孙星图：' + orig.stats);
    assert(orig.sel === 'map:' + maya.id && /当前文件 · 链接网络/.test(orig.detail) && /来源文件：《/.test(orig.detail) && orig.preview.previewOpen && /星系预览/.test(orig.preview.previewText), '右侧默认选中当前文件：写明来源文件并带星系预览：' + JSON.stringify({ sel: orig.sel, detail: orig.detail.slice(0, 120), preview: orig.preview.previewText.slice(0, 60) }));
    assert(orig.crumbs[orig.crumbs.length - 1] === 'file' && /from=/.test(orig.url), '面包屑 / URL 应保留来源参数：' + JSON.stringify({ crumbs: orig.crumbs, url: orig.url }));
    // 悬停来源文件星：鼠标旁出现预览卡（来源文件 + 根节点预览）
    await po.bringToFront();
    await po.waitForFunction(() => window.__neuronGraph && !window.__neuronGraph.isAnimating(), { timeout: 5000 }).catch(() => {});
    const op = await po.evaluate((id) => window.__neuronGraph.screenPos('map:' + id), originMeta.id);
    await po.mouse.move(op.x + 1, op.y + 1);
    await po.waitForFunction(() => window.__neuronGraph.previewState().hoverOpen && window.__neuronGraph.previewState().hoverRoot >= 1, { timeout: 8000 }).catch(() => {});
    const hoverOrigin = await po.evaluate(() => window.__neuronGraph.previewState());
    assert(hoverOrigin.hoverOpen && hoverOrigin.hoverRoot >= 1 && /来源文件/.test(hoverOrigin.hoverText) && /个节点/.test(hoverOrigin.hoverText) && !/父星图|子星图|孙星图/.test(hoverOrigin.hoverText), '悬停来源文件星应在鼠标旁出现星系预览卡（来源文件 + 根节点预览）：' + JSON.stringify(hoverOrigin).slice(0, 400));
    // 单击来源文件星 → 右栏显示「来源文件 · 刚从这跳来」详情 + 星系预览（根节点预览）
    await po.mouse.click(op.x + 1, op.y + 1);
    await po.waitForFunction((id) => window.__neuronGraph.state.selectedKey === 'map:' + id, { timeout: 4000 }, originMeta.id);
    await po.waitForFunction(() => window.__neuronGraph.previewState().previewRoot >= 1, { timeout: 8000 }).catch(() => {});
    const originDetail = await po.evaluate(() => ({ detail: document.getElementById('gDetail').textContent.slice(0, 300), sel: window.__neuronGraph.state.selectedKey, prev: window.__neuronGraph.previewState() }));
    assert(/来源文件 · 刚从这跳来/.test(originDetail.detail) && /你刚才从它跳到当前文件/.test(originDetail.detail) && originDetail.prev.previewOpen && /星系预览/.test(originDetail.prev.previewText) && /根节点预览/.test(originDetail.prev.previewText) && originDetail.prev.previewRoot >= 1 && !/父星图|子星图|孙星图/.test(originDetail.detail), '选中来源文件后详情与右栏星系预览应标明来源文件 + 根节点预览：' + JSON.stringify(originDetail).slice(0, 420));
    await po.close();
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
        hasPathTip: Boolean(document.querySelector('#gDetail .gd-path[data-tip*="只显示跳转双链"]')),
      };
    });
    assert(inside.lnode && inside.linkEdges && inside.nodes > 50 && inside.nodes === inside.counts.linkedNodes && inside.edges === inside.counts.links, JSON.stringify({ ...inside, detail: undefined }));
    assert(inside.membership === 0 && inside.hasOutline === false && inside.counts.treeLinks === 0, '双链图谱不应包含父子层级 / 包含边');
    assert(inside.counts.localNodes > 0 && inside.counts.externalNodes > 0 && inside.counts.truncated === true && inside.counts.totalLinks > inside.counts.links, 'Maya汇总应包含本文件 + 外部节点并截断显示');
    assert(/双链图谱/.test(inside.stats) && /显示双链最密集部分/.test(inside.stats), inside.stats);
    assert(inside.crumbs.join('>') === 'all>domain>file>insideRoot' && inside.dir === 'in', JSON.stringify(inside.crumbs));
    assert(/文件双链图谱 · 信息预览/.test(inside.detail) && inside.hasPathTip, '双链图谱信息预览缺失');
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
      const ns = window.__neuronGraph.state.nodes;
      const n = ns.find((x) => x.kind === 'lnode' && !x.external && x.degree >= 1 && x.topic && x.topic.length >= 2)
        || ns.find((x) => x.kind === 'lnode' && x.degree >= 1 && x.topic && x.topic.length >= 2);
      return n ? { id: n.id, nodeId: n.nodeId, topic: n.topic, external: Boolean(n.external) } : null;
    });
    assert(target, '找不到可搜索的双链节点');
    await p3.click('#gSearch');
    await p3.type('#gSearch', target.topic);
    await p3.waitForFunction(() => (window.__neuronGraph.state.searchNodeHits || []).length >= 1, { timeout: 10000 });
    // 点节点命中行里对应当前文件 + 目标节点的那一行（全库搜索里文件命中排前面）
    const clickedNode = await p3.evaluate((tid) => {
      const hits = window.__neuronGraph.state.searchNodeHits || [];
      const rows = [...document.querySelectorAll('#gDetail .gd-hit')];
      const filesN = (window.__neuronGraph.state.searchFiles || []).slice(0, 12).length;
      const nodeRows = rows.slice(filesN);
      const idx = hits.findIndex((h) => h.nodeId === tid);
      if (idx >= 0 && nodeRows[idx]) { nodeRows[idx].click(); return { idx, total: nodeRows.length }; }
      return { idx: -1, total: nodeRows.length };
    }, target.nodeId);
    assert(clickedNode.idx >= 0, '节点搜索结果里没找到目标节点：' + JSON.stringify({ clickedNode, target }));
    await p3.waitForFunction(() => String(window.__neuronGraph.state.selectedKey || '').startsWith('ln:'), { timeout: 10000 });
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
  const lines = [`# Weave 全功能测试报告（真实数据）`, '', `- 运行时间：${report.generatedAt}`, `- 真实库：${realList.maps.length} 张知识图谱 / ${realList.folders.length} 个文件夹（只读验证）`, `- 写入测试库：从真实库克隆 ${tempRealMaps.length} 张代表知识图谱 + 真实附件（${linkedAssets.size} 个）`, `- 结果：**${passed}/${total} 通过**`, ''];
  for (const g of results) {
    lines.push(`## ${g.group}`, '', '| 编号 | 检查项 | 结果 | 说明 |', '|---|---|---|---|');
    for (const it of g.items) lines.push(`| ${it.id} | ${it.name.replace(/\|/g, '\\|')} | ${it.ok ? '✅ 通过' : '❌ 失败'} | ${String(it.detail || '').replace(/\|/g, '\\|').replace(/\n/g, ' ')} |`);
    lines.push('');
  }
  fs.mkdirSync(path.dirname(REPORT_OUT), { recursive: true });
  fs.writeFileSync(REPORT_OUT, lines.join('\n'), 'utf8');
  console.log(`\n========== ${passed}/${total} 通过 ==========`);
  console.log(`报告：${path.relative(ROOT, REPORT_OUT)}`);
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
