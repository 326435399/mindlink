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
  const a = vault.create('甲 Weave');
  const b = vault.create('乙 Weave');
  const ma = vault.get(a.id);
  ma.data.nodeData.topic = '甲 Weave';
  ma.data.nodeData.children = [
    { id: 'a1', topic: '起点', note: '一条备注', tags: ['动画', { text: '绑定' }], children: [{ id: 'a1a', topic: '子节点' }] },
    { id: 'a2', topic: '终点→目标' },
    { id: 'a3' },
  ];
  const mb = vault.get(b.id);
  mb.data.nodeData.topic = '乙 Weave';
  mb.data.nodeData.children = [
    { id: 'b1', topic: '目标', image: { url: '/assets/abc.png', width: 10, height: 10 }, media: [{ kind: 'markdown', url: '/assets/x.md', name: 'x.md' }] },
    { id: 'b2', topic: '孤立' },
  ];
  vault.save(b.id, { data: mb.data, links: {} });
  // a2 的行内链接 + links 里也登记同一条，星空图谱里只能算一条知识链接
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
  assert.deepEqual(g.maps.map((m) => m.title).sort(), ['乙 Weave', '甲 Weave'].sort());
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
    assert.match(html, /Weave 星空图谱/);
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

    // 星空图谱里建链接（发起方 winB / 客户端 winA）→ 其它窗口 winA 应收到 map-saved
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

