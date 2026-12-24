import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Vault, parseXmindBuffer, imageDimensions, atomicWriteFileSync } from '../server/vault.js';
import { zipSync, strToU8, unzipSync } from 'fflate';

function fakePng(w, h) {
  const b = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b, 0);
  b.writeUInt32BE(13, 8);
  b.write('IHDR', 12, 'ascii');
  b.writeUInt32BE(w, 16);
  b.writeUInt32BE(h, 20);
  return b;
}

function fakeGif(w, h) {
  const b = Buffer.alloc(20);
  b.write('GIF89a', 0, 'ascii');
  b.writeUInt16LE(w, 6);
  b.writeUInt16LE(h, 8);
  return b;
}

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SAMPLE_XMIND = path.resolve(ROOT, '..', '动画管道_Maya到Unity.xmind');

function tempVault() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mindlink-test-'));
  return { dir, vault: new Vault(dir) };
}

test('创建、保存、重新加载：数据能落盘', () => {
  const { dir, vault } = tempVault();
  const meta = vault.create('测试知识图谱');
  assert.equal(meta.title, '测试知识图谱');
  assert.equal(meta.nodeCount, 1);

  const map = vault.get(meta.id);
  const rootId = map.data.nodeData.id;
  map.data.nodeData.children = [
    { id: 'a1', topic: '第一枝', children: [{ id: 'a11', topic: '叶子' }] },
  ];
  map.links[rootId] = [{ to: `${meta.id}:a1` }];
  const saved = vault.save(meta.id, { title: '改名了', data: map.data, links: map.links });
  assert.equal(saved.title, '改名了');
  assert.equal(saved.nodeCount, 3);
  assert.deepEqual(saved.links[rootId], [{ to: `${meta.id}:a1` }]);

  const reloaded = new Vault(dir);
  const again = reloaded.get(meta.id);
  assert.equal(again.title, '改名了');
  assert.equal(again.data.nodeData.topic, '测试知识图谱');
  assert.equal(again.data.nodeData.children[0].topic, '第一枝');
  assert.equal(again.resolvedLinks[rootId][0].label, '第一枝');
});

test('链接裁剪：指向不存在节点的链接会被丢弃', () => {
  const { vault } = tempVault();
  const a = vault.create('A');
  const map = vault.get(a.id);
  const rootId = map.data.nodeData.id;
  map.data.nodeData.children = [{ id: 'n1', topic: '节点1' }];
  const saved = vault.save(a.id, {
    data: map.data,
    links: {
      [rootId]: [
        { to: `${a.id}:n1` },
        { to: `${a.id}:不存在的节点` },
        { to: 'm_ghost:n1' },
        { url: 'https://example.com' },
      ],
    },
  });
  assert.equal(saved.links[rootId].length, 2);
  assert.equal(saved.resolvedLinks[rootId][0].exists, true);
  assert.equal(saved.resolvedLinks[rootId][1].type, 'url');
});

test('反向链接、跨文件搜索、删除清理', () => {
  const { vault } = tempVault();
  const a = vault.create('动画原理');
  const b = vault.create('求职计划');

  const mapA = vault.get(a.id);
  mapA.data.nodeData.children = [
    { id: 'a1', topic: '挤压与拉伸', note: '物理可信度的核心，卡扣可以拿来做例子' },
  ];
  vault.save(a.id, { data: mapA.data, links: {} });

  const mapB = vault.get(b.id);
  mapB.data.nodeData.children = [{ id: 'b1', topic: '作品集要用卡扣打样' }];
  vault.save(b.id, {
    data: mapB.data,
    links: { b1: [{ to: `${a.id}:a1` }] },
  });

  const backs = vault.backlinks(a.id, 'a1');
  assert.equal(backs.length, 1);
  assert.equal(backs[0].mapId, b.id);
  assert.equal(backs[0].nodeId, 'b1');

  const hits = vault.search('卡扣');
  assert.equal(hits.length, 2);
  assert.ok(hits.some((h) => h.mapId === a.id && h.field === 'note'));
  assert.ok(hits.some((h) => h.mapId === b.id && h.field === 'topic'));

  // 删除目标节点后，来源图里指向它的链接会被自动清理
  mapA.data.nodeData.children = [];
  vault.save(a.id, { data: mapA.data, links: {} });
  assert.equal(vault.backlinks(a.id, 'a1').length, 0);
  assert.equal(vault.get(b.id).links.b1, undefined);

  // 删除整张图，来源图链接也被清理
  mapA.data.nodeData.children = [{ id: 'a2', topic: '待删除' }];
  vault.save(a.id, { data: mapA.data, links: {} });
  mapB.data.nodeData.children = [{ id: 'b1', topic: 'x' }];
  const linkSaved = vault.save(b.id, { data: mapB.data, links: { b1: [{ to: `${a.id}:a2` }] } });
  assert.equal(linkSaved.resolvedLinks.b1[0].exists, true);
  const aFile = path.join(vault.dir, vault.list().find((m) => m.id === a.id).fileName);
  assert.ok(vault.delete(a.id));
  assert.equal(fs.existsSync(aFile), false);
  assert.equal(vault.get(b.id).links.b1, undefined);
});

test('导入 .xmind：四张画布进入 vault', (t) => {
  if (!fs.existsSync(SAMPLE_XMIND)) return t.skip('缺少示例 xmind');
  const { vault } = tempVault();
  const created = vault.importXmindBuffer(fs.readFileSync(SAMPLE_XMIND));
  assert.equal(created.length, 4);
  assert.equal(created[0].title, '01 路线图 · 六道通行证');
  const map = vault.get(created[0].id);
  assert.match(map.data.nodeData.topic, /Maya → Unity/);
  assert.ok(map.nodeCount > 20);
  // 导入后可以跨这些图搜索
  const hits = vault.search('Day-0');
  assert.ok(hits.length > 0);
});

test('非法 xmind 给出可读错误', () => {
  assert.throws(() => parseXmindBuffer(Buffer.from('not a zip')), /无法解压/);
});

