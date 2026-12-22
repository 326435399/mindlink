import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Vault, parseXmindBuffer } from '../server/vault.js';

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
