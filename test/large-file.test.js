import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Vault } from '../server/vault.js';

const tmpDir = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));

test('大图保存：pruneRichLinks 用节点 id 索引校验行内链接（不再每条链接整树查找），保留有效 / 清理失效，耗时受控', () => {
  const dir = tmpDir('weave-large-');
  const vault = new Vault(dir);
  const meta = vault.create('大图链接测试');
  const other = vault.create('另一张目标图');
  vault.save(other.id, { data: { nodeData: { id: 'o-root', topic: '另一张根', children: [{ id: 'o-target', topic: '另一张目标节点' }] }, direction: 1 }, links: {} });
  const N = 2500;
  const children = [];
  for (let i = 0; i < N; i++) {
    const id = 'n' + i;
    const target = i + 1 < N ? `mindlink://${meta.id}:n${i + 1}` : 'mindlink://missing-map:x';
    const cross = i % 50 === 0 ? `mindlink://${other.id}:o-target` : '';
    const crossMissing = i % 50 === 1 ? `mindlink://${other.id}:o-nope` : '';
    children.push({
      id, topic: '节点 ' + i,
      rich: [
        { t: '后续 ' },
        { t: '链接', l: target },
        { t: ' 自链', l: `mindlink://${meta.id}:${id}` },
        ...(cross ? [{ t: ' 跨图', l: cross }] : []),
        ...(crossMissing ? [{ t: ' 失效跨图', l: crossMissing }] : []),
      ],
    });
  }
  const data = { nodeData: { id: 'root', topic: '大图根', children }, direction: 1 };
  const t0 = performance.now();
  vault.save(meta.id, { data, links: {} }, { slim: true });
  const ms = performance.now() - t0;
  const saved = vault.get(meta.id);
  const nodes = saved.data.nodeData.children;
  assert.equal(nodes.length, N);
  // 同图有效链接保留、最后一条指向不存在地图的链接被删
  assert.ok(nodes[0].rich.some((r) => r.l === `mindlink://${meta.id}:n1`), '同图有效链接应保留');
  assert.ok(nodes[N - 1].rich.every((r) => r.l !== 'mindlink://missing-map:x'), '失效链接应被清理');
  assert.ok(nodes[N - 1].rich.some((r) => r.l === `mindlink://${meta.id}:n${N - 1}`), '同图自链应保留');
  // 跨图目标存在 → 保留；跨图目标不存在 → 清理
  const crossOk = nodes[0].rich.find((r) => r.t === ' 跨图');
  assert.equal(crossOk?.l, `mindlink://${other.id}:o-target`);
  assert.ok(nodes[1].rich.every((r) => r.l !== `mindlink://${other.id}:o-nope`), '跨图失效链接应清理');
  // 旧实现是 O(链接×节点)（数千节点要数秒）；改为每图一次 id 集合后应在几百 ms 内完成
  assert.ok(ms < 2500, `保存 ${N} 节点 + 数千行内链接耗时过长：${Math.round(ms)}ms`);
});

test('大图保存：slim 选项返回元信息 / 链接而不回传整棵 data；默认保存仍返回完整 data；GET 序列化缓存命中并随保存失效', () => {
  const dir = tmpDir('weave-slim-');
  const vault = new Vault(dir);
  const meta = vault.create('瘦身保存测试');
  const data = { nodeData: { id: 'r', topic: '根', children: [{ id: 'c1', topic: '子一' }] }, direction: 1 };
  const full = vault.save(meta.id, { data, links: {} });
  assert.ok(full.data && full.data.nodeData.children.length === 1, '默认保存响应应包含完整 data（兼容旧接口 / 测试）');
  const slim = vault.save(meta.id, { data: { nodeData: { id: 'r', topic: '根2', children: [{ id: 'c1', topic: '子一' }, { id: 'c2', topic: '子二' }] }, direction: 1 }, links: {} }, { slim: true });
  assert.equal(slim.data, undefined, 'slim 保存响应不应包含 data');
  assert.ok(slim.links && typeof slim.links === 'object' && slim.nodeCount === 3 && slim.updatedAt, 'slim 响应应包含 links / nodeCount / updatedAt');
  // GET 线序列化缓存：内容未变时复用同一缓存对象；保存后 key 变化并包含新节点
  const w1 = vault.getWire(meta.id);
  const w2 = vault.getWire(meta.id);
  assert.equal(w1, w2, '内容未变应复用 GET 缓存');
  assert.equal(JSON.parse(w1.body).data.nodeData.children.length, 2);
  vault.save(meta.id, { data: { nodeData: { id: 'r', topic: '根3', children: [{ id: 'c3', topic: '子三' }] }, direction: 1 }, links: {} }, { slim: true });
  const w3 = vault.getWire(meta.id);
  assert.notEqual(w3, w1, '保存后 GET 缓存应失效重建');
  const parsed = JSON.parse(w3.body);
  assert.equal(parsed.title, '瘦身保存测试');
  assert.deepEqual(parsed.data.nodeData.children.map((c) => c.id), ['c3']);
  // 落盘文件为紧凑 JSON（大图体积更小），仍可被重新加载
  const file = path.join(dir, meta.fileName);
  const raw = fs.readFileSync(file, 'utf8');
  assert.ok(!/\n  "/.test(raw), '磁盘上的 .mind.json 应为紧凑 JSON');
  const v2 = new Vault(dir);
  assert.equal(v2.get(meta.id).data.nodeData.topic, '根3');
});
