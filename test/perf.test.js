import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import zlib from 'node:zlib';
import { Vault } from '../server/vault.js';
import { createHttpServer } from '../server/http.js';

const tmpDir = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), prefix));

function rawGet(url, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = http.get(url, { headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on('error', reject);
  });
}

function seedNodes(vault, title, children) {
  const meta = vault.create(title);
  const rec = vault.get(meta.id);
  rec.data.nodeData.children = children;
  vault.save(meta.id, { data: rec.data });
  return meta;
}

test('性能：元信息索引 + 惰性加载（重启读索引不解析正文，list 不触发加载）', () => {
  const dir = tmpDir('mindlink-perf-index-');
  const v1 = new Vault(dir);
  const a = seedNodes(v1, '甲 索引', [{ id: 'a1', topic: '动画状态机' }, { id: 'a2', topic: 'Unity 导出' }]);
  const b = seedNodes(v1, '乙 索引', [{ id: 'b1', topic: '绑定权重' }]);
  v1.flushIndex();

  const indexPath = path.join(dir, '.neuron-index.json');
  assert.ok(fs.existsSync(indexPath), '应生成 .neuron-index.json');
  const rawText = fs.readFileSync(indexPath, 'utf8');
  const idx = JSON.parse(rawText);
  assert.equal(idx.version, 1);
  const fileNameA = v1.get(a.id).fileName;
  assert.equal(idx.files[fileNameA].rec.nodeCount, 3);
  assert.equal(idx.files[fileNameA].rec.data, undefined, '索引只存元信息，不存知识图谱正文');
  assert.ok(!rawText.includes('动画状态机'), '索引文件不应包含节点正文');
  // 索引不参与备份
  const backup = v1.exportBuffer(a.id);
  assert.ok(backup.length > 0);

  // 第二次启动：记录从索引恢复，正文未加载
  const v2 = new Vault(dir);
  const recA = v2.maps.get(a.id);
  assert.equal(recA._loaded, false);
  const list = v2.list();
  assert.equal(list.length, 2);
  assert.equal(list.find((m) => m.id === a.id).nodeCount, 3);
  assert.equal(recA._loaded, false, 'list / summary 取节点数不应读取正文');
  // 惰性属性在真正访问时加载
  assert.equal(v2.get(a.id).data.nodeData.children[0].topic, '动画状态机');
  assert.equal(recA._loaded, true);
  assert.equal(v2.maps.get(b.id)._loaded, false, '只加载被访问的那一张');
});

test('性能：元信息索引失效（外部改动 / 删除 / 新增 / 索引损坏或版本不符）', () => {
  const dir = tmpDir('mindlink-perf-stale-');
  const v1 = new Vault(dir);
  const a = seedNodes(v1, '外部改动', [{ id: 'a1', topic: '旧内容' }]);
  const b = seedNodes(v1, '将被删除', []);
  v1.flushIndex();
  const fileA = path.join(dir, v1.get(a.id).fileName);
  const fileB = path.join(dir, v1.get(b.id).fileName);

  // 1) 外部修改文件（绕过 Vault 直接改盘）→ 新实例必须读到新内容而不是索引旧值
  const disk = JSON.parse(fs.readFileSync(fileA, 'utf8'));
  disk.data.nodeData.children[0].topic = '新内容';
  fs.writeFileSync(fileA, JSON.stringify(disk));
  // 2) 外部删除文件
  fs.rmSync(fileB);
  // 3) 外部新增一份合法知识图谱
  const added = {
    version: 1,
    id: 'm_added1',
    title: '外部新增',
    folder: '导入',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    data: { nodeData: { id: 'root', topic: '外部新增', children: [{ id: 'x1', topic: '新节点' }] } },
    links: {},
  };
  fs.writeFileSync(path.join(dir, '外部新增-m_added1.mind.json'), JSON.stringify(added));

  const v2 = new Vault(dir);
  assert.equal(v2.list().length, 2);
  assert.equal(v2.get(a.id).data.nodeData.children[0].topic, '新内容');
  assert.equal(v2.maps.get(b.id), undefined);
  assert.equal(v2.get('m_added1').data.nodeData.children[0].topic, '新节点');

  // 4) 索引文件损坏 / 版本不符：自动重建，不丢数据
  fs.writeFileSync(path.join(dir, '.neuron-index.json'), '{坏掉的 json');
  const v3 = new Vault(dir);
  assert.equal(v3.list().length, 2);
  assert.equal(v3.get(a.id).data.nodeData.children[0].topic, '新内容');
  fs.writeFileSync(path.join(dir, '.neuron-index.json'), JSON.stringify({ version: 999, files: { 假文件: { sig: 'x', rec: { id: 'm_fake', title: '假' } } } }));
  const v4 = new Vault(dir);
  assert.equal(v4.list().length, 2);
  assert.equal(v4.get('m_fake'), null);
});