test('导入 .xmind 命名：优先用上传的文件名，而不是 XMind 默认的「画布 1」', () => {
  const { vault } = tempVault();
  const mk = (sheets) => Buffer.from(zipSync({ 'content.json': strToU8(JSON.stringify(sheets)) }));
  const sheet = (title, rootTitle) => ({ id: 's-' + title, title, rootTopic: { id: 'r-' + title, title: rootTitle, children: { attached: [{ id: 'c', title: '子节点' }] } } });

  // 单画布：画布名是默认「画布 1」→ 用文件名
  let created = vault.importXmindBuffer(mk([sheet('画布 1', '冒险岛攻略')]), { filename: '冒险岛攻略.xmind' });
  assert.deepEqual(created.map((m) => m.title), ['冒险岛攻略']);
  assert.equal(vault.get(created[0].id).data.nodeData.children[0].topic, '子节点');

  // 多画布：默认画布名用「文件名 / 文件名 2」；有意义的画布名用「文件名 - 画布名」
  created = vault.importXmindBuffer(
    mk([sheet('画布 1', 'a'), sheet('Canvas 2', 'b'), sheet('隐藏地图', 'c')]),
    { filename: '冒险岛合集.xmind' }
  );
  assert.deepEqual(created.map((m) => m.title), ['冒险岛合集', '冒险岛合集 2', '冒险岛合集 - 隐藏地图']);

  // 没有文件名：默认画布名退回根主题，有意义的画布名保留原样
  created = vault.importXmindBuffer(mk([sheet('画布 1', '真正的主题'), sheet('路线图', 'x')]));
  assert.deepEqual(created.map((m) => m.title), ['真正的主题', '路线图']);

  // 带路径的文件名只取文件名部分，去掉扩展名
  created = vault.importXmindBuffer(mk([sheet('Sheet 1', 'x')]), { filename: 'C:////资料////收纳////整理清单.xmind' });
  assert.equal(created[0].title, '整理清单');
});

test('图片尺寸：PNG / GIF / JPEG，以及按最大尺寸等比缩放', () => {
  assert.deepEqual(imageDimensions(fakePng(1200, 600)), { width: 1200, height: 600 });
  assert.deepEqual(imageDimensions(fakeGif(64, 48)), { width: 64, height: 48 });
  // JPEG: SOI + SOF0(height=300,width=400)
  const jpg = Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x01, 0x2c, 0x01, 0x90, 0x00, 0x00]);
  assert.deepEqual(imageDimensions(jpg), { width: 400, height: 300 });
});

test('资源保存：哈希去重 + GIF 原样保留 + 尺寸返回', () => {
  const { vault } = tempVault();
  const gif = fakeGif(64, 48);
  const a = vault.saveAsset(gif, { mime: 'image/gif', filename: '动图.gif' });
  const b = vault.saveAsset(gif, { mime: 'image/gif', filename: '另一个名字.gif' });
  assert.equal(a.url, b.url);
  assert.match(a.url, /^\/assets\/[a-f0-9]{20}\.gif$/);
  assert.equal(a.width, 64);
  assert.equal(a.height, 48);
  assert.equal(a.mime, 'image/gif');
  const stored = vault.assetPath(a.url.split('/').pop());
  assert.ok(stored);
  assert.deepEqual(fs.readFileSync(stored.path), gif);
  assert.throws(() => vault.saveAsset(Buffer.from('x'), { mime: 'application/zip', filename: 'a.zip' }), /不支持/);
});

function fakeDocx(text) {
  return Buffer.from(
    zipSync({
      '[Content_Types].xml': strToU8(
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
          '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
          '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
          '<Default Extension="xml" ContentType="application/xml"/>' +
          '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
          '</Types>'
      ),
      '_rels/.rels': strToU8(
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
          '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
          '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>' +
          '</Relationships>'
      ),
      'word/document.xml': strToU8(
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
          '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' +
          `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>` +
          '</w:body></w:document>'
      ),
    })
  );
}

test('节点 rich 与 media 字段：保存、重载、裁剪无效字段', () => {
  const { dir, vault } = tempVault();
  const a = vault.create('富文本图');
  const map = vault.get(a.id);
  const rootId = map.data.nodeData.id;
  map.data.nodeData.children = [
    {
      id: 'n1',
      topic: '抓住动作的精髓',
      rich: [
        { t: '抓住', b: true },
        { t: '动作', c: '#d93025', evil: 'x' },
        { t: '的精髓' },
      ],
      media: [
        { kind: 'video', url: '/assets/abc.mp4', name: 'demo.mp4', size: 10 },
        { kind: 'url', provider: 'bilibili', url: 'https://www.bilibili.com/video/BV1xx411c7mD', title: '参考' },
        { kind: 'markdown', url: '/assets/def.md', name: '笔记.md' },
        { url: '' },
        null,
      ],
    },
    { id: 'n2', topic: '空格式' },
  ];
  const saved = vault.save(a.id, { data: map.data, links: {} });
  assert.ok(saved);
  const reloaded = new Vault(dir).get(a.id);
  const [n1, n2] = reloaded.data.nodeData.children;
  assert.deepEqual(n1.rich, [
    { t: '抓住', b: true },
    { t: '动作', c: '#d93025' },
    { t: '的精髓' },
  ]);
  assert.equal(n1.media.length, 3);
  assert.equal(n1.media[1].provider, 'bilibili');
  // 文本与 rich 不一致时 rich 会被保留到前端再合并；空 media 不落盘
  assert.equal(n2.rich, undefined);
  assert.equal(n2.media, undefined);
  assert.ok(rootId);
});

test('rich 行内链接：目标删除后自动清理链接标记，保留文字', () => {
  const { vault } = tempVault();
  const target = vault.create('目标图');
  const tMap = vault.get(target.id);
  tMap.data.nodeData.children = [{ id: 't1', topic: '目标节点' }];
  vault.save(target.id, { data: tMap.data, links: {} });

  const src = vault.create('来源图');
  const sMap = vault.get(src.id);
  sMap.data.nodeData.children = [
    {
      id: 's1',
      topic: '先看目标节点再说',
      rich: [
        { t: '先看' },
        { t: '目标节点', l: `mindlink://${target.id}:t1` },
        { t: '再说' },
      ],
    },
  ];
  // 行内链接同时登记到 links，反向链接才能被统计到
  const saved = vault.save(src.id, {
    data: sMap.data,
    links: { s1: [{ to: `${target.id}:t1` }] },
  });
  assert.equal(saved.links.s1.length, 1);
  assert.equal(vault.backlinks(target.id, 't1').length, 1);
  assert.equal(saved.data.nodeData.children[0].rich[1].l, `mindlink://${target.id}:t1`);

  // 删除目标整张图 → 来源图的行内链接标记与 links 一起被清理
  vault.delete(target.id);
  const after = vault.get(src.id);
  assert.equal(after.links.s1, undefined);
  assert.equal(after.data.nodeData.children[0].rich[1].l, undefined);
  assert.equal(after.data.nodeData.children[0].rich.map((r) => r.t).join(''), '先看目标节点再说');
});

