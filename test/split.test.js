import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Vault } from '../server/vault.js';

function tempVault() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mindlink-split-'));
  return { dir, vault: new Vault(dir) };
}

function buildFixture(vault) {
  const src = vault.create('源知识图谱', '知识库/Maya');
  const other = vault.create('别的知识图谱', '知识库');
  const srcMap = vault.get(src.id);
  const otherMap = vault.get(other.id);
  const rootId = srcMap.data.nodeData.id;
  const otherRootId = otherMap.data.nodeData.id;

  srcMap.data.nodeData.children = [
    { id: 'keep', topic: '留在原图的节点', hyperLink: `mindlink://${src.id}:t1` },
    {
      id: 'target', topic: '思考/杂谈\n第二行副标题', note: '原节点备注',
      media: [{ kind: 'markdown', url: '/assets/a.md', name: 'a.md' }],
      children: [
        {
          id: 't1', topic: '关于动画的思考', hyperLink: `mindlink://${src.id}:t2`,
          children: [{ id: 't11', topic: '如果我们用宏观一点的角度来看\n动画当前主要用于复刻\n所以核心:抓住动作的精髓' }],
        },
        {
          id: 't2', topic: '动画能分为几种类型?',
          children: [
            { id: 't21', topic: '类人', rich: [{ t: '见', l: `mindlink://${src.id}:t1` }, { t: '类' }] },
          ],
        },
      ],
    },
  ];
  srcMap.links = {
    t11: [{ to: `${src.id}:t2` }],
    keep: [{ to: `${src.id}:t1` }, { to: `${other.id}:${otherRootId}` }],
    target: [{ to: `${src.id}:keep` }],
  };
  vault.save(src.id, {
    title: src.title, data: srcMap.data, links: srcMap.links,
    bookmarks: [
      { id: 'b1', name: '书签T1', nodeId: 't1', view: { x: 10, y: 20, scale: 1.2, dx: 1, dy: 2 } },
      { id: 'bt', name: '书签目标根', nodeId: 'target', view: { x: 0, y: 0, scale: 1, dx: 0, dy: 0 } },
      { id: 'b2', name: '书签保留', nodeId: 'keep', view: { x: 0, y: 0, scale: 1, dx: 0, dy: 0 } },
    ],
  });

  otherMap.data.nodeData.hyperLink = `mindlink://${src.id}:t11`;
  otherMap.data.nodeData.topic = '别的知识图谱';
  otherMap.links = { [otherRootId]: [{ to: `${src.id}:t11` }, { to: `${src.id}:keep` }] };
  vault.save(other.id, { title: other.title, data: otherMap.data, links: otherMap.links });
  return { src, other, rootId, otherRootId };
}

