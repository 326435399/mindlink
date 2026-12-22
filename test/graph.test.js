import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Vault } from '../server/vault.js';
import { createHttpServer } from '../server/http.js';

function tempVault() {
  return new Vault(fs.mkdtempSync(path.join(os.tmpdir(), 'mindlink-graph-')));
}

function seedNetwork(vault) {
  const a = vault.create('甲 Neuron');
  const b = vault.create('乙 Neuron');
  const ma = vault.get(a.id);
  ma.data.nodeData.topic = '甲 Neuron';
  ma.data.nodeData.children = [
    { id: 'a1', topic: '起点', note: '一条备注', tags: ['动画', { text: '绑定' }], children: [{ id: 'a1a', topic: '子节点' }] },
    { id: 'a2', topic: '终点→目标' },
    { id: 'a3' },
  ];
  const mb = vault.get(b.id);
  mb.data.nodeData.topic = '乙 Neuron';
  mb.data.nodeData.children = [
    { id: 'b1', topic: '目标', image: { url: '/assets/abc.png', width: 10, height: 10 }, media: [{ kind: 'markdown', url: '/assets/x.md', name: 'x.md' }] },
    { id: 'b2', topic: '孤立' },
  ];
  vault.save(b.id, { data: mb.data, links: {} });
  // a2 的行内链接 + links 里也登记同一条，网络图里只能算一条知识链接
  ma.data.nodeData.children[1].rich = [{ t: '终点' }, { t: '→目标', l: `mindlink://${b.id}:b1` }];
  vault.save(a.id, {
    data: ma.data,
    links: {
      a1: [{ to: `${b.id}:b1` }, { url: 'https://example.com/doc' }],
      a2: [{ to: `${b.id}:b1` }],
    },
  });
  return { a, b };
}

test('知识网络：神经元、层级边、显式链接（含行内）与属性', () => {
  const vault = tempVault();
  const { a, b } = seedNetwork(vault);
  const g = vault.graph();

  assert.equal(g.maps.length, 2);
  assert.deepEqual(g.maps.map((m) => m.title).sort(), ['乙 Neuron', '甲 Neuron'].sort());
  assert.equal(g.nodes.length, 8);
  assert.equal(g.counts.neurons, 8);
  assert.equal(g.counts.treeLinks, 6);
  assert.equal(g.counts.knowledgeLinks, 2); // a1→b1、a2→b1；行内链接与 links 重复登记去重
  assert.equal(g.externalUrls, 1);

  const byId = new Map(g.nodes.map((n) => [n.id, n]));
  const a1 = byId.get(`${a.id}:a1`);
  assert.equal(a1.mapId, a.id);
  assert.equal(a1.nodeId, 'a1');
  assert.equal(a1.topic, '起点');
  assert.equal(a1.note, '一条备注');
  assert.deepEqual(a1.tags, ['动画', '绑定']);
  assert.equal(a1.degree, 3); // 父 + 子 + 1 条跨图知识链接

  const a3 = byId.get(`${a.id}:a3`);
  assert.equal(a3.topic, '（空主题）');

  const b1 = byId.get(`${b.id}:b1`);
  assert.equal(b1.image, '/assets/abc.png');
  assert.equal(b1.mediaCount, 1);
  assert.equal(b1.degree, 3); // 父节点 + 2 条入链

  const linkEdges = g.links.filter((e) => e.kind === 'link').map((e) => `${e.source}>${e.target}`).sort();
  assert.deepEqual(linkEdges, [`${a.id}:a1>${b.id}:b1`, `${a.id}:a2>${b.id}:b1`].sort());
  const treeSources = g.links.filter((e) => e.kind === 'tree');
  assert.ok(treeSources.some((e) => e.target === `${a.id}:a1a` && e.source === `${a.id}:a1`));
  // 外部 URL 不进知识网络边
  assert.ok(!g.links.some((e) => String(e.target).startsWith('http')));

  // 删除图后网络同步收缩
  vault.delete(b.id);
  const g2 = vault.graph();
  assert.equal(g2.maps.length, 1);
  assert.equal(g2.counts.knowledgeLinks, 0);
});

