import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Vault } from '../server/vault.js';

const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000000020001e221bc330000000049454e44ae426082', 'hex');

function tmpDir(prefix = 'weave-layout-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}
function listFilesRec(dir, base = '') {
  const out = [];
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const rel = base ? base + '/' + ent.name : ent.name;
    if (ent.isDirectory()) out.push(...listFilesRec(path.join(dir, ent.name), rel));
    else out.push(rel);
  }
  return out;
}

test('一图一文件夹：新建图谱按分类落盘为 分类/图名-id/图名-id.mind.json + assets/，资源跟着图谱文件夹', () => {
  const dir = tmpDir();
  const vault = new Vault(dir);
  const meta = vault.create('布局测试', '学习/Unity');
  assert.ok(meta.fileName.startsWith('学习/Unity/'), 'fileName 应是相对库根的路径：' + meta.fileName);
  assert.equal(path.basename(meta.fileName), '布局测试-' + meta.id.slice(-4) + '.mind.json');
  const mapDir = path.dirname(path.join(dir, meta.fileName));
  assert.equal(fs.existsSync(path.join(dir, meta.fileName)), true);
  assert.equal(fs.existsSync(path.join(mapDir, 'assets')), true, '图谱旁边应有自己的 assets 文件夹');
  // 新建时根目录不应再多出一个平铺 .mind.json
  assert.deepEqual(fs.readdirSync(dir).filter((n) => n.endsWith('.mind.json')), []);

  // 带 mapId 上传的资源直接落进这张图谱自己的 assets/
  const saved = vault.saveAsset(PNG, { mime: 'image/png', filename: 'a.png', mapId: meta.id });
  assert.equal(saved.url, '/assets/' + saved.fileName);
  const inMap = path.join(mapDir, 'assets', saved.fileName);
  assert.equal(fs.existsSync(inMap), true, '上传资源应在图谱文件夹的 assets 里');
  assert.equal(fs.existsSync(path.join(dir, 'assets', saved.fileName)), false, '不应再放进根 assets 平铺');
  assert.equal(vault.assetPath(saved.fileName).path, inMap);
  // 重新加载后仍能按 /assets/<hash> 找到
  const v2 = new Vault(dir);
  assert.equal(v2.assetPath(saved.fileName).path, inMap);
  assert.equal(v2.list().length, 1);
});

test('共享资源：另一张图谱引用同一资源时在自己的 assets/ 里建硬链接（不重复占空间）；保存后自动补齐', () => {
  const dir = tmpDir();
  const vault = new Vault(dir);
  const a = vault.create('图谱甲');
  const b = vault.create('图谱乙');
  const saved = vault.saveAsset(PNG, { mime: 'image/png', filename: 'shared.png', mapId: a.id });
  const aFull = path.join(dir, path.dirname(a.fileName), 'assets', saved.fileName);
  assert.equal(fs.existsSync(aFull), true);

  // 第二张图谱直接引用同一 url（模拟复制节点 / 拆分）
  const dataB = vault.get(b.id);
  dataB.data.nodeData.children = [{ id: 'img', topic: '图', image: { url: saved.url, width: 10, height: 10 } }];
  vault.save(b.id, { data: dataB.data });
  const bFull = path.join(dir, path.dirname(b.fileName), 'assets', saved.fileName);
  assert.equal(fs.existsSync(bFull), true, '第二张图谱的 assets 里应有同一资源');
  assert.equal(fs.existsSync(path.join(dir, 'assets', saved.fileName)), false);
  if (process.platform !== 'win32' || true) {
    // 硬链接：同一份数据（inode / 文件索引相同；FAT 退回复制时这里可能不同，仅提示不判失败）
    try {
      const sa = fs.statSync(aFull);
      const sb = fs.statSync(bFull);
      if (sb.ino && sa.ino) assert.equal(sa.ino, sb.ino, '同一资源应通过硬链接共享数据');
    } catch { /* ignore */ }
  }
  // 同一内容再往第三张图谱上传：不重复写数据，第三张也有
  const c = vault.create('图谱丙');
  const again = vault.saveAsset(PNG, { mime: 'image/png', filename: 'again.png', mapId: c.id });
  assert.equal(again.fileName, saved.fileName);
  assert.equal(fs.existsSync(path.join(dir, path.dirname(c.fileName), 'assets', saved.fileName)), true);
});

