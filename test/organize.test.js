import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Vault, parseSearchQuery, normalizeNodeLabels } from '../server/vault.js';

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mindlink-organize-'));
  const vault = new Vault(dir);
  const a = vault.create('甲 骨骼专题', '学习/动画');
  vault.save(a.id, {
    title: '甲 骨骼专题',
    data: {
      nodeData: {
        id: 'r', topic: '骨骼总览',
        children: [
          {
            id: 'a1', topic: '吸附吸附', note: '这里有 Maya 吸附 的技巧',
            tags: ['重点', { text: 'Maya' }, '重点'], aliases: ['Snap', '吸附'],
            children: [
              { id: 'a11', topic: '孤立叶子', tags: ['重点'] },
            ],
          },
          { id: 'a2', topic: '绑定权重', note: 'Character Rigging 笔记', tags: ['rigging'] },
        ],
      },
      direction: 1,
    },
    links: {},
  });
  const b = vault.create('乙 权重专题', '学习/动画');
  vault.save(b.id, {
    title: '乙 权重专题',
    data: {
      nodeData: {
        id: 'rb', topic: '权重总览',
        children: [
          { id: 'b1', topic: '提到吸附的节点', note: '对比 Maya 吸附 怎么用；也提到 snap 别名' },
          { id: 'b2', topic: '普通节点', note: '没有提到什么特别的东西' },
          { id: 'b3', topic: '已链接到吸附', note: '吸附 相关' },
        ],
      },
      direction: 1,
    },
    links: {},
  });
  // 乙图 b3 出链到甲图 a1（跨图链接）：b1 是未链接提及，b3 已被排除
  vault.save(b.id, { links: { b3: [{ to: `${a.id}:a1` }] } });
  return { vault, a, b, dir };
}

test('标签与别名清洗：normalizeNodeLabels / sanitizeNode 去重去空并保留 aliases', () => {
  assert.deepEqual(normalizeNodeLabels(['重点', { text: 'Maya' }, '重点', '  ', 12]), ['重点', 'Maya', '12']);
  assert.deepEqual(normalizeNodeLabels('x'), []);
  const { vault, a } = setup();
  const rec = vault.get(a.id);
  const a1 = rec.data.nodeData.children[0];
  assert.deepEqual(a1.tags, ['重点', 'Maya']);
  assert.deepEqual(a1.aliases, ['Snap', '吸附']);
  // 重新从磁盘加载后仍然保留 aliases / tags
  const v2 = new Vault(vault.dir);
  const a1b = v2.get(a.id).data.nodeData.children[0];
  assert.deepEqual(a1b.aliases, ['Snap', '吸附']);
  assert.deepEqual(a1b.tags, ['重点', 'Maya']);
});

test('parseSearchQuery：识别 tag: / in: / -排除 / OR / 引号短语，普通查询 advanced=false', () => {
  const plain = parseSearchQuery('骨骼 吸附');
  assert.equal(plain.advanced, false);
  assert.equal(plain.groups.length, 1);
  assert.deepEqual(plain.groups[0].terms, ['骨骼', '吸附']);

  const adv = parseSearchQuery('tag:重点 in:Maya -旧版 "权重 笔记" OR 绑定');
  assert.equal(adv.advanced, true);
  assert.deepEqual(adv.excludes, ['旧版']);
  assert.equal(adv.groups.length, 2);
  assert.deepEqual(adv.groups[0].terms, ['权重 笔记']);
  assert.deepEqual(adv.groups[0].tags, ['重点']);
  assert.deepEqual(adv.groups[0].ins, ['maya']);
  assert.deepEqual(adv.groups[1].terms, ['绑定']);

  const q2 = parseSearchQuery('tag：#重点 file：动画 -没');
  assert.deepEqual(q2.groups[0].tags, ['重点']);
  assert.deepEqual(q2.groups[0].ins, ['动画']);
  assert.deepEqual(q2.excludes, ['没']);
});

