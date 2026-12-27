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
const api = async (base, p, opt = {}) => {
  const r = await fetch(base + p, opt);
  const txt = await r.text();
  let data = null;
  try { data = JSON.parse(txt); } catch { data = txt; }
  if (!r.ok) throw new Error(`${p} HTTP ${r.status}: ${String(JSON.stringify(data)).slice(0, 240)}`);
  return data;
};
const putMap = (base, id, body) => api(base, '/api/maps/' + id, { method: 'PUT', headers: jsonHeaders, body: JSON.stringify(body) });

test('行内挂载资源：节点媒体 id + inline 与 rich run.r 落盘保留；图片 / 视频不允许行内引用', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'weave-inline-res-'));
  const { base, stop } = await startServer(path.join(dir, 'vault'));
  try {
    const created = await api(base, '/api/maps', { method: 'POST', headers: jsonHeaders, body: JSON.stringify({ title: '行内资源保存测试', folder: '' }) });
    const topic = '查看手册和资料夹，还有图片。';
    await putMap(base, created.id, {
      title: '行内资源保存测试',
      data: {
        nodeData: {
          id: 'root', topic: '根',
          children: [{
            id: 'n1', topic,
            media: [
              { kind: 'pdf', url: '/assets/abc123.pdf', name: '手册.pdf', size: 1024, id: 'res1', inline: true },
              { kind: 'folder', url: 'E:/资料/课程', name: '课程文件夹', id: 'res2', inline: true },
              { kind: 'image', url: '/assets/pic.png', id: 'img1', inline: true },
            ],
            rich: [
              { t: '查看' },
              { t: '手册', r: 'res1' },
              { t: '和' },
              { t: '资料夹', r: 'res2' },
              { t: '，还有图片。' },
            ],
          }],
        },
        direction: 1,
      },
      links: {},
    });
    const rec = await api(base, '/api/maps/' + created.id);
    const n = rec.data.nodeData.children[0];
    assert.equal(n.topic, topic);
    const pdf = n.media.find((m) => m.kind === 'pdf');
    const folder = n.media.find((m) => m.kind === 'folder');
    const img = n.media.find((m) => m.kind === 'image');
    assert.equal(pdf.id, 'res1');
    assert.equal(pdf.inline, true);
    assert.equal(folder.id, 'res2');
    assert.equal(folder.inline, true);
    assert.equal(img.id, undefined, '图片不能带行内挂载 id');
    assert.equal(img.inline, undefined, '图片不能行内挂载');
    assert.deepEqual(n.rich, [
      { t: '查看' },
      { t: '手册', r: 'res1' },
      { t: '和' },
      { t: '资料夹', r: 'res2' },
      { t: '，还有图片。' },
    ]);
  } finally {
    await stop();
  }
});

test('行内挂载资源一致性：删掉资源 / 引用不存在的 id 时只清 r 保留文字；不再被文字引用的资源恢复成普通附件', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'weave-inline-res-clean-'));
  const { base, stop } = await startServer(path.join(dir, 'vault'));
  try {
    const created = await api(base, '/api/maps', { method: 'POST', headers: jsonHeaders, body: JSON.stringify({ title: '行内资源清理测试', folder: '' }) });
    await putMap(base, created.id, {
      title: '行内资源清理测试',
      data: {
        nodeData: {
          id: 'root', topic: '根',
          children: [{
            id: 'n1', topic: '参考手册与网页',
            media: [
              { kind: 'link', url: 'https://example.com/a', name: '示例网页', id: 'orphan1', inline: true },
              { kind: 'docx', url: '/assets/spec.docx', name: '规范.docx', id: 'keep1', inline: true },
            ],
            rich: [
              { t: '参考' },
              { t: '手册', r: 'gone1', b: true },
              { t: '与' },
              { t: '规范', r: 'keep1', c: '#d93025' },
            ],
          }],
        },
        direction: 1,
      },
      links: {},
    });
    // 资源被删掉（media 里不再有 gone1）→ rich 里指向它的 r 清掉，加粗等其它格式与文字保留
    const rec = await api(base, '/api/maps/' + created.id);
    const n = rec.data.nodeData.children[0];
    assert.deepEqual(n.rich, [
      { t: '参考' },
      { t: '手册', b: true },
      { t: '与' },
      { t: '规范', c: '#d93025', r: 'keep1' },
    ]);
    // 未被任何文字引用的 inline 资源恢复普通附件；仍被引用的保持 inline
    const link = n.media.find((m) => m.id === 'orphan1');
    const doc = n.media.find((m) => m.id === 'keep1');
    assert.equal(link.inline, undefined, '无人引用的资源不应保持 inline');
    assert.equal(doc.inline, true, '仍被文字引用的资源应保持 inline');

    // 再把 rich 里的 r 全部去掉保存 → 资源自动恢复普通卡片（inline 清掉），文字与颜色保留
    await putMap(base, created.id, {
      title: '行内资源清理测试',
      data: { nodeData: { id: 'root', topic: '根', children: [{ id: 'n1', topic: '参考手册与网页', media: n.media, rich: n.rich.map((r) => { const c = { ...r }; delete c.r; return c; }) }] }, direction: 1 },
      links: {},
    });
    const rec2 = await api(base, '/api/maps/' + created.id);
    const n2 = rec2.data.nodeData.children[0];
    assert.ok(n2.media.every((m) => m.inline === undefined), '没有文字引用后所有资源都应恢复普通附件：' + JSON.stringify(n2.media));
    assert.ok(!n2.rich.some((r) => 'r' in r), 'rich 不应再带资源引用');
    assert.deepEqual(n2.rich.map((r) => r.t).join(''), '参考手册与规范');
  } finally {
    await stop();
  }
});

test('行内挂载资源：inline 缺 id 自动补稳定 id；非法 id / 非法 kind 的 r 被清洗', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'weave-inline-res-id-'));
  const { base, stop } = await startServer(path.join(dir, 'vault'));
  try {
    const created = await api(base, '/api/maps', { method: 'POST', headers: jsonHeaders, body: JSON.stringify({ title: '行内资源 id 测试', folder: '' }) });
    await putMap(base, created.id, {
      title: '行内资源 id 测试',
      data: {
        nodeData: {
          id: 'root', topic: '根',
          children: [{
            id: 'n1', topic: '图片后补文字',
            media: [
              { kind: 'txt', url: '/assets/note.txt', name: '笔记.txt', inline: true },
              { kind: 'image', url: '/assets/x.png', name: '图', id: 'badimg', inline: true },
            ],
            rich: [{ t: '全文' }, { t: '链接', r: 'bad id!' }, { t: '结束' }],
          }],
        },
        direction: 1,
      },
      links: {},
    });
    const rec = await api(base, '/api/maps/' + created.id);
    const n = rec.data.nodeData.children[0];
    const txt = n.media.find((m) => m.kind === 'txt');
    assert.match(txt.id, /^m[a-f0-9]{8}$/, 'inline 缺 id 应自动补 m+8 位 hex');
    // 该资源没有被任何文字引用（rich 的非法 r 被丢弃），服务端自动恢复普通附件
    assert.equal(txt.inline, undefined, '未被文字引用的资源应恢复普通附件');
    const img = n.media.find((m) => m.kind === 'image');
    assert.equal(img.id, undefined);
    assert.equal(img.inline, undefined);
    assert.deepEqual(n.rich, [{ t: '全文' }, { t: '链接' }, { t: '结束' }], '非法 r 被丢弃，文字保留');
  } finally {
    await stop();
  }
});
