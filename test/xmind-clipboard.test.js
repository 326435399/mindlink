import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import v8 from 'node:v8';
import { readXmindClipboard, extractXmindFragmentId } from '../server/xmind-clipboard.js';

test('XMind 剪贴板缓存：按片段 id 还原文稿、图片与层级；失配不误用旧缓存', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'xmind-clip-'));
  const blobDir = path.join(root, 'IndexedDB', 'file__0.indexeddb.blob', '1', '05');
  fs.mkdirSync(blobDir, { recursive: true });
  const png = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
  const frag = '1700000000000-4321';
  const obj = {
    doc: {
      content: [{
        rootTopic: {
          children: {
            attached: [{
              id: 't1', title: '带图节点',
              image: { src: 'xap:resources/a.png', width: 300, height: 200 },
              children: { attached: [{ id: 't2', title: '子节点' }] },
            }],
          },
        },
      }],
      metadata: { _VKPortableDocumentFragmentId: frag },
    },
    resources: { 'resources/a.png': new Uint8Array(png) },
  };
  const header = Buffer.alloc(15); header[0] = 0xff; header[1] = 0x15; header[2] = 0xfe;
  fs.writeFileSync(path.join(blobDir, '575'), Buffer.concat([header, v8.serialize(obj)]));
  const prev = process.env.MINDLINK_XMIND_PROFILE;
  process.env.MINDLINK_XMIND_PROFILE = root;
  try {
    const html = `<div xmind-vk-document-fragment-id="${frag}"><ul><li><p>带图节点</p></li></ul></div>`;
    assert.equal(extractXmindFragmentId(html), frag);
    const found = readXmindClipboard({ html });
    assert.equal(found.ok, true);
    assert.equal(found.fragmentId, frag);
    assert.equal(found.imageCount, 1);
    assert.equal(found.roots.length, 1);
    assert.equal(found.roots[0].title, '带图节点');
    assert.equal(found.roots[0].children[0].title, '子节点');
    assert.deepEqual(Buffer.from(found.roots[0].image.buffer), png);

    const stale = readXmindClipboard({ html: '<div xmind-vk-document-fragment-id="999-1">x</div>' });
    assert.equal(stale.ok, false);
    assert.equal(stale.reason, 'stale-xmind-cache');
    const noId = readXmindClipboard({ html: '<ul><li>无片段标识</li></ul>' });
    assert.equal(noId.ok, false);
    assert.equal(noId.reason, 'no-fragment-id');
  } finally {
    if (prev === undefined) delete process.env.MINDLINK_XMIND_PROFILE; else process.env.MINDLINK_XMIND_PROFILE = prev;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// 新版 XMind 把剪贴板缓存写在 IndexedDB LevelDB 的 WriteBatch 里（*.leveldb/000123.log），没有 blob 文件
function encodeVarint(n) {
  const out = [];
  while (n >= 0x80) { out.push((n & 0x7f) | 0x80); n >>>= 7; }
  out.push(n);
  return Buffer.from(out);
}
function leveldbLogRecord(payload) {
  const header = Buffer.alloc(7);
  header.writeUInt16LE(payload.length, 4);
  header[6] = 1; // FULL
  return Buffer.concat([header, payload]);
}
function leveldbWriteBatch(entries) {
  const head = Buffer.alloc(12);
  head.writeUInt32LE(entries.length, 8);
  const parts = [head];
  for (const [key, value] of entries) {
    parts.push(Buffer.from([1]), encodeVarint(key.length), key, encodeVarint(value.length), value);
  }
  return Buffer.concat(parts);
}

test('XMind 剪贴板缓存（新版 LevelDB WriteBatch）：还原多行标题 / 层级 / 图，失配不误用', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'xmind-clip-ldb-'));
  const ldbDir = path.join(root, 'IndexedDB', 'file__0.indexeddb.leveldb');
  fs.mkdirSync(ldbDir, { recursive: true });
  const png = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
  const frag = '1798032157885-5796';
  const multiline = '如果我们用宏观一点的角度来看\n动画当前主要是用于对现实的复刻和进一步夸张化(所以根源在于像)\n所以核心:抓住动作的精髓';
  const obj = {
    doc: {
      content: [{
        id: 's1', class: 'sheet', rootTopic: {
          id: 'r', class: 'topic', children: {
            attached: [{
              id: 't1', title: '关于动画的思考', image: { src: 'xap:resources/level.png', width: 260, height: 160 }, children: {
                attached: [
                  { id: 't2', title: multiline },
                  { id: 't3', title: '动画能分为几种类型?', children: { attached: [
                    { id: 'c1', title: '类人' }, { id: 'c2', title: '动物' }, { id: 'c3', title: '植物' }, { id: 'c4', title: '物件?' },
                  ] } },
                ],
              },
            }],
          },
        },
      }],
      metadata: { dataStructureVersion: '3', _VKPortableDocumentFragmentId: frag },
      resources: [],
    },
    resources: { 'resources/level.png': new Uint8Array(png) },
  };
  // 模拟真实记录：旧片段 + 新片段两批写入；key 为含 xmind_clipboard 的 IndexedDB 编码键
  const oldObj = { doc: { ...obj.doc, metadata: { _VKPortableDocumentFragmentId: '1700000000000-1111' } }, resources: {} };
  const key = Buffer.from('\x00\x01\x01\x01\x01xmind_clipboard', 'latin1');
  const batch = leveldbWriteBatch([
    [key, v8.serialize(oldObj)],
    [key, v8.serialize(obj)],
  ]);
  fs.writeFileSync(path.join(ldbDir, '000123.log'), Buffer.concat([
    leveldbLogRecord(leveldbWriteBatch([[key, v8.serialize(oldObj)]])),
    leveldbLogRecord(batch),
  ]));
  const prev = process.env.MINDLINK_XMIND_PROFILE;
  process.env.MINDLINK_XMIND_PROFILE = root;
  try {
    const html = `<div xmind-vk-document-fragment-id="${frag}"><ul><li><p>关于动画的思考</p></li></ul></div>`;
    const found = readXmindClipboard({ html });
    assert.equal(found.ok, true);
    assert.equal(found.fragmentId, frag);
    assert.equal(found.imageCount, 1);
    assert.equal(found.roots.length, 1);
    const r = found.roots[0];
    assert.equal(r.title, '关于动画的思考');
    assert.equal(r.children.length, 2);
    assert.equal(r.children[0].title, multiline);
    assert.equal(r.children[1].title, '动画能分为几种类型?');
    assert.deepEqual(r.children[1].children.map((c) => c.title), ['类人', '动物', '植物', '物件?']);
    assert.equal(r.image.filename, 'level.png');
    assert.deepEqual(Buffer.from(r.image.buffer), png);

    const stale = readXmindClipboard({ html: '<div xmind-vk-document-fragment-id="999-1">x</div>' });
    assert.equal(stale.ok, false);
    assert.equal(stale.reason, 'stale-xmind-cache');
  } finally {
    if (prev === undefined) delete process.env.MINDLINK_XMIND_PROFILE; else process.env.MINDLINK_XMIND_PROFILE = prev;
    fs.rmSync(root, { recursive: true, force: true });
  }
});


