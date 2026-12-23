import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MATERIAL_ACTIONS,
  MATERIAL_POLICY,
  registerMaterial,
  materialDef,
  materialKinds,
  normalizeMaterialKind,
  normalizeMaterialItem,
  materialLabel,
  materialIcon,
  materialDocKind,
  materialTitle,
  materialGroup,
  classifyMaterialFile,
  resolveMaterialAction,
  shouldOpenMaterialLocally,
  materialInteractionHint,
  materialDragPayload,
  materialDocSpec,
  materialPanelKey,
} from '../public/materials.js';

test('资料类型注册表：常见类型齐全，未知类型安全回退通用附件', () => {
  const kinds = materialKinds();
  for (const k of ['image', 'video', 'url', 'markdown', 'txt', 'pdf', 'docx', 'doc', 'file']) {
    assert(kinds.includes(k), '缺少资料类型：' + k);
  }
  assert.equal(normalizeMaterialKind('text'), 'txt');
  assert.equal(normalizeMaterialKind('nope'), null);
  const unknown = materialDef('hologram-3d');
  assert.equal(unknown.kind, 'file');
  assert.equal(materialDef(null).kind, 'file');
  assert.equal(materialLabel('video'), '视频');
  assert.equal(materialLabel({ kind: 'url', provider: 'bilibili' }), 'B站视频链接');
  assert.equal(materialLabel('hologram-3d'), '附件');
  assert.equal(materialIcon('pdf'), '📕');
  assert.equal(materialDocKind('markdown'), 'doc');
  assert.equal(materialDocKind('video'), 'video');
  assert.equal(materialGroup('image'), 'image');
  assert.equal(materialTitle({ kind: 'video', url: '/assets/a.mp4', name: '演示.mp4' }), '演示.mp4');
  assert.equal(materialTitle({ kind: 'url', url: 'https://www.bilibili.com/video/BV1xx', title: '' }), 'www.bilibili.com');
  assert.equal(materialTitle({ kind: 'pdf', url: '/assets/课程资料.pdf' }), '课程资料.pdf');
});

test('统一交互策略：单击本地打开，Shift+单击 / 拖入资料窗口 = 资料窗口', () => {
  assert.equal(MATERIAL_POLICY.click, 'local');
  assert.equal(MATERIAL_POLICY.modified, 'doc');
  for (const kind of ['image', 'video', 'url', 'markdown', 'txt', 'pdf', 'docx', 'doc', 'file']) {
    assert.equal(resolveMaterialAction(kind, 'click'), MATERIAL_ACTIONS.LOCAL, kind + ' 单击应本地打开');
    assert.equal(resolveMaterialAction(kind, 'modified'), MATERIAL_ACTIONS.DOC, kind + ' Shift+单击应进资料窗口');
    assert.equal(resolveMaterialAction(kind, 'drop'), MATERIAL_ACTIONS.DOC, kind + ' 拖入应进资料窗口');
    assert.equal(resolveMaterialAction(kind, 'explicit'), MATERIAL_ACTIONS.DOC, kind + ' 显式按钮应进资料窗口');
    assert.equal(shouldOpenMaterialLocally(kind, 'click'), true);
    assert.equal(shouldOpenMaterialLocally({ kind }, 'modified'), false);
  }
  // 未知类型同样遵守统一策略（不崩溃）
  assert.equal(resolveMaterialAction('future-kind', 'click'), MATERIAL_ACTIONS.LOCAL);
  assert.equal(resolveMaterialAction('future-kind', 'modified'), MATERIAL_ACTIONS.DOC);
  // 提示文案由策略生成，包含本地 / 资料窗口 / Shift / 拖拽
  const hint = materialInteractionHint('video');
  assert.match(hint, /单击：用本地程序打开/);
  assert.match(hint, /Shift\+单击：在资料窗口打开/);
  assert.match(hint, /拖到资料窗口/);
  assert.match(materialInteractionHint('markdown'), /单击：用本地程序打开/);
  assert.match(materialInteractionHint({ kind: 'url', provider: 'youtube' }), /单击：用浏览器打开/);
});

test('文件识别：扩展名 / MIME 统一走注册表', () => {
  assert.equal(classifyMaterialFile({ name: '图.PNG', type: '' })?.kind, 'image');
  assert.equal(classifyMaterialFile({ name: 'noext', type: 'image/webp' })?.kind, 'image');
  assert.equal(classifyMaterialFile({ name: '演示.MP4' })?.kind, 'video');
  assert.equal(classifyMaterialFile({ name: 'clip.bin', type: 'video/quicktime' })?.kind, 'video');
  assert.equal(classifyMaterialFile({ name: '笔记.md' })?.kind, 'markdown');
  assert.equal(classifyMaterialFile({ name: '说明.markdown' })?.kind, 'markdown');
  assert.equal(classifyMaterialFile({ name: 'readme.txt' })?.kind, 'txt');
  assert.equal(classifyMaterialFile({ name: '论文.pdf' })?.kind, 'pdf');
  assert.equal(classifyMaterialFile({ name: '合同.docx' })?.kind, 'docx');
  assert.equal(classifyMaterialFile({ name: '旧合同.doc' })?.kind, 'doc');
  assert.equal(classifyMaterialFile({ name: 'archive.zip' }), null);
  assert.equal(classifyMaterialFile({ name: 'archive.zip' }, { fallback: true })?.kind, 'file');
  assert.equal(classifyMaterialFile(null), null);
});