test('文档附件：md / txt / docx 预览转换，pdf 原样返回，doc 给出提示', async () => {
  const { vault } = tempVault();
  const md = vault.saveAsset(Buffer.from('# 标题\n\n- **要点**：抓帧\n'), { mime: 'text/markdown', filename: '笔记.md' });
  assert.equal(md.kind, 'document');
  assert.equal(md.docKind, 'markdown');
  const mdPreview = await vault.previewAsset(md.fileName);
  assert.equal(mdPreview.kind, 'html');
  assert.match(mdPreview.html, /<h1[^>]*>标题<\/h1>/);
  assert.match(mdPreview.html, /<strong>要点<\/strong>/);

  const txt = vault.saveAsset(Buffer.from('纯文本 内容'), { mime: 'text/plain', filename: '记录.txt' });
  assert.equal(txt.docKind, 'text');
  const txtPreview = await vault.previewAsset(txt.fileName);
  assert.equal(txtPreview.kind, 'text');
  assert.equal(txtPreview.text, '纯文本 内容');

  const docx = vault.saveAsset(fakeDocx('来自 Word 的段落'), { mime: '', filename: '方案.docx' });
  assert.equal(docx.docKind, 'docx');
  const docxPreview = await vault.previewAsset(docx.fileName);
  assert.equal(docxPreview.kind, 'html');
  assert.match(docxPreview.html, /来自 Word 的段落/);

  const pdf = vault.saveAsset(Buffer.from('%PDF-1.4 fake'), { mime: 'application/pdf', filename: '图纸.pdf' });
  assert.equal(pdf.docKind, 'pdf');
  const pdfPreview = await vault.previewAsset(pdf.fileName);
  assert.equal(pdfPreview.kind, 'pdf');
  assert.equal(pdfPreview.url, pdf.url);

  const doc = vault.saveAsset(Buffer.from('old doc bytes'), { mime: '', filename: '旧版.doc' });
  await assert.rejects(() => vault.previewAsset(doc.fileName), /另存为 \.docx/);

  const video = vault.saveAsset(Buffer.from('fake video bytes'), { mime: 'video/mp4', filename: '演示.mp4' });
  assert.equal(video.kind, 'video');
  assert.equal(video.width, undefined);
  await assert.rejects(() => vault.previewAsset('../../package.json'), /资源不存在/);
});

test('大文件流式入库 saveAssetFromFile：按哈希落盘、去重、清理临时文件', async () => {
  const { vault } = tempVault();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mindlink-upload-'));
  const bytes = Buffer.from('fake mp4 bytes for streaming upload');
  const f1 = path.join(tmpDir, 'a.tmp');
  fs.writeFileSync(f1, bytes);
  const saved = await vault.saveAssetFromFile(f1, { mime: 'video/mp4', filename: '大视频.mp4', size: bytes.length });
  assert.match(saved.url, /^\/assets\/[a-f0-9]{20}\.mp4$/);
  assert.equal(saved.kind, 'video');
  assert.equal(saved.playable, true);
  assert.equal(saved.name, '大视频.mp4');
  assert.equal(saved.size, bytes.length);
  assert.equal(fs.existsSync(f1), false, '临时文件已搬进 assets');
  // 同内容再传：去重（同一 url），临时文件被清理
  const f2 = path.join(tmpDir, 'b.tmp');
  fs.writeFileSync(f2, bytes);
  const again = await vault.saveAssetFromFile(f2, { mime: 'video/mp4', filename: '另一个名字.mp4', size: bytes.length });
  assert.equal(again.url, saved.url);
  assert.equal(fs.existsSync(f2), false);
  // 不支持的类型：报错并清理临时文件
  const f3 = path.join(tmpDir, 'c.tmp');
  fs.writeFileSync(f3, bytes);
  await assert.rejects(() => vault.saveAssetFromFile(f3, { mime: 'application/zip', filename: 'x.zip' }), /不支持的文件类型/);
  assert.equal(fs.existsSync(f3), false);
});

test('导入带图片与 GIF 的 xmind：资源落到 assets，节点 image 带尺寸', () => {
  const { vault } = tempVault();
  const png = fakePng(1200, 600);
  const gif = fakeGif(64, 48);
  const content = [
    {
      id: 'sheet-photo',
      title: '带图片的知识图谱',
      rootTopic: {
        id: 'root',
        title: '根主题',
        children: {
          attached: [
            { id: 'n1', title: '截图节点', image: { src: 'xap:resources/pic.png' } },
            { id: 'n2', title: 'GIF 节点', image: { src: 'xap:resources/anim.gif' } },
          ],
        },
      },
    },
  ];
  const zipBuf = Buffer.from(
    zipSync({
      'content.json': strToU8(JSON.stringify(content)),
      'resources/pic.png': png,
      'resources/anim.gif': gif,
    })
  );
  const created = vault.importXmindBuffer(zipBuf);
  const map = vault.get(created[0].id);
  const [n1, n2] = map.data.nodeData.children;
  assert.match(n1.image.url, /^\/assets\/.+\.png$/);
  assert.equal(n1.image.width, 280);
  assert.equal(n1.image.height, 140);
  assert.equal(n2.image.width, 64);
  assert.equal(n2.image.height, 48);
  const gifFile = vault.assetPath(n2.image.url.split('/').pop());
  assert.ok(gifFile);
  assert.deepEqual(fs.readFileSync(gifFile.path), gif);
  // 图片数据也能被全局搜索到节点
  const results = vault.search('GIF');
  assert.equal(results.length, 1);
});