test('星空图谱范围：单文件从根限深（默认 6 层），文件星图只显示文件之间的链接', () => {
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

test('新版星空图谱：领域总览 / 当前文件关联网络 / 章节折叠与标记 / 节点对应', async () => {
  const vault = tempVault();
  const a = vault.create('甲的知识图谱', '思维导图/5_学习文件/1_code/子目录');
  const b = vault.create('乙的知识图谱', '思维导图/5_学习文件/5_Max相关');
  const c = vault.create('丙的知识图谱', '知识体系/核心概念');
  const d = vault.create('丁的知识图谱', '记录汇总/计划跟踪');
  const ma = vault.get(a.id);
  ma.data.nodeData = {
    id: 'root', topic: '甲根',
    children: [
      { id: 'a1', topic: '章节A', mark: '骨骼组', children: [{ id: 'a1x', topic: '子1' }, { id: 'a1y', topic: '子2' }] },
      { id: 'a2', topic: '章节B', children: [{ id: 'a2x', topic: '子3', children: [{ id: 'a2x1', topic: '孙1' }] }] },
      { id: 'a3', topic: '单节点' },
    ],
  };
  const mb = vault.get(b.id);
  mb.data.nodeData = { id: 'root', topic: '乙根', children: [{ id: 'b1', topic: '目标一' }, { id: 'b2', topic: '目标二' }] };
  const mc = vault.get(c.id);
  mc.data.nodeData = { id: 'root', topic: '丙根', children: [{ id: 'c1', topic: '概念' }] };
  const md = vault.get(d.id);
  md.data.nodeData = { id: 'root', topic: '丁根' };
  vault.save(b.id, { data: mb.data, links: {} });
  vault.save(d.id, { data: md.data, links: {} });
  vault.save(c.id, { data: mc.data, links: {} });
  vault.save(a.id, {
    data: ma.data,
    links: { a1x: [{ to: `${b.id}:b1` }], a2x: [{ to: `${b.id}:b2` }], a3: [{ to: `${c.id}:c1` }] },
  });
  // 反向链接要等 a 的新节点存在后再写（pruneLinks 会清掉指向不存在节点的链接）
  vault.save(c.id, { data: mc.data, links: { c1: [{ to: `${a.id}:a3` }, { to: `${b.id}:b1` }] } });
  // 打标记字段随保存落盘（不是每次都能重新读，但图数据里应保留）
  assert.equal(vault.get(a.id).data.nodeData.children[0].mark, '骨骼组');

  // ---------- 领域总览 ----------
  const dom = vault.graph({ scope: 'domains' });
  assert.equal(dom.scope, 'domains');
  assert.equal(dom.domains.length, 3);
  assert.equal(dom.domains[0].key, '思维导图/5_学习文件');
  assert.equal(dom.domains[0].fileCount, 2);
  assert.deepEqual(dom.domains.map((x) => x.key).sort(), ['记录汇总', '思维导图/5_学习文件', '知识体系'].sort());
  assert.equal(dom.counts.maps, 4);
  assert.equal(dom.counts.mapLinks, 3);
  assert.equal(dom.counts.linkEntries, 5); // a→b 2 + a→c 1 + c→a 1 + c→b 1
  const byMap = new Map(dom.maps.map((m) => [m.id, m]));
  assert.equal(byMap.get(a.id).domain, '思维导图/5_学习文件');
  assert.equal(byMap.get(a.id).domainLabel, '5_学习文件');
  assert.equal(byMap.get(a.id).sub, '1_code/子目录');
  assert.equal(byMap.get(a.id).group, '思维导图/5_学习文件/1_code');
  assert.equal(byMap.get(a.id).groupLabel, '1_code');
  assert.equal(byMap.get(a.id).direct, false);
  assert.equal(byMap.get(c.id).group, '知识体系/核心概念');
  assert.equal(byMap.get(d.id).groupLabel, '计划跟踪');
  assert.equal(byMap.get(d.id).domain, '记录汇总');
  const dirCount = (p, from, to) => {
    if (p.source === from && p.target === to) return p.ab;
    if (p.source === to && p.target === from) return p.ba;
    throw new Error('pair not found');
  };
  const pairAB = dom.links.find((p) => (p.source === a.id && p.target === b.id) || (p.source === b.id && p.target === a.id));
  assert.equal(dirCount(pairAB, a.id, b.id), 2);
  assert.equal(dirCount(pairAB, b.id, a.id), 0);
  const pairAC = dom.links.find((p) => (p.source === a.id && p.target === c.id) || (p.source === c.id && p.target === a.id));
  assert.equal(dirCount(pairAC, a.id, c.id), 1);
  assert.equal(dirCount(pairAC, c.id, a.id), 1);
  assert.equal(pairAC.weight, 2); // 原始条目数（a→c 1 条 + c→a 1 条）；前端展示用 max(ab, ba) 去重为 1

  // ---------- 当前文件关联网络 ----------
  const fa = vault.graph({ scope: 'file', mapId: a.id });
  assert.equal(fa.scope, 'file');
  assert.equal(fa.map.id, a.id);
  assert.equal(fa.map.title, '甲的知识图谱');
  assert.equal(fa.map.outEntries, 3);
  assert.equal(fa.map.inEntries, 1);
  assert.equal(fa.maps.length, 2);
  const relB = fa.maps.find((m) => m.id === b.id);
  assert.equal(relB.weight, 2);
  assert.equal(relB.out, 2);
  assert.equal(relB.in, 0);
  const relC = fa.maps.find((m) => m.id === c.id);
  assert.equal(relC.weight, 2); // out 1 + in 1（前端按较强方向去重为 1）
  assert.equal(relC.out, 1);
  assert.equal(relC.in, 1);
  assert.equal(fa.counts.related, 2);
  assert.equal(fa.counts.linkEntries, 4); // 原始条目数（a→b 2 + a→c 1 + c→a 1）；前端按双向去重后显示 3 条
  assert.equal(vault.graph({ scope: 'file', mapId: 'nope' }), null);

  // ---------- 文件双链图谱（只画跳转双链，不输出父子树） ----------
  const ol = vault.graph({ scope: 'outline', mapId: a.id });
  assert.equal(ol.scope, 'outline');
  assert.equal(ol.map.id, a.id);
  assert.equal(ol.outline, undefined); // 不再输出知识图谱父子树
  assert.equal(ol.counts.neurons, 8);
  assert.equal(ol.counts.marked, 1);
  assert.equal(ol.counts.treeLinks, 0);
  assert.equal(ol.counts.localNodes, 3); // a1（最终节点）/ a2x / a3
  assert.equal(ol.counts.externalNodes, 2); // 乙的 b2 + 丙的 c1（b1 只由被折叠的 a1x 指过去，默认不出现）
  assert.equal(ol.counts.linkedNodes, 5);
  assert.equal(ol.links.length, 2);
  assert.equal(ol.counts.crossLinks, 2);
  assert.equal(ol.counts.internalLinks, 0);
  assert.equal(ol.counts.bidirectionalLinks, 1); // a3 ⇄ c1（a→c + c→a）
  const a2x = ol.nodes.find((n) => n.nodeId === 'a2x');
  assert.equal(a2x.external, false);
  assert.equal(a2x.section, '章节B');
  assert.ok(a2x.path.includes('甲根'));
  assert.ok(!('children' in a2x)); // 节点只带分组 / 路径信息，不带父子结构
  // 标记节点 = 最终节点：a1 保留为孤立终点，它的子树 a1x 默认折叠不出现
  const a1Node = ol.nodes.find((n) => n.nodeId === 'a1' && !n.external);
  assert.ok(a1Node && a1Node.mark === '骨骼组' && a1Node.terminal === true && a1Node.degree === 0);
  assert.ok(!ol.nodes.some((n) => n.nodeId === 'a1x' && !n.external), '标记节点的子节点应默认折叠');
  assert.equal(ol.counts.terminalNodes, 1);
  assert.equal(ol.expandMarks, false);
  const b2 = ol.nodes.find((n) => n.nodeId === 'b2');
  assert.equal(b2.external, true);
  assert.equal(b2.mapId, b.id);
  assert.equal(b2.topic, '目标二');
  // a1x→b1 因 a1 折叠被隐藏（b1 也不出现在本文件的默认双链图里）
  assert.ok(!ol.nodes.some((n) => n.nodeId === 'b1' && n.external));
  assert.ok(!ol.links.some((l) => l.source === 'm:a1x'));
  const lAB2 = ol.links.find((l) => l.source === 'm:a2x' && l.target === `x:${b.id}:b2`);
  assert.ok(lAB2, '缺少跨文件双链 a2x → b2');
  assert.equal(lAB2.cross, true);

  // 显式展开标记节点后：a1 的子树恢复，a1x→b1 重新出现
  const olExp = vault.graph({ scope: 'outline', mapId: a.id, expandMarks: true });
  assert.equal(olExp.expandMarks, true);
  assert.equal(olExp.counts.terminalNodes, 1);
  assert.equal(olExp.counts.localNodes, 4);
  assert.equal(olExp.counts.externalNodes, 3);
  assert.ok(olExp.nodes.some((n) => n.nodeId === 'a1x' && !n.external));
  assert.equal(olExp.links.length, 3);
  assert.ok(olExp.links.some((l) => l.source === 'm:a1x' && l.target === `x:${b.id}:b1`));
  const lAC = ol.links.find((l) => l.source === 'm:a3' && l.target === `x:${c.id}:c1`);
  assert.ok(lAC, '缺少双向双链 a3 ⇄ c1');
  assert.equal(lAC.bidirectional, true);
  assert.equal(lAC.count, 2);
  assert.ok(ol.links.every((l) => !('weight' in l) || typeof l.weight === 'number'));

  // 定向直达（右键「在星空图谱中显示」）：未参与双链的节点也能作为孤立节点返回并定位；未知节点忽略
  const rootId = vault.get(a.id).data.nodeData.id;
  assert.ok(!ol.nodes.some((n) => n.nodeId === rootId), '根节点默认不参与双链图谱');
  const olFocus = vault.graph({ scope: 'outline', mapId: a.id, node: rootId });
  const focusNode = olFocus.nodes.find((n) => n.nodeId === rootId && !n.external);
  assert.ok(focusNode && focusNode.degree === 0 && focusNode.out === 0 && focusNode.in === 0, '定向节点应以孤立节点返回：' + JSON.stringify(focusNode));
  assert.equal(olFocus.links.length, ol.links.length);
  assert.equal(olFocus.nodes.length, olFocus.counts.linkedNodes);
  assert.equal(vault.graph({ scope: 'outline', mapId: a.id, node: 'nope' }).nodes.length, ol.nodes.length);

  // ---------- 两个文件之间的节点对应 ----------
  const pairsAB = vault.graphPairs(a.id, b.id, 8);
  assert.equal(pairsAB.total, 2);
  assert.equal(pairsAB.entries, 2);
  const p1 = pairsAB.pairs.find((p) => p.a.topic === '子1');
  assert.ok(p1);
  assert.equal(p1.b.topic, '目标一');
  assert.equal(p1.ab, true);
  assert.equal(p1.ba, false);
  assert.ok(pairsAB.pairs.some((p) => p.a.topic === '子3' && p.b.topic === '目标二'));
  const pairsCA = vault.graphPairs(c.id, a.id, 1); // c 是 a 侧：概念 → 单节点（双向）
  assert.equal(pairsCA.total, 1);
  assert.equal(pairsCA.pairs[0].a.topic, '概念');
  assert.equal(pairsCA.pairs[0].b.topic, '单节点');
  assert.equal(pairsCA.pairs[0].ab, true);
  assert.equal(pairsCA.pairs[0].ba, true);
  assert.equal(vault.graphPairs(a.id, a.id, 8), null);

  // ---------- HTTP 路由 ----------
  const server = createHttpServer(vault);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const r1 = await fetch(`${base}/api/graph?scope=domains`).then((r) => r.json());
    assert.equal(r1.scope, 'domains');
    assert.equal(r1.maps.length, 4);
    const r2 = await fetch(`${base}/api/graph?scope=file&mapId=${a.id}`).then((r) => r.json());
    assert.equal(r2.scope, 'file');
    assert.equal(r2.maps.length, 2);
    const r3 = await fetch(`${base}/api/graph?scope=outline&mapId=${a.id}`).then((r) => r.json());
    assert.equal(r3.scope, 'outline');
    assert.equal(r3.outline, undefined);
    assert.equal(r3.counts.treeLinks, 0);
    assert.equal(r3.links.length, 2);
    assert.equal(r3.counts.terminalNodes, 1);
    const r3e = await fetch(`${base}/api/graph?scope=outline&mapId=${a.id}&expandMarks=1`).then((r) => r.json());
    assert.equal(r3e.expandMarks, true);
    assert.equal(r3e.links.length, 3);
    assert.ok(r3e.nodes.some((n) => n.nodeId === 'a1x' && !n.external));
    assert.equal((await fetch(`${base}/api/graph?scope=file`)).status, 400);
    assert.equal((await fetch(`${base}/api/graph?scope=outline&mapId=nope`)).status, 404);
    const r4 = await fetch(`${base}/api/graph/pairs?a=${a.id}&b=${b.id}&limit=1`).then((r) => r.json());
    assert.equal(r4.total, 2);
    assert.equal(r4.pairs.length, 1);
    assert.equal((await fetch(`${base}/api/graph/pairs?a=${a.id}`)).status, 400);
    assert.equal((await fetch(`${base}/api/graph/pairs?a=${a.id}&b=${a.id}`)).status, 404);
    assert.equal((await fetch(`${base}/api/graph/pairs?a=${a.id}&b=nope`)).status, 404);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('文件双链图谱：outline 接口只输出跳转双链（含跨文件节点、双向合并、行内链接，不含父子树）', () => {
  const vault = tempVault();
  const m = vault.create('内部链接测试', '思维导图/5_学习文件/1_code/内部');
  const other = vault.create('外部文件', '思维导图/5_学习文件/1_code/外部');
  const mo = vault.get(other.id);
  mo.data.nodeData = { id: 'oroot', topic: '外根', children: [{ id: 'on1', topic: '外部节点' }] };
  vault.save(other.id, { data: mo.data, links: {} });
  const rec = vault.get(m.id);
  rec.data.nodeData = {
    id: 'root', topic: '根',
    children: [
      { id: 'a', topic: '甲' },
      { id: 'b', topic: '乙' },
      { id: 'c', topic: '丙', rich: [{ l: `mindlink://${m.id}:b`, t: '行内链到乙' }] },
      { id: 'd', topic: '丁' },
    ],
  };
  vault.save(m.id, {
    data: rec.data,
    links: {
      a: [{ to: `${m.id}:b` }, { to: 'other-map:zzz' }, { to: `${other.id}:on1` }],
      b: [{ to: `${m.id}:a` }], // 双向镜像 → 合并成一条 bidirectional 双链
      a_unknown: [{ to: `${m.id}:a` }], // 源节点不存在 → 忽略
      d: [{ to: `${m.id}:not-there` }], // 目标节点不存在 → 忽略
    },
  });
  const ol = vault.graph({ scope: 'outline', mapId: m.id });
  assert.equal(ol.scope, 'outline');
  assert.equal(ol.outline, undefined);
  assert.equal(ol.counts.neurons, 5); // root + a + b + c + d
  assert.equal(ol.counts.treeLinks, 0);
  assert.equal(ol.counts.linkedNodes, 4); // 本文件 a / b / c + 外部 on1（root、d 不参与双链）
  assert.equal(ol.counts.localNodes, 3);
  assert.equal(ol.counts.externalNodes, 1);
  assert.equal(ol.counts.links, 3); // a⇄b、c⇢b（行内）、a→on1（跨文件）
  assert.equal(ol.counts.internalLinks, 2);
  assert.equal(ol.counts.crossLinks, 1);
  assert.equal(ol.counts.bidirectionalLinks, 1);
  assert.equal(ol.counts.inlineLinks, 1);
  assert.ok(!('children' in ol));
  assert.ok(ol.nodes.every((n) => !('children' in n)));
  // a ↔ b：双向合并，条数 2
  const ab = ol.links.find((l) => l.source === 'm:a' && l.target === 'm:b');
  assert.ok(ab, '缺少 a⇄b 内部双链');
  assert.equal(ab.bidirectional, true);
  assert.equal(ab.count, 2);
  assert.equal(ab.cross, false);
  // c → b：行内链接（单向）
  const cb = ol.links.find((l) => l.source === 'm:c' && l.target === 'm:b');
  assert.ok(cb, '缺少行内链接 c→b');
  assert.equal(cb.inline, true);
  assert.equal(cb.bidirectional, false);
  // a → on1：跨文件双链，外部节点带文件信息
  const ax = ol.links.find((l) => l.source === 'm:a' && l.target === `x:${other.id}:on1`);
  assert.ok(ax, '缺少跨文件双链 a→on1');
  assert.equal(ax.cross, true);
  const on1 = ol.nodes.find((n) => n.key === `x:${other.id}:on1`);
  assert.equal(on1.external, true);
  assert.equal(on1.topic, '外部节点');
  assert.equal(on1.mapId, other.id);
  assert.equal(on1.mapTitle, '外部文件');
  // 入链：其他文件指向本文件的节点也会出现（c1→a3 场景已在上一个测试覆盖：a3 ⇄ c1）
});

test('标记节点=星空图谱最终节点：自身不出边、子树折叠、无链接也显示；expandMarks 恢复', () => {
  const vault = tempVault();
  const m = vault.create('最终节点测试');
  const rec = vault.get(m.id);
  rec.data.nodeData = {
    id: 'root', topic: '根',
    children: [
      { id: 'mk', topic: '标记节点', mark: '终点', children: [{ id: 'kid', topic: '子节点' }] },
      { id: 'plain', topic: '普通节点' },
    ],
  };
  vault.save(m.id, {
    data: rec.data,
    links: {
      mk: [{ to: `${m.id}:plain` }],
      kid: [{ to: `${m.id}:plain` }],
    },
  });

  const g = vault.graph({ scope: 'outline', mapId: m.id });
  assert.equal(g.expandMarks, false);
  assert.equal(g.counts.marked, 1);
  assert.equal(g.counts.terminalNodes, 1);
  assert.equal(g.links.length, 0, '最终节点与它子树里的节点都不应向外发出双链');
  assert.deepEqual(g.nodes.map((n) => n.nodeId), ['mk']);
  const mk = g.nodes[0];
  assert.equal(mk.terminal, true);
  assert.equal(mk.mark, '终点');
  assert.equal(mk.degree, 0);

  const ge = vault.graph({ scope: 'outline', mapId: m.id, expandMarks: true });
  assert.equal(ge.expandMarks, true);
  assert.equal(ge.links.length, 2);
  assert.ok(ge.nodes.some((n) => n.nodeId === 'kid'));
  assert.ok(ge.nodes.some((n) => n.nodeId === 'plain'));
  assert.equal(ge.counts.terminalNodes, 1);

  // HTTP 路由带 expandMarks=1
  return (async () => {
    const server = createHttpServer(vault);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${server.address().port}`;
    try {
      const r = await fetch(`${base}/api/graph?scope=outline&mapId=${m.id}`).then((x) => x.json());
      assert.equal(r.links.length, 0);
      const re = await fetch(`${base}/api/graph?scope=outline&mapId=${m.id}&expandMarks=1`).then((x) => x.json());
      assert.equal(re.expandMarks, true);
      assert.equal(re.links.length, 2);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  })();
});
