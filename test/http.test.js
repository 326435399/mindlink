import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Vault } from '../server/vault.js';
import { createHttpServer } from '../server/http.js';
import { zipSync, strToU8 } from 'fflate';

async function startServer(prepare = null) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mindlink-http-'));
  if (typeof prepare === 'function') prepare(dir);
  const vault = new Vault(dir);
  const server = createHttpServer(vault);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const base = `http://127.0.0.1:${port}`;
  const stop = () => new Promise((resolve) => server.close(resolve));
  return { base, stop, dir };
}

test('HTTP API：建图/保存/搜索/反链/删除', async () => {
  const { base, stop } = await startServer();
  try {
    const health = await fetch(`${base}/api/health`).then((r) => r.json());
    assert.equal(health.ok, true);

    const created = await fetch(`${base}/api/maps`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: '测试图' }),
    }).then((r) => r.json());
    assert.ok(created.id);
    assert.equal(created.title, '测试图');

    const map = await fetch(`${base}/api/maps/${created.id}`).then((r) => r.json());
    map.data.nodeData.children = [{ id: 'n1', topic: '节点一', note: '用于搜索的词条' }];
    map.links[map.data.nodeData.id] = [{ to: `${created.id}:n1` }];
    const saved = await fetch(`${base}/api/maps/${created.id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: '测试图', data: map.data, links: map.links }),
    }).then((r) => r.json());
    assert.equal(saved.nodeCount, 2);
    assert.equal(saved.resolvedLinks[map.data.nodeData.id][0].label, '节点一');

    const search = await fetch(`${base}/api/search?q=${encodeURIComponent('词条')}`).then((r) => r.json());
    assert.equal(search.results.length, 1);
    assert.equal(search.results[0].nodeId, 'n1');

    const backs = await fetch(`${base}/api/backlinks?mapId=${created.id}&nodeId=n1`).then((r) => r.json());
    assert.equal(backs.backlinks.length, 1);
    assert.equal(backs.backlinks[0].nodeId, map.data.nodeData.id);
    assert.equal(backs.backlinks[0].mapId, created.id);

    // 读静态资源
    const html = await fetch(`${base}/`).then((r) => r.text());
    assert.match(html, /MindLink/);
    const js = await fetch(`${base}/vendor/mind-elixir/MindElixir.js`).then((r) => r.text());
    assert.match(js, /MindElixir|default/);
    const css = await fetch(`${base}/static/app.js`).then((r) => r.text()).catch(() => '');
    // app.js 静态路由必须存在（如还没有会 404，文本为 Not Found）
    assert.notEqual(css.trim(), '');

    const del = await fetch(`${base}/api/maps/${created.id}`, { method: 'DELETE' });
    assert.equal(del.status, 204);
    const after = await fetch(`${base}/api/maps/${created.id}`).then((r) => r.status);
    assert.equal(after, 404);
  } finally {
    await stop();
  }
});

test('HTTP API：上传图片返回尺寸，GET /assets 原样取回', async () => {
  const { base, stop } = await startServer();
  try {
    const png = Buffer.alloc(33);
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(png, 0);
    png.writeUInt32BE(13, 8);
    png.write('IHDR', 12, 'ascii');
    png.writeUInt32BE(800, 16);
    png.writeUInt32BE(400, 20);

    const uploaded = await fetch(`${base}/api/assets`, {
      method: 'POST',
      headers: { 'Content-Type': 'image/png', 'X-File-Name': encodeURIComponent('截图.png') },
      body: png,
    }).then((r) => r.json());
    assert.match(uploaded.url, /^\/assets\/[a-f0-9]{20}\.png$/);
    assert.equal(uploaded.width, 280);
    assert.equal(uploaded.height, 140);
    assert.equal(uploaded.naturalWidth, 800);

    const got = await fetch(`${base}${uploaded.url}`);
    assert.equal(got.status, 200);
    assert.equal(got.headers.get('content-type'), 'image/png');
    assert.deepEqual(Buffer.from(await got.arrayBuffer()), png);

    const bad = await fetch(`${base}/api/assets`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/zip', 'X-File-Name': 'a.zip' },
      body: 'hello',
    });
    assert.equal(bad.status, 400);

    const traversal = await fetch(`${base}/assets/..%2F..%2Fpackage.json`);
    assert.equal(traversal.status, 404);
  } finally {
    await stop();
  }
});

test('HTTP API：文档上传预览、视频 Range 请求', async () => {
  const { base, stop } = await startServer();
  try {
    const md = await fetch(`${base}/api/assets`, {
      method: 'POST',
      headers: { 'Content-Type': 'text/markdown', 'X-File-Name': encodeURIComponent('学习笔记.md') },
      body: '# 学习笔记\n\n正文内容',
    }).then((r) => r.json());
    assert.equal(md.kind, 'document');
    assert.equal(md.docKind, 'markdown');

    const preview = await fetch(`${base}/api/asset-preview?file=${encodeURIComponent(md.fileName)}`).then((r) => r.json());
    assert.equal(preview.kind, 'html');
    assert.match(preview.html, /学习笔记/);

    const missing = await fetch(`${base}/api/asset-preview?file=nope.md`);
    assert.equal(missing.status, 404);

    const videoBytes = Buffer.from('0123456789abcdefghij'); // 20 bytes
    const video = await fetch(`${base}/api/assets`, {
      method: 'POST',
      headers: { 'Content-Type': 'video/mp4', 'X-File-Name': 'clip.mp4' },
      body: videoBytes,
    }).then((r) => r.json());
    assert.equal(video.kind, 'video');

    const whole = await fetch(`${base}${video.url}`);
    assert.equal(whole.status, 200);
    assert.equal(whole.headers.get('accept-ranges'), 'bytes');
    assert.equal((await whole.text()), videoBytes.toString());

    const part = await fetch(`${base}${video.url}`, { headers: { Range: 'bytes=2-5' } });
    assert.equal(part.status, 206);
    assert.equal(part.headers.get('content-range'), 'bytes 2-5/20');
    assert.equal(await part.text(), '2345');
  } finally {
    await stop();
  }
});

test('HTTP API：路径穿越防护', async () => {
  const { base, stop } = await startServer();
  try {
    const res = await fetch(`${base}/static/../package.json`);
    assert.equal(res.status, 404);
  } finally {
    await stop();
  }
});

test('HTTP API：整库备份导出与恢复接口', async () => {
  const { base, stop } = await startServer();
  const other = await startServer();
  try {
    const created = await fetch(`${base}/api/maps`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: '备份测试图' }),
    }).then((r) => r.json());
    const map = await fetch(`${base}/api/maps/${created.id}`).then((r) => r.json());
    map.data.nodeData.children = [{ id: 'n1', topic: '待搬运节点', media: [{ kind: 'pdf', url: '/assets/abc.pdf', name: 'a.pdf' }] }];
    await fetch(`${base}/api/maps/${created.id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ data: map.data, links: {} }),
    });

    const exported = await fetch(`${base}/api/export`);
    assert.equal(exported.status, 200);
    assert.match(exported.headers.get('content-disposition') || '', /mindlink-backup-.*\.mlpack/);
    const zipBuf = Buffer.from(await exported.arrayBuffer());

    const restoredRes = await fetch(`${other.base}/api/import/backup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: zipBuf,
    });
    assert.equal(restoredRes.status, 201);
    const restored = await restoredRes.json();
    assert.equal(restored.restored, 1);
    assert.equal(restored.maps[0].id, created.id);
    const got = await fetch(`${other.base}/api/maps/${created.id}`).then((r) => r.json());
    assert.equal(got.title, '备份测试图');
    assert.equal(got.data.nodeData.children[0].topic, '待搬运节点');
    assert.equal(got.data.nodeData.children[0].media[0].kind, 'pdf');

    const bad = await fetch(`${other.base}/api/import/backup`, { method: 'POST', body: Buffer.from('junk') });
    assert.equal(bad.status, 400);
  } finally {
    await stop();
    await other.stop();
  }
});

test('HTTP API：POST /api/links 在两个节点间建立知识链接', async () => {
  const { base, stop } = await startServer();
  try {
    const a = await fetch(`${base}/api/maps`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: '源图' }),
    }).then((r) => r.json());
    const b = await fetch(`${base}/api/maps`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: '目标图' }),
    }).then((r) => r.json());
    const ma = await fetch(`${base}/api/maps/${a.id}`).then((r) => r.json());
    ma.data.nodeData.children = [{ id: 's1', topic: '起点' }];
    await fetch(`${base}/api/maps/${a.id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ data: ma.data, links: {} }),
    });
    const mb = await fetch(`${base}/api/maps/${b.id}`).then((r) => r.json());
    mb.data.nodeData.children = [{ id: 't1', topic: '目标' }];
    await fetch(`${base}/api/maps/${b.id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ data: mb.data, links: {} }),
    });

    const post = (body) => fetch(`${base}/api/links`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const createdRes = await post({ from: { mapId: a.id, nodeId: 's1' }, to: { mapId: b.id, nodeId: 't1' } });
    assert.equal(createdRes.status, 201);
    const created = await createdRes.json();
    assert.equal(created.created, true);
    assert.deepEqual(created.from, { mapId: a.id, nodeId: 's1' });

    const got = await fetch(`${base}/api/maps/${a.id}`).then((r) => r.json());
    assert.deepEqual(got.links.s1, [{ to: `${b.id}:t1` }]);
    assert.equal(got.resolvedLinks.s1[0].label, '目标');
    // 双向：目标节点所在记录也立刻有回指链接，且 resolvedLinks 能解析
    const gotB = await fetch(`${base}/api/maps/${b.id}`).then((r) => r.json());
    assert.deepEqual(gotB.links.t1, [{ to: `${a.id}:s1` }]);
    assert.equal(gotB.resolvedLinks.t1[0].label, '起点');
    assert.equal(created.changedMaps.length, 2);
    const backs = await fetch(`${base}/api/backlinks?mapId=${b.id}&nodeId=t1`).then((r) => r.json());
    assert.equal(backs.backlinks[0].nodeId, 's1');
    const backsA = await fetch(`${base}/api/backlinks?mapId=${a.id}&nodeId=s1`).then((r) => r.json());
    assert.equal(backsA.backlinks[0].nodeId, 't1');
    const graph = await fetch(`${base}/api/graph`).then((r) => r.json());
    const linkEdges = graph.links.filter((e) => e.kind === 'link');
    assert.equal(linkEdges.length, 1);
    assert.equal(linkEdges[0].bidirectional, true);
    // 边的 source / target 方向由两端随机地图 ID 归一化决定，这里只断言两端集合，避免随机 ID 抖动
    assert.deepEqual([linkEdges[0].source, linkEdges[0].target].sort(), [`${a.id}:s1`, `${b.id}:t1`].sort());

    // 再建同一条：200 且不重复（两边都仍只有一条）
    const dupRes = await post({ from: { mapId: a.id, nodeId: 's1' }, to: { mapId: b.id, nodeId: 't1' } });
    assert.equal(dupRes.status, 200);
    assert.equal((await dupRes.json()).created, false);
    assert.equal((await fetch(`${base}/api/maps/${a.id}`).then((r) => r.json())).links.s1.length, 1);
    assert.equal((await fetch(`${base}/api/maps/${b.id}`).then((r) => r.json())).links.t1.length, 1);

    // 移除双向链接：两边出链一起消失，graph 不再有这条知识边
    const rm = await fetch(`${base}/api/links/remove`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: { mapId: b.id, nodeId: 't1' }, to: { mapId: a.id, nodeId: 's1' } }),
    });
    assert.equal(rm.status, 200);
    const rmBody = await rm.json();
    assert.equal(rmBody.removed, true);
    assert.equal((await fetch(`${base}/api/maps/${a.id}`).then((r) => r.json())).links.s1, undefined);
    assert.equal((await fetch(`${base}/api/maps/${b.id}`).then((r) => r.json())).links.t1, undefined);
    const graph2 = await fetch(`${base}/api/graph`).then((r) => r.json());
    assert.equal(graph2.links.some((e) => e.kind === 'link'), false);
    // 再移除一次：200 removed=false；缺参数 400
    const rmAgain = await fetch(`${base}/api/links/remove`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: { mapId: b.id, nodeId: 't1' }, to: { mapId: a.id, nodeId: 's1' } }),
    });
    assert.equal(rmAgain.status, 200);
    assert.equal((await rmAgain.json()).removed, false);
    const rmBad = await fetch(`${base}/api/links/remove`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: { mapId: a.id } }),
    });
    assert.equal(rmBad.status, 400);

    // 自链 400；缺节点 404；缺参数 400
    assert.equal((await post({ from: { mapId: a.id, nodeId: 's1' }, to: { mapId: a.id, nodeId: 's1' } })).status, 400);
    assert.equal((await post({ from: { mapId: a.id, nodeId: 's1' }, to: { mapId: b.id, nodeId: 'nope' } })).status, 404);
    assert.equal((await post({ from: { mapId: a.id }, to: { mapId: b.id, nodeId: 't1' } })).status, 400);
  } finally {
    await stop();
  }
});

test('HTTP API：只传 title 重命名，不丢节点与链接', async () => {
  const { base, stop } = await startServer();
  try {
    const a = await fetch(`${base}/api/maps`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: '旧名字' }),
    }).then((r) => r.json());
    const b = await fetch(`${base}/api/maps`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: '目标图' }),
    }).then((r) => r.json());
    const ma = await fetch(`${base}/api/maps/${a.id}`).then((r) => r.json());
    const mb = await fetch(`${base}/api/maps/${b.id}`).then((r) => r.json());
    const bRootId = mb.data.nodeData.id;
    ma.data.nodeData.children = [{ id: 's1', topic: '起点' }, { id: 's2', topic: '第二点' }];
    ma.links.s1 = [{ to: `${b.id}:${bRootId}` }];
    await fetch(`${base}/api/maps/${a.id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ data: ma.data, links: ma.links }),
    });

    const renamed = await fetch(`${base}/api/maps/${a.id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: '  新名字  ' }),
    }).then((r) => r.json());
    assert.equal(renamed.title, '新名字');
    assert.equal(renamed.nodeCount, 3);
    assert.deepEqual(renamed.links.s1, [{ to: `${b.id}:${bRootId}` }]);
    assert.equal(renamed.resolvedLinks.s1[0].label, '目标图');
    assert.equal(renamed.data.nodeData.children[1].topic, '第二点');

    // 只改标题的空/首尾空格；空字符串不覆盖原标题
    const keep = await fetch(`${base}/api/maps/${a.id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: '   ' }),
    }).then((r) => r.json());
    assert.equal(keep.title, '新名字');

    // 列表接口拿到新名字
    const list = await fetch(`${base}/api/maps`).then((r) => r.json());
    assert.equal(list.maps.find((m) => m.id === a.id).title, '新名字');
  } finally {
    await stop();
  }
});