test('XMind 剪贴板缓存（真实编码兜底）：UTF-16 键 / 记录被改写成裸 V8 数据也能读；片段 id 失配时按根主题校验', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'xmind-clip-real-'));
  const ldbDir = path.join(root, 'IndexedDB', 'file__0.indexeddb.leveldb');
  fs.mkdirSync(ldbDir, { recursive: true });
  const png = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
  const frag = '1796026149693-4634';
  const obj = {
    doc: {
      content: [{
        rootTopic: {
          children: {
            attached: [{
              id: 't1', title: '数据Data', image: { src: 'xap:resources/sub/pic.png', width: 200, height: 120 },
              children: { attached: [{ id: 't2', title: '子节点' }] },
            }],
          },
        },
      }],
      metadata: { _VKPortableDocumentFragmentId: frag },
    },
    // 资源名与 src 路径前缀不一致（真实 XMind 偶尔出现），对象包了一层 data 数组
    resources: { 'resources/pic.png': { data: [...png] } },
  };
  // 真实 Chromium IndexedDB 的字符串键是 UTF-16 编码，不含 ASCII 的 xmind_clipboard 连续字节
  const utf16Key = Buffer.from('xmind_clipboard', 'utf16le');
  assert.equal(utf16Key.includes(Buffer.from('xmind_clipboard', 'latin1')), false);
  fs.writeFileSync(path.join(ldbDir, '000123.log'), leveldbLogRecord(leveldbWriteBatch([[utf16Key, v8.serialize(obj)]])));
  // 另一个日志文件：模拟打包 / 记录结构变化（整条记录就是裸 V8 序列化，不是 WriteBatch）
  const frag2 = '1796026149694-1111';
  const other = JSON.parse(JSON.stringify(obj));
  other.doc.metadata._VKPortableDocumentFragmentId = frag2;
  other.doc.content[0].rootTopic.children.attached[0].title = '另一张图';
  fs.writeFileSync(path.join(ldbDir, '000124.log'), v8.serialize(other));
  const prev = process.env.MINDLINK_XMIND_PROFILE;
  process.env.MINDLINK_XMIND_PROFILE = root;
  try {
    // 1) 片段 id 精确命中（UTF-16 键的 WriteBatch）
    const hit = readXmindClipboard({ html: `<div xmind-vk-document-fragment-id="${frag}"><ul><li><p>数据Data</p></li></ul></div>` });
    assert.equal(hit.ok, true, JSON.stringify(hit));
    assert.equal(hit.matchedBy, 'fragment');
    assert.equal(hit.imageCount, 1);
    assert.deepEqual(Buffer.from(hit.roots[0].image.buffer), png);
    // 2) 裸 V8 记录（非 WriteBatch）仍能按片段 id 命中
    const hit2 = readXmindClipboard({ html: `<div xmind-vk-document-fragment-id="${frag2}"><ul><li><p>另一张图</p></li></ul></div>` });
    assert.equal(hit2.ok, true, JSON.stringify(hit2));
    assert.equal(hit2.roots[0].title, '另一张图');
    // 3) 片段 id 对不上（XMind 还没写完 / 缓存被覆盖），但根主题一致 → 按标题兜底命中
    const byTitle = readXmindClipboard({ html: '<div xmind-vk-document-fragment-id="9999999999999-9"><ul><li><p>数据Data</p><ul><li><p>子节点</p></li></ul></li></ul></div>' });
    assert.equal(byTitle.ok, true, JSON.stringify(byTitle));
    assert.equal(byTitle.matchedBy, 'title');
    assert.equal(byTitle.roots[0].children[0].title, '子节点');
    // 4) 片段 id 与根主题都对不上 → 不能把旧内容误粘进来
    const stale = readXmindClipboard({ html: '<div xmind-vk-document-fragment-id="9999999999999-9"><ul><li><p>完全无关的主题</p></li></ul></div>' });
    assert.equal(stale.ok, false);
    assert.equal(stale.reason, 'stale-xmind-cache');
  } finally {
    if (prev === undefined) delete process.env.MINDLINK_XMIND_PROFILE; else process.env.MINDLINK_XMIND_PROFILE = prev;
    fs.rmSync(root, { recursive: true, force: true });
  }
});