test('导入 xmind 图片缺失 / 读取失败：计入导入明细，其余内容照常导入', () => {
  const { vault } = tempVault();
  const content = [
    {
      id: 'sheet-report',
      title: '图片异常',
      rootTopic: {
        id: 'root',
        title: '根主题',
        children: {
          attached: [
            { id: 'ok', title: '正常图片', image: { src: 'xap:resources/pic.png' } },
            { id: 'missing', title: '缺失图片', image: { src: 'xap:resources/not-in-zip.png' } },
            { id: 'bad', title: '坏内嵌图', image: { src: 'data:image/png,%E0%A4%A' } },
            { id: 'plain', title: '普通节点' },
          ],
        },
      },
    },
  ];
  const zipBuf = Buffer.from(
    zipSync({
      'content.json': strToU8(JSON.stringify(content)),
      'resources/pic.png': fakePng(40, 20),
    })
  );
  const report = {};
  const created = vault.importXmindBuffer(zipBuf, { filename: '图片异常.xmind', report });
  assert.equal(created.length, 1);
  // 3 个带图引用：1 成功 / 1 包里缺资源 / 1 内嵌 data URI 解码失败
  assert.equal(report.images.total, 3);
  assert.equal(report.images.imported, 1);
  assert.deepEqual(report.images.missing, ['not-in-zip.png']);
  assert.equal(report.images.failed.length, 1);
  assert.equal(report.images.failed[0].image, '内嵌图片');
  assert.ok(report.images.failed[0].error);
  // 图片异常不影响文字与正常图片
  const map = vault.get(created[0].id);
  const [okNode, missNode, badNode, plainNode] = map.data.nodeData.children;
  assert.match(okNode.image.url, /^\/assets\/.+\.png$/);
  assert.equal(missNode.image, undefined);
  assert.equal(missNode.topic, '缺失图片');
  assert.equal(badNode.image, undefined);
  assert.equal(badNode.topic, '坏内嵌图');
  assert.equal(plainNode.topic, '普通节点');

  // importXmindPath 也要把 report 透传下去
  const file = path.join(tempVault().dir, '图片异常.xmind');
  fs.writeFileSync(file, zipBuf);
  const report2 = {};
  vault.importXmindPath(file, { folder: '导入/异常', report: report2 });
  assert.equal(report2.images.total, 3);
  assert.deepEqual(report2.images.missing, ['not-in-zip.png']);
});

function backupManifest(zipBuf) {
  const zip = unzipSync(new Uint8Array(zipBuf));
  return { zip, manifest: JSON.parse(Buffer.from(zip['mindlink-backup.json']).toString('utf8')) };
}

test('备份导出 / 恢复：知识图谱、富文本、行内链接、图片与文档附件完整搬运', async () => {
  const src = tempVault();
  const a = src.vault.create('A 图');
  const b = src.vault.create('B 图');
  const png = fakePng(300, 200);
  const img = src.vault.saveAsset(png, { mime: 'image/png', filename: '截图.png' });
  const doc = src.vault.saveAsset(Buffer.from('# 笔记\n\n正文'), { mime: 'text/markdown', filename: '笔记.md' });
  const unused = src.vault.saveAsset(Buffer.from('orphan'), { mime: 'text/plain', filename: '孤儿.txt' });

  // 先建好目标节点，再建来源链接（保存时会裁剪指向不存在节点的链接）
  const mapB = src.vault.get(b.id);
  mapB.data.nodeData.children = [{ id: 'b1', topic: '目标节点' }];
  src.vault.save(b.id, { data: mapB.data, links: {} });

  const mapA = src.vault.get(a.id);
  mapA.data.nodeData.children = [
    { id: 'a1', topic: '节点一' },
    {
      id: 'a2',
      topic: '含图与文档',
      image: { url: img.url, width: img.width, height: img.height },
      media: [{ kind: 'markdown', url: doc.url, name: '笔记.md', size: doc.size }],
      rich: [{ t: '含图', b: true }, { t: '与文档', l: `mindlink://${b.id}:b1` }],
    },
  ];
  src.vault.save(a.id, { data: mapA.data, links: { a2: [{ to: `${b.id}:b1` }] } });

  // 全部备份
  const full = src.vault.exportBuffer(null);
  const { zip, manifest } = backupManifest(full);
  assert.equal(manifest.app, 'MindLink');
  assert.equal(manifest.maps.length, 2);
  assert.ok(zip[`assets/${img.fileName}`]);
  assert.ok(zip[`assets/${doc.fileName}`]);
  assert.ok(zip[`assets/${unused.fileName}`]);

  // 单图备份：只带自己引用的附件
  const onlyA = src.vault.exportBuffer(a.id);
  const { zip: zipA, manifest: manA } = backupManifest(onlyA);
  assert.equal(manA.maps.length, 1);
  assert.equal(manA.maps[0].id, a.id);
  assert.ok(zipA[`assets/${img.fileName}`]);
  assert.ok(zipA[`assets/${doc.fileName}`]);
  assert.equal(zipA[`assets/${unused.fileName}`], undefined);

  // 恢复到全新目录
  const dstDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mindlink-restore-'));
  const dst = new Vault(dstDir);
  const restored = dst.importBackupBuffer(full);
  assert.equal(restored.length, 2);
  const ra = dst.get(a.id);
  const rb = dst.get(b.id);
  assert.equal(ra.title, 'A 图');
  assert.equal(ra.nodeCount, 3);
  const [n1, n2] = ra.data.nodeData.children;
  assert.equal(n1.topic, '节点一');
  assert.equal(n2.rich[0].b, true);
  assert.equal(n2.media[0].kind, 'markdown');
  assert.equal(ra.resolvedLinks.a2[0].exists, true);
  assert.equal(ra.resolvedLinks.a2[0].label, '目标节点');
  assert.equal(dst.backlinks(b.id, 'b1').length, 1);
  assert.equal(rb.data.nodeData.children[0].topic, '目标节点');
  // 附件文件确实落盘，预览可用
  assert.ok(dst.assetPath(img.fileName));
  assert.ok(dst.assetPath(doc.fileName));
  const preview = await dst.previewAsset(doc.fileName);
  assert.match(preview.html, /笔记/);

  // 重复导入应覆盖而不是产生重复图
  const again = dst.importBackupBuffer(full);
  assert.equal(again.length, 2);
  assert.equal(dst.maps.size, 2);
  // 坏文件
  assert.throws(() => dst.importBackupBuffer(Buffer.from('not a zip')), /无法解压/);
  assert.throws(() => dst.importBackupBuffer(Buffer.from(zipSync({ 'x.txt': strToU8('x') }))), /找不到/);
});