test('HTTP API：导入 .xmind 用上传文件名命名（X-MindLink-Filename），不带文件名时用根主题', async () => {
  const { base, stop } = await startServer();
  try {
    const sheets = [{ id: 's1', title: '画布 1', rootTopic: { id: 'r', title: '根主题', children: { attached: [{ id: 'c1', title: '子节点' }] } } }];
    const zipBuf = Buffer.from(zipSync({ 'content.json': strToU8(JSON.stringify(sheets)) }));
    const res = await fetch(`${base}/api/import/xmind`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream', 'X-MindLink-Filename': encodeURIComponent('冒险岛地图.xmind') },
      body: zipBuf,
    });
    assert.equal(res.status, 201);
    const data = await res.json();
    assert.equal(data.created[0].title, '冒险岛地图');
    const map = await fetch(`${base}/api/maps/${data.created[0].id}`).then((r) => r.json());
    assert.equal(map.title, '冒险岛地图');
    assert.equal(map.data.nodeData.children[0].topic, '子节点');

    // 不带文件名（旧调用 / 其它客户端）：画布名是默认「画布 1」时退回根主题
    const res2 = await fetch(`${base}/api/import/xmind`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: zipBuf,
    });
    const data2 = await res2.json();
    assert.equal(data2.created[0].title, '根主题');
  } finally {
    await stop();
  }
});

