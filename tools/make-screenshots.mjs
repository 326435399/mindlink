// 生成 README 用的真实界面截图 → docs/screenshots/*.png
// 用法：npm run screenshots（需要本机 Chrome 与 puppeteer-core；不会触碰你的真实知识库）
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const OUT_DIR = path.join(ROOT, 'docs', 'screenshots');
const PORT = 5261;
const BASE = `http://127.0.0.1:${PORT}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'weave-shots-'));
const vaultDir = path.join(tmpRoot, 'vault');
fs.mkdirSync(vaultDir, { recursive: true });

async function startServer() {
  const proc = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(PORT), MINDLINK_VAULT: vaultDir, MINDLINK_NO_REVEAL: '1', MINDLINK_NO_OPEN: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let err = '';
  proc.stderr.on('data', (d) => { err += String(d); });
  const ok = await new Promise((resolve) => {
    const t = setTimeout(() => resolve(false), 30000);
    proc.stdout.on('data', (d) => { if (String(d).includes('已启动')) { clearTimeout(t); resolve(true); } });
    proc.on('exit', () => { clearTimeout(t); resolve(false); });
  });
  if (!ok) throw new Error('服务启动失败：' + err.slice(0, 300));
  return proc;
}

async function api(pathname, method = 'GET', body) {
  const r = await fetch(BASE + pathname, {
    method,
    headers: body ? { 'Content-Type': 'application/json', 'X-MindLink-Client': 'screenshots' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const txt = await r.text();
  let data = null; try { data = JSON.parse(txt); } catch { data = txt; }
  if (!r.ok) throw new Error(`${method} ${pathname} → HTTP ${r.status} ${String(txt).slice(0, 200)}`);
  return data;
}

// 造一个多文件、跨文件双链的演示星座（让星空图谱截图有内容）
async function seedDemoConstellation() {
  const defs = [
    ['Maya · 绑定与骨骼', 'Maya 绑定与骨骼', ['骨架与关节', 'IK / FK 切换', '蒙皮权重', '控制器规范']],
    ['Maya · 动画十二法则', '动画十二法则', ['挤压与拉伸', '预备动作', '缓入缓出', '弧线运动']],
    ['Unity · 动画状态机', 'Unity 动画状态机', ['Animator 分层', '混合树 Blend Tree', '状态机参数', '根运动 Root Motion']],
    ['Maya → Unity 导出检查清单', '导出检查清单', ['FBX 轴向与缩放', '骨骼命名一致', '烘焙关键帧', '导入后验收']],
    ['学习计划 · 十二周', '学习计划', ['第 1–4 周：建模基础', '第 5–8 周：绑定入门', '第 9–12 周：动画与导出']],
    ['参考笔记 · 资源收藏', '资源收藏', ['官方手册摘录', '教程与视频', '工具脚本']],
  ];
  const maps = [];
  for (const [title, rootTopic, branches] of defs) {
    const created = await api('/api/maps', 'POST', { title });
    const id = created.id || created.map?.id;
    const nodeData = {
      id: `root-${id}`, topic: rootTopic,
      children: branches.map((b, i) => ({ id: `n-${id}-${i}`, topic: b })),
    };
    await api('/api/maps/' + id, 'PUT', { title, data: { nodeData, direction: 1 }, links: {}, bookmarks: [] });
    const got = await api('/api/maps/' + id);
    const data = got.data || got.map?.data || { nodeData };
    const kids = data.nodeData?.children || [];
    maps.push({ id, title, nodeId: data.nodeData.id, kids: kids.map((k) => k.id) });
  }
  // 跨文件双链：导出一张检查清单关联到 Maya 绑定 / 动画、Unity 状态机；学习计划关联到各主题
  const byTitle = Object.fromEntries(maps.map((m) => [m.title, m]));
  const addLinks = async (fromTitle, targets) => {
    const m = byTitle[fromTitle];
    const links = {};
    m.kids.forEach((kid, i) => {
      const t = targets[i % targets.length];
      links[kid] = [{ to: t }];
    });
    await api('/api/maps/' + m.id, 'PUT', { title: m.title, data: (await api('/api/maps/' + m.id)).data, links, bookmarks: [] });
  };
  const [mayaRig, mayaAnim, unitySm, exportList, plan, notes] = maps;
  await addLinks(mayaRig.title, maps.map((m) => `${m.id}:${m.kids[0] || m.nodeId}`));
  await addLinks(mayaAnim.title, [`${exportList.id}:${exportList.kids[2] || exportList.nodeId}`, `${unitySm.id}:${unitySm.kids[0]}`, `${plan.id}:${plan.kids[2] || plan.nodeId}`, `${notes.id}:${notes.kids[1] || notes.nodeId}`]);
  await addLinks(unitySm.title, [`${exportList.id}:${exportList.kids[3] || exportList.nodeId}`, `${mayaAnim.id}:${mayaAnim.kids[2] || mayaAnim.nodeId}`]);
  await addLinks(exportList.title, [`${mayaRig.id}:${mayaRig.kids[0]}`, `${mayaAnim.id}:${mayaAnim.kids[0]}`, `${unitySm.id}:${unitySm.kids[1]}`, `${plan.id}:${plan.kids[2] || plan.nodeId}`]);
  await addLinks(plan.title, [`${mayaRig.id}:${mayaRig.kids[1]}`, `${mayaAnim.id}:${mayaAnim.kids[0]}`, `${unitySm.id}:${unitySm.kids[0]}`, `${exportList.id}:${exportList.kids[3] || exportList.nodeId}`]);
  await addLinks(notes.title, [`${mayaAnim.id}:${mayaAnim.kids[0]}`, `${mayaRig.id}:${mayaRig.kids[3]}`, `${unitySm.id}:${unitySm.kids[2] || unitySm.nodeId}`]);
  return maps;
}

const cleanOverlays = async (page) => {
  await page.evaluate(() => {
    document.querySelectorAll('.toast').forEach((e) => e.remove());
    const vp = document.getElementById('vaultPath');
    if (vp) vp.textContent = '本地知识库';
  });
};

let srv, browser;
try {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  console.log('启动临时库服务…');
  srv = await startServer();
  browser = await puppeteer.launch({
    executablePath: CHROME,
    headless: 'new',
    protocolTimeout: 180000,
    args: ['--no-sandbox', '--disable-gpu', '--hide-scrollbars', '--force-device-scale-factor=1', '--font-render-hinting=none'],
  });

  const newPage = async (w, h) => {
    const p = await browser.newPage();
    await p.setViewport({ width: w, height: h, deviceScaleFactor: 1 });
    return p;
  };
  const waitMainReady = async (p) => {
    await p.waitForFunction(() => window.__mindlink?.state?.currentMapId && document.querySelectorAll('#map .me-tpc').length >= 10, { timeout: 40000, polling: 150 });
  };

  // ---------- 01 主界面：知识图谱（新手指引范例图谱）----------
  console.log('截图：知识图谱主界面…');
  const main = await newPage(1500, 950);
  await main.goto(`${BASE}/?demo=1`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await waitMainReady(main);
  await sleep(1200);
  const rootPos = await main.evaluate(() => {
    const els = [...document.querySelectorAll('#map .me-tpc')];
    const el = els.find((x) => /新手指引/.test(x.textContent || '')) || els[0];
    if (!el) return null;
    el.scrollIntoView({ block: 'center', inline: 'center' });
    const r = el.getBoundingClientRect();
    return { x: r.left + 24, y: r.top + r.height / 2 };
  });
  if (rootPos) { await main.mouse.click(rootPos.x, rootPos.y); await sleep(700); }
  await sleep(3200); // 等底部 toast 自动消失
  await cleanOverlays(main);
  await main.screenshot({ path: path.join(OUT_DIR, '01-knowledge-map.png') });
  const mapMeta = await main.evaluate(() => ({ mapId: window.__mindlink.state.currentMapId }));

  // 造多文件双子链演示星座
  console.log('建立演示星座（6 张互链图谱）…');
  const seeds = await seedDemoConstellation();

  // ---------- 02 星空图谱 ----------
  console.log('截图：星空图谱…');
  const star = await newPage(1500, 950);
  await star.goto(`${BASE}/graph`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await sleep(2500);
  // 进入关联最密的一张文件的「文件双链网络」，让星空图谱展示文件星座与跨文件弧线
  const hub = seeds.find((m) => /导出检查清单/.test(m.title)) || seeds[0];
  await star.evaluate((id) => window.__neuronGraph?.setMap(id, { scope: 'file' }), hub.id);
  await sleep(3200);
  await star.screenshot({ path: path.join(OUT_DIR, '02-star-graph.png') });
  await star.close();

  // ---------- 03 停靠布局：左知识图谱 · 右星空图谱 ----------
  console.log('截图：停靠布局（左知识图谱 · 右星空图谱）…');
  await main.bringToFront();
  await main.evaluate(() => window.__mindlink.applyLayoutTemplate('graph-right'));
  await sleep(3600);
  await cleanOverlays(main);
  await main.screenshot({ path: path.join(OUT_DIR, '03-dock-layout.png') });
  await main.evaluate(() => window.__mindlink.applyLayoutTemplate('solo'));
  await sleep(900);

  // ---------- 04 快捷键设置 ----------
  console.log('截图：快捷键设置…');
  await main.bringToFront();
  await main.click('#btnMore');
  await sleep(400);
  await main.click('#hm-shortcuts');
  await sleep(800);
  await main.screenshot({ path: path.join(OUT_DIR, '04-shortcuts.png') });
  await main.keyboard.press('Escape');
  await sleep(250);

  // ---------- 05 更多菜单（精简后的顶栏入口）----------
  console.log('截图：更多菜单…');
  await main.bringToFront();
  await main.click('#btnMore');
  await sleep(500);
  await main.screenshot({ path: path.join(OUT_DIR, '05-more-menu.png') });
  await main.keyboard.press('Escape');
  await main.close();

  // ---------- 06 新手指引页 ----------
  console.log('截图：新手指引…');
  const guide = await newPage(1400, 1000);
  await guide.goto(`${BASE}/static/guide.html`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await sleep(1200);
  await guide.screenshot({ path: path.join(OUT_DIR, '06-guide.png') });
  await guide.close();

  console.log('完成，输出目录：' + path.relative(ROOT, OUT_DIR) + `（演示图谱 ${seeds.length} 张）`);
} finally {
  try { await browser?.close(); } catch { /* ignore */ }
  try { srv?.kill(); } catch { /* ignore */ }
  await sleep(600);
  try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch { /* Windows 偶发占用，忽略 */ }
}