test('星空图谱建链接 linkNodes：跨图 / 同图 / 去重 / 防自链 / 校验节点', () => {
  const { vault, dir } = tempVault();
  const a = vault.create('图 A');
  const b = vault.create('图 B');
  const ma = vault.get(a.id);
  ma.data.nodeData.children = [{ id: 'a1', topic: '甲一' }, { id: 'a2', topic: '甲二' }];
  vault.save(a.id, { data: ma.data, links: {} });
  const mb = vault.get(b.id);
  mb.data.nodeData.children = [{ id: 'b1', topic: '乙一' }];
  vault.save(b.id, { data: mb.data, links: {} });

  // 跨图：a1 → b1
  const r1 = vault.linkNodes(a.id, 'a1', b.id, 'b1');
  assert.equal(r1.ok, true);
  assert.equal(r1.created, true);
  assert.equal(r1.mapId, a.id);
  assert.deepEqual(r1.from, { mapId: a.id, nodeId: 'a1' });
  assert.deepEqual(r1.to, { mapId: b.id, nodeId: 'b1' });
  assert.deepEqual(vault.get(a.id).links.a1, [{ to: `${b.id}:b1` }]);
  // 双向：目标节点的出链里同时出现源节点，两边都能直接跳
  assert.deepEqual(vault.get(b.id).links.b1, [{ to: `${a.id}:a1` }]);
  assert.equal(vault.backlinks(b.id, 'b1').length, 1);
  assert.equal(vault.backlinks(b.id, 'b1')[0].nodeId, 'a1');
  assert.equal(vault.backlinks(a.id, 'a1').length, 1);
  assert.equal(vault.backlinks(a.id, 'a1')[0].nodeId, 'b1');
  // 入链聚合（节点角标 / 右键菜单）：两边的节点都能看到对方
  assert.equal(vault.get(b.id).incomingLinks.b1[0].nodeId, 'a1');
  assert.equal(vault.get(b.id).incomingLinks.b1[0].mapId, a.id);
  assert.equal(vault.get(a.id).incomingLinks.a1[0].nodeId, 'b1');
  assert.equal(r1.bidirectional, true);
  assert.equal(r1.createdForward, true);
  assert.equal(r1.createdReverse, true);
  assert.deepEqual(r1.changedMaps.map((m) => m.id).sort(), [a.id, b.id].sort());
  // 星空图谱里双向条目合并成一条边，并标记 bidirectional，不会重复算两条链接或两个箭头
  const linkEdges = vault.graph().links.filter((e) => e.kind === 'link');
  assert.equal(linkEdges.length, 1);
  assert.equal(linkEdges[0].bidirectional, true);
  // 边的 source / target 方向由两端随机地图 ID 归一化决定，这里只断言两端集合，避免随机 ID 抖动
  assert.deepEqual([linkEdges[0].source, linkEdges[0].target].sort(), [`${a.id}:a1`, `${b.id}:b1`].sort());

  // 重复建立：不重复写入、不改动 updatedAt
  const beforeDup = vault.get(a.id).updatedAt;
  const r2 = vault.linkNodes(a.id, 'a1', b.id, 'b1');
  assert.equal(r2.ok, true);
  assert.equal(r2.created, false);
  assert.equal(r2.createdForward, false);
  assert.equal(r2.createdReverse, false);
  assert.equal(vault.get(a.id).links.a1.length, 1);
  assert.equal(vault.get(b.id).links.b1.length, 1);
  assert.equal(vault.get(a.id).updatedAt, beforeDup);
  assert.ok(vault.get(a.id).resolvedLinks.a1[0].exists);

  // 同图：a1 ↔ a2（节点 ID 跨图可能重名，必须带图 ID 区分）；两边出链同时写入
  const r3 = vault.linkNodes(a.id, 'a1', a.id, 'a2');
  assert.equal(r3.created, true);
  assert.deepEqual(r3.changedMaps.map((m) => m.id), [a.id]);
  assert.deepEqual(vault.get(a.id).links.a1.map((l) => l.to), [`${b.id}:b1`, `${a.id}:a2`]);
  assert.deepEqual(vault.get(a.id).links.a2, [{ to: `${a.id}:a1` }]);
  assert.equal(vault.graph().links.filter((e) => e.kind === 'link').length, 2);

  // 只有单向旧数据时再建立一次：只补反向条目，正向不重复写，created 为 true
  const mb2 = vault.get(b.id);
  vault.save(b.id, { data: mb2.data, links: {} }); // 模拟旧数据只有 a1 → b1，没有 b1 → a1
  assert.equal(vault.get(b.id).links.b1, undefined);
  const repair = vault.linkNodes(a.id, 'a1', b.id, 'b1');
  assert.equal(repair.created, true);
  assert.equal(repair.createdForward, false);
  assert.equal(repair.createdReverse, true);
  assert.deepEqual(vault.get(a.id).links.a1.map((l) => l.to), [`${b.id}:b1`, `${a.id}:a2`]);
  assert.deepEqual(vault.get(b.id).links.b1, [{ to: `${a.id}:a1` }]);

  // 防自链
  const self = vault.linkNodes(a.id, 'a1', a.id, 'a1');
  assert.equal(self.ok, false);
  assert.equal(self.status, 400);
  assert.match(self.error, /自己/);

  // 缺参数 / 图不存在 / 节点不存在
  assert.equal(vault.linkNodes('', 'a1', b.id, 'b1').status, 400);
  assert.equal(vault.linkNodes('nope', 'a1', b.id, 'b1').status, 404);
  assert.equal(vault.linkNodes(a.id, 'nope', b.id, 'b1').status, 404);
  assert.equal(vault.linkNodes(a.id, 'a1', 'nope', 'b1').status, 404);
  assert.equal(vault.linkNodes(a.id, 'a1', b.id, 'nope').status, 404);

  // 重新加载：双向链接都已落盘，指向目标图被删后自动清理
  const reloaded = new Vault(dir);
  assert.deepEqual(reloaded.get(a.id).links.a1, [{ to: `${b.id}:b1` }, { to: `${a.id}:a2` }]);
  assert.deepEqual(reloaded.get(b.id).links.b1, [{ to: `${a.id}:a1` }]);
  assert.deepEqual(reloaded.get(a.id).links.a2, [{ to: `${a.id}:a1` }]);
  reloaded.delete(b.id);
  assert.deepEqual(reloaded.get(a.id).links.a1, [{ to: `${a.id}:a2` }]);
  assert.deepEqual(reloaded.get(a.id).links.a2, [{ to: `${a.id}:a1` }]);
});