test('HTTP API：导入 .xmind 响应带图片明细（缺失 / 失败不再静默）', async () => {
  const { base, stop } = await startServer();
  try {
    const sheets = [
      {
        id: 's1',
        title: '带缺失图片',
        rootTopic: {
          id: 'r',
          title: '根',
          children: { attached: [{ id: 'c1', title: '有图节点', image: { src: 'xap:resources/ghost.png' } }] },
        },
      },
    ];
    const zipBuf = Buffer.from(zipSync({ 'content.json': strToU8(JSON.stringify(sheets)) }));
    const res = await fetch(`${base}/api/import/xmind`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: zipBuf,
    });
    assert.equal(res.status, 201);
    const data = await res.json();
    assert.equal(data.created.length, 1);
    assert.equal(data.images.total, 1);
    assert.equal(data.images.imported, 0);
    assert.deepEqual(data.images.missing, ['ghost.png']);
    assert.deepEqual(data.images.failed, []);
    // 没有图片的 .xmind 也返回同样形状的明细
    const plain = Buffer.from(zipSync({ 'content.json': strToU8(JSON.stringify([{ id: 's2', title: '无图', rootTopic: { id: 'r2', title: '根2' } }])) }));
    const res2 = await fetch(`${base}/api/import/xmind`, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: plain });
    const data2 = await res2.json();
    assert.deepEqual(data2.images, { total: 0, imported: 0, missing: [], failed: [] });
  } finally {
    await stop();
  }
});

