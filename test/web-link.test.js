import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Vault } from '../server/vault.js';
import { createHttpServer } from '../server/http.js';

async function startServer(vaultDir) {
  const vault = new Vault(vaultDir);
  const server = createHttpServer(vault);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const stop = () => new Promise((resolve) => server.close(resolve));
  return { base, vault, stop };
}

const jsonHeaders = { 'Content-Type': 'application/json' };
const rand = () => Math.random().toString(36).slice(2, 8).toUpperCase();

test('网页链接资源：落盘清洗只接受 http(s) 网址（去空白 / 丢弃 javascript: 与空网址），Markdown 导出成链接', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'weave-weblink-save-'));
  const { base, stop } = await startServer(path.join(dir, 'vault'));
  try {
    const created = await fetch(base + '/api/maps', { method: 'POST', headers: jsonHeaders, body: JSON.stringify({ title: '网页链接保存测试' }) }).then((r) => r.json());
    const data = {
      nodeData: {
        id: 'root', topic: '学习入口',
        children: [
          {
            id: 'n1', topic: 'Unity 学习资料',
            media: [
              { kind: 'link', url: '  https://learn.unity.com/tutorial/abc  ', name: 'Unity Learn · 官方教程' },
              { kind: 'link', url: 'http://example.com/notes', title: '课程笔记' },
              { kind: 'link', url: 'javascript:alert(1)', name: '危险脚本应丢弃' },
              { kind: 'link', url: 'file:///C:/Windows/win.ini', name: '本地文件应丢弃' },
              { kind: 'link', url: '   ', name: '空网址应丢弃' },
              { kind: 'link', url: 'ftp://example.com/file', name: 'ftp 应丢弃' },
              { kind: 'link', url: 'example.com/no-protocol', name: '没协议应丢弃' },
              { kind: 'folder', url: 'D:/素材', name: '素材库' },
              { kind: 'image', url: '/assets/cover.png', name: '封面.png' },
            ],
          },
        ],
      },
      direction: 1,
    };
    const put = await fetch(`${base}/api/maps/${created.id}`, { method: 'PUT', headers: jsonHeaders, body: JSON.stringify({ title: '网页链接保存测试', data, links: {} }) });
    assert.equal(put.status, 200);
    const saved = await fetch(`${base}/api/maps/${created.id}`).then((r) => r.json());
    const media = saved.data.nodeData.children[0].media;
    const links = media.filter((m) => m.kind === 'link');
    assert.equal(links.length, 2, '只应保留两条合法 http(s) 网页链接：' + JSON.stringify(links));
    assert.equal(links[0].url, 'https://learn.unity.com/tutorial/abc', '两端空白应去掉');
    assert.equal(links[0].name, 'Unity Learn · 官方教程');
    assert.equal(links[1].url, 'http://example.com/notes');
    assert.equal(links[1].title, '课程笔记');
    assert.ok(media.some((m) => m.kind === 'folder' && m.url === 'D:/素材'), '同节点文件夹资源不受影响');
    assert.ok(media.some((m) => m.kind === 'image' && m.url === '/assets/cover.png'), '同节点图片不受影响');

    // Markdown 导出：网页链接写成 Markdown 链接，其它资源照旧；危险链接不出现
    const md = await fetch(`${base}/api/export/markdown?mapId=${created.id}`).then((r) => r.json());
    assert.ok(md.markdown.includes('- 网页链接：[Unity Learn · 官方教程](https://learn.unity.com/tutorial/abc)'), 'Markdown 应包含网页链接：' + md.markdown);
    assert.ok(md.markdown.includes('- 网页链接：[课程笔记](http://example.com/notes)'));
    assert.ok(md.markdown.includes('- 文件夹：素材库（D:/素材）'));
    assert.ok(md.markdown.includes('- 附件：[封面.png](/assets/cover.png)'));
    assert.ok(!md.markdown.includes('javascript:') && !md.markdown.includes('win.ini') && !md.markdown.includes('ftp:'), '无效链接不应出现在导出里：' + md.markdown);
  } finally {
    await stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('网页链接资源：搜索名称或网址命中宿主节点（field=link / snippet），并单独返回 links 分组不被 100 条标题挤占', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'weave-weblink-search-'));
  const tokName = 'webguide' + rand();
  const tokUrl = 'urlpart' + rand();
  const { base, stop } = await startServer(path.join(dir, 'vault'));
  try {
    const created = await fetch(base + '/api/maps', { method: 'POST', headers: jsonHeaders, body: JSON.stringify({ title: '网页链接搜索测试' }) }).then((r) => r.json());
    const data = {
      nodeData: {
        id: 'root', topic: '学习入口',
        children: [
          {
            id: 'n1', topic: '教程节点（标题不含关键词）',
            media: [{ kind: 'link', url: `https://docs.example.com/${tokUrl}/intro`, name: '官方教程 ' + tokName }],
          },
          {
            id: 'n2', topic: '标题也含 ' + tokName + ' 的节点',
            media: [{ kind: 'link', url: 'https://another.example.org/x', name: '另一个链接 ' + tokName }],
          },
        ],
      },
      direction: 1,
    };
    await fetch(`${base}/api/maps/${created.id}`, { method: 'PUT', headers: jsonHeaders, body: JSON.stringify({ title: '网页链接搜索测试', data, links: {} }) });

    // 1) 搜链接名称：标题不含词的节点也命中，field=link，摘要为链接文本
    const r1 = await fetch(`${base}/api/search?q=${encodeURIComponent(tokName)}`).then((r) => r.json());
    const h1 = r1.results.find((x) => x.nodeId === 'n1');
    assert.ok(h1, '应命中挂了网页链接的节点：' + JSON.stringify(r1.results.map((x) => x.nodeId)));
    assert.equal(h1.field, 'link');
    assert.match(h1.snippet, new RegExp(tokName, 'i'));
    // 标题也含词的节点仍按标题命中（标题优先）
    const h2 = r1.results.find((x) => x.nodeId === 'n2');
    assert.ok(h2 && h2.field === 'topic', '标题命中应保持 field=topic：' + JSON.stringify(h2));
    // links 分组只收录纯靠网页链接命中的宿主节点（n1）；n2 标题已含关键词 → 普通结果里按 topic 命中
    assert.equal(r1.links.length, 1, 'links 分组应只返回纯链接命中的宿主节点：' + JSON.stringify(r1.links));
    const g1 = r1.links.find((x) => x.nodeId === 'n1');
    assert.equal(g1.field, 'link');
    assert.equal(g1.topic, '教程节点（标题不含关键词）');
    assert.equal(g1.mapTitle, '网页链接搜索测试');
    assert.deepEqual(g1.links, [{ name: '官方教程 ' + tokName, url: `https://docs.example.com/${tokUrl}/intro` }]);
    assert.match(g1.snippet, new RegExp(tokName, 'i'));

    // 2) 只搜网址里的片段：同样命中（URL 文本进检索）
    const r2 = await fetch(`${base}/api/search?q=${encodeURIComponent(tokUrl.toLowerCase())}`).then((r) => r.json());
    const hUrl = r2.results.find((x) => x.nodeId === 'n1');
    assert.ok(hUrl && hUrl.field === 'link' && hUrl.snippet.toLowerCase().includes(tokUrl.toLowerCase()), '按网址应命中：' + JSON.stringify(hUrl));
    // 3) 高级语法（短语）也支持网页链接文本
    const adv = await fetch(`${base}/api/search?q=${encodeURIComponent('"' + tokName + '"')}`).then((r) => r.json());
    assert.ok(adv.results.some((x) => x.nodeId === 'n1' && x.field === 'link'), '短语搜索应命中网页链接');
    assert.ok(adv.links.some((x) => x.nodeId === 'n1'), '高级语法也应返回 links 分组');
    // 4) 缓存副本不污染：篡改返回的 links 后再次搜索仍完好
    g1.links[0].name = '被外部篡改';
    g1.links.push({ name: 'x', url: 'y' });
    const again = await fetch(`${base}/api/search?q=${encodeURIComponent(tokName)}`).then((r) => r.json());
    const g1b = again.links.find((x) => x.nodeId === 'n1');
    assert.equal(g1b.links.length, 1);
    assert.equal(g1b.links[0].name, '官方教程 ' + tokName);
    // 5) 旧接口 vault.search 仍返回数组，searchDetailed 返回 { results, folders, links }
    const v = new Vault(path.join(dir, 'vault'));
    assert.equal(Array.isArray(v.search(tokName)), true);
    const det = v.searchDetailed(tokName);
    assert.equal(det.links.length, 1);
    assert.ok(Array.isArray(det.folders));
  } finally {
    await stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('网页链接搜索升级（v7）：105 条标题命中占满普通结果时，links 分组仍能兜住只挂网页链接的宿主节点', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'weave-weblink-crowd-'));
  const tok = rand();
  const { base, stop } = await startServer(path.join(dir, 'vault'));
  try {
    const created = await fetch(base + '/api/maps', { method: 'POST', headers: jsonHeaders, body: JSON.stringify({ title: '网页链接挤占测试' }) }).then((r) => r.json());
    const children = Array.from({ length: 105 }, (_, i) => ({ id: 't' + i, topic: `标题命中 ${tok} 节点 ${i}` }));
    children.push({ id: 'host', topic: '宿主节点（标题不含关键词）', media: [{ kind: 'link', url: `https://study.example.com/${tok}`, name: '学习资料 ' + tok }] });
    await fetch(`${base}/api/maps/${created.id}`, {
      method: 'PUT',
      headers: jsonHeaders,
      body: JSON.stringify({ title: '网页链接挤占测试', data: { nodeData: { id: 'root', topic: '根', children }, direction: 1 }, links: {} }),
    });
    const r = await fetch(`${base}/api/search?q=${encodeURIComponent(tok)}`).then((x) => x.json());
    assert.equal(r.results.length, 100, '普通结果应封顶 100 条：' + r.results.length);
    assert.ok(r.results.every((h) => h.field === 'topic' && h.nodeId !== 'host'), '标题命中占满时宿主节点不在普通结果里');
    assert.equal(r.links.length, 1, 'links 分组应兜住网页链接宿主节点：' + JSON.stringify(r.links));
    const lh = r.links[0];
    assert.equal(lh.nodeId, 'host');
    assert.equal(lh.field, 'link');
    assert.equal(lh.topic, '宿主节点（标题不含关键词）');
    assert.deepEqual(lh.links, [{ name: '学习资料 ' + tok, url: `https://study.example.com/${tok}` }]);
    assert.match(lh.snippet, new RegExp(tok));
  } finally {
    await stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