test('移除双链 unlinkNodes：两边出链一起删，并清掉节点文字里的行内链接标记', () => {
  const { vault } = tempVault();
  const a = vault.create('图甲');
  const b = vault.create('图乙');
  const ma = vault.get(a.id);
  ma.data.nodeData.children = [{ id: 'a1', topic: '甲一' }];
  vault.save(a.id, { data: ma.data, links: {} });
  const mb = vault.get(b.id);
  mb.data.nodeData.children = [{ id: 'b1', topic: '乙一' }];
  vault.save(b.id, { data: mb.data, links: {} });

  vault.linkNodes(a.id, 'a1', b.id, 'b1');
  // 给 a1 加一段行内链接文字，模拟从文字建立的链接
  const cur = vault.get(a.id);
  cur.data.nodeData.children[0].topic = '去乙一看看';
  cur.data.nodeData.children[0].rich = [
    { t: '去' },
    { t: '乙一', l: `mindlink://${b.id}:b1` },
    { t: '看看' },
  ];
  vault.save(a.id, { data: cur.data, links: cur.links });
  assert.deepEqual(vault.get(a.id).links.a1, [{ to: `${b.id}:b1` }]);

  const res = vault.unlinkNodes(a.id, 'a1', b.id, 'b1');
  assert.equal(res.ok, true);
  assert.equal(res.removed, true);
  assert.deepEqual(res.changedMaps.map((m) => m.id).sort(), [a.id, b.id].sort());
  assert.equal(vault.get(a.id).links.a1, undefined);
  assert.equal(vault.get(b.id).links.b1, undefined);
  // 文字保留，行内链接标记被清掉；没有其它格式时整个 rich 被删
  const after = vault.get(a.id);
  assert.equal(after.data.nodeData.children[0].topic, '去乙一看看');
  assert.equal(after.data.nodeData.children[0].rich, undefined);
  // 再移除一次：无变化不报错
  const again = vault.unlinkNodes(a.id, 'a1', b.id, 'b1');
  assert.equal(again.ok, true);
  assert.equal(again.removed, false);

  // 校验
  assert.equal(vault.unlinkNodes('', 'a1', b.id, 'b1').status, 400);
  assert.equal(vault.unlinkNodes('nope', 'a1', b.id, 'b1').status, 404);
  assert.equal(vault.unlinkNodes(a.id, 'a1', a.id, 'a1').status, 400);
});

test('视频扩展格式：mkv / ts / avi / mov 等按视频资源接收；转码失败时保留原文件并标记需本地播放器', async () => {
  const { vault } = tempVault();
  for (const [name, mime, ext] of [
    ['录屏.mkv', 'video/x-matroska', 'mkv'],
    ['直播.ts', 'video/mp2t', 'ts'],
    ['老视频.avi', 'video/x-msvideo', 'avi'],
    ['手机.mov', 'video/quicktime', 'mov'],
    ['动画.flv', 'video/x-flv', 'flv'],
  ]) {
    const saved = vault.saveAsset(Buffer.from('fake ' + ext), { mime, filename: name });
    assert.equal(saved.kind, 'video');
    assert.equal(saved.mime, mime);
    assert.match(saved.url, new RegExp('\\.' + ext + '$'));
  }
  // 坏数据走上传入口：不能转码时退回原文件并标记 needsPlayer（不抛异常）
  const broken = await vault.saveAssetPlayable(Buffer.from('not a real video'), { mime: 'video/x-matroska', filename: '损坏.mkv' });
  assert.equal(broken.kind, 'video');
  assert.equal(broken.playable, false);
  assert.equal(broken.needsPlayer, true);
  assert.equal(broken.name, '损坏.mkv');
  // 原生 mp4 不转码，直接可用
  const mp4 = await vault.saveAssetPlayable(Buffer.from('fake mp4'), { mime: 'video/mp4', filename: '直接.mp4' });
  assert.equal(mp4.kind, 'video');
  assert.match(mp4.url, /\.mp4$/);
  assert.equal(mp4.converted, undefined);
});

test('分类文件夹：创建多级、移动知识图谱、重命名子树、删除限制与持久化', () => {
  const { dir, vault } = tempVault();
  const a = vault.create('学习图', '学习/Unity');
  const b = vault.create('工作图', '工作');
  assert.equal(a.folder, '学习/Unity');
  assert.deepEqual([...vault.listFolders()].sort(), ['学习', '学习/Unity', '工作'].sort());
  assert.equal(vault.get(a.id).folder, '学习/Unity');

  // 移动到新路径会自动补出父文件夹
  const moved = vault.moveMap(b.id, '学习/业务');
  assert.equal(moved.folder, '学习/业务');
  assert.equal(vault.moveMap(a.id, '学习/Unity').folder, '学习/Unity');
  assert.equal(vault.moveMap(a.id, '').folder, '');

  // 重命名父文件夹：子文件夹和知识图谱一起改路径
  vault.moveMap(a.id, '学习/Unity');
  const renamed = vault.renameFolder('学习', '知识体系');
  assert.equal(renamed.maps, 2);
  assert.deepEqual([...vault.listFolders()].sort(), ['工作', '知识体系', '知识体系/Unity', '知识体系/业务'].sort());
  assert.equal(vault.get(a.id).folder, '知识体系/Unity');
  assert.equal(vault.get(b.id).folder, '知识体系/业务');
  // 不能移动到自身子文件夹、不能与已有文件夹冲突
  assert.throws(() => vault.renameFolder('知识体系', '知识体系/子'), /子文件夹/);
  vault.createFolder('工作/子');
  assert.throws(() => vault.renameFolder('知识体系', '工作'), /同名文件夹/);

  // 删除限制：非空文件夹拒绝删除；空文件夹可删
  assert.throws(() => vault.deleteFolder('知识体系'), /还有/);
  assert.throws(() => vault.deleteFolder('工作'), /还有/);
  assert.equal(vault.deleteFolder('工作/子').folder, '工作/子');
  assert.throws(() => vault.deleteFolder('知识体系/Unity'), /还有/);
  vault.moveMap(a.id, '');
  vault.moveMap(b.id, '');
  assert.equal(vault.deleteFolder('知识体系/Unity').folder, '知识体系/Unity');
  assert.equal(vault.deleteFolder('知识体系/业务').folder, '知识体系/业务');
  assert.equal(vault.deleteFolder('知识体系').folder, '知识体系');
  assert.deepEqual(vault.listFolders(), ['工作']);

  // 重新加载后文件夹与归属保留（含显式创建的空文件夹）
  vault.createFolder('归档/2026');
  const reloaded = new Vault(dir);
  assert.deepEqual([...reloaded.listFolders()].sort(), ['工作', '归档', '归档/2026'].sort());
  assert.equal(reloaded.get(a.id).folder, '');
  assert.equal(reloaded.moveMap(a.id, '归档/2026').folder, '归档/2026');
  // 归一化路径：反斜杠、首尾斜杠、.. 被清理
  assert.equal(reloaded.moveMap(a.id, '/归档/./2026/../2026//').folder, '归档/2026');
});

test('导入 xmind 可指定分类文件夹；导出备份保留 folder', () => {
  const { vault } = tempVault();
  if (!fs.existsSync(SAMPLE_XMIND)) return;
  const created = vault.importXmindPath(SAMPLE_XMIND, { folder: '导入/示范' });
  assert.ok(created.length >= 1);
  assert.equal(created[0].folder, '导入/示范');
  const buf = vault.exportBuffer();
  const { vault: v2 } = tempVault();
  const restored = v2.importBackupBuffer(buf);
  assert.equal(restored.find((m) => m.id === created[0].id).folder, '导入/示范');
  assert.ok('导入/示范' in Object.fromEntries(v2.listFolders().map((p) => [p, 1])));
  assert.ok(v2.listFolders().includes('导入'));
});