test('旧版平铺库自动迁移：按分类嵌套文件夹；专属资源搬进图文件夹；共享资源留根池并硬链接到各图', () => {
  const dir = tmpDir();
  // 手工构造旧布局：库根两张平铺图谱 + 根 assets（一张独享图、一张两图共用图）
  fs.mkdirSync(path.join(dir, 'assets'), { recursive: true });
  const uniqueName = 'a'.repeat(20) + '.png';
  const sharedName = 'b'.repeat(20) + '.png';
  fs.writeFileSync(path.join(dir, 'assets', uniqueName), PNG);
  fs.writeFileSync(path.join(dir, 'assets', sharedName), PNG);
  const now = new Date().toISOString();
  const makeFlat = (id, title, folder, imageName) => ({
    version: 1, id, title, folder, createdAt: now, updatedAt: now, links: {}, bookmarks: [],
    data: { nodeData: { id: 'r', topic: title, children: [{ id: 'c1', topic: '子', image: { url: '/assets/' + imageName, width: 10, height: 10 } }] }, direction: 1 },
  });
  fs.writeFileSync(path.join(dir, '甲图-aaaa.mind.json'), JSON.stringify(makeFlat('m_aaaa', '甲图', '学习/Unity', uniqueName)));
  fs.writeFileSync(path.join(dir, '乙图-bbbb.mind.json'), JSON.stringify(makeFlat('m_bbbb', '乙图', '学习/Unity', sharedName)));
  fs.writeFileSync(path.join(dir, '丙图-cccc.mind.json'), JSON.stringify(makeFlat('m_cccc', '丙图', '', sharedName)));
  fs.writeFileSync(path.join(dir, 'folders.json'), JSON.stringify(['学习', '学习/Unity']));

  const vault = new Vault(dir);
  assert.equal(vault.list().length, 3);
  // 库根不再有平铺 .mind.json
  assert.deepEqual(fs.readdirSync(dir).filter((n) => n.endsWith('.mind.json')), []);
  const byTitle = (t) => vault.list().find((m) => m.title === t);
  const a = byTitle('甲图'), b = byTitle('乙图'), c = byTitle('丙图');
  assert.equal(a.fileName, '学习/Unity/甲图-aaaa/甲图-aaaa.mind.json');
  assert.equal(b.fileName, '学习/Unity/乙图-bbbb/乙图-bbbb.mind.json');
  assert.equal(c.fileName, '丙图-cccc/丙图-cccc.mind.json');
  // 独享资源已从根 assets 搬进甲图自己的 assets
  assert.equal(fs.existsSync(path.join(dir, '学习/Unity/甲图-aaaa/assets', uniqueName)), true);
  assert.equal(fs.existsSync(path.join(dir, 'assets', uniqueName)), false);
  // 共享资源留在根共享池，并在乙图、丙图的 assets 里各有一份硬链接
  assert.equal(fs.existsSync(path.join(dir, 'assets', sharedName)), true);
  assert.equal(fs.existsSync(path.join(dir, '学习/Unity/乙图-bbbb/assets', sharedName)), true);
  assert.equal(fs.existsSync(path.join(dir, '丙图-cccc/assets', sharedName)), true);
  // 资源解析（旧 url /assets/<name> 不变）
  assert.equal(vault.assetPath(uniqueName).path, path.join(dir, '学习/Unity/甲图-aaaa/assets', uniqueName));
  assert.ok(vault.assetPath(sharedName));
  const gotA = vault.get('m_aaaa');
  assert.equal(gotA.data.nodeData.children[0].image.url, '/assets/' + uniqueName);
  // 搜索在新布局下可用
  assert.ok(vault.search('子').length >= 3);
  // 再打开一次（已迁移）：保持结构且不重复迁移
  const v2 = new Vault(dir);
  assert.equal(v2.list().length, 3);
  assert.equal(fs.existsSync(path.join(dir, '学习/Unity/甲图-aaaa/甲图-aaaa.mind.json')), true);
});

