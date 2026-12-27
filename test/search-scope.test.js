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