test('高级搜索：tag: / in: / -排除 / OR / 引号 / 别名命中 / 非法组合为空', () => {
  const { vault, a, b } = setup();
  // tag: 精确匹配标签
  const tagHits = vault.search('tag:重点');
  assert.deepEqual(tagHits.map((h) => h.nodeId).sort(), ['a1', 'a11']);
  assert.ok(tagHits.every((h) => h.mapId === a.id));
  assert.ok(tagHits.every((h) => h.field === 'tag' || h.field === 'topic'));

  // in: 只搜标题 / 文件夹含关键词的图
  const inHits = vault.search('in:权重 吸附');
  assert.ok(inHits.length >= 1);
  assert.ok(inHits.every((h) => h.mapId === b.id));
  assert.ok(inHits.some((h) => h.nodeId === 'b1'));
  assert.ok(inHits.some((h) => h.nodeId === 'b3'));
  assert.equal(inHits.some((h) => h.mapId === a.id), false);

  // -排除：去掉备注 / 标题含「别名」的节点
  const excl = vault.search('吸附 -别名');
  assert.ok(excl.some((h) => h.nodeId === 'a1'));
  assert.equal(excl.some((h) => h.nodeId === 'b1'), false); // b1 备注含「别名」

  // OR：任一条件命中（吸附吸附 只在 a1 标题；rigging 只在 a2）
  const orHits = vault.search('吸附吸附 OR rigging');
  assert.deepEqual(orHits.map((h) => h.nodeId).sort(), ['a1', 'a2']);

  // 引号短语整体匹配
  const phrase = vault.search('"权重总览"');
  assert.ok(phrase.some((h) => h.mapId === b.id && h.nodeId === 'rb'));
  assert.equal(vault.search('"骨骼 不存在短语"').length, 0);

  // 别名也参与普通搜索（snap 命中 a1 的 aliases 与 b1 的备注）
  const aliasHits = vault.search('snap');
  assert.ok(aliasHits.some((h) => h.mapId === a.id && h.nodeId === 'a1'));
  assert.ok(aliasHits.some((h) => h.mapId === b.id && h.nodeId === 'b1'));
  assert.ok(vault.search('Snap').some((h) => h.nodeId === 'a1'));

  // 只有排除词 / 只有 in: 没有正向词 → 空结果（避免返回全库）
  assert.equal(vault.search('-吸附').length, 0);
  assert.equal(vault.search('in:权重').length, 0);
});

test('标签聚合：tagStats（全库 / 当前图）、tagNodes 精确忽略大小写，范围错误 404', () => {
  const { vault, a } = setup();
  const all = vault.tagStats({ scope: 'all' });
  const byName = Object.fromEntries(all.tags.map((t) => [t.name, t]));
  assert.equal(all.totalTags, 3); // 重点 / Maya / rigging
  assert.equal(byName['重点'].count, 2);
  assert.equal(byName['重点'].maps, 1);
  assert.equal(byName['Maya'].count, 1);
  assert.equal(byName['rigging'].count, 1);
  assert.equal(all.taggedNodes, 3);
  assert.equal(all.tags[0].name, '重点'); // 次数最多排最前

  const only = vault.tagStats({ scope: 'map', mapId: a.id });
  assert.equal(only.totalTags, 3);
  assert.equal(only.scope, 'map');
  assert.equal(only.taggedNodes, 3);

  const nodes = vault.tagNodes('maya'); // 忽略大小写，精确匹配
  assert.equal(nodes.total, 1);
  assert.equal(nodes.nodes[0].nodeId, 'a1');
  assert.equal(nodes.nodes[0].mapTitle, '甲 骨骼专题');
  assert.equal(vault.tagNodes('重点', { scope: 'map', mapId: a.id }).total, 2);
  assert.equal(vault.tagNodes('不存在').total, 0);
  assert.equal(vault.tagNodes('重').total, 0); // 不做子串匹配
  assert.throws(() => vault.tagNodes(''), (err) => err.status === 400);
  assert.throws(() => vault.tagStats({ scope: 'map', mapId: 'm_missing' }), (err) => err.status === 404);
  assert.throws(() => vault.tagNodes('x', { scope: 'map', mapId: 'm_missing' }), (err) => err.status === 404);
});