test('搜索：地图标题/文件夹上下文、备注别名与自然语言查询兜底', () => {
  const { vault } = tempVault();
  const map = vault.create('Maya · 建模', '知识库/Maya');
  const rec = vault.get(map.id);
  rec.data.nodeData.children = [
    { id: 'snap1', topic: '捕捉工具', note: '检索别名：吸附 / 捕捉 / Snap\n来源（1 处）' },
    { id: 'other1', topic: '渲染设置' },
    { id: 'joint1', topic: '在两个骨骼中间增加一个插入的骨骼' },
  ];
  vault.save(map.id, { title: rec.title, data: rec.data, links: {} });
  // 地图标题作为上下文：「Maya 吸附」命中该地图里带吸附别名/备注的节点
  const hits = vault.search('Maya 吸附');
  assert.equal(hits.length, 1);
  assert.equal(hits[0].nodeId, 'snap1');
  assert.equal(hits[0].field, 'note');
  // 自然语言问句：去掉「的/全部/方式」等虚词后仍能命中
  const natural = vault.search('Maya的全部吸附的方式');
  assert.ok(natural.some((h) => h.nodeId === 'snap1'), JSON.stringify(natural));
  // 精确词仍然正常
  assert.ok(vault.search('捕捉').some((h) => h.nodeId === 'snap1'));
  // 中文长词在没有精确连续匹配时按字序兜底：「插入骨骼」能找到「…插入的骨骼」
  assert.ok(vault.search('插入骨骼').some((h) => h.nodeId === 'joint1'), JSON.stringify(vault.search('插入骨骼')));
  assert.equal(vault.search('不存在关键词xyz').length, 0);
});

test('底部书签：随知识图谱保存 / 重新加载 / 清洗脏数据 / 删除节点后自动清理失效书签', () => {
  const { dir, vault } = tempVault();
  const meta = vault.create('书签保存测试');
  const rec = vault.get(meta.id);
  rec.data.nodeData.children = [
    { id: 'bmA', topic: '书签节点A' },
    { id: 'bmB', topic: '书签节点B', children: [{ id: 'bmB1', topic: '孙节点' }] },
  ];
  const saved = vault.save(meta.id, {
    title: '书签保存测试',
    data: rec.data,
    links: {},
    bookmarks: [
      { id: 'k1', name: ' 第一个书签 ', nodeId: 'bmA', view: { x: 10, y: 20, scale: 1.25, dx: 30, dy: -12 } },
      { id: 'k2', name: '第二个', nodeId: 'bmB', view: { x: 0, y: 0, scale: 99, dx: 0, dy: 0 } },
      { id: 'bad', name: '没有节点', view: {} },
      { id: 'k3', name: '指向不存在节点', nodeId: 'ghost', view: {} },
    ],
  });
  assert.equal(saved.bookmarks.length, 2, '无效书签（没有节点 / 节点不存在）应被清理：' + JSON.stringify(saved.bookmarks));
  assert.deepEqual(saved.bookmarks.map((b) => b.id), ['k1', 'k2']);
  assert.equal(saved.bookmarks[0].name, '第一个书签');
  assert.equal(saved.bookmarks[0].nodeId, 'bmA');
  assert.deepEqual(saved.bookmarks[0].view, { x: 10, y: 20, scale: 1.25, dx: 30, dy: -12 });
  assert.equal(saved.bookmarks[1].view.scale, 4, '缩放应被夹到上限 4');

  // 重新从磁盘加载（新 Vault 实例）仍可读到书签
  const vault2 = new Vault(dir);
  const loaded = vault2.get(meta.id);
  assert.equal(loaded.bookmarks.length, 2);
  assert.equal(loaded.bookmarks[1].name, '第二个');
  assert.equal(loaded.bookmarks[1].nodeId, 'bmB');

  // 不带 bookmarks 字段的保存（例如旧客户端只改正文）不应该把已有书签清空
  const keep = vault2.save(meta.id, { title: '书签保存测试', data: { nodeData: { id: 'root', topic: '改标题' } }, links: {} });
  assert.equal(keep.bookmarks.length, 2, '不带书签字段的保存不应清掉已有书签');
  // 客户端提交书签时，指向已不存在节点的书签会被清理
  const cleaned = vault2.save(meta.id, { title: '书签保存测试', data: keep.data, links: {}, bookmarks: keep.bookmarks });
  assert.equal(cleaned.bookmarks.length, 0, '节点被替换后提交的失效书签应自动清理');

  // 再存一份带书签的，然后修改书签名 / 移到子节点
  const again = vault2.save(meta.id, {
    title: '书签保存测试',
    data: { nodeData: { id: 'r2', topic: '根', children: [{ id: 'n1', topic: '一' }, { id: 'n2', topic: '二', children: [{ id: 'n21', topic: '二子' }] }] } },
    links: {},
    bookmarks: [{ id: 'b1', name: '书签一', nodeId: 'n1', view: { scale: 1 } }],
  });
  assert.equal(again.bookmarks.length, 1);
  const renamed = vault2.save(meta.id, {
    title: '书签保存测试',
    data: again.data,
    links: {},
    bookmarks: [{ ...again.bookmarks[0], name: '改了名', nodeId: 'n21' }],
  });
  assert.equal(renamed.bookmarks[0].name, '改了名');
  assert.equal(renamed.bookmarks[0].nodeId, 'n21');
  const reloaded = new Vault(dir).get(meta.id);
  assert.equal(reloaded.bookmarks[0].name, '改了名');
  assert.equal(reloaded.bookmarks[0].nodeId, 'n21');
});

test('附件类型向前兼容：未知但合法的 kind 原样保留，非法 kind 归一为 file', () => {
  const { vault } = tempVault();
  const meta = vault.create('未来资料类型');
  const map = vault.get(meta.id);
  const rootId = map.data.nodeData.id;
  map.data.nodeData.children = [{
    id: 'm1', topic: '附件节点', media: [
      { kind: 'audio', url: '/assets/录音.m4a', name: '录音.m4a' },
      { kind: 'hologram-3d', url: '/assets/模型.holo', name: '模型.holo' },
      { kind: '<script>', url: '/assets/x.bin', name: 'x.bin' },
      { kind: 'video', url: '/assets/v.mp4', name: 'v.mp4' },
    ],
  }];
  const saved = vault.save(meta.id, { data: map.data, links: {} });
  const kinds = saved.data.nodeData.children[0].media.map((m) => m.kind);
  assert.deepEqual(kinds, ['audio', 'hologram-3d', 'file', 'video']);
  const reloaded = new Vault(vault.dir).get(meta.id);
  assert.deepEqual(reloaded.data.nodeData.children[0].media.map((m) => m.kind), ['audio', 'hologram-3d', 'file', 'video']);
});