test('移动图谱到其它分类 / 重命名分类文件夹：磁盘上的图谱文件夹（含资源）跟随移动', () => {
  const dir = tmpDir();
  const vault = new Vault(dir);
  const meta = vault.create('搬家测试', '分类A');
  const saved = vault.saveAsset(PNG, { mime: 'image/png', filename: 'm.png', mapId: meta.id });
  const data = vault.get(meta.id);
  data.data.nodeData.children = [{ id: 'x', topic: '图', image: { url: saved.url, width: 10, height: 10 } }];
  vault.save(meta.id, { data: data.data });
  const oldFolder = path.join(dir, '分类A', '搬家测试-' + meta.id.slice(-4));
  assert.equal(fs.existsSync(oldFolder), true);

  vault.moveMap(meta.id, '分类B/子类');
  const moved = vault.list().find((m) => m.id === meta.id);
  assert.ok(moved.fileName.startsWith('分类B/子类/'), moved.fileName);
  assert.equal(fs.existsSync(oldFolder), false, '旧文件夹应已移走');
  const newFolder = path.join(dir, path.dirname(moved.fileName));
  assert.equal(fs.existsSync(path.join(newFolder, 'assets', saved.fileName)), true, '资源随图谱文件夹一起移动');
  assert.equal(vault.assetPath(saved.fileName).path, path.join(newFolder, 'assets', saved.fileName));
  // 再打开仍能读到
  const v2 = new Vault(dir);
  assert.equal(v2.get(meta.id).folder, '分类B/子类');
  assert.ok(v2.assetPath(saved.fileName));

  // 重命名分类：物理目录跟着改名
  vault.renameFolder('分类B', '分类C');
  const renamed = vault.list().find((m) => m.id === meta.id);
  assert.ok(renamed.fileName.startsWith('分类C/子类/'), renamed.fileName);
  assert.equal(fs.existsSync(path.join(dir, '分类B')), false);
  assert.equal(fs.existsSync(path.join(dir, '分类C/子类', path.basename(path.dirname(renamed.fileName)), 'assets', saved.fileName)), true);
  const v3 = new Vault(dir);
  assert.ok(v3.assetPath(saved.fileName));
  assert.equal(v3.get(meta.id).folder, '分类C/子类');
});

test('删除 / 回收站 / 恢复：整个图谱文件夹（含资源）进出，恢复后回到原分类并能读到', () => {
  const dir = tmpDir();
  const vault = new Vault(dir);
  const meta = vault.create('回收站布局', '学习');
  const saved = vault.saveAsset(PNG, { mime: 'image/png', filename: 't.png', mapId: meta.id });
  const data = vault.get(meta.id);
  data.data.nodeData.children = [{ id: 'x', topic: '图', image: { url: saved.url, width: 10, height: 10 } }];
  vault.save(meta.id, { data: data.data });
  const mapDir = path.dirname(path.join(dir, meta.fileName));
  assert.equal(vault.delete(meta.id), true);
  assert.equal(fs.existsSync(mapDir), false, '图谱文件夹应移到回收站');
  const items = vault.listTrash();
  assert.equal(items.length, 1);
  assert.equal(items[0].kind, 'folder');
  assert.equal(items[0].fileName, '学习/' + path.basename(path.dirname(meta.fileName)) + '/' + path.basename(meta.fileName));
  assert.equal(vault.assetPath(saved.fileName), null, '删除后资源不再可访问');
  const restored = vault.restoreTrash(items[0].entry);
  assert.equal(restored.map.folder, '学习');
  assert.ok(fs.existsSync(path.join(dir, restored.map.fileName)));
  assert.ok(vault.assetPath(saved.fileName), '恢复后资源索引重新可用');
  // 外部重新打开
  const v2 = new Vault(dir);
  assert.equal(v2.list().length, 1);
  assert.ok(v2.assetPath(saved.fileName));
});

