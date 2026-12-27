import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Vault } from '../server/vault.js';

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'weave-search-scope-'));
  const vault = new Vault(dir);
  const meta = vault.create('搜索范围测试图谱', '测试/范围');
  vault.save(meta.id, {
    title: '搜索范围测试图谱',
    data: {
      nodeData: {
        id: 'r', topic: '范围根',
        children: [
          { id: 'a', topic: '苹果标题节点', note: '香蕉备注关键词' },
          { id: 'b', topic: '标签节点甲', tags: ['橙子标签'] },
          { id: 'c', topic: '别名节点乙', aliases: ['柚子别名'] },
          {
            id: 'd', topic: '资源节点丙',
            media: [
              { id: 'f1', kind: 'folder', name: '西瓜文件夹', url: 'E:\\西瓜\\路径' },
              { id: 'l1', kind: 'link', name: '葡萄网页', url: 'https://grape.example/x' },
            ],
          },
        ],
      },
      direction: 1,
    },
    links: {},
  });
  return { dir, vault, id: meta.id };
}

const ids = (vault, q, fields) => vault.searchDetailed(q, fields ? { fields } : undefined).results.map((h) => h.nodeId).sort();

test('搜索范围：fields 只命中勾选的字段（标题与原文 / 备注 / 标签 / 别名 / 文件夹 / 网页链接 / 图谱名）', () => {
  const { vault, id } = setup();
  // 备注：默认范围命中；只有勾选备注（或标题）时才命中
  assert.deepEqual(ids(vault, '香蕉'), ['a']);
  assert.deepEqual(ids(vault, '香蕉', 'note'), ['a']);
  assert.deepEqual(ids(vault, '香蕉', 'topic'), []);
  assert.deepEqual(ids(vault, '香蕉', 'tags,aliases,folder,link,map'), []);
  // 标题/原文
  assert.deepEqual(ids(vault, '苹果', 'topic'), ['a']);
  // 标签
  assert.deepEqual(ids(vault, '橙子', 'tags'), ['b']);
  assert.deepEqual(ids(vault, '橙子', 'topic,note'), []);
  const tagHit = vault.searchDetailed('橙子', { fields: 'tags' }).results[0];
  assert.equal(tagHit.field, 'tag');
  // 别名
  assert.deepEqual(ids(vault, '柚子', 'aliases'), ['c']);
  assert.deepEqual(ids(vault, '柚子', 'tags'), []);
  assert.equal(vault.searchDetailed('柚子', { fields: 'aliases' }).results[0].field, 'alias');
  // 文件夹资源：只在勾选 folder 时命中，并进入 folders 分组
  const folderOnly = vault.searchDetailed('西瓜', { fields: 'folder' });
  assert.deepEqual(folderOnly.results.map((r) => r.nodeId), ['d']);
  assert.equal(folderOnly.folders.length, 1);
  assert.equal(folderOnly.folders[0].folders[0].name, '西瓜文件夹');
  assert.deepEqual(ids(vault, '西瓜', 'topic,note,tags,aliases,link,map'), []);
  // 网页链接资源
  const linkOnly = vault.searchDetailed('葡萄', { fields: 'link' });
  assert.deepEqual(linkOnly.results.map((r) => r.nodeId), ['d']);
  assert.equal(linkOnly.links.length, 1);
  assert.deepEqual(ids(vault, '葡萄', 'topic,note,folder'), []);
  // 图谱名 / 分类：只在勾选 map 时整张图命中
  const viaMap = vault.searchDetailed('搜索范围测试图谱', { fields: 'map' });
  assert.deepEqual(viaMap.results.map((r) => r.nodeId).sort(), ['a', 'b', 'c', 'd', 'r']);
  assert.ok(viaMap.results.every((r) => r.field === 'map'));
  assert.deepEqual(ids(vault, '搜索范围测试图谱', 'topic,note,tags,aliases,folder,link'), []);
  [id];
});

test('搜索范围：不同 fields 的缓存互不串（同一关键词不同范围返回各自结果）；全部字段等价于不传 fields', () => {
  const { vault } = setup();
  const allDefault = vault.searchDetailed('橙子').results.map((x) => x.nodeId);
  const allExplicit = vault.searchDetailed('橙子', { fields: 'topic,note,tags,aliases,folder,link,map' }).results.map((x) => x.nodeId);
  assert.deepEqual(allDefault, allExplicit);
  const onlyTopic = vault.searchDetailed('橙子', { fields: 'topic' }).results;
  assert.equal(onlyTopic.length, 0);
  // 再查默认范围，不应被「只有标题」那次缓存污染
  assert.deepEqual(vault.searchDetailed('橙子').results.map((x) => x.nodeId), allDefault);
  // 无效 fields / 空 fields 回退全部范围
  assert.deepEqual(vault.searchDetailed('橙子', { fields: 'not-a-field' }).results.map((x) => x.nodeId), allDefault);
});

test('搜索范围：高级语法（tag: / 排除 / OR）在缩小范围后仍按所选字段过滤排除词与普通词', () => {
  const { vault } = setup();
  assert.equal(vault.searchDetailed('tag:橙子标签', { fields: 'tags' }).results[0]?.nodeId, 'b');
  assert.deepEqual(ids(vault, '标签 -香蕉', 'tags'), ['b']);
  assert.deepEqual(ids(vault, '标签 -香蕉', 'note'), []);
  assert.deepEqual(vault.searchDetailed('橙子 OR 柚子', { fields: 'tags' }).results.map((x) => x.nodeId), ['b']);
});

