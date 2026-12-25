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

test('统一交互策略：单击 = 内嵌方式打开（视频/图片节点内原位，文档/链接资料窗口）；Shift+单击 = 资料窗口；拖拽已取消；右键才有默认程序', () => {
  assert.equal(MATERIAL_POLICY.click, 'doc');
  assert.equal(MATERIAL_POLICY.modified, 'doc');
  assert.equal(MATERIAL_POLICY.drop, 'none');
  for (const kind of ['image', 'video', 'url', 'markdown', 'txt', 'pdf', 'docx', 'doc', 'file']) {
    assert.equal(resolveMaterialAction(kind, 'modified'), MATERIAL_ACTIONS.DOC, kind + ' Shift+单击应进资料窗口');
    assert.equal(resolveMaterialAction(kind, 'explicit'), MATERIAL_ACTIONS.DOC, kind + ' 显式按钮应进资料窗口');
    assert.equal(resolveMaterialAction(kind, 'drop'), MATERIAL_ACTIONS.NONE, kind + ' 拖到资料窗口已取消');
    assert.equal(shouldOpenMaterialLocally(kind, 'click'), false, kind + ' 默认单击不应走本地程序');
  }
  // 视频 / 图片：单击节点内原位打开（视频内嵌播放；图片原位放大）
  assert.equal(resolveMaterialAction('video', 'click'), MATERIAL_ACTIONS.INLINE);
  assert.equal(resolveMaterialAction('image', 'click'), MATERIAL_ACTIONS.INLINE);
  // 文档 / 视频链接：单击进内嵌资料窗口
  for (const kind of ['url', 'markdown', 'txt', 'pdf', 'docx', 'doc', 'file']) {
    assert.equal(resolveMaterialAction(kind, 'click'), MATERIAL_ACTIONS.DOC, kind + ' 单击应进资料窗口');
  }
  // 未知类型同样遵守统一策略（不崩溃）
  assert.equal(resolveMaterialAction('future-kind', 'click'), MATERIAL_ACTIONS.DOC);
  assert.equal(resolveMaterialAction('future-kind', 'modified'), MATERIAL_ACTIONS.DOC);
  assert.equal(resolveMaterialAction('future-kind', 'drop'), MATERIAL_ACTIONS.NONE);
  // 提示文案由策略生成：单击内嵌 / Shift+单击资料窗口 / 右键默认程序；不再出现拖拽提示
  const vHint = materialInteractionHint('video');
  assert.match(vHint, /单击：节点内嵌播放/);
  assert.match(vHint, /Shift\+单击：在资料窗口打开/);
  assert.match(vHint, /右键：用系统默认程序打开/);
  assert.ok(!/拖/.test(vHint), '取消拖拽后提示不应再提拖拽：' + vHint);
  const iHint = materialInteractionHint('image');
  assert.match(iHint, /单击：在知识图谱原位放大查看/);
  assert.match(iHint, /Shift\+单击：在资料窗口打开/);
  assert.ok(!/拖/.test(iHint));
  const dHint = materialInteractionHint('markdown');
  assert.match(dHint, /单击：在资料窗口打开/);
  assert.match(dHint, /右键：用系统默认程序打开/);
  assert.ok(!/拖/.test(dHint));
  assert.match(materialInteractionHint({ kind: 'url', provider: 'youtube' }), /右键：用浏览器打开/);
  // 未注册的未知类型提示也走统一默认策略
  assert.match(materialInteractionHint('future-kind'), /单击：在资料窗口打开/);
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
    const spec = materialDocSpec(item);
    assert(spec && spec.docKind && spec.title, '缺少资料窗口规格：' + JSON.stringify(item));
    assert(materialPanelKey(spec).length > 0);
    // 拖拽已取消；显式按钮 / 菜单仍进资料窗口
    assert.equal(resolveMaterialAction(item.kind, 'drop'), 'none');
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
  assert.equal(materialDocSpec(null), null);
});

test('扩展新资料类型：注册后自动获得识别 / 策略 / 拖拽 / 资料窗口规格', () => {
  registerMaterial({
    kind: 'archive',
    label: '压缩包',
    icon: '🗜',
    docKind: 'doc',
    group: 'media',
    file: { mimePrefix: 'application/x-archive', exts: ['arc'] },
  });
  try {
    assert(materialKinds().includes('archive'));
    assert.equal(classifyMaterialFile({ name: 'test.arc' })?.kind, 'archive');
    assert.equal(classifyMaterialFile({ name: 'x.bin', type: 'application/x-archive' })?.kind, 'archive');
    assert.equal(materialLabel('archive'), '压缩包');
    assert.equal(materialIcon({ kind: 'archive' }), '🗜');
    assert.equal(resolveMaterialAction('archive', 'click'), 'doc');
    assert.equal(resolveMaterialAction('archive', 'modified'), 'doc');
    assert.equal(resolveMaterialAction('archive', 'drop'), 'none');
    const spec = materialDocSpec({ kind: 'archive', url: '/assets/test.arc', name: 'test.arc' });
    assert.equal(spec.docKind, 'doc');
    assert.equal(spec.item.kind, 'archive');
    assert(spec.title);
    // 同名注册覆盖（例如给新类型自定义「点击内嵌播放」）
    registerMaterial({
      kind: 'archive', label: '压缩包', icon: '🗜', docKind: 'doc',
      activation: { click: 'inline' },
    });
    assert.equal(resolveMaterialAction('archive', 'click'), 'inline');
  } finally {
    registerMaterial({
      kind: 'archive', label: '压缩包(停用)', icon: '🗜', docKind: 'doc',
      file: { exts: [] }, // 清空匹配规则，避免影响其它测试
    });
  }
});

