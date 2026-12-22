import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Vault, parseXmindBuffer, imageDimensions } from '../server/vault.js';
import { zipSync, strToU8 } from 'fflate';

function fakePng(w, h) {
  const b = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b, 0);
  b.writeUInt32BE(13, 8);
  b.write('IHDR', 12, 'ascii');
  b.writeUInt32BE(w, 16);
  b.writeUInt32BE(h, 20);
  return b;
}

function fakeGif(w, h) {
  const b = Buffer.alloc(20);
  b.write('GIF89a', 0, 'ascii');
  b.writeUInt16LE(w, 6);
  b.writeUInt16LE(h, 8);
  return b;
}

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SAMPLE_XMIND = path.resolve(ROOT, '..', '动画管道_Maya到Unity.xmind');

function tempVault() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mindlink-test-'));
  return { dir, vault: new Vault(dir) };
}

test('创建、保存、重新加载：数据能落盘', () => {
  const { dir, vault } = tempVault();
  const meta = vault.create('测试脑图');
  assert.equal(meta.title, '测试脑图');
  assert.equal(meta.nodeCount, 1);

  const map = vault.get(meta.id);
  const rootId = map.data.nodeData.id;
  map.data.nodeData.children = [
    { id: 'a1', topic: '第一枝', children: [{ id: 'a11', topic: '叶子' }] },
  ];
  map.links[rootId] = [{ to: `${meta.id}:a1` }];
  const saved = vault.save(meta.id, { title: '改名了', data: map.data, links: map.links });
  assert.equal(saved.title, '改名了');
  assert.equal(saved.nodeCount, 3);
  assert.deepEqual(saved.links[rootId], [{ to: `${meta.id}:a1` }]);

  const reloaded = new Vault(dir);
  const again = reloaded.get(meta.id);
  assert.equal(again.title, '改名了');
  assert.equal(again.data.nodeData.topic, '测试脑图');
  assert.equal(again.data.nodeData.children[0].topic, '第一枝');
  assert.equal(again.resolvedLinks[rootId][0].label, '第一枝');
});

test('链接裁剪：指向不存在节点的链接会被丢弃', () => {
  const { vault } = tempVault();
  const a = vault.create('A');
  const map = vault.get(a.id);
  const rootId = map.data.nodeData.id;
  map.data.nodeData.children = [{ id: 'n1', topic: '节点1' }];
  const saved = vault.save(a.id, {
    data: map.data,
    links: {
      [rootId]: [
        { to: `${a.id}:n1` },
        { to: `${a.id}:不存在的节点` },
        { to: 'm_ghost:n1' },
        { url: 'https://example.com' },
      ],
    },
  });
  assert.equal(saved.links[rootId].length, 2);
  assert.equal(saved.resolvedLinks[rootId][0].exists, true);
  assert.equal(saved.resolvedLinks[rootId][1].type, 'url');
});

test('反向链接、跨文件搜索、删除清理', () => {
  const { vault } = tempVault();
  const a = vault.create('动画原理');
  const b = vault.create('求职计划');

  const mapA = vault.get(a.id);
  mapA.data.nodeData.children = [
    { id: 'a1', topic: '挤压与拉伸', note: '物理可信度的核心，卡扣可以拿来做例子' },
  ];
  vault.save(a.id, { data: mapA.data, links: {} });

  const mapB = vault.get(b.id);
  mapB.data.nodeData.children = [{ id: 'b1', topic: '作品集要用卡扣打样' }];
  vault.save(b.id, {
    data: mapB.data,
    links: { b1: [{ to: `${a.id}:a1` }] },
  });

  const backs = vault.backlinks(a.id, 'a1');
  assert.equal(backs.length, 1);
  assert.equal(backs[0].mapId, b.id);
  assert.equal(backs[0].nodeId, 'b1');

  const hits = vault.search('卡扣');
  assert.equal(hits.length, 2);
  assert.ok(hits.some((h) => h.mapId === a.id && h.field === 'note'));
  assert.ok(hits.some((h) => h.mapId === b.id && h.field === 'topic'));

  // 删除目标节点后，来源图里指向它的链接会被自动清理
  mapA.data.nodeData.children = [];
  vault.save(a.id, { data: mapA.data, links: {} });
  assert.equal(vault.backlinks(a.id, 'a1').length, 0);
  assert.equal(vault.get(b.id).links.b1, undefined);

  // 删除整张图，来源图链接也被清理
  mapA.data.nodeData.children = [{ id: 'a2', topic: '待删除' }];
  vault.save(a.id, { data: mapA.data, links: {} });
  mapB.data.nodeData.children = [{ id: 'b1', topic: 'x' }];
  const linkSaved = vault.save(b.id, { data: mapB.data, links: { b1: [{ to: `${a.id}:a2` }] } });
  assert.equal(linkSaved.resolvedLinks.b1[0].exists, true);
  const aFile = path.join(vault.dir, vault.list().find((m) => m.id === a.id).fileName);
  assert.ok(vault.delete(a.id));
  assert.equal(fs.existsSync(aFile), false);
  assert.equal(vault.get(b.id).links.b1, undefined);
});