test('HTTP API：单文件另存（.lcyx）、重新打开、库文件夹信息与定位接口', async () => {
  const { base, stop } = await startServer();
  const other = await startServer();
  const prevNoReveal = process.env.MINDLINK_NO_REVEAL;
  process.env.MINDLINK_NO_REVEAL = '1';
  try {
    const created = await fetch(`${base}/api/maps`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: '冒险岛: 存档/测试?' }),
    }).then((r) => r.json());
    // 先上传一张真实小图作为附件（导出 .lcyx 时一并打包）
    const png = Buffer.alloc(33);
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(png, 0);
    png.writeUInt32BE(13, 8);
    png.write('IHDR', 12, 'ascii');
    png.writeUInt32BE(800, 16);
    png.writeUInt32BE(400, 20);
    const uploaded = await fetch(`${base}/api/assets`, {
      method: 'POST',
      headers: { 'Content-Type': 'image/png', 'X-File-Name': encodeURIComponent('截图.png') },
      body: png,
    }).then((r) => r.json());
    const map = await fetch(`${base}/api/maps/${created.id}`).then((r) => r.json());
    map.data.nodeData.children = [{ id: 'n1', topic: '带图片的节点', image: { url: uploaded.url, width: 280, height: 140 } }];
    await fetch(`${base}/api/maps/${created.id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ data: map.data, links: {} }),
    });

    // 单图导出：一个自包含的 .lcyx 文件（Content-Disposition 用文件名，非法字符被替换）
    const exported = await fetch(`${base}/api/export?mapId=${created.id}`);
    assert.equal(exported.status, 200);
    const cd = exported.headers.get('content-disposition') || '';
    assert.match(cd, /filename="neuron-m_[\w-]+\.lcyx"/);
    assert.match(cd, new RegExp("filename\\*=UTF-8''" + encodeURIComponent('冒险岛 存档 测试.lcyx')));

    // 用「打开」把 .lcyx 载入另一个库：标题、节点、附件都回来
    const fileBuf = Buffer.from(await exported.arrayBuffer());
    const opened = await fetch(`${other.base}/api/import/backup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream', 'X-MindLink-Filename': encodeURIComponent('冒险岛 存档 测试.lcyx') },
      body: fileBuf,
    });
    assert.equal(opened.status, 201);
    const got = await opened.json();
    assert.equal(got.restored, 1);
    assert.equal(got.maps[0].title, '冒险岛: 存档/测试?');
    const back = await fetch(`${other.base}/api/maps/${created.id}`).then((r) => r.json());
    assert.equal(back.data.nodeData.children[0].topic, '带图片的节点');
    const asset = await fetch(`${other.base}${uploaded.url}`);
    assert.equal(asset.status, 200);
    assert.equal(asset.headers.get('content-type'), 'image/png');

    // 桌面版路径：导出写到指定 .lcyx 路径，再按路径打开（不经过浏览器下载 / 文件上传）
    const lcyxPath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'mindlink-lcyx-')), '冒险岛 存档 测试');
    const exportedTo = await fetch(`${base}/api/export/to`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mapId: created.id, path: lcyxPath }),
    });
    assert.equal(exportedTo.status, 200);
    const toBody = await exportedTo.json();
    assert.equal(toBody.path, lcyxPath + '.lcyx');
    assert.ok(fs.existsSync(lcyxPath + '.lcyx'));
    const third = await startServer();
    try {
      const openedByPath = await fetch(`${third.base}/api/import/backup/path`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: lcyxPath + '.lcyx' }),
      });
      assert.equal(openedByPath.status, 201);
      const byPath = await openedByPath.json();
      assert.equal(byPath.restored, 1);
      assert.equal(byPath.name, '冒险岛 存档 测试.lcyx');
      assert.equal(byPath.maps[0].title, '冒险岛: 存档/测试?');
      const backPath = await fetch(`${third.base}/api/maps/${created.id}`).then((r) => r.json());
      assert.equal(backPath.data.nodeData.children[0].topic, '带图片的节点');
    } finally {
      await third.stop();
    }

    // 库文件夹信息 + 在文件管理器中定位（测试里禁用真正弹窗，只校验返回的路径）
    const info = await fetch(`${base}/api/vault-info`).then((r) => r.json());
    assert.ok(info.dir && info.count === 1);
    const reveal = await fetch(`${base}/api/reveal`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mapId: created.id }),
    }).then((r) => r.json());
    assert.equal(reveal.ok, true);
    assert.equal(reveal.opened, false);
    assert.equal(reveal.file, path.join(info.dir, got.maps[0].fileName));
    assert.ok(fs.existsSync(reveal.file));
    const revealMissing = await fetch(`${base}/api/reveal`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mapId: 'm_nope' }),
    });
    assert.equal(revealMissing.status, 404);
  } finally {
    if (prevNoReveal === undefined) delete process.env.MINDLINK_NO_REVEAL;
    else process.env.MINDLINK_NO_REVEAL = prevNoReveal;
    await stop();
    await other.stop();
  }
});

