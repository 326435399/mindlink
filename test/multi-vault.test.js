import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Vault } from '../server/vault.js';
import { createHttpServer } from '../server/http.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

test('0.17.0 多知识库入口：界面 / 菜单 / 文档统一叫「切换知识库」（不再叫数据文件夹 / 知识库位置）', () => {
  const main = read('desktop/main.cjs');
  assert.ok(main.includes("label: '切换知识库…'"), '桌面菜单应有「切换知识库…」');
  assert.ok(main.includes("label: '打开知识库文件夹'"), '桌面菜单应有「打开知识库文件夹」');
  assert.ok(main.includes("title: '切换 Weave 知识库'"), '桌面切换对话框标题应为「切换 Weave 知识库」');
  assert.ok(main.includes("message: '选择 Weave 知识库'"), '首次启动对话框应叫「选择 Weave 知识库」');
  assert.ok(main.includes('新建默认知识库') && main.includes('打开已有知识库…'), '首次启动应提供新建默认知识库 / 打开已有知识库');
  assert.equal(/数据文件夹/.test(main), false, '桌面主进程不应再出现「数据文件夹」');

  const index = read('public/index.html');
  assert.ok(index.includes('aria-label="切换知识库"'), '弹窗 aria-label 应为「切换知识库」');
  assert.ok(index.includes('切换知识库（硬盘上的真实文件夹）'), '弹窗标题应为「切换知识库（硬盘上的真实文件夹）」');
  assert.ok(index.includes('打开 / 新建知识库'), '确认按钮应为「打开 / 新建知识库」');
  assert.equal(/数据文件夹|知识库位置/.test(index), false, 'index.html 不应再出现旧措辞');

  const app = read('public/app.js');
  assert.ok(app.includes("label: '切换知识库…'"), '文件菜单项应为「切换知识库…」');
  assert.equal(/知识库位置/.test(app), false, 'app.js 不应再出现「知识库位置」');
  assert.equal(/点「打开 \/ 切换」/.test(app), false, 'app.js 不应再出现旧按钮名「打开 / 切换」');
  assert.equal(/数据文件夹/.test(app), false, 'app.js 不应再出现「数据文件夹」');

  const guide = read('public/guide.html');
  assert.ok(guide.includes('打开知识库文件夹 / 切换知识库…'), '新手指引应说明可切换知识库');
  assert.equal(/数据文件夹/.test(guide), false, 'guide.html 不应再出现「数据文件夹」');

  const manual = read('docs/使用说明.md');
  assert.ok(manual.includes('多知识库分开存放'), '使用说明应说明多知识库');
  assert.ok(manual.includes('打开 / 新建知识库'), '使用说明应提到打开 / 新建知识库');
  assert.ok(manual.includes('文件 → 切换知识库…'), '使用说明应提到菜单「文件 → 切换知识库…」');
  assert.equal(/数据文件夹|知识库位置/.test(manual), false, '使用说明不应再出现旧措辞');
});

test('0.17.0 切换 / 新建知识库接口：新路径自动创建为空知识库，原知识库文件保留，可再切回', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'weave-multi-vault-'));
  const dirA = path.join(root, 'kb-a');
  const dirB = path.join(root, 'kb-b', '新建后不存在');
  const vault = new Vault(dirA);
  const server = createHttpServer(vault);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const created = await fetch(base + '/api/maps', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'A 库的图谱' }),
    }).then((r) => r.json());
    assert.ok(created.id, 'A 库应能新建图谱');
    const listA = await fetch(base + '/api/maps').then((r) => r.json());
    assert.equal(Array.isArray(listA.maps) && listA.maps.length, 1);

    // 切到一个还不存在的新路径 = 新建空知识库
    const switched = await fetch(base + '/api/vault/switch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ dir: dirB }),
    }).then((r) => r.json());
    assert.equal(switched.ok, true, '切换接口应成功：' + JSON.stringify(switched));
    assert.equal(path.resolve(switched.dir), path.resolve(dirB));
    assert.equal(switched.moved, false);
    assert.equal(switched.maps, 0, '新建的知识库应是空的：' + JSON.stringify(switched));
    assert.equal(fs.existsSync(dirB), true, '新路径应已创建文件夹');

    const infoB = await fetch(base + '/api/vault-info').then((r) => r.json());
    assert.equal(path.resolve(infoB.dir), path.resolve(dirB));
    const listB = await fetch(base + '/api/maps').then((r) => r.json());
    assert.deepEqual(listB.maps, [], '新知识库不应包含 A 库的图谱');

    // 切回已有知识库：A 库的图谱还在
    const back = await fetch(base + '/api/vault/switch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ dir: dirA }),
    }).then((r) => r.json());
    assert.equal(back.ok, true);
    assert.equal(back.maps, 1, '切回后应看到 A 库原有的 1 张图谱：' + JSON.stringify(back));
    const allA = fs.readdirSync(dirA, { recursive: true });
    assert.ok(allA.some((n) => String(n).endsWith('.mind.json')), 'A 库图谱文件不应被切库删掉：' + allA.join(','));
    assert.equal(fs.existsSync(dirB), true, 'B 空知识库文件夹应保留');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
