import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Vault } from '../server/vault.js';
import { buildOfflineHtml, offlineExportFileName, escapeHtml } from '../server/offline-export.js';

function makeVault() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mindlink-offline-'));
  return new Vault(dir);
}

const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAD0lEQVR4nGP8z8DAwMDAwAAABQAB/2kK3wAAAABJRU5ErkJggg==',
  'base64'
);

test('离线导出：整张文件导出为自包含 HTML（富文本 / 图片 / 文档 / 备注 / 标记 / 标签 / 链接 / 搜索 / 转义）', async () => {
  const vault = makeVault();
  const png = vault.saveAsset(TINY_PNG, { mime: 'image/png', filename: 'pic.png' });
  const md = vault.saveAsset(Buffer.from('# 离线文档\n\n- 条目一\n- 条目二\n'), { mime: 'text/markdown', filename: 'note.md' });
  const mp4 = vault.saveAsset(Buffer.from('fake-mp4-bytes'), { mime: 'video/mp4', filename: 'demo.mp4' });
  assert.equal(png.kind, 'image');
  assert.equal(md.docKind, 'markdown');
  const meta = vault.create('离线导出测试');
  const mapId = meta.id;
  const data = {
    nodeData: {
      id: 'root', topic: '导出根节点', children: [
        {
          id: 'a', topic: '重点知识点',
          rich: [{ t: '重点', b: true }, { t: '知识点', c: '#c0392b' }],
          note: '这是备注\n第二行 <不要执行>',
          mark: '核心', tags: [{ text: '复习' }, '考试'],
          image: { url: png.url, width: 120, height: 80 },
          media: [
            { kind: 'markdown', url: md.url, name: 'note.md' },
            { kind: 'video', url: mp4.url, name: 'demo.mp4' },
            { kind: 'url', provider: 'bilibili', url: 'https://www.bilibili.com/video/BV1xx', title: 'B站视频 BV1xx' },
          ],
        },
        { id: 'a2', topic: '内部目标节点' },
        { id: 'b', topic: '外部兄弟节点EXTERNAL_SIBLING_ZZZ', children: [{ id: 'b1', topic: '外部子节点唯一标记CHILD_OUT' }] },
        { id: 'xss', topic: '<script>alert(1)</script>' },
      ],
    },
  };
  const links = {
    a: [{ to: `${mapId}:a2` }, { to: `${mapId}:b` }, { url: 'https://example.com/page', label: '外部网页' }],
    b: [{ to: `${mapId}:a` }],
  };
  vault.save(mapId, { title: '离线导出测试', data, links, bookmarks: [] });

  const out = await buildOfflineHtml(vault, { mapId });
  const html = out.html;
  assert.equal(out.nodeCount, 6);
  assert.equal(out.mapId, mapId);
  assert.match(html, /^<!doctype html>/i);
  assert.match(html, /<meta name="viewport" content="width=device-width,initial-scale=1/);
  assert.match(html, /<meta name="generator" content="Neuron Offline Export">/);
  assert.match(html, /id="q"/);
  assert.match(html, /id="imgViewer"/);
  // 自包含：没有外部 CSS / JS / 图片引用（外部链接只作为 <a href>）
  assert.doesNotMatch(html, /<link[^>]+href=/i);
  assert.doesNotMatch(html, /<script[^>]+src=/i);
  assert.doesNotMatch(html, /<img[^>]+src="(?!data:)/i);
  // 富文本 / 备注 / 标记 / 标签
  assert.match(html, /<strong>重点<\/strong>/);
  assert.match(html, /<span style="color:#c0392b">知识点<\/span>/);
  assert.match(html, /这是备注\n第二行 &lt;不要执行&gt;/);
  assert.match(html, /badge mark">🏷 核心/);
  assert.match(html, /#复习/);
  assert.match(html, /#考试/);
  // 图片 / 视频 / Markdown 文档内嵌
  assert.match(html, /<img loading="lazy" src="data:image\/png;base64,/);
  assert.match(html, /<video controls playsinline preload="metadata" src="data:video\/mp4;base64,/);
  assert.match(html, /<details class="res res-doc" open><summary>📝 note\.md<\/summary>/);
  assert.match(html, /<h1>离线文档<\/h1>/);
  assert.match(html, /<li>条目一<\/li>/);
  assert.match(html, /外部视频链接（需联网）/);
  assert.ok(out.embeddedAssets >= 2, '应统计内嵌资源数：' + out.embeddedAssets);
  // 链接：本文件内锚点 / 外部网页
  assert.match(html, /href="#sec-a2"/);
  assert.match(html, /href="#sec-b"/);
  assert.match(html, /href="https:\/\/example\.com\/page"/);
  // XSS 转义
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.ok(!html.includes('<script>alert(1)</script>'), '节点文字中的脚本必须被转义');
  // 文件名
  assert.equal(offlineExportFileName('离线导出测试'), '离线导出测试-离线知识点.html');
  assert.equal(offlineExportFileName('a/b:c*?"<>|'), 'a b c-离线知识点.html');
  assert.equal(escapeHtml('<a href="x">&\'</a>'), '&lt;a href=&quot;x&quot;&gt;&amp;&#39;&lt;/a&gt;');
});

test('离线导出：只导出任意节点分支（子树外节点 / 外部链接不进入包内，链接降级为引用）', async () => {
  const vault = makeVault();
  const png = vault.saveAsset(TINY_PNG, { mime: 'image/png', filename: 'pic.png' });
  const md = vault.saveAsset(Buffer.from('# 子分支文档\\n\\n正文内容BODY_MARKER'), { mime: 'text/markdown', filename: 'sub.md' });
  const meta = vault.create('分支导出测试');
  const mapId = meta.id;
  const data = {
    nodeData: {
      id: 'root', topic: '总根', children: [
        { id: 'branch', topic: '我的分支', image: { url: png.url, width: 100, height: 80 }, media: [{ kind: 'markdown', url: md.url, name: 'sub.md' }], children: [{ id: 'c1', topic: '分支子节点一' }, { id: 'c2', topic: '分支子节点二' }] },
        { id: 'out', topic: 'OUTSIDE_TOPIC_ZZZ', children: [{ id: 'out1', topic: 'OUTSIDE_CHILD_ZZZ' }] },
      ],
    },
  };
  const links = {
    branch: [{ to: `${mapId}:c2` }, { to: `${mapId}:out` }],
    out: [{ to: `${mapId}:branch` }],
  };
  vault.save(mapId, { title: '分支导出测试', data, links, bookmarks: [] });

  const out = await buildOfflineHtml(vault, { mapId, nodeId: 'branch' });
  const html = out.html;
  assert.equal(out.nodeId, 'branch');
  assert.equal(out.nodeCount, 3);
  assert.match(html, /<title>我的分支 · 离线知识点<\/title>/);
  assert.match(html, /id="sec-branch"/);
  assert.match(html, /分支子节点一/);
  assert.match(html, /分支子节点二/);
  assert.match(html, /正文内容BODY_MARKER/);
  assert.match(html, /data:image\/png;base64,/);
  assert.match(html, /href="#sec-c2"/, '分支内链接应为可点锚点');
  assert.ok(!html.includes('data-node-id="out"') && !html.includes('id="sec-out"'), '分支外节点不应作为章节被导出：' + html.slice(0, 300));
  assert.ok(!html.includes('OUTSIDE_CHILD_ZZZ'), '分支外子节点不应被导出');
  assert.ok(!html.includes('href="#sec-out"'), '分支外节点不能生成锚点链接');
  assert.match(html, /未包含在本次导出/);
  // 不存在的节点 / 知识图谱要报 404
  await assert.rejects(() => buildOfflineHtml(vault, { mapId, nodeId: 'no-such-node' }), (e) => e.status === 404);
  await assert.rejects(() => buildOfflineHtml(vault, { mapId: 'no-such-map' }), (e) => e.status === 404);
  await assert.rejects(() => buildOfflineHtml(vault, {}), (e) => e.status === 400);
});

test('离线导出：缺失/较大的附件优雅降级并记录跳过，不阻断整份导出', async () => {
  const vault = makeVault();
  const meta = vault.create('附件降级测试');
  const data = {
    nodeData: {
      id: 'r', topic: '降级根', children: [
        {
          id: 'm', topic: '带缺失附件',
          image: { url: '/assets/aaaaaaaaaaaaaaaa.png', width: 100, height: 80 },
          media: [
            { kind: 'video', url: '/assets/bbbbbbbbbbbbbbbb.mp4', name: '不存在.mp4' },
            { kind: 'doc', url: '/assets/cccccccccccccccc.docx', name: '旧文档.doc' },
          ],
        },
      ],
    },
  };
  vault.save(meta.id, { title: '附件降级测试', data, links: {}, bookmarks: [] });
  const out = await buildOfflineHtml(vault, { mapId: meta.id });
  assert.match(out.html, /图片缺失/);
  assert.match(out.html, /视频文件缺失，未内嵌/);
  assert.match(out.html, /旧文档\.doc/);
  assert.ok(out.html.length > 1000);
});