test('性能：链接索引 / pair 缓存随写链、删链、删图正确失效', () => {
  const dir = tmpDir('mindlink-perf-links-');
  const vault = new Vault(dir);
  const a = seedNodes(vault, '甲', [{ id: 'a1', topic: '甲1' }, { id: 'a2', topic: '甲2' }]);
  const b = seedNodes(vault, '乙', [{ id: 'b1', topic: '乙1' }]);
  const c = seedNodes(vault, '丙', [{ id: 'c1', topic: '丙1' }]);

  const recA = vault.get(a.id);
  recA.links = { a1: [{ to: `${b.id}:b1` }] };
  vault.save(a.id, { data: recA.data, links: recA.links });
  assert.equal(vault._outIndex.get(a.id).get(b.id), 1);
  assert.equal(vault._inIndex.get(b.id).get(a.id), 1);
  assert.equal(vault.backlinks(b.id, 'b1').length, 1);
  assert.equal(vault.backlinks(b.id, 'b1')[0].nodeId, 'a1');
  assert.equal(vault.graphPairs(a.id, b.id).total, 1);
  assert.equal(vault._pairList().length, 1);
  assert.ok(vault._pairCache, '全库文件对列表应被缓存');
  const cachedPairs = vault._pairList();
  assert.equal(vault._pairList(), cachedPairs, '链接没变化时复用缓存');

  // 改链：a1 → c1（b 的入链与 pairs 缓存都要失效）
  const recA2 = vault.get(a.id);
  recA2.links = { a1: [{ to: `${c.id}:c1` }] };
  vault.save(a.id, { data: recA2.data, links: recA2.links });
  assert.equal(vault._pairCache, null, '写入链接后 pair 缓存应失效');
  assert.equal(vault._inIndex.get(b.id), undefined, '旧的入链索引应被清掉');
  assert.equal(vault.backlinks(b.id, 'b1').length, 0);
  assert.equal(vault.backlinks(c.id, 'c1').length, 1);
  assert.equal(vault.graphPairs(a.id, b.id).total, 0);
  assert.equal(vault.graphPairs(a.id, c.id).total, 1);

  // 删图：链接索引与 pair 缓存清理干净
  vault.delete(c.id);
  assert.equal(vault._inIndex.get(c.id), undefined);
  assert.equal(vault._outIndex.get(a.id), undefined, '唯一的出链指向已删图，出链索引应移除');
  assert.equal(vault.graphPairs(a.id, c.id), null);
  assert.equal(vault.backlinks(c.id, 'c1').length, 0);
});

test('性能：全文检索索引（重启命中不加载正文，保存后只重建改动文件，结果与排序正确）', () => {
  const dir = tmpDir('mindlink-perf-search-');
  const v1 = new Vault(dir);
  const a = seedNodes(v1, '甲 检索', [
    { id: 'a1', topic: '骨骼绑定', note: '骨骼 蒙皮 权重 详解' },
    { id: 'a2', topic: '次级', note: '这里也提到骨骼和动画曲线' },
  ]);
  const b = seedNodes(v1, '乙 检索', [{ id: 'b1', topic: '动画曲线' }]);
  // 首次搜索构建索引（此时可加载正文）
  assert.equal(v1.search('骨骼').length, 2);
  assert.equal(v1.search('动画曲线').length, 2);
  v1.flushIndex();
  const searchIdxPath = path.join(dir, '.neuron-search.json');
  assert.ok(fs.existsSync(searchIdxPath), '应生成 .neuron-search.json');
  // 检索索引不参与备份
  assert.ok(v1.exportBuffer(a.id).length > 0);

  // 重启：全部文件都命中索引 → 搜索不加载任何知识图谱正文
  const v2 = new Vault(dir);
  assert.equal(v2.maps.get(a.id)._loaded, false);
  const hits = v2.search('骨骼');
  assert.equal(hits.length, 2);
  assert.equal(hits[0].field, 'topic', '标题命中排在备注命中之前');
  assert.equal(hits[0].topic, '骨骼绑定');
  assert.match(hits[1].snippet, /骨骼/);
  assert.equal(v2.maps.get(a.id)._loaded, false, '命中索引时搜索不应读取知识图谱正文');
  assert.equal(v2.maps.get(b.id)._loaded, false);

  // 精确无结果 → 宽松兜底（中文按顺序包含：绑…定）
  assert.equal(v2.search('绑定了吗').length, 0);
  assert.equal(v2.maps.get(a.id)._loaded, false);

  // 保存改动：只失效该文件条目，其余文件仍不加载
  const recA = v2.get(a.id);
  recA.data.nodeData.children.push({ id: 'a3', topic: '新增的布料解算' });
  v2.save(a.id, { data: recA.data });
  const hitsNew = v2.search('布料解算');
  assert.equal(hitsNew.length, 1);
  assert.equal(hitsNew[0].topic, '新增的布料解算');
  assert.equal(v2.maps.get(b.id)._loaded, false, '其它文件不应因一次搜索被读正文');

  // 索引缓存命中 + 删除后不残留
  assert.equal(v2.search('骨骼').length, 2);
  v2.delete(b.id);
  assert.equal(v2.search('乙').length, 0);
  assert.equal(v2.search('动画曲线').length, 1);

  // 索引损坏时自动重建，不影响结果
  v2.flushIndex();
  fs.writeFileSync(searchIdxPath, 'not-json');
  const v3 = new Vault(dir);
  assert.equal(v3.search('布料解算').length, 1);
  assert.equal(v3.search('动画曲线').length, 1);
});