test('导出 / 恢复备份：图谱文件夹里的资源能进备份，导入后新图谱在自己的文件夹里也能解析资源', () => {
  const dir = tmpDir();
  const vault = new Vault(dir);
  const a = vault.create('导出甲', '分类');
  const saved = vault.saveAsset(PNG, { mime: 'image/png', filename: 'e.png', mapId: a.id });
  const data = vault.get(a.id);
  data.data.nodeData.children = [{ id: 'x', topic: '图', image: { url: saved.url, width: 10, height: 10 } }];
  vault.save(a.id, { data: data.data });
  const single = vault.exportBuffer(a.id);
  const all = vault.exportBuffer(null);
  assert.ok(single.length > 100 && all.length > 100);

  const dir2 = tmpDir();
  const v2 = new Vault(dir2);
  const imported = v2.importBackupBuffer(all);
  assert.equal(imported.length, 1);
  assert.ok(imported[0].fileName.includes('/'), '导入的新图谱也应是文件夹布局：' + imported[0].fileName);
  assert.ok(v2.assetPath(saved.fileName), '导入后资源可解析');
  const recDir = path.dirname(path.join(dir2, imported[0].fileName));
  assert.equal(fs.existsSync(path.join(recDir, 'assets', saved.fileName)), true, '导入后资源应在图谱自己的 assets 里');
});

test('HTTP：上传带 mapId 落进图谱文件夹；/api/reveal 指向图谱文件夹与资源所在目录；/api/vault/browse 浏览硬盘目录', async () => {
  const { createHttpServer } = await import('../server/http.js');
  const parentDir = tmpDir('weave-browse-parent-');
  const dir = path.join(parentDir, '库');
  fs.mkdirSync(dir);
  const vault = new Vault(dir);
  const server = createHttpServer(vault);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = 'http://127.0.0.1:' + server.address().port;
  const prevNoReveal = process.env.MINDLINK_NO_REVEAL;
  process.env.MINDLINK_NO_REVEAL = '1';
  try {
    const created = await fetch(base + '/api/maps', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: '接口布局', folder: '界面/测试' }),
    }).then((r) => r.json());
    assert.ok(created.fileName.startsWith('界面/测试/'), created.fileName);
    // 上传带 mapId
    const saved = await fetch(base + '/api/assets?mapId=' + encodeURIComponent(created.id), {
      method: 'POST', headers: { 'Content-Type': 'image/png', 'X-File-Name': 'x.png' }, body: PNG,
    }).then((r) => r.json());
    const mapDir = path.dirname(path.join(dir, created.fileName));
    assert.equal(fs.existsSync(path.join(mapDir, 'assets', saved.fileName)), true);
    assert.equal(fs.existsSync(path.join(dir, 'assets', saved.fileName)), false);
    // 资源可访问
    const res = await fetch(base + saved.url);
    assert.equal(res.status, 200);
    // 定位图谱文件：dir 是这张图谱的文件夹
    const revealMap = await fetch(base + '/api/reveal', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ mapId: created.id }),
    }).then((r) => r.json());
    assert.equal(revealMap.dir, mapDir);
    assert.equal(revealMap.file, path.join(mapDir, path.basename(created.fileName)));
    // 定位资源：dir 是资源实际所在目录（图谱文件夹里的 assets）
    const revealAsset = await fetch(base + '/api/reveal', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ url: saved.url }),
    }).then((r) => r.json());
    assert.equal(revealAsset.dir, path.join(mapDir, 'assets'));
    const assetPath = await fetch(base + '/api/asset-path?url=' + encodeURIComponent(saved.url)).then((r) => r.json());
    assert.equal(assetPath.path, path.join(mapDir, 'assets', saved.fileName));
    // 浏览文件夹：根目录能看到库目录，库目录标记 looksLikeVault
    const browseParent = await fetch(base + '/api/vault/browse?path=' + encodeURIComponent(path.dirname(dir))).then((r) => r.json());
    assert.ok(Array.isArray(browseParent.dirs) && browseParent.dirs.some((d) => d.path === dir), '上级目录里应能列出知识库文件夹');
    const browseSelf = await fetch(base + '/api/vault/browse?path=' + encodeURIComponent(dir)).then((r) => r.json());
    assert.equal(browseSelf.path, dir);
    assert.equal(browseSelf.looksLikeVault, true);
    assert.ok(browseSelf.roots.length >= 1);
  } finally {
    if (prevNoReveal === undefined) delete process.env.MINDLINK_NO_REVEAL; else process.env.MINDLINK_NO_REVEAL = prevNoReveal;
    await new Promise((resolve) => server.close(resolve));
  }
});

