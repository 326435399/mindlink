#!/usr/bin/env node
// Windows 桌面版（Electron）冒烟验收：用临时库启动解包版 Weave.exe，验证预加载接口、
// 新建（无 window.prompt）、真实图片/视频编辑模式、XMind 带图粘贴。
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import v8 from 'node:v8';
import puppeteer from 'puppeteer-core';

const ROOT = process.cwd();
const EXE = path.join(ROOT, 'dist', 'win-unpacked', 'Weave.exe');
const PORT = 5251;
const DBG = 9231;
const BASE = `http://127.0.0.1:${PORT}`;
const FIX = path.join(ROOT, 'kb', 'fixtures');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'neuron-desktop-'));
const vaultDir = path.join(tmp, 'vault');
const profileDir = path.join(tmp, 'xmind-profile');
fs.mkdirSync(path.join(vaultDir, 'assets'), { recursive: true });
fs.mkdirSync(path.join(profileDir, 'IndexedDB', 'file__0.indexeddb.blob', '1', '05'), { recursive: true });

const PIC = path.join(FIX, 'pic.png');
const MP4 = path.join(FIX, 'tiny.mp4');
const FRAG = '1700000000001-9876';
const pngBytes = new Uint8Array(fs.readFileSync(PIC));
const cacheObj = {
  doc: {
    content: [{ rootTopic: { children: { attached: [{
      id: 'x1', title: '桌面粘贴带图', image: { src: 'xap:resources/desk.png', width: 280, height: 175 },
      children: { attached: [{ id: 'x2', title: '桌面子节点' }] },
    }] } } }],
    metadata: { _VKPortableDocumentFragmentId: FRAG },
  },
  resources: { 'resources/desk.png': pngBytes },
};
const header = Buffer.alloc(15); header[0] = 0xff; header[1] = 0x15; header[2] = 0xfe;
fs.writeFileSync(path.join(profileDir, 'IndexedDB', 'file__0.indexeddb.blob', '1', '05', '575'), Buffer.concat([header, v8.serialize(cacheObj)]));