test('文件夹资源（folder）：单击 / Shift+单击 = 用系统资源管理器打开文件夹；不进资料窗口、没有默认程序回退', () => {
  const kinds = materialKinds();
  assert(kinds.includes('folder'), '注册表缺少文件夹资源类型');
  const folder = { kind: 'folder', url: 'E://Unity//Projects//MyGame', name: 'Unity · 农场工程' };
  assert.equal(normalizeMaterialKind('folder'), 'folder');
  assert.equal(materialDef(folder).kind, 'folder');
  assert.equal(materialLabel(folder), '文件夹');
  assert.equal(materialLabel('folder'), '文件夹');
  assert.equal(materialIcon(folder), '📁');
  assert.equal(materialDocKind(folder), 'folder');
  assert.equal(materialGroup(folder), 'folder');
  assert.equal(materialTitle(folder), 'Unity · 农场工程');
  // 没填名称时取路径最后一级目录名
  assert.equal(materialTitle({ kind: 'folder', url: 'E://Unity//Projects//MyGame' }), 'MyGame');
  assert.equal(materialTitle({ kind: 'folder', url: 'E://Unity//Projects//MyGame//' }), 'MyGame');
  assert.equal(materialTitle({ kind: 'folder', url: 'E://' }), 'E:');
  // 单击 / Shift+单击 / 显式打开都走本地（资源管理器）；拖到资料窗口仍取消；没有资料窗口规格
  for (const trigger of ['click', 'modified', 'explicit']) {
    assert.equal(resolveMaterialAction(folder, trigger), MATERIAL_ACTIONS.LOCAL, 'folder ' + trigger + ' 应走本地打开');
    assert.equal(shouldOpenMaterialLocally(folder, trigger), true);
  }
  assert.equal(resolveMaterialAction(folder, 'drop'), MATERIAL_ACTIONS.NONE);
  assert.equal(materialDocSpec(folder), null, '文件夹资源不应生成资料窗口');
  const hint = materialInteractionHint(folder);
  assert.match(hint, /在资源管理器中打开/);
  assert.match(hint, /复制路径/);
  assert.ok(!/默认程序/.test(hint) && !/资料窗口/.test(hint), '文件夹提示不应提默认程序 / 资料窗口：' + hint);
  // 归一化保留 kind 与字段，未知 kind 仍安全回退附件
  assert.equal(normalizeMaterialItem(folder).kind, 'folder');
  assert.equal(materialDocSpec({ kind: 'folder', url: 'D://素材' }), null);
  // 带 question / 普通文件的识别不受影响
  assert.equal(classifyMaterialFile({ name: 'folder.zip' }), null);
});

test('网页链接资源（link）：单击 / Shift+单击 = 用系统浏览器打开网页；不进资料窗口、支持 http(s) 显示', () => {
  const kinds = materialKinds();
  assert(kinds.includes('link'), '注册表缺少网页链接资源类型');
  const link = { kind: 'link', url: 'https://www.gdcvault.com/play/1024825', name: 'GDC · 关卡设计' };
  assert.equal(normalizeMaterialKind('link'), 'link');
  assert.equal(materialDef(link).kind, 'link');
  assert.equal(materialLabel(link), '网页链接');
  assert.equal(materialLabel('link'), '网页链接');
  assert.equal(materialIcon(link), '🔗');
  assert.equal(materialDocKind(link), 'link');
  assert.equal(materialGroup(link), 'link');
  assert.equal(materialTitle(link), 'GDC · 关卡设计');
  // 没填名称时显示网页域名
  assert.equal(materialTitle({ kind: 'link', url: 'https://example.com/learn/unity?x=1' }), 'example.com');
  assert.equal(materialTitle({ kind: 'link', url: 'http://docs.unity3d.com/Manual/' }), 'docs.unity3d.com');
  // 单击 / Shift+单击 / 显式打开都走本地（系统浏览器）；拖到资料窗口仍取消；没有资料窗口规格
  for (const trigger of ['click', 'modified', 'explicit']) {
    assert.equal(resolveMaterialAction(link, trigger), MATERIAL_ACTIONS.LOCAL, 'link ' + trigger + ' 应走浏览器打开');
    assert.equal(shouldOpenMaterialLocally(link, trigger), true);
  }
  assert.equal(resolveMaterialAction(link, 'drop'), MATERIAL_ACTIONS.NONE);
  assert.equal(materialDocSpec(link), null, '网页链接资源不应生成资料窗口');
  const hint = materialInteractionHint(link);
  assert.match(hint, /浏览器打开/);
  assert.match(hint, /复制网页链接/);
  assert.ok(!/默认程序/.test(hint) && !/资料窗口/.test(hint), '网页链接提示不应提默认程序 / 资料窗口：' + hint);
  // 归一化保留 kind 与字段；未知 kind 仍安全回退附件
  assert.equal(normalizeMaterialItem(link).kind, 'link');
  assert.equal(materialDocSpec({ kind: 'link', url: 'http://example.com' }), null);
  // 与视频链接（url）区分：视频链接仍走资料窗口
  assert.equal(materialLabel({ kind: 'url', provider: 'bilibili', url: 'https://www.bilibili.com/video/BV1xx' }), 'B站视频链接');
  assert.equal(classifyMaterialFile({ name: 'link.html' }), null);
});