test('未链接提及：命中备注 / 标题 / 别名，排除自身与已链接节点；太短标题不匹配；错误 404', () => {
  const { vault, a, b } = setup();
  const r = vault.nodeMentions(a.id, 'a1');
  assert.deepEqual(r.terms, ['吸附吸附', 'Snap', '吸附']);
  // b1 提到「吸附」/「snap」应命中；b3 已链接（b3 → a1）应排除；自身不算
  assert.equal(r.total, 1);
  const m = r.mentions[0];
  assert.equal(m.mapId, b.id);
  assert.equal(m.nodeId, 'b1');
  assert.equal(m.where, 'note');
  assert.equal(m.matched, 'Snap');
  assert.ok(m.snippet.toLowerCase().includes('snap'));

  // b1 的标题「提到吸附的节点」没有别处提到 → 没有未链接提及
  assert.equal(vault.nodeMentions(b.id, 'b1').mentions.length, 0);

  // 只有单字标题（且没有别名）→ 不产生提及
  const c = vault.create('丙 单字');
  vault.save(c.id, { title: '丙 单字', data: { nodeData: { id: 'rc', topic: '根', children: [{ id: 'c1', topic: '明' }] }, direction: 1 }, links: {} });
  const short = vault.nodeMentions(c.id, 'c1');
  assert.deepEqual(short.terms, []);
  assert.equal(short.mentions.length, 0);

  assert.throws(() => vault.nodeMentions('m_missing', 'a1'), (err) => err.status === 404);
  // 节点还没落盘（新建节点）时返回 200 空结果，而不是 404
  const pending = vault.nodeMentions(a.id, 'no_such');
  assert.deepEqual(pending.mentions, []);
  assert.equal(pending.pending, true);
});

test('孤立清单：全库孤立知识图谱（无跨图链接）+ 当前图孤立叶子节点（无出链 / 入链 / 子节点，不含根）', () => {
  const { vault, a, b } = setup();
  const c = vault.create('丙 孤岛', '');
  vault.save(c.id, {
    title: '丙 孤岛',
    data: { nodeData: { id: 'rc', topic: '根', children: [{ id: 'c1', topic: '独苗' }, { id: 'c2', topic: '带子', children: [{ id: 'c21', topic: '孙' }] }] }, direction: 1 },
    links: {},
  });
  const d = vault.create('丁 有链接', '');
  vault.save(d.id, {
    title: '丁 有链接',
    data: { nodeData: { id: 'rd', topic: '根', children: [{ id: 'd1', topic: '源头' }] }, direction: 1 },
    links: { d1: [{ to: `${b.id}:b2` }] },
  });
  // 孤立知识图谱：只有丙（甲被乙的 b3 链接进来；乙有出链；丁有出链）
  const r = vault.organizeOrphans(a.id);
  assert.deepEqual(r.maps.map((m) => m.title), ['丙 孤岛']);
  // 甲的孤立节点：a11（叶子无链接）与 a2（叶子无链接）；a1 有子节点不算；根不算
  assert.deepEqual(r.nodes.map((n) => n.nodeId).sort(), ['a11', 'a2']);
  assert.deepEqual(r.nodes.find((n) => n.nodeId === 'a11').path, ['骨骼总览', '吸附吸附']);

  // 乙：b1 孤立；b2 被丁 d1 跨图指入 → 不孤立；b3 有出链 → 不孤立
  const rb = vault.organizeOrphans(b.id);
  assert.deepEqual(rb.nodes.map((n) => n.nodeId), ['b1']);
  // 丁：d1 有出链；根排除 → 无孤立节点
  assert.deepEqual(vault.organizeOrphans(d.id).nodes, []);
  // 丙：c1、c21 孤立；c2 有子节点不算
  assert.deepEqual(vault.organizeOrphans(c.id).nodes.map((n) => n.nodeId).sort(), ['c1', 'c21']);
  // 没有当前图：只返回孤立知识图谱
  const none = vault.organizeOrphans('');
  assert.equal(none.nodes.length, 0);
  assert.deepEqual(none.maps.map((m) => m.title), ['丙 孤岛']);
});