test('拆分节点：子树进新知识图谱（标题取首行 / 同文件夹），原位置留链接节点并双向链接', () => {
  const { dir, vault } = tempVault();
  const { src, other, otherRootId } = buildFixture(vault);
  const res = vault.splitNode(src.id, 'target');
  assert.equal(res.ok, true);
  assert.equal(res.map.title, '思考/杂谈');
  assert.equal(res.map.folder, '知识库/Maya');
  assert.equal(res.movedRootId, res.map.id ? res.movedRootId : '');
  const newId = res.map.id;
  const newRootId = res.movedRootId;
  const placeholderId = res.nodeId;
  assert.ok(newId && newId !== src.id && newRootId && placeholderId);
  assert.equal(res.movedNodeCount, 5);
  assert.equal(res.bookmarksMoved, 2);

  // 新知识图谱：根 = 原节点子树（内容完整、根 id 换新、子节点 id 保持）
  const moved = vault.get(newId);
  assert.equal(moved.folder, '知识库/Maya');
  const mroot = moved.data.nodeData;
  assert.equal(mroot.id, newRootId);
  assert.equal(mroot.topic, '思考/杂谈\n第二行副标题');
  assert.equal(mroot.note, '原节点备注');
  assert.equal(mroot.media?.[0]?.url, '/assets/a.md');
  assert.deepEqual(mroot.children.map((c) => c.id), ['t1', 't2']);
  assert.equal(mroot.children[0].children[0].id, 't11');
  assert.ok(mroot.children[0].children[0].topic.includes('\n动画当前主要用于复刻\n'));
  assert.deepEqual(mroot.children[1].children[0].rich?.[0], { t: '见', l: `mindlink://${newId}:t1` });
  // 新图根 ↔ 原图占位节点 双向链接；原根出链迁到新根（目标保留在原图）
  assert.ok(moved.links[newRootId].some((l) => l.to === `${src.id}:${placeholderId}`));
  assert.ok(moved.links[newRootId].some((l) => l.to === `${src.id}:keep`));
  // 子树内部链接改指新图
  assert.deepEqual(moved.links.t11, [{ to: `${newId}:t2` }]);
  // 书签迁移：T1 保留 t1、原目标根书签改指新根；留在原图的不进来
  assert.deepEqual(moved.bookmarks.map((b) => [b.id, b.nodeId]).sort(), [['b1', 't1'], ['bt', newRootId]].sort());
  assert.equal(moved.bookmarks.find((b) => b.id === 'b1').view.scale, 1.2);

  // 源图：原位置变成新 id 链接节点（标题首行 + hyperLink 指向新图根），无子节点
  const after = vault.get(src.id);
  const rootChildren = after.data.nodeData.children;
  assert.deepEqual(rootChildren.map((c) => c.id), ['keep', placeholderId]);
  const ph = rootChildren[1];
  assert.equal(ph.topic, '思考/杂谈');
  assert.equal(ph.hyperLink, `mindlink://${newId}:${newRootId}`);
  assert.equal(ph.children, undefined);
  assert.ok(!after.links.target && !after.links.t1 && !after.links.t11, '被拆分子的出链应已迁走');
  assert.deepEqual(after.links[placeholderId], [{ to: `${newId}:${newRootId}` }]);
  // 原图保留节点的链接改指新图
  assert.deepEqual(after.links.keep, [{ to: `${newId}:t1` }, { to: `${other.id}:${otherRootId}` }]);
  assert.equal(after.data.nodeData.children[0].hyperLink, `mindlink://${newId}:t1`);
  // 书签：保留的留下，子树书签已迁走
  assert.deepEqual(after.bookmarks.map((b) => b.id), ['b2']);

  // 其它知识图谱指向子树的链接 / hyperLink 改指新知识图谱（指向保留节点的链接不动）
  const otherAfter = vault.get(other.id);
  const otherLinks = otherAfter.links[otherRootId];
  assert.ok(otherLinks.some((l) => l.to === `${newId}:t11`), '其它知识图谱指向子树节点的链接应改指新图：' + JSON.stringify(otherLinks));
  assert.ok(otherLinks.some((l) => l.to === `${src.id}:keep`), '指向保留节点的链接不应改动');
  assert.equal(otherAfter.data.nodeData.hyperLink, `mindlink://${newId}:t11`);

  // 落盘可重新加载
  const reloaded = new Vault(dir);
  assert.equal(reloaded.get(newId).data.nodeData.topic, '思考/杂谈\n第二行副标题');
  assert.equal(reloaded.get(src.id).data.nodeData.children[1].id, placeholderId);
  assert.deepEqual(reloaded.get(src.id).bookmarks.map((b) => b.id), ['b2']);
  assert.ok(reloaded.get(other.id).links[otherRootId].some((l) => l.to === `${newId}:t11`));
});

test('拆分节点：根节点 / 不存在节点 / 不存在知识图谱 安全拒绝', () => {
  const { vault } = tempVault();
  const { src, rootId } = buildFixture(vault);
  assert.throws(() => vault.splitNode(src.id, rootId), (err) => err.status === 400 && /根节点/.test(err.message));
  assert.throws(() => vault.splitNode(src.id, 'no-such-node'), (err) => err.status === 404);
  assert.throws(() => vault.splitNode('m_nope', 't1'), (err) => err.status === 404);
  // 拆分失败不应改动原图
  const after = vault.get(src.id);
  assert.equal(after.data.nodeData.children[1].id, 'target');
  assert.equal(after.data.nodeData.children[1].children.length, 2);
});

test('拆分节点：同一节点可重复拆分出多个新文件（标题相同自动分配文件名）', () => {
  const { vault } = tempVault();
  const { src } = buildFixture(vault);
  const r1 = vault.splitNode(src.id, 'target');
  // 再拆一个新插入的同名子树
  const map = vault.get(src.id);
  map.data.nodeData.children.push({ id: 'target2', topic: '第二个文件\n说明', children: [{ id: 'x1', topic: '子' }] });
  vault.save(src.id, { title: map.title, data: map.data, links: map.links });
  const r2 = vault.splitNode(src.id, 'target2');
  assert.notEqual(r1.map.id, r2.map.id);
  assert.equal(r2.map.title, '第二个文件');
  assert.ok(r1.map.fileName !== r2.map.fileName);
  assert.ok(vault.get(r1.map.id) && vault.get(r2.map.id));
});