test('HTTP API：导出到指定路径走原子写（rename 短暂 EPERM 自动重试；持续失败返回 500 且保留旧文件、不残留临时文件）', async () => {
  const { base, stop } = await startServer();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mindlink-export-atomic-'));
  const origRename = fs.renameSync;
  try {
    const created = await fetch(`${base}/api/maps`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: '导出原子写测试' }),
    }).then((r) => r.json());
    const target = path.join(dir, '导出测试.lcyx');
    const doExport = () => fetch(`${base}/api/export/to`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mapId: created.id, path: target }),
    });
    // 1) 首次导出正常落盘
    const first = await doExport();
    assert.equal(first.status, 200);
    const goodSize = fs.statSync(target).size;
    assert.ok(goodSize > 100, '导出文件过小：' + goodSize);
    // 2) 目标已存在：前两次 rename 抛 EPERM（模拟杀毒 / 同步盘短暂占用）→ 退避重试后成功覆盖
    let failRenames = 2;
    fs.renameSync = function patchedRename(src, dest) {
      if (dest === target && failRenames > 0) {
        failRenames -= 1;
        const err = new Error('EPERM: operation not permitted, rename');
        err.code = 'EPERM';
        throw err;
      }
      return origRename.call(fs, src, dest);
    };
    const second = await doExport();
    assert.equal(second.status, 200, '短暂占用应重试成功：' + second.status);
    assert.equal(failRenames, 0, '未走重试逻辑');
    assert.ok(fs.statSync(target).size > 100 && fs.readFileSync(target)[0] === 0x50 && fs.readFileSync(target)[1] === 0x4b, '重试后导出文件不是合法 .lcyx（应为 zip）');
    assert.deepEqual(fs.readdirSync(dir).filter((f) => f.includes('.tmp-')), []);
    // 3) 持续 EBUSY：重试耗尽 → 500、旧文件内容保持完整、不残留临时文件
    const before = fs.readFileSync(target);
    let busyAttempts = 0;
    fs.renameSync = function busyRename(src, dest) {
      if (dest === target) {
        busyAttempts += 1;
        const err = new Error('EBUSY: resource busy or locked, rename');
        err.code = 'EBUSY';
        throw err;
      }
      return origRename.call(fs, src, dest);
    };
    const third = await doExport();
    assert.equal(third.status, 500, '持续占用应返回 500：' + third.status);
    const body3 = await third.json();
    assert(/导出失败/.test(body3.error || '') && /EBUSY/.test(body3.error || ''), '错误信息不明确：' + body3.error);
    assert.equal(busyAttempts, 5, '应 1 次原始尝试 + 4 次重试，实际 ' + busyAttempts);
    assert.ok(before.equals(fs.readFileSync(target)), '导出失败不应改动已存在的旧文件');
    assert.deepEqual(fs.readdirSync(dir).filter((f) => f.includes('.tmp-')), []);
  } finally {
    fs.renameSync = origRename;
    await stop();
  }
});