test('HTTP：/api/graph 与 /graph 页面', async () => {
  const vault = tempVault();
  seedNetwork(vault);
  const server = createHttpServer(vault);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const res = await fetch(`${base}/api/graph`);
    assert.equal(res.status, 200);
    const g = await res.json();
    assert.equal(g.counts.neurons, 8);
    assert.equal(g.counts.knowledgeLinks, 2);
    assert.equal(g.nodes[0].id.includes(':'), true);

    const page = await fetch(`${base}/graph?embed=1`);
    assert.equal(page.status, 200);
    const html = await page.text();
    assert.match(html, /Neuron 网络/);
    assert.match(html, /\/static\/graph\.js/);

    const js = await fetch(`${base}/static/graph.js`);
    assert.equal(js.status, 200);
    assert.match(await js.text(), /force|__neuronGraph/);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('SSE 多窗口同步：广播保存/创建/删除，并跳过发起改动的窗口', async () => {
  const vault = tempVault();
  const { a, b } = seedNetwork(vault);
  const server = createHttpServer(vault);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const controller = new AbortController();
  const events = [];
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  let reader = null;
  try {
    const res = await fetch(`${base}/api/events?client=winA`, { signal: controller.signal });
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type') || '', /text\/event-stream/);
    reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = '';
    (async () => {
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          buf += decoder.decode(value, { stream: true });
          let idx;
          while ((idx = buf.indexOf('\n\n')) >= 0) {
            const chunk = buf.slice(0, idx);
            buf = buf.slice(idx + 2);
            if (chunk.startsWith('data: ')) events.push(JSON.parse(chunk.slice(6)));
          }
        }
      } catch { /* aborted */ }
    })();
    const waitEvent = (pred, timeout = 3000) => new Promise((resolve, reject) => {
      const start = Date.now();
      const tick = () => {
        const i = events.findIndex(pred);
        if (i >= 0) return resolve(events.splice(i, 1)[0]);
        if (Date.now() - start > timeout) return reject(new Error('等待 SSE 事件超时：' + JSON.stringify(events)));
        setTimeout(tick, 25);
      };
      tick();
    });

    await sleep(120);
    const rec = vault.get(a.id);
    rec.data.nodeData.children[0].topic = '被另一个窗口改名';
    // 其它窗口（winB）保存 → winA 应收到
    const putB = fetch(`${base}/api/maps/${a.id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', 'X-MindLink-Client': 'winB' },
      body: JSON.stringify({ title: rec.title, data: rec.data, links: rec.links }),
    }).then((r) => r.json());
    const saved = await waitEvent((e) => e.type === 'map-saved' && e.id === a.id);
    assert.equal(saved.type, 'map-saved');
    await putB;

    // 自己（winA）保存 → 自己不应收到
    events.length = 0;
    rec.data.nodeData.children[0].topic = '自己改的不广播给自己';
    await fetch(`${base}/api/maps/${a.id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', 'X-MindLink-Client': 'winA' },
      body: JSON.stringify({ title: rec.title, data: rec.data, links: rec.links }),
    });
    await sleep(300);
    assert.equal(events.some((e) => e.type === 'map-saved' && e.id === a.id), false);

    // 网络图里建链接（发起方 winB / 客户端 winA）→ 其它窗口 winA 应收到 map-saved
    const linkRes = await fetch(`${base}/api/links`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-MindLink-Client': 'winB' },
      body: JSON.stringify({ from: { mapId: a.id, nodeId: 'a2' }, to: { mapId: b.id, nodeId: 'b2' } }),
    });
    assert.equal(linkRes.status, 201);
    const linkEv = await waitEvent((e) => e.type === 'map-saved' && e.id === a.id);
    assert.equal(linkEv.type, 'map-saved');
    assert.equal(vault.get(a.id).links.a2.some((l) => l.to === `${b.id}:b2`), true);

    // 新建 / 删除广播
    const created = await fetch(`${base}/api/maps`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-MindLink-Client': 'winB' },
      body: JSON.stringify({ title: '同步新图' }),
    }).then((r) => r.json());
    const createdEv = await waitEvent((e) => e.type === 'map-created' && e.id === created.id);
    assert.equal(createdEv.type, 'map-created');
    await fetch(`${base}/api/maps/${created.id}`, { method: 'DELETE', headers: { 'X-MindLink-Client': 'winB' } });
    const deletedEv = await waitEvent((e) => e.type === 'map-deleted' && e.id === created.id);
    assert.equal(deletedEv.type, 'map-deleted');

    // 客户端断开后服务端清理订阅
    controller.abort();
    await sleep(80);
  } finally {
    controller.abort();
    try { await reader?.cancel(); } catch { /* ignore */ }
    await new Promise((resolve) => server.close(resolve));
  }
});

test('网络图范围：单文件从根限深（默认 6 层），文件星图只显示文件之间的链接', () => {
  const vault = tempVault();
  const a = vault.create('深图');
  const b = vault.create('另一张');
  const ma = vault.get(a.id);
  ma.data.nodeData.topic = '深图';
  let cur = ma.data.nodeData;
  for (let i = 0; i < 8; i++) {
    const n = { id: 'n' + i, topic: '层' + i };
    cur.children = [n];
    cur = n;
  }
  const mb = vault.get(b.id);
  mb.data.nodeData.topic = '另一张';
  mb.data.nodeData.children = [{ id: 'b1', topic: 'B1' }];
  vault.save(b.id, { data: mb.data, links: {} });
  vault.save(a.id, {
    data: ma.data,
    links: {
      n5: [{ to: `${a.id}:n0` }], // 文件内链接
      n1: [{ to: `${b.id}:b1` }], // 跨文件链接
    },
  });

  const gMap = vault.graph({ scope: 'map', mapId: a.id, depth: 6 });
  assert.equal(gMap.scope, 'map');
  assert.equal(gMap.nodes.length, 7); // 根(0) + n0..n5(6)
  assert.equal(gMap.totalNodes, 9);
  assert.equal(gMap.truncated, true);
  assert.ok(gMap.nodes.every((n) => n.mapId === a.id));
  assert.equal(gMap.links.filter((e) => e.kind === 'link').length, 1); // 只保留文件内链接
  assert.equal(gMap.links.find((e) => e.kind === 'link').bidirectional, false);

  const gStars = vault.graph({ scope: 'maps' });
  assert.equal(gStars.scope, 'maps');
  assert.equal(gStars.nodes.length, 2);
  assert.ok(gStars.nodes.every((n) => n.kind === 'map' && n.nodeId === null));
  assert.equal(gStars.links.length, 1);
  assert.equal(gStars.links[0].weight, 1);
  assert.equal(gStars.counts.mapLinks, 1);
});