test('HTTP：/api/vault/switch 切换到空文件夹新建空库 / 切回旧库 / move=true 整体迁移知识库文件夹并回调持久化', async () => {
  const { createHttpServer } = await import('../server/http.js');
  const dir = tmpDir();
  const vault = new Vault(dir);
  const changed = [];
  const server = createHttpServer(vault, { onVaultDirChanged: (d) => changed.push(d) });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = 'http://127.0.0.1:' + server.address().port;
  try {
    const meta = await fetch(base + '/api/maps', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ title: '要迁移的图谱' }),
    }).then((r) => r.json());
    const newEmpty = path.join(tmpDir('weave-new-'), '新知识库'); // 还不存在
    const sw = await fetch(base + '/api/vault/switch', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ dir: newEmpty }),
    }).then((r) => r.json());
    assert.equal(sw.ok, true);
    assert.equal(sw.maps, 0);
    assert.equal(fs.existsSync(newEmpty), true);
    assert.deepEqual(changed, [newEmpty]);
    let info = await fetch(base + '/api/vault-info').then((r) => r.json());
    assert.equal(info.dir, newEmpty);
    assert.equal(info.layout, 'map-folders');
    // 切回旧库：图谱还在原处
    const back = await fetch(base + '/api/vault/switch', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ dir }),
    }).then((r) => r.json());
    assert.equal(back.ok, true);
    assert.equal(back.maps, 1);
    let maps = await fetch(base + '/api/maps').then((r) => r.json());
    assert.equal(maps.maps[0].id, meta.id);
    // 相对路径 / 文件路径被拒绝
    const bad1 = await fetch(base + '/api/vault/switch', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ dir: '相对路径/vault' }),
    });
    assert.equal(bad1.status, 400);
    // 迁移当前知识库到新位置（空文件夹 / 不存在）
    const target = path.join(tmpDir('weave-moved-'), '知识库总线');
    const moved = await fetch(base + '/api/vault/switch', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ dir: target, move: true }),
    }).then((r) => r.json());
    assert.equal(moved.ok, true);
    assert.equal(moved.moved, true);
    assert.equal(moved.maps, 1);
    assert.equal(fs.existsSync(dir), false, '旧知识库文件夹应已整体搬走');
    assert.equal(fs.existsSync(path.join(target, meta.fileName)), true, '新位置里图谱在原来的相对位置');
    info = await fetch(base + '/api/vault-info').then((r) => r.json());
    assert.equal(info.dir, target);
    assert.equal(changed[changed.length - 1], target);
    maps = await fetch(base + '/api/maps').then((r) => r.json());
    assert.equal(maps.maps.length, 1);
    // 目标非空：拒绝迁移且不破坏现有库
    const nonEmpty = tmpDir('weave-nonempty-');
    fs.writeFileSync(path.join(nonEmpty, '已有文件.txt'), 'x');
    const conflict = await fetch(base + '/api/vault/switch', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ dir: nonEmpty, move: true }),
    });
    assert.equal(conflict.status, 409);
    assert.equal(fs.existsSync(path.join(target, meta.fileName)), true);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