test('HTTP API：/api/open 用系统默认程序打开附件（只接受 /assets/…，测试中不真正拉起进程）', async () => {
  const { base, stop } = await startServer();
  const prev = process.env.MINDLINK_NO_OPEN;
  process.env.MINDLINK_NO_OPEN = '1';
  try {
    const png = Buffer.alloc(33);
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(png, 0);
    png.writeUInt32BE(13, 8);
    png.write('IHDR', 12, 'ascii');
    png.writeUInt32BE(64, 16);
    png.writeUInt32BE(32, 20);
    const uploaded = await fetch(`${base}/api/assets`, {
      method: 'POST',
      headers: { 'Content-Type': 'image/png', 'X-File-Name': encodeURIComponent('图片.png') },
      body: png,
    }).then((r) => r.json());
    assert.match(uploaded.url, /^\/assets\/[a-f0-9]{20}\.png$/);

    const opened = await fetch(`${base}/api/open`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: uploaded.url }),
    });
    assert.equal(opened.status, 200);
    const data = await opened.json();
    assert.equal(data.ok, true);
    assert.equal(data.opened, false); // 测试环境禁止真正弹窗
    assert.equal(data.file, uploaded.url.split('/').pop());

    // 带查询串也能识别
    const withQuery = await fetch(`${base}/api/open`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: uploaded.url + '?t=1' }),
    }).then((r) => r.json());
    assert.equal(withQuery.ok, true);

    // 只允许库里附件，任意路径 / 外部 URL 一律拒绝
    for (const bad of ['/api/health', 'C:/Windows/win.ini', '../../secret', 'https://example.com/a.png', '/assets/../server.js']) {
      const res = await fetch(`${base}/api/open`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: bad }),
      });
      assert.equal(res.status, 400, '应拒绝 ' + bad);
    }

    // 格式合法但不存在的附件 → 404
    const missing = await fetch(`${base}/api/open`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: '/assets/0123456789abcdef0123.png' }),
    });
    assert.equal(missing.status, 404);
  } finally {
    if (prev === undefined) delete process.env.MINDLINK_NO_OPEN;
    else process.env.MINDLINK_NO_OPEN = prev;
    await stop();
  }
});

test('HTTP API：附件定位 /api/reveal、/api/asset-path 与独立播放页 /player', async () => {
  const { base, stop } = await startServer();
  const prev = process.env.MINDLINK_NO_REVEAL;
  process.env.MINDLINK_NO_REVEAL = '1';
  try {
    const png = Buffer.alloc(33);
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(png, 0);
    png.writeUInt32BE(13, 8);
    png.write('IHDR', 12, 'ascii');
    png.writeUInt32BE(64, 16);
    png.writeUInt32BE(32, 20);
    const up = await fetch(`${base}/api/assets`, {
      method: 'POST',
      headers: { 'Content-Type': 'image/png', 'X-File-Name': encodeURIComponent('定位测试.png') },
      body: png,
    }).then((r) => r.json());

    // 定位附件：打开 assets 文件夹并选中该文件（测试中不真正弹窗）
    const rev = await fetch(`${base}/api/reveal`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: up.url }),
    });
    assert.equal(rev.status, 200);
    const revData = await rev.json();
    assert.equal(revData.ok, true);
    assert.equal(revData.opened, false);
    assert.equal(revData.file, path.join(revData.dir, up.url.split('/').pop()));
    assert.ok(fs.existsSync(revData.file));

    // 附件绝对路径（复制文件路径）
    const info = await fetch(`${base}/api/asset-path?url=${encodeURIComponent(up.url)}`).then((r) => r.json());
    assert.equal(info.ok, true);
    assert.equal(info.path, revData.file);
    assert.equal(info.dir, revData.dir);
    assert.equal(info.name, up.url.split('/').pop());
    const infoQuery = await fetch(`${base}/api/asset-path?url=${encodeURIComponent(up.url + '?t=1')}`).then((r) => r.json());
    assert.equal(infoQuery.path, revData.file);

    // 只接受库里的附件
    for (const bad of ['/api/health', 'C:/Windows/win.ini', '../secret']) {
      const r1 = await fetch(`${base}/api/reveal`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ url: bad }),
      });
      assert.equal(r1.status, 400, 'reveal 应拒绝 ' + bad);
      const r2 = await fetch(`${base}/api/asset-path?url=${encodeURIComponent(bad)}`);
      assert.equal(r2.status, 400, 'asset-path 应拒绝 ' + bad);
    }
    const missing = await fetch(`${base}/api/asset-path?url=${encodeURIComponent('/assets/0123456789abcdef0123.png')}`);
    assert.equal(missing.status, 404);
    const missingRev = await fetch(`${base}/api/reveal`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ url: '/assets/0123456789abcdef0123.png' }),
    });
    assert.equal(missingRev.status, 404);

    // 独立播放页
    const player = await fetch(`${base}/player`);
    assert.equal(player.status, 200);
    assert.match(player.headers.get('content-type') || '', /text\/html/);
    const html = await player.text();
    assert.ok(html.includes('Neuron 播放器'));
    assert.ok(html.includes('ptitle'));
    assert.ok(html.includes('requestPictureInPicture') === false);
  } finally {
    if (prev === undefined) delete process.env.MINDLINK_NO_REVEAL;
    else process.env.MINDLINK_NO_REVEAL = prev;
    await stop();
  }
});