test('性能：搜索缓存（命中返回副本不污染缓存，写入后清空失效）', () => {
  const dir = tmpDir('mindlink-perf-cache-');
  const vault = new Vault(dir);
  const a = seedNodes(vault, '缓存', [{ id: 'a1', topic: '原始关键词' }]);

  const first = vault.search('关键词');
  assert.equal(first.length, 1);
  first.push({ hacked: true });
  first[0].topic = '被外部篡改';
  const second = vault.search('关键词');
  assert.equal(second.length, 1, '修改上次返回的数组不应污染缓存');
  assert.equal(second[0].topic, '原始关键词');
  assert.notEqual(first, second, '缓存命中应返回新数组');

  // 写入新节点后缓存失效，能搜到新内容；旧查询结果同步变化
  const rec = vault.get(a.id);
  rec.data.nodeData.children.push({ id: 'a2', topic: '追加关键词' });
  vault.save(a.id, { data: rec.data });
  const after = vault.search('关键词');
  assert.equal(after.length, 2);
  assert.equal(vault._searchCache.has('关键词'), true);
  vault.search('关键词');
  vault.search('关键词');
  assert.equal(vault._searchCache.size, 1, '同一查询缓存不应重复增长');
  for (let i = 0; i < 30; i++) vault.search('无关查询 ' + i);
  assert.ok(vault._searchCache.size <= 24, '搜索缓存按 LRU 上限裁剪');
  assert.equal(vault.search('关键词').length, 2, '被挤出缓存的查询仍可重新搜到');
});

test('性能：HTTP 大 JSON 按需 gzip，小 JSON 不压缩', async () => {
  const dir = tmpDir('mindlink-perf-http-');
  const vault = new Vault(dir);
  const children = Array.from({ length: 380 }, (_, i) => ({ id: `n${i}`, topic: `大图节点 ${i} ` + '内容填充'.repeat(12) }));
  const big = seedNodes(vault, '压缩测试', children);
  const server = createHttpServer(vault);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const plain = await rawGet(`${base}/api/maps/${big.id}`);
    assert.equal(plain.status, 200);
    assert.equal(plain.headers['content-encoding'], undefined);
    assert.ok(plain.body.length > 32768, '测试数据应超过 gzip 阈值');
    const expected = JSON.parse(plain.body.toString('utf8'));
    assert.equal(expected.data.nodeData.children.length, 380);

    const zipped = await rawGet(`${base}/api/maps/${big.id}`, { 'Accept-Encoding': 'gzip' });
    assert.equal(zipped.status, 200);
    assert.equal(zipped.headers['content-encoding'], 'gzip');
    assert.match(String(zipped.headers.vary), /Accept-Encoding/i);
    assert.ok(zipped.body.length < plain.body.length, 'gzip 后体积应更小');
    const unzipped = JSON.parse(zlib.gunzipSync(zipped.body).toString('utf8'));
    assert.deepEqual(unzipped, expected, 'gzip 解压后内容应与原文一致');

    // 小 JSON（/api/health）即使客户端声明支持 gzip 也不压缩
    const small = await rawGet(`${base}/api/health`, { 'Accept-Encoding': 'gzip' });
    assert.equal(small.status, 200);
    assert.equal(small.headers['content-encoding'], undefined);
    assert.equal(JSON.parse(small.body.toString('utf8')).ok, true);
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('性能：静态资源 ETag 协商缓存（未改动返回 304，改动或换 ETag 返回 200）', async () => {
  const dir = tmpDir('mindlink-perf-etag-');
  const vault = new Vault(dir);
  const server = createHttpServer(vault);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const first = await rawGet(`${base}/`);
    assert.equal(first.status, 200);
    const etag = first.headers.etag;
    assert.ok(etag, '静态页面应带 ETag');
    assert.ok(first.body.length > 0);

    const cached = await rawGet(`${base}/`, { 'If-None-Match': etag });
    assert.equal(cached.status, 304);
    assert.equal(cached.body.length, 0);
    assert.equal(cached.headers.etag, etag);

    const mismatch = await rawGet(`${base}/`, { 'If-None-Match': 'W/"stale-tag"' });
    assert.equal(mismatch.status, 200);
    assert.ok(mismatch.body.length > 0);

    // 脚本资源同样带 ETag；Range 请求（视频）仍返回内容而不是 304
    const js = await rawGet(`${base}/static/app.js`);
    assert.equal(js.status, 200);
    assert.ok(js.headers.etag);
    const jsCached = await rawGet(`${base}/static/app.js`, { 'If-None-Match': js.headers.etag });
    assert.equal(jsCached.status, 304);
  } finally {
    await new Promise((r) => server.close(r));
  }
});