test('删除被引用知识图谱：stripRichLinksByPrefix 只重建真正被改动的节点行内富文本（无关节点保持原对象）', () => {
  const { vault } = tempVault();
  const target = vault.create('被链接目标');
  const src = vault.create('链接来源');
  const srcMap = vault.get(src.id);
  srcMap.data.nodeData.children = [
    { id: 'c1', topic: '指向目标的链接', rich: [{ t: '指向', b: true }, { t: '目标', l: `mindlink://${target.id}:t1` }] },
    { id: 'c2', topic: '无关节点', rich: [{ t: '无关' }] },
  ];
  srcMap.links = { c1: [{ to: `${target.id}:t1` }] };
  vault.save(src.id, { data: srcMap.data, links: srcMap.links });

  const before = vault.maps.get(src.id).data.nodeData.children;
  const untouchedNode = before[1];
  const untouchedRich = before[1].rich;

  assert.ok(vault.delete(target.id));
  const after = vault.maps.get(src.id).data.nodeData.children;
  assert.deepEqual(after[0].rich, [{ t: '指向', b: true }, { t: '目标' }], '指向被删图的行内链接标记应移除');
  assert.equal(after[1], untouchedNode, '未被改动的节点对象不应被替换');
  assert.equal(after[1].rich, untouchedRich, '未被改动的节点不应重建 rich 数组');

  // 落盘后重新加载结果一致（与旧实现对外表现相同，仅少做无谓克隆）
  const reloaded = new Vault(vault.dir).get(src.id);
  assert.deepEqual(reloaded.data.nodeData.children[0].rich, [{ t: '指向', b: true }, { t: '目标' }]);
  assert.deepEqual(reloaded.data.nodeData.children[1].rich, [{ t: '无关' }]);
});

test('损坏的 .mind.json：loadAll 收集到 vault.corruptFiles（原文件不动 / 不进列表），修复后 loadAll 清空', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mindlink-vault-corrupt-'));
  const broken = path.join(dir, '坏图-bbbb.mind.json');
  fs.writeFileSync(broken, '{ 坏掉的 JSON', 'utf8');
  fs.writeFileSync(path.join(dir, '缺字段-cccc.mind.json'), JSON.stringify({ id: 'm_empty', data: {} }), 'utf8');
  const vault = new Vault(dir);
  assert.equal(vault.maps.size, 0);
  assert.deepEqual(vault.corruptFiles.map((c) => c.file).sort(), ['坏图-bbbb.mind.json', '缺字段-cccc.mind.json']);
  assert.ok(vault.corruptFiles.every((c) => typeof c.error === 'string' && c.error.length > 0));
  // 原文件保持原样（不移动 / 不删除 / 不改写）
  assert.equal(fs.readFileSync(broken, 'utf8'), '{ 坏掉的 JSON');

  // 修复其中一个后重新加载：只剩仍损坏的那个
  fs.writeFileSync(broken, JSON.stringify({ version: 1, id: 'm_ok0001', title: '修好了', data: { nodeData: { id: 'r', topic: '根' } }, links: {} }), 'utf8');
  vault.loadAll();
  assert.ok(vault.maps.has('m_ok0001'));
  assert.deepEqual(vault.corruptFiles.map((c) => c.file), ['缺字段-cccc.mind.json']);
});

test('原子写盘：rename 被短暂占用（EPERM/EBUSY/EACCES）自动退避重试成功；重试耗尽抛错、清理临时文件且原文件不变', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mindlink-atomic-'));
  const file = path.join(dir, 'demo.mind.json');
  const tmpFiles = () => fs.readdirSync(dir).filter((n) => n.includes('.tmp-'));
  const origRename = fs.renameSync;
  try {
    // 1) 前两次 rename 分别抛 EPERM / EBUSY，第三次成功 → 写入成功、重试生效、无临时文件残留
    let calls = 0;
    fs.renameSync = (from, to) => {
      if (String(to) === file) {
        calls++;
        if (calls <= 2) {
          const err = new Error(`${calls === 1 ? 'EPERM' : 'EBUSY'}: resource busy, rename`);
          err.code = calls === 1 ? 'EPERM' : 'EBUSY';
          throw err;
        }
      }
      return origRename(from, to);
    };
    atomicWriteFileSync(file, 'v1', { encoding: 'utf8' });
    assert.equal(calls, 3, '前两次 rename 失败后应重试到第 3 次成功');
    assert.equal(fs.readFileSync(file, 'utf8'), 'v1');
    assert.deepEqual(tmpFiles(), [], '成功后不应残留临时文件');

    // 2) 一直 EBUSY：1 次原始尝试 + 4 次重试后抛错；原文件内容不变、临时文件被清理
    let failCalls = 0;
    fs.renameSync = (from, to) => {
      if (String(to) === file) {
        failCalls++;
        const err = new Error('EBUSY: resource busy, rename');
        err.code = 'EBUSY';
        throw err;
      }
      return origRename(from, to);
    };
    assert.throws(() => atomicWriteFileSync(file, 'v2', { encoding: 'utf8' }), /EBUSY/);
    assert.equal(failCalls, 5, '应尝试 1 + 4 次后放弃');
    assert.equal(fs.readFileSync(file, 'utf8'), 'v1', '重试耗尽后原文件必须保持旧内容');
    assert.deepEqual(tmpFiles(), [], '失败后必须清理临时文件');

    // 3) 非临时错误（如 EXDEV）不重试，直接失败并清理临时文件
    let otherCalls = 0;
    fs.renameSync = (from, to) => {
      if (String(to) === file) {
        otherCalls++;
        const err = new Error('EXDEV: cross-device link not permitted');
        err.code = 'EXDEV';
        throw err;
      }
      return origRename(from, to);
    };
    assert.throws(() => atomicWriteFileSync(file, 'v3', { encoding: 'utf8' }), /EXDEV/);
    assert.equal(otherCalls, 1, '非临时错误码不应重试');
    assert.equal(fs.readFileSync(file, 'utf8'), 'v1');
    assert.deepEqual(tmpFiles(), []);
  } finally {
    fs.renameSync = origRename;
  }
});