test('HTTP API：分类文件夹的增删改、移动知识图谱、列表与 404/409 语义', async () => {
  const { base, stop } = await startServer();
  try {
    const mk = (path) => fetch(`${base}/api/folders`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path }),
    });
    const created = await mk('5_学习文件/1_code');
    assert.equal(created.status, 201);
    assert.equal((await created.json()).folder, '5_学习文件/1_code');
    assert.equal((await mk('5_学习文件/1_code')).status, 200);
    assert.equal((await mk('')).status, 400);

    let list = await fetch(`${base}/api/folders`).then((r) => r.json());
    assert.deepEqual(list.folders, ['5_学习文件', '5_学习文件/1_code']);

    const map = await fetch(`${base}/api/maps`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: '带分类的新图', folder: '5_学习文件/1_code' }),
    }).then((r) => r.json());
    assert.equal(map.folder, '5_学习文件/1_code');

    const mapsRes = await fetch(`${base}/api/maps`).then((r) => r.json());
    assert.equal(mapsRes.maps.find((m) => m.id === map.id).folder, '5_学习文件/1_code');
    assert.ok(mapsRes.folders.includes('5_学习文件'));

    const moved = await fetch(`${base}/api/maps/${map.id}/move`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ folder: '新目录/子目录' }),
    }).then((r) => r.json());
    assert.equal(moved.folder, '新目录/子目录');

    const renamed = await fetch(`${base}/api/folders`, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ from: '新目录', to: '旧目录' }),
    }).then((r) => r.json());
    assert.equal(renamed.maps, 1);
    assert.equal((await fetch(`${base}/api/maps/${map.id}`).then((r) => r.json())).folder, '旧目录/子目录');

    const delNonEmpty = await fetch(`${base}/api/folders?path=${encodeURIComponent('旧目录')}`, { method: 'DELETE' });
    assert.equal(delNonEmpty.status, 409);
    const delLeaf = await fetch(`${base}/api/folders?path=${encodeURIComponent('旧目录/子目录')}`, { method: 'DELETE' });
    assert.equal(delLeaf.status, 409);
    // 移回根目录后可删除空文件夹
    await fetch(`${base}/api/maps/${map.id}/move`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ folder: '' }),
    });
    assert.equal((await fetch(`${base}/api/folders?path=${encodeURIComponent('旧目录/子目录')}`, { method: 'DELETE' })).status, 200);
    assert.equal((await fetch(`${base}/api/folders?path=${encodeURIComponent('旧目录')}`, { method: 'DELETE' })).status, 200);
    assert.equal((await fetch(`${base}/api/folders?path=${encodeURIComponent('不存在')}`, { method: 'DELETE' })).status, 404);
    assert.equal((await fetch(`${base}/api/maps/${map.id}/move`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ folder: '5_学习文件' }),
    })).status, 200);
    assert.equal((await fetch(`${base}/api/maps/nope/move`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ folder: '' }),
    })).status, 404);
  } finally {
    await stop();
  }
});

test('HTTP API：回收站 /api/trash 列表与 /api/trash/restore 恢复（400 / 404 / 409 语义）', async () => {
  const { base, stop } = await startServer();
  try {
    const created = await fetch(`${base}/api/maps`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ title: '回收站接口测试' }),
    }).then((r) => r.json());
    assert.deepEqual((await fetch(`${base}/api/trash`).then((r) => r.json())).items, []);

    const del = await fetch(`${base}/api/maps/${created.id}`, { method: 'DELETE' });
    assert.equal(del.status, 204);
    const list = await fetch(`${base}/api/trash`).then((r) => r.json());
    assert.equal(list.items.length, 1);
    assert.equal(list.items[0].title, '回收站接口测试');
    assert.ok(list.dir.endsWith('.trash'));

    // 非法 / 不存在的条目
    const bad = await fetch(`${base}/api/trash/restore`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ entry: '../x.mind.json' }),
    });
    assert.equal(bad.status, 400);
    const missing = await fetch(`${base}/api/trash/restore`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ entry: '9999999999999-nope.mind.json' }),
    });
    assert.equal(missing.status, 404);
    assert.equal((await fetch(`${base}/api/trash`, { method: 'POST' })).status, 405);

    // 正常恢复：回到库并可 GET 到
    const restored = await fetch(`${base}/api/trash/restore`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ entry: list.items[0].entry }),
    }).then((r) => r.json());
    assert.equal(restored.restored, true);
    assert.equal(restored.map.id, created.id);
    assert.equal((await fetch(`${base}/api/maps/${created.id}`)).status, 200);
    assert.equal((await fetch(`${base}/api/trash`).then((r) => r.json())).items.length, 0);

    // 同一条目恢复两次：第二次 404（不在回收站里了）
    const twice = await fetch(`${base}/api/trash/restore`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ entry: list.items[0].entry }),
    });
    assert.equal(twice.status, 404);
  } finally {
    await stop();
  }
});