const env = { ...process.env, MINDLINK_VAULT: vaultDir, MINDLINK_PORT: String(PORT), MINDLINK_XMIND_PROFILE: profileDir, MINDLINK_NO_EXTERNAL: '1' };
delete env.ELECTRON_RUN_AS_NODE;
delete env.NODE_OPTIONS; // 打包应用不支持 NODE_OPTIONS（宿主注入的 require shim 会刷错误日志）
// 独立 userData 目录：避免与用户正在运行的 Weave 抢单实例锁
const udata = path.join(tmp, 'electron-userdata');
const app = spawn(EXE, [`--remote-debugging-port=${DBG}`, `--user-data-dir=${udata}`], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
let stderr = '';
let stdoutBuf = '';
app.stderr.on('data', (d) => { stderr += String(d); });
app.stdout.on('data', (d) => { stdoutBuf += String(d); }); // 主进程日志（含 MINDLINK_NO_EXTERNAL 下的 [weave] external-link …）

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const api = async (p, opt = {}) => {
  const r = await fetch(BASE + p, opt); const t = await r.text(); let d = null; try { d = JSON.parse(t); } catch { d = t; }
  if (!r.ok) throw new Error(`${p} ${r.status} ${String(t).slice(0, 200)}`);
  return d;
};
const results = [];
const step = async (id, name, fn) => {
  try { const detail = await fn(); results.push({ id, name, ok: true, detail: typeof detail === 'string' ? detail : '' }); console.log(`  ✅ ${id} ${name}${detail ? ' — ' + detail : ''}`); }
  catch (e) { const msg = e?.message || String(e); results.push({ id, name, ok: false, detail: msg }); console.log(`  ❌ ${id} ${name} — ${msg}`); }
};
const assert = (c, m) => { if (!c) throw new Error(m); };

let browser = null;
try {
  // 等待内置服务与调试端口
  let ver = null;
  for (let i = 0; i < 60; i++) {
    try { const r = await fetch(`http://127.0.0.1:${DBG}/json/version`); if (r.ok) { ver = await r.json(); break; } } catch { /* retry */ }
    await sleep(300);
  }
  assert(ver, '桌面调试端口未就绪：' + stderr.slice(0, 300));
  for (let i = 0; i < 40; i++) { try { await api('/api/health'); break; } catch { await sleep(250); } }

  // 上传夹具并创建媒体地图
  const up = async (file, mime, name) => {
    const r = await fetch(BASE + '/api/assets', { method: 'POST', headers: { 'Content-Type': mime, 'X-File-Name': encodeURIComponent(name) }, body: fs.readFileSync(file) });
    return r.json();
  };
  const pic = await up(PIC, 'image/png', 'pic.png');
  const vid = await up(MP4, 'video/mp4', 'tiny.mp4');
  const meta = await api('/api/maps', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ title: '桌面媒体测试', folder: '' }) });
  await api('/api/maps/' + meta.id, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({
    title: '桌面媒体测试',
    data: { nodeData: { id: 'r1', topic: '桌面媒体测试', children: [
      { id: 'n1', topic: '桌面图文视频', image: { url: pic.url, width: 200, height: 125 }, media: [{ kind: 'video', url: vid.url, name: 'tiny.mp4' }] },
      { id: 'n2', topic: '桌面粘贴目标' },
    ] }, direction: 1 }, links: {},
  }) });

  browser = await puppeteer.connect({ browserURL: `http://127.0.0.1:${DBG}`, defaultViewport: null, protocolTimeout: 60000 });
  const pages = await browser.pages();
  const page = pages.find((p) => p.url().includes(`127.0.0.1:${PORT}`)) || pages[0];
  const errors = [];
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
  await page.waitForFunction(() => window.neuronDesktop && document.querySelector('#btnFile') && document.querySelector('#btnSave'), { timeout: 20000, polling: 100 });
  await sleep(400);

  console.log('桌面版冒烟测试：');
  await step('DT1', '桌面预加载接口（isDesktop / 原生保存打开对话框 / 文件夹选择 / 快速打开文件夹校验）', async () => {
    const info = await page.evaluate(() => ({ desktop: !!window.neuronDesktop, isDesktop: window.neuronDesktop?.isDesktop, methods: Object.keys(window.neuronDesktop || {}).sort() }));
    assert(info.desktop && info.isDesktop, 'neuronDesktop 未注入');
    for (const m of ['pickSavePath', 'pickOpenPath', 'openDataFolder', 'openFolderPath', 'pickDirectory', 'getPathForFile', 'openDocWindow', 'onDockDocWindow', 'dockDocWindowSelf']) assert(info.methods.includes(m), '缺少 ' + m);
    // openFolderPath 校验分支（不真正打开资源管理器）：非法 / 不存在 / 是文件 分别返回可读原因
    const notFolder = path.join(tmp, 'not-a-folder.txt');
    fs.writeFileSync(notFolder, 'x');
    const checks = await page.evaluate(async (filePath, missingPath) => ({
      invalid: await window.neuronDesktop.openFolderPath('relative/路径'),
      missing: await window.neuronDesktop.openFolderPath(missingPath),
      file: await window.neuronDesktop.openFolderPath(filePath),
    }), notFolder, path.join(tmp, '不存在的目录'));
    assert(checks.invalid?.ok === false && checks.invalid.code === 'EINVAL', '相对路径应拒绝：' + JSON.stringify(checks.invalid));
    assert(checks.missing?.ok === false && checks.missing.code === 'ENOENT' && checks.missing.exists === false, '不存在目录应提示 ENOENT：' + JSON.stringify(checks.missing));
    assert(checks.file?.ok === false && checks.file.code === 'ENOTDIR' && checks.file.isDirectory === false, '文件路径应拒绝：' + JSON.stringify(checks.file));
    return info.methods.join(', ') + ' · 校验分支 EINVAL/ENOENT/ENOTDIR ✓';
  });
  await step('DT2', '点击「文件 ▾ → 新建知识图谱」弹出应用内对话框并创建知识图谱（Electron 无 prompt）', async () => {
    const before = (await api('/api/maps')).maps.length;
    await page.click('#btnFile');
    await page.waitForFunction(() => !!document.querySelector('.file-menu'), { timeout: 5000, polling: 100 });
    await page.click('#fm-new');
    await page.waitForFunction(() => !document.getElementById('libModal').classList.contains('hidden'), { timeout: 5000, polling: 100 });
    await page.evaluate(() => { document.querySelector('#libModalBody input').value = '桌面新建测试'; });
    await page.click('#libModalOk');
    await page.waitForFunction(() => document.getElementById('mapTitle')?.textContent === '桌面新建测试', { timeout: 10000, polling: 100 });
    const list = await api('/api/maps');
    assert(list.maps.length === before + 1 && list.maps.some((m) => m.title === '桌面新建测试'), '新建未落库');
    return '弹窗 → 创建 → 打开成功';
  });
  await step('DT3', '桌面内打开真实数据媒体地图：Shift+单击图片灯箱 / 视频内嵌播放 / 编辑模式缩放与删除', async () => {
    await page.goto(`${BASE}/?mapId=${meta.id}`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.neuronDesktop && document.querySelectorAll('#map .me-tpc').length >= 3, { timeout: 20000, polling: 100 });
    await sleep(600);
    const mix = await page.evaluateHandle(() => [...document.querySelectorAll('#map .me-tpc')].find((e) => (e.nodeObj?.topic || '').includes('桌面图文视频')));
    let el = mix.asElement();
    let ib = await (await el.$('img')).boundingBox();
    // Shift+左键 → 灯箱（资料窗口）；默认左键 = 本地程序打开
    await page.keyboard.down('Shift');
    await page.mouse.click(ib.x + ib.width / 2, ib.y + ib.height / 2);
    await page.keyboard.up('Shift');
    await sleep(500);
    const docImg = await page.evaluate(() => ({
      open: Boolean(document.querySelector('.dock-float .docp-img')?.getAttribute('src')),
      title: document.querySelector('.dock-float .df-title')?.textContent || '',
    }));
    assert(docImg.open && /资料窗口/.test(docImg.title), '图片资料窗口未打开：' + JSON.stringify(docImg));
    await page.keyboard.press('Escape'); await sleep(250);
    // 右键 → 编辑模式
    await page.mouse.click(ib.x + ib.width / 2, ib.y + ib.height / 2, { button: 'right' });
    await page.waitForFunction(() => !document.getElementById('imgMenu').classList.contains('hidden'), { timeout: 4000, polling: 100 });
    const menu = await page.evaluate(() => ({ edit: !document.getElementById('imEdit').classList.contains('hidden'), del: !document.getElementById('imRemove').classList.contains('hidden') }));
    assert(menu.edit && menu.del, '图片菜单缺编辑/删除：' + JSON.stringify(menu));
    // 用真实鼠标点菜单项（Electron + 长菜单项上 page.click 的自动稳定等待会卡到 protocolTimeout）
    const imEditBox = await page.evaluate(() => { const b = document.getElementById('imEdit'); const r = b.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
    await page.mouse.click(imEditBox.x, imEditBox.y); await sleep(400);
    assert(await page.evaluate(() => document.body.classList.contains('edit-mode') && !document.getElementById('editBadge')), '编辑模式未开启');
    el = (await page.evaluateHandle(() => [...document.querySelectorAll('#map .me-tpc')].find((e) => (e.nodeObj?.topic || '').includes('桌面图文视频')))).asElement();
    const handle = await el.$('.img-resizer');
    const hb = await handle.boundingBox();
    await page.mouse.move(hb.x + 8, hb.y + 8); await page.mouse.down(); await sleep(50);
    await page.mouse.move(hb.x + 88, hb.y + 48, { steps: 8 }); await sleep(80);
    await page.mouse.up();
    for (let i = 0; i < 12; i++) { await sleep(250); const r = await api('/api/maps/' + meta.id); const n = r.data.nodeData.children.find((x) => x.id === 'n1'); if ((n.image?.width || 0) > 200) break; }
    let rec = await api('/api/maps/' + meta.id);
    let node = rec.data.nodeData.children.find((n) => n.id === 'n1');
    assert((node.image?.width || 0) > 200, '桌面版图片缩放未保存：' + node.image?.width + ' nodeObj=' + JSON.stringify(await page.evaluate(() => [...document.querySelectorAll('#map .me-tpc')].find((e) => (e.nodeObj?.topic || '').includes('桌面图文视频'))?.nodeObj?.image)));
    // 删除图片
    ib = await (await el.$('img')).boundingBox();
    await page.mouse.click(ib.x + ib.width / 2, ib.y + ib.height / 2, { button: 'right' });
    await page.waitForFunction(() => !document.getElementById('imgMenu').classList.contains('hidden'), { timeout: 4000, polling: 100 });
    await page.click('#imRemove'); await sleep(1000);
    rec = await api('/api/maps/' + meta.id); node = rec.data.nodeData.children.find((n) => n.id === 'n1');
    assert(!node.image, '桌面版删除图片失败');
    // 视频编辑模式手柄
    await page.keyboard.press('Escape'); await sleep(250);
    el = (await page.evaluateHandle(() => [...document.querySelectorAll('#map .me-tpc')].find((e) => (e.nodeObj?.topic || '').includes('桌面图文视频')))).asElement();
    const wb = await (await el.$('.ml-video-wrap')).boundingBox();
    await page.mouse.click(wb.x + wb.width / 2, wb.y + 12, { button: 'right' });
    await page.waitForFunction(() => !document.getElementById('assetMenu').classList.contains('hidden'), { timeout: 4000, polling: 100 });
    assert(await page.evaluate(() => !document.getElementById('amEdit').classList.contains('hidden')), '桌面版视频菜单缺编辑模式');
    await page.click('#amEdit'); await sleep(350);
    assert(await page.evaluate(() => !!document.querySelector('.ml-video-wrap .media-resizer')), '视频缩放手柄未出现');
    await page.keyboard.press('Escape'); await sleep(200);
    return '灯箱 → 编辑模式缩放(图片) → 删除图片 → 视频缩放手柄 均正常';
  });
  await step('DT4', '桌面内 XMind 带图粘贴（真实 IndexedDB 剪贴板缓存读取）', async () => {
    const target = await page.evaluateHandle(() => [...document.querySelectorAll('#map .me-tpc')].find((e) => (e.nodeObj?.topic || '').includes('桌面粘贴目标')));
    let tb = await target.asElement().boundingBox();
    await page.mouse.click(tb.x + 10, tb.y + tb.height / 2); await sleep(300);
    const sel = await page.evaluate(() => window.MindLinkHost.getContext());
    assert(sel.nodeId === 'n2', '未选中粘贴目标：' + JSON.stringify(sel));
    const html = `<div xmind-vk-document-fragment-id="${FRAG}"><ul><li><p>桌面粘贴带图</p></li></ul></div>`;
    await page.evaluate((h) => {
      const dt = new DataTransfer(); dt.setData('text/html', h); dt.setData('text/plain', '桌面粘贴带图\n\t桌面子节点');
      document.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
    }, html);
    await sleep(1600);
    const rec = await api('/api/maps/' + meta.id);
    const tgt = rec.data.nodeData.children.find((n) => n.id === 'n2');
    const pasted = tgt?.children?.[0];
    assert(pasted?.topic === '桌面粘贴带图' && pasted?.image?.url?.startsWith('/assets/'), '未粘贴到图片：' + JSON.stringify(pasted));
    const ir = await fetch(BASE + pasted.image.url);
    assert(ir.status === 200 && Buffer.from(await ir.arrayBuffer()).equals(Buffer.from(pngBytes)), '粘贴图片内容不符');
    return `带图节点 + 子节点已粘贴（${pasted.image.width}x${pasted.image.height}）`;
  });
  await step('DT6', '桌面版内置 更多 ▾（帮助 / 快捷键设置 / 布局拼窗） / 新手指引 guide.html / 使用说明 /help（Windows 版）与新版星空图谱数据接口', async () => {
    const info = await page.evaluate(async () => {
      const help = await fetch('/help').then((r) => r.text());
      const guide = await fetch('/static/guide.html').then((r) => r.text());
      const dom = await fetch('/api/graph?scope=domains').then((r) => r.json());
      const gpage = await fetch('/graph').then((r) => r.text());
      const btn = document.getElementById('btnMore')?.textContent?.trim() || '';
      return {
        btn,
        helpOk: /Weave 使用说明/.test(help) && /双链图谱/.test(help) && /Windows 桌面版/.test(help) && !/网页版/.test(help) && help.length > 5000,
        helpLen: help.length,
        guideOk: /id="btnOpenDemo"/.test(guide) && /新手指引 · 范例/.test(guide) && /打开范例知识图谱/.test(guide),
        guideLen: guide.length,
        scope: dom.scope,
        domains: dom.domains?.length,
        gpageOk: /id="gScope"/.test(gpage) && /graph\.js/.test(gpage),
      };
    });
    assert(/更多/.test(info.btn), '桌面版缺少「更多 ▾」菜单（帮助 / 快捷键设置 / 布局拼窗）：' + info.btn);
    assert(info.helpOk, '桌面版 /help（Windows 版使用说明）未打包或内容异常：' + JSON.stringify({ ok: info.helpOk, len: info.helpLen }));
    assert(info.guideOk, '桌面版新手指引 /static/guide.html 未打包或内容异常：' + JSON.stringify({ ok: info.guideOk, len: info.guideLen }));
    assert(info.scope === 'domains' && info.domains >= 1 && info.gpageOk, '桌面版星空图谱资源异常：' + JSON.stringify(info));
    return `更多 ▾ 菜单（含帮助 / 快捷键设置 / 布局拼窗）+ 新手指引 ${Math.round(info.guideLen / 1024)}KB + /help ${Math.round(info.helpLen / 1024)}KB + 领域总览 ${info.domains} 个领域`;
  });
  await step('DT7', '桌面版独立资料窗口：视频 Shift+E / ⤢ 默认弹成真顶层 docwin 窗口（主窗口不弹面板）→ 独立窗口加书签落盘 → 「⧉ 拼入主窗口」把资料面板拼回主窗口并关闭独立窗口', async () => {
    await page.goto(`${BASE}/?mapId=${meta.id}`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.neuronDesktop && document.querySelectorAll('#map .me-tpc video').length >= 1, { timeout: 20000, polling: 100 });
    await sleep(600);
    // 选中带视频节点，Shift+E 打开独立资料窗口（真 Electron BrowserWindow）
    await page.evaluate(() => {
      const tpc = [...document.querySelectorAll('#map .me-tpc')].find((e) => (e.nodeObj?.topic || '').includes('桌面图文视频'));
      window.__mindlink.mind.selectNode(tpc, false);
    });
    await page.keyboard.down('Shift');
    await page.keyboard.press('KeyE');
    await page.keyboard.up('Shift');
    let dw = null;
    for (let i = 0; i < 40 && !dw; i++) {
      await sleep(250);
      dw = (await browser.pages()).find((q) => q !== page && q.url().includes('docwin=1')) || null;
    }
    assert(dw, 'Shift+E 没有打开独立资料窗口：' + (await browser.pages()).map((q) => q.url()).join(' | '));
    try {
      await dw.waitForFunction(() => Boolean(document.querySelector('.dock-float .docp-video') && document.querySelector('[data-vtool="bookmark"]')), { timeout: 15000, polling: 100 });
      const mainFloat = await page.evaluate(() => Boolean(document.querySelector('.dock-float video')));
      assert(!mainFloat, '视频默认独立窗口时，主窗口不应再弹浮动资料面板');
      // 独立窗口里：跳到 0.6s 加书签 → 落盘到图谱 videoBookmarks
      await dw.evaluate(async () => {
        const v = document.querySelector('.dock-float video');
        v.muted = true;
        if (!(v.readyState >= 2)) await new Promise((res) => { v.addEventListener('loadeddata', res, { once: true }); setTimeout(res, 2000); });
        v.pause(); v.currentTime = 0.6; await new Promise((r) => setTimeout(r, 300));
        document.querySelector('[data-vtool="bookmark"]').click();
      });
      await dw.waitForFunction(() => document.querySelectorAll('.dock-float .vmark-chip').length >= 1, { timeout: 8000, polling: 100 });
      await sleep(800);
      let rec = await api('/api/maps/' + meta.id);
      let node = rec.data.nodeData.children.find((n) => n.id === 'n1');
      assert((node.media?.[0]?.videoBookmarks || []).length === 1 && Math.abs(node.media[0].videoBookmarks[0].at - 0.6) < 0.1, '独立窗口加书签未落盘：' + JSON.stringify(node.media?.[0]?.videoBookmarks));
      // 点独立窗口里的「⧉ 拼入主窗口」→ 主窗口出现资料面板（含同一书签 / 工具台），独立窗口关闭
      const dockBox = await dw.evaluate(() => {
        const b = document.querySelector('.dock-float .docp-dockback');
        const r = b?.getBoundingClientRect();
        return r ? { x: r.x + r.width / 2, y: r.y + r.height / 2, text: b.textContent } : null;
      });
      assert(dockBox && /拼入主窗口/.test(dockBox.text), '独立资料窗口缺少「拼入主窗口」按钮');
      await dw.mouse.click(dockBox.x, dockBox.y);
      await page.waitForFunction(() => Boolean(document.querySelector('.dock-float video')), { timeout: 10000, polling: 100 });
      await sleep(400);
      const mainInfo = await page.evaluate(() => {
        const f = document.querySelector('.dock-float');
        return {
          title: f?.querySelector('.docp-title')?.textContent || '',
          video: Boolean(f?.querySelector('video')),
          marks: f?.querySelectorAll('.vmark-chip').length || 0,
          markLabel: f?.querySelector('.vmark-label')?.textContent || '',
          tools: f?.querySelectorAll('.ml-vstudy .ml-vtool').length || 0,
        };
      });
      assert(mainInfo.video && mainInfo.marks >= 1 && /书签/.test(mainInfo.markLabel) && mainInfo.tools >= 10, '拼回主窗口后资料面板异常：' + JSON.stringify(mainInfo));
      let stillOpen = true;
      for (let i = 0; i < 20 && stillOpen; i++) { await sleep(200); stillOpen = !dw.isClosed(); }
      assert(!stillOpen, '拼入主窗口后独立资料窗口未关闭');
      assert(errors.length === 0, '桌面页面报错：' + errors.slice(0, 2).join(' | '));
      return 'Shift+E → 独立 docwin 窗口 ✓ · 主窗口不弹面板 ✓ · 独立窗口加书签落盘 ✓ · 「⧉ 拼入主窗口」→ 主窗口资料面板（书签 ' + mainInfo.marks + ' 个 · 工具台 ' + mainInfo.tools + ' 按钮）并关闭独立窗口 ✓';
    } finally {
      try { if (!dw.isClosed()) await dw.close(); } catch { /* ignore */ }
    }
  });
  await step('DT8', '非主窗口外链统一交给系统浏览器：主窗口 / 参考窗里单击或 Shift+单击网页链接、window.open、location 跳转外部网址都不在 Electron 里新开窗口，统一由主进程交系统浏览器；Weave 自己的参考窗仍可打开', async () => {
    const linkMap = await api('/api/maps', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ title: '外链守卫测试', folder: '' }) });
    await api('/api/maps/' + linkMap.id, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({
      title: '外链守卫测试',
      data: { nodeData: { id: 'lkroot', topic: '外链守卫测试', children: [
        { id: 'lk1', topic: '网页链接节点', media: [{ kind: 'link', url: 'https://example.com/weave-ref-link', name: '示例网页链接' }] },
      ] } },
      links: {},
    }) });
    let refPage = null;
    try {
      await page.goto(`${BASE}/?mapId=${linkMap.id}`, { waitUntil: 'domcontentloaded' });
      await page.waitForFunction(() => window.neuronDesktop && document.querySelector('.ml-web-card'), { timeout: 20000, polling: 100 });
      await sleep(500);
      // 1) 主窗口：单击网页链接卡片 → 交给系统浏览器（不上报新 Electron 窗口）
      const before = (await browser.pages()).length;
      const log1 = stdoutBuf.length;
      await page.evaluate(() => { document.querySelector('.ml-web-card').dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })); });
      await sleep(600);
      assert((await browser.pages()).length === before, '主窗口点网页链接不应新开 Electron 窗口');
      assert(stdoutBuf.slice(log1).includes('[weave] external-link https://example.com/weave-ref-link'), '主窗口点网页链接未交给系统浏览器：' + stdoutBuf.slice(log1).slice(-300));
      // 2) 打开参考窗口（Weave 自己的地址仍允许新开 Weave 窗口）
      await page.evaluate((id) => { window.open(`/?ref=1&mapId=${id}`, '_blank'); }, linkMap.id);
      for (let i = 0; i < 30 && !refPage; i++) { await sleep(200); refPage = (await browser.pages()).find((q) => q !== page && q.url().includes('ref=1')) || null; }
      assert(refPage, '从主窗口打开 Weave 参考窗失败（Weave 自己的新窗口应仍允许）');
      await refPage.waitForFunction(() => document.querySelector('.ml-web-card') && document.querySelectorAll('#map .me-tpc').length >= 2, { timeout: 20000, polling: 100 });
      await sleep(500);
      const pages2 = (await browser.pages()).length;
      const log2 = stdoutBuf.length;
      // 3) 参考窗：单击 / Shift+单击网页链接卡片 → 各交给系统浏览器一次，不新开 Electron 窗口
      await refPage.evaluate(() => {
        const c = document.querySelector('.ml-web-card');
        c.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
        c.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, shiftKey: true }));
      });
      await sleep(800);
      const pages3 = (await browser.pages()).length;
      const got2 = stdoutBuf.slice(log2);
      const cnt = (got2.match(/\[weave\] external-link https:\/\/example\.com\/weave-ref-link/g) || []).length;
      assert(pages3 === pages2, '参考窗点网页链接不应在 Electron 里新开窗口（页数 ' + pages2 + ' → ' + pages3 + '）');
      assert(cnt >= 2, '参考窗单击 / Shift+单击网页链接应各交给系统浏览器一次，实际 ' + cnt + '：' + got2.slice(-300));
      // 4) 参考窗：外部 location 导航被拦截并交给系统浏览器，窗口仍停在 Weave 页面
      const log3 = stdoutBuf.length;
      await refPage.evaluate(() => {
        const a = document.createElement('a');
        a.href = 'https://example.com/weave-nav-link';
        a.textContent = 'nav';
        document.body.appendChild(a);
        a.click();
      });
      await sleep(700);
      assert(refPage.url().startsWith(BASE + '/'), '参考窗被外部网址导航走了：' + refPage.url());
      const got3 = stdoutBuf.slice(log3);
      assert(got3.includes('[weave] external-link https://example.com/weave-nav-link'), '参考窗外部导航未交给系统浏览器：' + got3.slice(-300));
      // 5) 参考窗里直接 window.open 外部网址（资源窗口 / 其它子窗口走同一套 guards）→ 交给系统浏览器，不开 Electron 窗口
      const pages4 = (await browser.pages()).length;
      const log4 = stdoutBuf.length;
      await refPage.evaluate(() => { window.open('https://example.com/weave-popup-link', '_blank'); });
      await sleep(700);
      assert((await browser.pages()).length === pages4, '参考窗 window.open 外部网址不应新开 Electron 窗口');
      assert(stdoutBuf.slice(log4).includes('[weave] external-link https://example.com/weave-popup-link'), '参考窗 window.open 外部网址未交给系统浏览器：' + stdoutBuf.slice(log4).slice(-300));
      return '主窗口网页链接 → 系统浏览器 ✓ · 参考窗单击 / Shift+单击网页链接 → 系统浏览器且不开 Electron 窗口 ✓ · 外部 location 导航被拦回并交系统浏览器 ✓ · window.open 外链同上 ✓ · Weave 自己的参考窗正常打开 ✓';
    } finally {
      await refPage?.close().catch(() => {});
      await api('/api/maps/' + linkMap.id, { method: 'DELETE' }).catch(() => {});
    }
  });
  await step('DT5', '桌面页面无未捕获 JS 错误', async () => {
    assert(errors.length === 0, errors.slice(0, 3).join(' | '));
    return '0 pageerror / console.error';
  });
  const passed = results.filter((r) => r.ok).length;
  fs.writeFileSync(path.join(ROOT, 'kb', 'e2e-desktop-report.json'), JSON.stringify({ passed, total: results.length, results }, null, 2));
  console.log(`\n桌面版冒烟：${passed}/${results.length} 通过`);
  if (passed !== results.length) process.exitCode = 1;
} finally {
  try { await browser?.disconnect(); } catch { /* ignore */ }
  try { spawnSync('taskkill', ['/PID', String(app.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }); } catch { /* ignore */ }
  await sleep(500);
  try { spawnSync('cmd', ['/c', 'rd', '/s', '/q', tmp], { stdio: 'ignore', windowsHide: true }); } catch { /* ignore */ }
}