test('搜索文件范围：maps 只返回所选文件，可与 fields 叠加；folders / links 分组同样受限；缓存隔离', () => {
  const { vault, id } = setup();
  const meta2 = vault.create('第二张文件范围图', '测试/另一类');
  vault.save(meta2.id, {
    title: '第二张文件范围图',
    data: {
      nodeData: {
        id: 'r2', topic: '第二张范围根',
        children: [
          { id: 'b1', topic: '苹果第二张标题', note: '香蕉第二张备注' },
          {
            id: 'b2', topic: '资源节点乙',
            media: [
              { id: 'f2', kind: 'folder', name: '西瓜文件夹乙', url: 'E:\\西瓜乙\\路径' },
              { id: 'l2', kind: 'link', name: '葡萄网页乙', url: 'https://grape2.example/x' },
            ],
          },
        ],
      },
      direction: 1,
    },
    links: {},
  });
  const hitIds = (q, opts) => vault.searchDetailed(q, opts).results.map((r) => r.mapId + ':' + r.nodeId).sort();
  // 两张图的随机 id 大小不定，期望值也要按同样规则排序（否则测试会随机失败）
  const bothBanana = [`${id}:a`, `${meta2.id}:b1`].sort();
  // 不传 maps / 空 maps = 全部文件
  assert.deepEqual(hitIds('香蕉'), bothBanana);
  assert.deepEqual(hitIds('香蕉', { maps: '' }), bothBanana);
  assert.deepEqual(hitIds('香蕉', { maps: [id, meta2.id] }), bothBanana);
  // 只搜指定文件
  assert.deepEqual(hitIds('香蕉', { maps: id }), [`${id}:a`]);
  assert.deepEqual(hitIds('香蕉', { maps: meta2.id }), [`${meta2.id}:b1`]);
  // 与字段范围叠加
  assert.deepEqual(hitIds('香蕉', { maps: id, fields: 'note' }), [`${id}:a`]);
  assert.deepEqual(hitIds('香蕉', { maps: meta2.id, fields: 'topic' }), []);
  assert.deepEqual(hitIds('苹果', { maps: meta2.id, fields: 'topic' }), [`${meta2.id}:b1`]);
  // 文件夹 / 网页链接分组也按文件受限
  const folderB = vault.searchDetailed('西瓜', { maps: meta2.id });
  assert.deepEqual(folderB.results.map((r) => r.nodeId), ['b2']);
  assert.equal(folderB.folders.length, 1);
  assert.equal(folderB.folders[0].nodeId, 'b2');
  const folderA = vault.searchDetailed('西瓜', { maps: id });
  assert.equal(folderA.folders.length, 1);
  assert.equal(folderA.folders[0].nodeId, 'd');
  const linkA = vault.searchDetailed('葡萄', { maps: id });
  assert.equal(linkA.links.length, 1);
  assert.equal(linkA.links[0].nodeId, 'd');
  // 高级语法 + 文件范围
  assert.deepEqual(hitIds('tag:橙子标签', { maps: meta2.id }), []);
  assert.deepEqual(hitIds('tag:橙子标签', { maps: id }), [`${id}:b`]);
  // 未知文件 id → 空结果，不报错
  const unknown = vault.searchDetailed('香蕉', { maps: 'no-such-map' });
  assert.deepEqual(unknown.results, []);
  assert.deepEqual(unknown.folders, []);
  assert.deepEqual(unknown.links, []);
  // 缓存隔离：默认 / 不同文件 / 不同字段组合互不串
  assert.deepEqual(hitIds('香蕉', { maps: id }), [`${id}:a`]);
  assert.deepEqual(hitIds('香蕉', { maps: meta2.id }), [`${meta2.id}:b1`]);
  assert.deepEqual(hitIds('香蕉'), bothBanana);
  assert.ok(vault._searchCache.has('香蕉'), '全部范围 + 全部文件应沿用 raw 缓存键');
});

test('搜索文件范围 HTTP 参数：/api/search?maps=&fields= 生效', async () => {
  const { vault, id } = setup();
  const meta2 = vault.create('HTTP 文件范围图乙', '');
  vault.save(meta2.id, {
    title: 'HTTP 文件范围图乙',
    data: {
      nodeData: {
        id: 'hr2', topic: 'HTTP 范围根',
        children: [{ id: 'hb1', topic: 'HTTP 橙子仅乙', note: 'HTTP 香蕉备注乙' }],
      },
      direction: 1,
    },
    links: {},
  });
  const { createHttpServer } = await import('../server/http.js');
  const server = createHttpServer(vault);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const all = await fetch(`${base}/api/search?q=${encodeURIComponent('香蕉')}`).then((r) => r.json());
    assert.deepEqual(all.results.map((r) => r.mapId + ':' + r.nodeId).sort(), [`${id}:a`, `${meta2.id}:hb1`].sort());
    const onlyB = await fetch(`${base}/api/search?q=${encodeURIComponent('香蕉')}&maps=${encodeURIComponent(meta2.id)}`).then((r) => r.json());
    assert.deepEqual(onlyB.results.map((r) => r.mapId + ':' + r.nodeId), [`${meta2.id}:hb1`]);
    const onlyTopicB = await fetch(`${base}/api/search?q=${encodeURIComponent('香蕉')}&fields=topic&maps=${encodeURIComponent(meta2.id)}`).then((r) => r.json());
    assert.deepEqual(onlyTopicB.results, []);
    const onlyA = await fetch(`${base}/api/search?q=${encodeURIComponent('香蕉')}&fields=note&maps=${encodeURIComponent(id)}`).then((r) => r.json());
    assert.deepEqual(onlyA.results.map((r) => r.mapId + ':' + r.nodeId), [`${id}:a`]);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