test('HTTP API：DELETE 移入回收站失败返回 500（非 400）且知识图谱仍在库中', async () => {
  const { dir, base, stop } = await startServer();
  try {
    const created = await fetch(`${base}/api/maps`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ title: '删除失败测试' }),
    }).then((r) => r.json());
    // 让 vault/.trash 成为普通文件，制造移入回收站失败
    fs.writeFileSync(path.join(dir, '.trash'), 'not a dir');
    const res = await fetch(`${base}/api/maps/${created.id}`, { method: 'DELETE' });
    assert.equal(res.status, 500);
    const body = await res.json();
    assert.match(body.error, /移入回收站失败/);
    assert.equal((await fetch(`${base}/api/maps/${created.id}`)).status, 200, '删除失败后知识图谱应仍可读取');
    const list = await fetch(`${base}/api/maps`).then((r) => r.json());
    assert.ok(list.maps.some((m) => m.id === created.id), '删除失败后知识图谱应仍在列表里');
  } finally {
    await stop();
  }
});

test('HTTP API：/api/health 暴露损坏的 .mind.json（corruptCount / corrupt），不进知识图谱列表', async () => {
  const { dir, base, stop } = await startServer((d) => {
    fs.writeFileSync(path.join(d, '损坏样例-aaaa.mind.json'), '{ 这不是合法 JSON');
  });
  try {
    const h = await fetch(`${base}/api/health`).then((r) => r.json());
    assert.equal(h.ok, true);
    assert.equal(h.corruptCount, 1);
    assert.equal(h.corrupt.length, 1);
    assert.equal(h.corrupt[0].file, '损坏样例-aaaa.mind.json');
    assert.ok(typeof h.corrupt[0].error === 'string' && h.corrupt[0].error.length > 0, 'corrupt 条目应带解析错误信息');
    assert.equal(h.maps, 0, '损坏文件不应进入知识图谱列表');
    const list = await fetch(`${base}/api/maps`).then((r) => r.json());
    assert.equal(list.maps.length, 0, '损坏文件不应出现在 /api/maps');

    // 修复文件后重新加载（新实例读同一目录）：不再报损坏，知识图谱正常进列表
    fs.writeFileSync(path.join(dir, '损坏样例-aaaa.mind.json'), JSON.stringify({
      version: 1, id: 'm_fix0001', title: '修好的图', data: { nodeData: { id: 'r1', topic: '根' }, direction: 1 }, links: {},
    }));
    const v = new Vault(dir);
    assert.equal(v.corruptFiles.length, 0);
    assert.ok(v.maps.has('m_fix0001'));
  } finally {
    await stop();
  }
});

test('HTTP API：保存时磁盘写失败返回 500（非 400）、内存与磁盘都保持旧版本、无临时文件残留，恢复后可再保存', async () => {
  const { dir, base, stop } = await startServer();
  const origRename = fs.renameSync;
  try {
    const created = await fetch(`${base}/api/maps`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ title: '保存失败测试' }),
    }).then((r) => r.json());
    const filePath = path.join(dir, created.fileName);
    const before = fs.readFileSync(filePath, 'utf8');
    const initial = await fetch(`${base}/api/maps/${created.id}`).then((r) => r.json());
    // 模拟 Windows 上目标文件一直被占用：rename 抛 EBUSY（服务端重试耗尽后失败）
    fs.renameSync = (from, to) => {
      if (String(to) === filePath) {
        const err = new Error('EBUSY: resource busy, rename');
        err.code = 'EBUSY';
        throw err;
      }
      return origRename(from, to);
    };
    const putNew = () => fetch(`${base}/api/maps/${created.id}`, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: '保存失败测试-新标题', data: { nodeData: { id: 'r2', topic: '新根', children: [{ id: 'c2', topic: '子' }] }, direction: 1 }, links: {} }),
    });
    const res = await putNew();
    assert.equal(res.status, 500, '磁盘写失败应返回 500 而非 400（前端据此自动重试）');
    const body = await res.json();
    assert.match(body.error, /EBUSY/);
    assert.equal(fs.readFileSync(filePath, 'utf8'), before, '写失败后磁盘旧文件必须保持完整');
    assert.deepEqual(fs.readdirSync(dir).filter((n) => n.includes('.tmp-')), [], '写失败后不应残留临时文件');
    // 内存状态同样保持旧版本（不与磁盘分裂）
    const afterFail = await fetch(`${base}/api/maps/${created.id}`).then((r) => r.json());
    assert.equal(afterFail.title, '保存失败测试');
    assert.equal(afterFail.data.nodeData.id, initial.data.nodeData.id);
    assert.equal(afterFail.data.nodeData.topic, '保存失败测试');
    // 占用解除后可正常保存
    fs.renameSync = origRename;
    const ok = await putNew();
    assert.equal(ok.status, 200);
    const saved = await ok.json();
    assert.equal(saved.title, '保存失败测试-新标题');
    assert.equal(saved.data.nodeData.topic, '新根');
    const reloaded = new Vault(dir).get(created.id);
    assert.equal(reloaded.title, '保存失败测试-新标题');
    assert.equal(reloaded.data.nodeData.topic, '新根');
  } finally {
    fs.renameSync = origRename;
    await stop();
  }
});
