import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Vault } from '../server/vault.js';

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mindlink-review-'));
  const vault = new Vault(dir);
  const a = vault.create('复习地图A');
  vault.save(a.id, {
    title: '复习地图A',
    data: {
      nodeData: {
        id: 'r', topic: '根主题',
        children: [
          { id: 'a1', topic: '子节点A', note: '备注行1\n备注行2', tags: ['重点'], media: [{ kind: 'audio', url: '/assets/x.mp3', name: '录音.mp3' }], children: [{ id: 'a11', topic: '孙节点' }] },
          { id: 'a2', topic: '子节点B' },
        ],
      },
      direction: 1,
    },
    links: {},
  });
  const b = vault.create('文件夹地图B', '学习/Maya');
  vault.save(b.id, { title: '文件夹地图B', data: { nodeData: { id: 'rb', topic: 'B根', children: [{ id: 'b1', topic: 'B子' }] }, direction: 1 }, links: {} });
  const c = vault.create('根目录地图C');
  vault.save(c.id, { title: '根目录地图C', data: { nodeData: { id: 'rc', topic: 'C根', children: [] }, direction: 1 }, links: {} });
  return { vault, a, b, c };
}

test('随机抽卡：当前图 / 全库 / 部分库（按文件夹含子文件夹 / 根目录）范围正确，卡片带备注·子节点·标签·路径，exclude 不重复', () => {
  const { vault, a, b, c } = setup();
  // 当前图
  const one = vault.randomCards({ scope: 'map', mapId: a.id });
  assert.equal(one.totalMaps, 1);
  assert.equal(one.totalNodes, 4);
  assert.equal(one.cards.length, 1);
  assert.equal(one.cards[0].mapId, a.id);
  assert.ok(['根主题', '子节点A', '孙节点', '子节点B'].includes(one.cards[0].topic));
  // 抽完当前图全部 4 个节点并排除后不再有卡，但 totalMaps 仍为 1（用来区分「抽完一轮」与「范围为空」）
  const drawn = new Set();
  const all = vault.randomCards({ scope: 'map', mapId: a.id, count: 20 });
  assert.equal(all.cards.length, 4);
  for (const card of all.cards) { assert.equal(drawn.has(card.nodeId), false); drawn.add(card.nodeId); }
  const a1 = all.cards.find((x) => x.nodeId === 'a1');
  assert.equal(a1.note, '备注行1\n备注行2');
  assert.deepEqual(a1.children, ['孙节点']);
  assert.deepEqual(a1.tags, ['重点']);
  assert.deepEqual(a1.path, ['根主题']);
  assert.equal(a1.mediaCount, 1);
  const a11 = all.cards.find((x) => x.nodeId === 'a11');
  assert.deepEqual(a11.path, ['根主题', '子节点A']);
  const exhausted = vault.randomCards({ scope: 'map', mapId: a.id, count: 5, exclude: [...drawn].map((id) => a.id + ':' + id) });
  assert.equal(exhausted.cards.length, 0);
  assert.equal(exhausted.totalMaps, 1);

  // 全库
  const allMaps = vault.randomCards({ scope: 'all', count: 20 });
  assert.equal(allMaps.totalMaps, 3);
  assert.equal(allMaps.totalNodes, 7);
  assert.equal(allMaps.cards.length, 7);
  assert.equal(new Set(allMaps.cards.map((x) => x.mapId + ':' + x.nodeId)).size, 7);

  // 部分库：文件夹（含子文件夹）；根目录单独
  const inFolder = vault.randomCards({ scope: 'folders', folders: ['学习'], count: 20 });
  assert.equal(inFolder.totalMaps, 1);
  assert.equal(inFolder.cards.every((x) => x.mapId === b.id), true);
  assert.equal(inFolder.cards.length, 2);
  const subFolder = vault.randomCards({ scope: 'folders', folders: ['学习/Maya'], count: 20 });
  assert.equal(subFolder.totalMaps, 1);
  const rootOnly = vault.randomCards({ scope: 'folders', folders: [''], count: 20 });
  assert.equal(rootOnly.totalMaps, 2); // A 与 C（B 在文件夹里）
  assert.equal(rootOnly.cards.some((x) => x.mapId === b.id), false);
  const none = vault.randomCards({ scope: 'folders', folders: [] });
  assert.deepEqual(none, { cards: [], totalMaps: 0, totalNodes: 0 });
  const noSuch = vault.randomCards({ scope: 'folders', folders: ['不存在'] });
  assert.equal(noSuch.totalMaps, 0);
  assert.throws(() => vault.randomCards({ scope: 'map', mapId: 'm_missing' }), (err) => err.status === 404);
  assert.equal(c.title, '根目录地图C');
});

test('导出 Markdown：整张图 / 指定节点子树，含标题层级、备注、标签、附件链接与超链接', () => {
  const { vault, a, b } = setup();
  const whole = vault.exportMarkdown(a.id);
  assert.equal(whole.title, '复习地图A');
  assert.equal(whole.nodeCount, 4);
  assert.equal(whole.markdown.includes('# 根主题'), true);
  assert.equal(whole.markdown.includes('## 子节点A'), true);
  assert.equal(whole.markdown.includes('### 孙节点'), true);
  assert.equal(whole.markdown.includes('## 子节点B'), true);
  assert.equal(whole.markdown.includes('> 备注行1\n> 备注行2'), true);
  assert.equal(whole.markdown.includes('标签：#重点'), true);
  assert.equal(whole.markdown.includes('- 附件：[录音.mp3](/assets/x.mp3)'), true);

  // 只导出子树：标题变成该子树根，不含兄弟节点
  const part = vault.exportMarkdown(a.id, 'a1');
  assert.equal(part.title, '子节点A');
  assert.equal(part.nodeCount, 2);
  assert.equal(part.markdown.startsWith('# 子节点A'), true);
  assert.equal(part.markdown.includes('## 孙节点'), true);
  assert.equal(part.markdown.includes('子节点B'), false);
  assert.equal(part.markdown.includes('根主题'), false);

  const other = vault.exportMarkdown(b.id);
  assert.equal(other.markdown.includes('# B根\n\n## B子'), true);
  assert.throws(() => vault.exportMarkdown('m_missing'), (err) => err.status === 404);
  assert.throws(() => vault.exportMarkdown(a.id, 'no_such'), (err) => err.status === 404);
});
