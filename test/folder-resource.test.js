import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { Vault } from '../server/vault.js';
import { createHttpServer, normalizeFolderPath } from '../server/http.js';

async function startServer(vaultDir) {
  const vault = new Vault(vaultDir);
  const server = createHttpServer(vault);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const stop = () => new Promise((resolve) => server.close(resolve));
  return { base, vault, stop };
}

const jsonHeaders = { 'Content-Type': 'application/json' };
const rand = () => Math.random().toString(36).slice(2, 8).toUpperCase();

test('文件夹路径规范化：去引号 / 绝对路径 / file:// 链接；相对路径与空值被拒', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'weave-fpath-'));
  try {
    const sub = path.join(dir, 'Unity 项目', '农场');
    const ok = normalizeFolderPath(sub);
    assert.equal(ok.ok, true);
    assert.equal(ok.path, path.resolve(sub));
    assert.equal(ok.name, '农场');
    // 资源管理器「复制文件地址」带引号也能识别
    const quoted = normalizeFolderPath(`"${sub}"`);
    assert.equal(quoted.ok, true);
    assert.equal(quoted.path, path.resolve(sub));
    const single = normalizeFolderPath(`'${sub}'`);
    assert.equal(single.path, path.resolve(sub));
    // file:/// 链接转回本地路径
    const fromUrl = normalizeFolderPath(pathToFileURL(sub).href);
    assert.equal(fromUrl.ok, true);
    assert.equal(fromUrl.path, path.resolve(sub));
    // 空 / 只有引号 / 相对路径 / 超长 都拒绝并给出可读原因
    assert.equal(normalizeFolderPath('').ok, false);
    assert.equal(normalizeFolderPath('   ').ok, false);
    assert.equal(normalizeFolderPath('""').ok, false);
    const rel = normalizeFolderPath(path.join('Unity', '项目'));
    assert.equal(rel.ok, false);
    assert.equal(rel.status, 400);
    assert.match(rel.error, /完整路径|盘符|开头/);
    assert.equal(normalizeFolderPath('/' + 'a'.repeat(2100)).ok, false);
    if (process.platform === 'win32') {
      // 只有盘符没有斜杠（E:）是盘符相对路径，不算完整路径
      assert.equal(normalizeFolderPath('E:').ok, false);
      assert.equal(normalizeFolderPath('\\Windows').ok, false);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('文件夹接口：/api/folder/info 校验路径存在与是否为文件夹；/api/folder/open 打开 / 不存在 / 是文件 分别反馈', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'weave-folder-http-'));
  const sub = path.join(dir, 'Unity 项目');
  fs.mkdirSync(sub);
  const file = path.join(dir, '说明.txt');
  fs.writeFileSync(file, 'hello');
  const prevOpen = process.env.MINDLINK_NO_OPEN;
  process.env.MINDLINK_NO_OPEN = '1';
  const { base, stop } = await startServer(path.join(dir, 'vault'));
  try {
    // 1) 存在的文件夹
    const info = await fetch(`${base}/api/folder/info?path=${encodeURIComponent(sub)}`).then((r) => r.json());
    assert.equal(info.ok, true);
    assert.equal(info.path, path.resolve(sub));
    assert.equal(info.name, 'Unity 项目');
    assert.equal(info.exists, true);
    assert.equal(info.isDirectory, true);

    // 2) 带引号粘贴（资源管理器复制地址）
    const quoted = await fetch(`${base}/api/folder/info?path=${encodeURIComponent('"' + sub + '"')}`).then((r) => r.json());
    assert.equal(quoted.path, path.resolve(sub));

    // 3) 路径是文件：exists true 但 isDirectory false（添加时界面会拒绝）
    const f = await fetch(`${base}/api/folder/info?path=${encodeURIComponent(file)}`).then((r) => r.json());
    assert.equal(f.exists, true);
    assert.equal(f.isDirectory, false);

    // 4) 绝对路径但还不存在：200 + exists false（允许用户先保存，例如移动硬盘未连接）
    const missing = path.join(dir, '还没有的文件夹');
    const m = await fetch(`${base}/api/folder/info?path=${encodeURIComponent(missing)}`).then((r) => r.json());
    assert.equal(m.exists, false);
    assert.equal(m.isDirectory, false);
    assert.equal(m.path, path.resolve(missing));

    // 5) 相对路径 / 空 → 400 且错误可读
    const relRes = await fetch(`${base}/api/folder/info?path=${encodeURIComponent('Unity/项目')}`);
    assert.equal(relRes.status, 400);
    assert.match((await relRes.json()).error, /完整路径|盘符|开头/);
    assert.equal((await fetch(`${base}/api/folder/info`)).status, 400);

    // 6) 打开存在的文件夹：测试禁用弹出时 opened=false，仍返回规范化路径
    const openRes = await fetch(base + '/api/folder/open', { method: 'POST', headers: jsonHeaders, body: JSON.stringify({ path: sub }) });
    assert.equal(openRes.status, 200);
    const opened = await openRes.json();
    assert.equal(opened.ok, true);
    assert.equal(opened.opened, false);
    assert.equal(opened.path, path.resolve(sub));

    // 7) 打开不存在的文件夹 → 404 + 原因
    const openMissing = await fetch(base + '/api/folder/open', { method: 'POST', headers: jsonHeaders, body: JSON.stringify({ path: missing }) });
    assert.equal(openMissing.status, 404);
    const om = await openMissing.json();
    assert.equal(om.exists, false);
    assert.match(om.error, /文件夹不存在/);

    // 8) 打开一个文件路径 → 400 说明不是文件夹
    const openFile = await fetch(base + '/api/folder/open', { method: 'POST', headers: jsonHeaders, body: JSON.stringify({ path: file }) });
    assert.equal(openFile.status, 400);
    const of = await openFile.json();
    assert.equal(of.isDirectory, false);
    assert.match(of.error, /不是文件夹/);

    // 9) 相对路径 → 400
    const openRel = await fetch(base + '/api/folder/open', { method: 'POST', headers: jsonHeaders, body: JSON.stringify({ path: 'Unity/项目' }) });
    assert.equal(openRel.status, 400);
  } finally {
    if (prevOpen === undefined) delete process.env.MINDLINK_NO_OPEN;
    else process.env.MINDLINK_NO_OPEN = prevOpen;
    await stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('文件夹资源：随节点 media 落盘清洗（去空白 / 丢弃空路径 / 不复制文件），保留同节点的其它附件', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'weave-folder-save-'));
  const sub = path.join(dir, '工程目录');
  fs.mkdirSync(sub);
  const { base, stop } = await startServer(path.join(dir, 'vault'));
  try {
    const created = await fetch(base + '/api/maps', { method: 'POST', headers: jsonHeaders, body: JSON.stringify({ title: '文件夹保存测试' }) }).then((r) => r.json());
    const data = {
      nodeData: {
        id: 'root', topic: '项目入口',
        children: [
          {
            id: 'n1',
            topic: '工程节点',
            media: [
              { kind: 'folder', url: `  ${sub}  `, name: 'Unity · 农场工程' },
              { kind: 'folder', url: '   ', name: '空路径应被丢弃' },
              { kind: 'folder', url: 'D:\\另一个位置\\素材', name: '素材库', size: 999, provider: 'x' },
              { kind: 'image', url: '/assets/pic.png', name: '封面.png' },
            ],
          },
        ],
      },
      direction: 1,
    };
    const put = await fetch(`${base}/api/maps/${created.id}`, { method: 'PUT', headers: jsonHeaders, body: JSON.stringify({ title: '文件夹保存测试', data, links: {} }) });
    assert.equal(put.status, 200);
    const saved = await fetch(`${base}/api/maps/${created.id}`).then((r) => r.json());
    const media = saved.data.nodeData.children[0].media;
    assert.equal(media.length, 3, '空白路径的文件夹项应被丢弃，其余保留：' + media.map((m) => m.kind).join(','));
    const f1 = media.find((m) => m.kind === 'folder' && m.name === 'Unity · 农场工程');
    assert.equal(f1.url, path.resolve(sub), '两端空白应去掉');
    const f2 = media.find((m) => m.kind === 'folder' && m.name === '素材库');
    assert.equal(f2.url, 'D:\\另一个位置\\素材');
    assert.ok(media.some((m) => m.kind === 'image' && m.url === '/assets/pic.png'), '同节点其它附件不应受影响');
    // 文件夹资源只是路径：保存后硬盘上的目录仍在、没有被写进任何文件
    assert.equal(fs.statSync(sub).isDirectory(), true);
    assert.deepEqual(fs.readdirSync(sub), []);
  } finally {
    await stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('文件夹资源：Markdown 导出成文字（不打成链接）；Ctrl+K 搜索名称或路径都能命中宿主节点并标 field=folder', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'weave-folder-search-'));
  const tokPath = rand();
  const tokName = rand();
  const sub = path.join(dir, '工程目录_' + tokPath);
  fs.mkdirSync(sub);
  const { base, stop } = await startServer(path.join(dir, 'vault'));
  try {
    const created = await fetch(base + '/api/maps', { method: 'POST', headers: jsonHeaders, body: JSON.stringify({ title: '文件夹搜索测试' }) }).then((r) => r.json());
    const data = {
      nodeData: {
        id: 'root', topic: '项目入口',
        children: [
          {
            id: 'n1', topic: '工程节点（标题里没有关键词）',
            media: [
              { kind: 'folder', url: sub, name: 'Unity · 农场工程' + tokName },
              { kind: 'image', url: '/assets/cover.png', name: '封面.png' },
            ],
          },
          { id: 'n2', topic: '只挂了路径的节点', media: [{ kind: 'folder', url: sub, name: '素材库' }] },
        ],
      },
      direction: 1,
    };
    await fetch(`${base}/api/maps/${created.id}`, { method: 'PUT', headers: jsonHeaders, body: JSON.stringify({ title: '文件夹搜索测试', data, links: {} }) });

    // 1) 搜文件夹名称：只命中挂了这张卡片的节点，摘要取自文件夹文本，字段标 folder
    const r1 = await fetch(`${base}/api/search?q=${encodeURIComponent(tokName)}`).then((r) => r.json());
    const h1 = r1.results.filter((x) => x.nodeId === 'n1');
    assert.equal(h1.length, 1, '应命中宿主节点：' + JSON.stringify(r1.results.map((x) => x.nodeId)));
    assert.equal(h1[0].field, 'folder');
    assert.match(h1[0].snippet, new RegExp(tokName));

    // 2) 搜路径里的一段：两个只挂了文件夹卡片的节点都能命中
    const r2 = await fetch(`${base}/api/search?q=${encodeURIComponent(tokPath.toLowerCase())}`).then((r) => r.json());
    for (const id of ['n1', 'n2']) {
      const hit = r2.results.find((x) => x.nodeId === id);
      assert.ok(hit, '路径命中节点 ' + id + '：' + JSON.stringify(r2.results.map((x) => x.nodeId)));
      assert.equal(hit.field, 'folder');
      assert.match(hit.snippet, new RegExp(tokPath, 'i'));
    }
    // 3) 高级搜索语法也支持文件夹文本
    const adv = await fetch(`${base}/api/search?q=${encodeURIComponent('"' + tokName + '"')}`).then((r) => r.json());
    assert.ok(adv.results.some((x) => x.nodeId === 'n1' && x.field === 'folder'), '结构化 / 短语搜索应命中文件夹资源');

    // 4) Markdown 导出：文件夹是「名称（路径）」文字，不是坏链接；普通附件仍是链接
    const md = await fetch(`${base}/api/export/markdown?mapId=${created.id}`).then((r) => r.json());
    assert.ok(md.markdown.includes('- 文件夹：Unity · 农场工程' + tokName + '（' + path.resolve(sub) + '）'), 'Markdown 应包含文件夹文字：' + md.markdown);
    assert.ok(md.markdown.includes('- 文件夹：素材库（' + path.resolve(sub) + '）'));
    assert.ok(md.markdown.includes('- 附件：[封面.png](/assets/cover.png)'));
    assert.ok(!md.markdown.includes('[Unity · 农场工程' + tokName + ']('), '文件夹不应导出成链接');
  } finally {
    await stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('文件夹搜索升级（v6）：/api/search 单独返回 folders 分组（完整 name+path 明细），不被 100 条标题命中挤占', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'weave-folder-crowd-'));
  const tok = rand();
  const sub = path.join(dir, '被搜索的工程_' + tok);
  fs.mkdirSync(sub);
  const { base, stop } = await startServer(path.join(dir, 'vault'));
  try {
    const created = await fetch(base + '/api/maps', { method: 'POST', headers: jsonHeaders, body: JSON.stringify({ title: '挤占测试' }) }).then((r) => r.json());
    // 105 个标题都含 tok 的普通节点：足以把 100 条标题命中额度全部占满
    const children = Array.from({ length: 105 }, (_, i) => ({ id: 't' + i, topic: `标题命中 ${tok} 节点 ${i}` }));
    children.push({ id: 'host', topic: '宿主节点（标题不含关键词）', media: [{ kind: 'folder', url: sub, name: '我的工程 ' + tok }] });
    await fetch(`${base}/api/maps/${created.id}`, {
      method: 'PUT',
      headers: jsonHeaders,
      body: JSON.stringify({ title: '挤占测试', data: { nodeData: { id: 'root', topic: '根', children }, direction: 1 }, links: {} }),
    });

    // 普通搜索：节点结果被 100 条标题命中占满，但 folders 分组仍然包含宿主节点 + 文件夹名称 / 完整路径
    const r = await fetch(`${base}/api/search?q=${encodeURIComponent(tok)}`).then((x) => x.json());
    assert.equal(r.results.length, 100, '普通结果应封顶 100 条：' + r.results.length);
    assert.ok(r.results.every((h) => h.field === 'topic' && h.nodeId !== 'host'), '标题命中占满时宿主节点不在普通结果里（这正是旧版搜不到的原因）');
    assert.equal(r.folders.length, 1, 'folders 分组应兜住宿主节点：' + JSON.stringify(r.folders));
    const fh = r.folders[0];
    assert.equal(fh.nodeId, 'host');
    assert.equal(fh.field, 'folder');
    assert.equal(fh.topic, '宿主节点（标题不含关键词）');
    assert.equal(fh.mapTitle, '挤占测试');
    assert.deepEqual(fh.folders, [{ name: '我的工程 ' + tok, path: path.resolve(sub) }]);
    assert.match(fh.snippet, new RegExp(tok));

    // 高级语法（短语 / tag: / in:）：structured 路径也返回 folders 分组
    const adv = await fetch(`${base}/api/search?q=${encodeURIComponent('"' + tok + '"')}`).then((x) => x.json());
    assert.equal(adv.folders.length, 1, '短语结构化搜索应返回 folders 分组：' + JSON.stringify(adv.folders));
    assert.equal(adv.folders[0].nodeId, 'host');
    assert.equal(adv.folders[0].folders[0].path, path.resolve(sub));
    const inAdv = await fetch(`${base}/api/search?q=${encodeURIComponent('in:挤占测试 ' + tok + ' -不存在')}`).then((x) => x.json());
    assert.equal(inAdv.folders.length, 1, 'in: / -排除 结构化搜索应返回 folders 分组');
    assert.equal(inAdv.folders[0].folders[0].name, '我的工程 ' + tok);

    // 返回副本不污染缓存：篡改 folders 后再次搜索仍完好
    fh.folders[0].name = '被外部篡改';
    fh.folders.push({ name: 'x', path: 'y' });
    const again = await fetch(`${base}/api/search?q=${encodeURIComponent(tok)}`).then((x) => x.json());
    assert.equal(again.folders[0].folders.length, 1);
    assert.equal(again.folders[0].folders[0].name, '我的工程 ' + tok);

    // vault.search() 旧接口保持返回数组，vault.searchDetailed() 返回 { results, folders }
    const { Vault } = await import('../server/vault.js');
    const v = new Vault(path.join(dir, 'vault'));
    assert.equal(Array.isArray(v.search(tok)), true);
    const det = v.searchDetailed(tok);
    assert.equal(det.folders.length, 1);
    assert.equal(det.results.length, 100);
  } finally {
    await stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
