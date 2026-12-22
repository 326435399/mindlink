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