test('拖拽载荷与资料窗口规格：所有类型均可拖入资料窗口，未知类型也能给出下载/本地打开回退', () => {
  for (const item of [
    { kind: 'image', url: '/assets/p.png', name: '图.png' },
    { kind: 'video', url: '/assets/v.mp4', name: '演示.mp4', width: 300 },
    { kind: 'url', provider: 'bilibili', url: 'https://www.bilibili.com/video/BV1xx', title: 'B站视频 BV1xx' },
    { kind: 'markdown', url: '/assets/n.md', name: '笔记.md' },
    { kind: 'txt', url: '/assets/a.txt', name: 'a.txt' },
    { kind: 'pdf', url: '/assets/a.pdf', name: 'a.pdf' },
    { kind: 'docx', url: '/assets/a.docx', name: 'a.docx' },
    { kind: 'doc', url: '/assets/a.doc', name: 'a.doc' },
    { kind: 'file', url: '/assets/a.bin', name: 'a.bin' },
    { kind: 'hologram-3d', url: '/assets/a.holo', name: '模型.holo' },
  ]) {
    const payload = materialDragPayload(item);
    assert.equal(payload.r, 'asset');
    assert.equal(payload.item.kind, item.kind);
    assert(payload.title, '缺少载荷标题：' + JSON.stringify(item));
    const spec = materialDocSpec(payload.item);
    assert(spec && spec.docKind && spec.title, '缺少资料窗口规格：' + JSON.stringify(item));
    assert(materialPanelKey(spec).length > 0);
    // 拖入和显式打开都进资料窗口，不会变成本地打开
    assert.equal(resolveMaterialAction(item.kind, 'drop'), 'doc');
    assert.equal(resolveMaterialAction(item.kind, 'explicit'), 'doc');
  }
  const img = materialDocSpec({ kind: 'image', url: '/assets/p.png', name: '图.png' });
  assert.deepEqual({ docKind: img.docKind, src: img.src }, { docKind: 'image', src: '/assets/p.png' });
  const vid = materialDocSpec({ kind: 'video', url: '/assets/v.mp4', name: '演示.mp4' });
  assert.equal(vid.docKind, 'video');
  assert.equal(vid.item.url, '/assets/v.mp4');
  const url = materialDocSpec({ kind: 'url', provider: 'youtube', url: 'https://youtu.be/x', title: 'YouTube x' });
  assert.equal(url.docKind, 'url');
  assert.equal(url.title, 'YouTube x');
  const doc = materialDocSpec({ kind: 'markdown', url: '/assets/n.md', name: '笔记.md' });
  assert.equal(doc.docKind, 'doc');
  assert.equal(doc.title, '笔记.md');
  // 缺少 kind 时按 URL 扩展名猜测；完全未知返回 null 不抛错
  const sniff = normalizeMaterialItem({ url: '/assets/演示.mp4', name: '演示.mp4' });
  assert.equal(sniff.kind, 'video');
  assert.equal(materialDragPayload(null), null);
  assert.equal(materialDocSpec(null), null);
});

test('扩展新资料类型：注册后自动获得识别 / 策略 / 拖拽 / 资料窗口规格', () => {
  registerMaterial({
    kind: 'audio',
    label: '音频',
    icon: '🎵',
    docKind: 'doc',
    group: 'media',
    file: { mimePrefix: 'audio/', exts: ['mp3', 'wav', 'm4a', 'flac', 'aac', 'ogg'] },
  });
  try {
    assert(materialKinds().includes('audio'));
    assert.equal(classifyMaterialFile({ name: '录音.m4a' })?.kind, 'audio');
    assert.equal(classifyMaterialFile({ name: 'x.bin', type: 'audio/mpeg' })?.kind, 'audio');
    assert.equal(materialLabel('audio'), '音频');
    assert.equal(materialIcon({ kind: 'audio' }), '🎵');
    assert.equal(resolveMaterialAction('audio', 'click'), 'local');
    assert.equal(resolveMaterialAction('audio', 'modified'), 'doc');
    const payload = materialDragPayload({ kind: 'audio', url: '/assets/录音.m4a', name: '录音.m4a' });
    assert.equal(payload.r, 'asset');
    const spec = materialDocSpec(payload.item);
    assert.equal(spec.docKind, 'doc');
    assert.equal(spec.item.kind, 'audio');
    assert(spec.title);
    // 同名注册覆盖（例如给新类型自定义相反的交互）
    registerMaterial({
      kind: 'audio', label: '音频', icon: '🎵', docKind: 'doc',
      activation: { click: 'doc' },
    });
    assert.equal(resolveMaterialAction('audio', 'click'), 'doc');
  } finally {
    registerMaterial({
      kind: 'audio', label: '音频(停用)', icon: '🎵', docKind: 'doc',
      file: { exts: [] }, // 清空匹配规则，避免影响其它测试
    });
  }
});