test('导入 .xmind：四张画布进入 vault', (t) => {
  if (!fs.existsSync(SAMPLE_XMIND)) return t.skip('缺少示例 xmind');
  const { vault } = tempVault();
  const created = vault.importXmindBuffer(fs.readFileSync(SAMPLE_XMIND));
  assert.equal(created.length, 4);
  assert.equal(created[0].title, '01 路线图 · 六道通行证');
  const map = vault.get(created[0].id);
  assert.match(map.data.nodeData.topic, /Maya → Unity/);
  assert.ok(map.nodeCount > 20);
  // 导入后可以跨这些图搜索
  const hits = vault.search('Day-0');
  assert.ok(hits.length > 0);
});

test('非法 xmind 给出可读错误', () => {
  assert.throws(() => parseXmindBuffer(Buffer.from('not a zip')), /无法解压/);
});

test('图片尺寸：PNG / GIF / JPEG，以及按最大尺寸等比缩放', () => {
  assert.deepEqual(imageDimensions(fakePng(1200, 600)), { width: 1200, height: 600 });
  assert.deepEqual(imageDimensions(fakeGif(64, 48)), { width: 64, height: 48 });
  // JPEG: SOI + SOF0(height=300,width=400)
  const jpg = Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x01, 0x2c, 0x01, 0x90, 0x00, 0x00]);
  assert.deepEqual(imageDimensions(jpg), { width: 400, height: 300 });
});

test('资源保存：哈希去重 + GIF 原样保留 + 尺寸返回', () => {
  const { vault } = tempVault();
  const gif = fakeGif(64, 48);
  const a = vault.saveAsset(gif, { mime: 'image/gif', filename: '动图.gif' });
  const b = vault.saveAsset(gif, { mime: 'image/gif', filename: '另一个名字.gif' });
  assert.equal(a.url, b.url);
  assert.match(a.url, /^\/assets\/[a-f0-9]{20}\.gif$/);
  assert.equal(a.width, 64);
  assert.equal(a.height, 48);
  assert.equal(a.mime, 'image/gif');
  const stored = vault.assetPath(a.url.split('/').pop());
  assert.ok(stored);
  assert.deepEqual(fs.readFileSync(stored.path), gif);
  assert.throws(() => vault.saveAsset(Buffer.from('x'), { mime: 'text/plain', filename: 'a.txt' }), /不支持/);
});

test('导入带图片与 GIF 的 xmind：资源落到 assets，节点 image 带尺寸', () => {
  const { vault } = tempVault();
  const png = fakePng(1200, 600);
  const gif = fakeGif(64, 48);
  const content = [
    {
      id: 'sheet-photo',
      title: '带图片的脑图',
      rootTopic: {
        id: 'root',
        title: '根主题',
        children: {
          attached: [
            { id: 'n1', title: '截图节点', image: { src: 'xap:resources/pic.png' } },
            { id: 'n2', title: 'GIF 节点', image: { src: 'xap:resources/anim.gif' } },
          ],
        },
      },
    },
  ];
  const zipBuf = Buffer.from(
    zipSync({
      'content.json': strToU8(JSON.stringify(content)),
      'resources/pic.png': png,
      'resources/anim.gif': gif,
    })
  );
  const created = vault.importXmindBuffer(zipBuf);
  const map = vault.get(created[0].id);
  const [n1, n2] = map.data.nodeData.children;
  assert.match(n1.image.url, /^\/assets\/.+\.png$/);
  assert.equal(n1.image.width, 280);
  assert.equal(n1.image.height, 140);
  assert.equal(n2.image.width, 64);
  assert.equal(n2.image.height, 48);
  const gifFile = vault.assetPath(n2.image.url.split('/').pop());
  assert.ok(gifFile);
  assert.deepEqual(fs.readFileSync(gifFile.path), gif);
  // 图片数据也能被全局搜索到节点
  const results = vault.search('GIF');
  assert.equal(results.length, 1);
});
