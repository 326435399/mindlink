import test from 'node:test';
import assert from 'node:assert/strict';
import { PERSONAL_TEMPLATES, TEMPLATE_DEMOS, templateDemoKeys, buildTemplateData, findTemplate } from '../public/templates.js';

function countNodes(n) {
  return 1 + (Array.isArray(n.children) ? n.children.reduce((s, c) => s + countNodes(c), 0) : 0);
}
function allIds(n, out = []) {
  out.push(n.id);
  for (const c of n.children || []) allIds(c, out);
  return out;
}

test('个人模板库：每个模板都能生成结构完整的 MindElixir 知识图谱数据、节点 id 唯一且每次新建不重复', () => {
  assert.ok(PERSONAL_TEMPLATES.length >= 10);
  const ids = new Set();
  for (const tpl of PERSONAL_TEMPLATES) {
    assert.ok(tpl.id && !ids.has(tpl.id), '模板 id 重复：' + tpl.id);
    ids.add(tpl.id);
    assert.ok(tpl.icon && tpl.name && tpl.desc, '模板缺少名称/描述：' + tpl.id);
    assert.equal(findTemplate(tpl.id), tpl);
    const data = buildTemplateData(tpl);
    assert.equal(data.direction, 1);
    assert.ok(data.nodeData.id && data.nodeData.topic === tpl.name);
    assert.ok(countNodes(data.nodeData) >= 4, '模板节点太少：' + tpl.id);
    const nids = allIds(data.nodeData);
    assert.equal(new Set(nids).size, nids.length, '同一份模板内节点 id 重复：' + tpl.id);
    const stack = [data.nodeData];
    while (stack.length) {
      const n = stack.pop();
      assert.equal(typeof n.topic, 'string');
      assert.ok(n.topic.trim().length > 0, '模板节点标题为空：' + tpl.id);
      for (const c of n.children || []) stack.push(c);
    }
    // 再生成一次：id 必须全部不同（避免多张图/多窗口冲突）
    const data2 = buildTemplateData(tpl);
    const overlap = allIds(data2.nodeData).filter((x) => nids.includes(x));
    assert.deepEqual(overlap, [], '模板两次生成复用了节点 id：' + tpl.id);
  }
  assert.equal(findTemplate('nope'), null);
});

test('内置模板带节点增强：重要程度 / 图示标签 / 标签 / 别名（清洗非法值），新模板「精读笔记」展示当前能力', () => {
  // 内置模板里的 priority / iconTags / tags / aliases 都是当前编辑器认识的合法值
  const VALID_ICON_TAGS = ['hot', 'warn', 'ask', 'idea', 'star'];
  let sawPriority = 0, sawIconTags = 0, sawTags = 0;
  for (const tpl of PERSONAL_TEMPLATES) {
    const data = buildTemplateData(tpl);
    const stack = [data.nodeData];
    while (stack.length) {
      const n = stack.pop();
      for (const c of n.children || []) stack.push(c);
      if (n.priority !== undefined) {
        sawPriority += 1;
        assert.ok(Number.isInteger(n.priority) && n.priority >= 1 && n.priority <= 5, `模板 ${tpl.id} 的 priority 非法：${n.priority}`);
      }
      if (n.iconTags !== undefined) {
        sawIconTags += 1;
        assert.ok(Array.isArray(n.iconTags) && n.iconTags.length > 0 && n.iconTags.every((k) => VALID_ICON_TAGS.includes(k)), `模板 ${tpl.id} 的 iconTags 非法：${JSON.stringify(n.iconTags)}`);
        assert.equal(new Set(n.iconTags).size, n.iconTags.length, `模板 ${tpl.id} iconTags 有重复`);
      }
      if (n.tags !== undefined) {
        sawTags += 1;
        assert.ok(Array.isArray(n.tags) && n.tags.length > 0 && n.tags.every((t) => typeof t === 'string' && t.trim() && !/^#/.test(t)), `模板 ${tpl.id} 的 tags 非法：${JSON.stringify(n.tags)}`);
        // 服务端 / 搜索读取 tags 时接受字符串或 { text } 两种形态
        assert.ok(n.tags.every((t) => typeof t === 'string'));
      }
    }
  }
  assert.ok(sawPriority >= 8 && sawIconTags >= 8 && sawTags >= 2, `内置模板应体现重要程度/图示标签/标签能力：${JSON.stringify({ sawPriority, sawIconTags, sawTags })}`);

  // 新模板：精读笔记（文章 / 网页 / 论文）
  const dr = findTemplate('deep-reading');
  assert.ok(dr && dr.icon === '📖' && /精读/.test(dr.name) && /tag:|悬停预览|复制引用/.test(dr.desc), '应内置「精读笔记」模板并在描述里说明新能力');
  const dd = buildTemplateData(dr);
  assert.deepEqual(dd.nodeData.tags, ['精读']);
  assert.deepEqual(dd.nodeData.aliases, ['精读笔记', '文献笔记']);
  const flat = [];
  (function walk(n) { flat.push(n); for (const c of n.children || []) walk(c); })(dd.nodeData);
  assert.ok(flat.some((n) => n.priority === 5 && n.iconTags?.includes('star')), '精读笔记应有核心 + 常看的重要节点');
  assert.ok(flat.some((n) => n.tags?.includes('待查') && n.iconTags?.includes('ask')), '精读笔记应有「待查」标签 + 疑问图示');
  assert.ok(flat.filter((n) => typeof n.note === 'string' && n.note.length > 10).length >= 3, '精读笔记应有若干提示备注');

  // toNode 清洗：非法 priority / iconTags / 重复 tags / 前后空白 / 开头的 #
  const cleaned = buildTemplateData({
    name: '清洗测试', rootTags: ['  标签甲 ', '标签甲', '#标签乙', ''], priority: 9, iconTags: ['hot', 'hot', 'nope', 'star'],
    children: [{ topic: '子', tags: [{ text: '对象标签' }], priority: 2, aliases: ['别名一', '别名一'] }],
  });
  assert.deepEqual(cleaned.nodeData.tags, ['标签甲', '标签乙']);
  assert.equal(cleaned.nodeData.priority, undefined, '非法 priority 应被丢弃');
  assert.deepEqual(cleaned.nodeData.iconTags, ['hot', 'star']);
  const child = cleaned.nodeData.children[0];
  assert.deepEqual(child.tags, ['对象标签']);
  assert.equal(child.priority, 2);
  assert.deepEqual(child.aliases, ['别名一']);
});

// ---------------- 自定义模板（保存当前图谱为模板）：克隆 / 链接重映射 / 清理附件 / 服务端存取 ----------------
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Vault } from '../server/vault.js';
import { cloneTemplateData, remapTemplateLinks, stripTemplateData } from '../public/templates.js';

test('自定义模板：cloneTemplateData 深拷贝并给每个节点换新 id（源数据不变），remapTemplateLinks 只重映射源图内链接', () => {
  const src = {
    nodeData: {
      id: 'r', topic: '源根', children: [
        { id: 'a', topic: 'A', children: [{ id: 'a1', topic: 'A1' }] },
        { id: 'b', topic: 'B' },
      ],
    },
    direction: 1,
  };
  const snapshot = JSON.stringify(src);
  const { data, idMap } = cloneTemplateData(src);
  assert.equal(JSON.stringify(src), snapshot, 'cloneTemplateData 不应修改源数据');
  assert.equal(idMap.size, 4);
  const newIds = [...idMap.values()];
  assert.equal(new Set(newIds).size, 4, '新 id 应互不相同');
  for (const old of ['r', 'a', 'a1', 'b']) assert.ok(!newIds.includes(old), '新 id 不应与旧 id 相同');
  assert.equal(data.nodeData.id, idMap.get('r'));
  assert.equal(data.nodeData.children[0].children[0].id, idMap.get('a1'));
  assert.equal(data.nodeData.children[0].children[0].topic, 'A1');

  const links = {
    a: [
      { to: 'oldMap:a1', type: 'jump', label: '内部' },
      { to: 'otherMap:x1', type: 'jump', label: '外部' },
      { url: 'https://example.com', type: 'url', label: '网页' },
    ],
    r: [{ to: 'oldMap:b', type: 'jump' }],
  };
  const out = remapTemplateLinks(links, idMap, 'oldMap', 'newMap');
  assert.equal(out[idMap.get('a')][0].to, 'newMap:' + idMap.get('a1'));
  assert.equal(out[idMap.get('a')][1].to, 'otherMap:x1');
  assert.equal(out[idMap.get('a')][2].url, 'https://example.com');
  assert.equal(out[idMap.get('r')][0].to, 'newMap:' + idMap.get('b'));
  assert.equal(out.a, undefined, '源 id 为 key 的链接应换成新 id 为 key');
});

test('自定义模板：stripTemplateData 去掉图片/附件/学习进度，保留结构/文字/备注/标签/图示标签', () => {
  const data = {
    nodeData: {
      id: 'r', topic: '根', note: '备注', tags: ['T'], priority: 4, iconTags: ['hot'], study: { at: 123, stage: 0 },
      image: { url: '/assets/x.png' }, media: [{ url: '/assets/v.mp4', kind: 'video' }],
      children: [{ id: 'c', topic: '子', image: { url: '/assets/y.png' }, study: { at: 1, stage: 1 } }],
    },
    direction: 1,
  };
  const out = stripTemplateData(data);
  assert.equal(out.nodeData.topic, '根');
  assert.equal(out.nodeData.note, '备注');
  assert.deepEqual(out.nodeData.priority, 4);
  assert.deepEqual(out.nodeData.iconTags, ['hot']);
  assert.equal(out.nodeData.image, undefined);
  assert.equal(out.nodeData.media, undefined);
  assert.equal(out.nodeData.study, undefined);
  assert.equal(out.nodeData.children[0].image, undefined);
  assert.equal(out.nodeData.children[0].study, undefined);
  assert.equal(out.nodeData.children[0].topic, '子');
  assert.ok(data.nodeData.image, 'stripTemplateData 不应修改源数据');
});

test('自定义模板服务端：保存 / 列表 / 读取 / 删除往返，模板目录不混入图谱列表，脏数据被清洗', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'weave-tpl-'));
  const vault = new Vault(dir);
  assert.deepEqual(vault.listTemplates(), []);
  const data = {
    nodeData: {
      id: 'r', topic: '我的模板根', priority: 4, iconTags: ['hot', 'bogus'], study: { at: Date.now(), stage: 0 },
      children: [{ id: 'c', topic: '子节点', image: { url: '/assets/x.png' } }],
    },
    direction: 1,
  };
  const links = { r: [{ to: 'm1:c', type: 'jump' }], c: [{ url: 'https://example.com', type: 'url' }] };
  const tpl = vault.saveTemplate({ name: '  我的  模板 ', desc: '自定义模板', data, links, sourceMapId: 'm1', sourceTitle: '源图' });
  assert.ok(tpl.id.startsWith('tpl-'));
  assert.equal(tpl.name, '我的 模板', '模板名应折叠空白并 trim');
  assert.equal(tpl.nodeCount, 2);
  assert.equal(tpl.type, 'weave-template');
  assert.equal(tpl.data.nodeData.priority, 4);
  assert.deepEqual(tpl.data.nodeData.iconTags, ['hot'], '非法图标标签应被清洗');
  assert.equal(tpl.links.r[0].to, 'm1:c');

  // 文件存在 .templates/，且不会出现在图谱列表
  const tplFile = path.join(dir, '.templates', tpl.id + '.weavetpl.json');
  assert.equal(fs.existsSync(tplFile), true);
  assert.equal(vault.list().length, 0, '模板不应进入图谱列表');

  const list = vault.listTemplates();
  assert.equal(list.length, 1);
  assert.equal(list[0].id, tpl.id);
  assert.equal(list[0].name, '我的 模板');
  assert.ok(list[0].nodeCount === 2 && list[0].custom === true);
  assert.equal(list[0].data, undefined, '列表只返回元信息，不带整棵树');

  const full = vault.getTemplate(tpl.id);
  assert.equal(full.data.nodeData.topic, '我的模板根');
  assert.equal(full.links.c[0].url, 'https://example.com');
  assert.equal(vault.getTemplate('../evil'), null);
  assert.equal(vault.getTemplate('nope'), null);

  // 空名 / 无效数据被拒绝
  assert.throws(() => vault.saveTemplate({ name: '   ', data }), /模板名称不能为空/);
  assert.throws(() => vault.saveTemplate({ name: '坏的', data: { nodeData: null } }), /模板内容/);

  // 删除
  assert.equal(vault.deleteTemplate(tpl.id), true);
  assert.equal(fs.existsSync(tplFile), false);
  assert.deepEqual(vault.listTemplates(), []);
  assert.equal(vault.deleteTemplate('nope'), false);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('视频学习模板：唯一带示例资源的模板，示例视频拆成 0–1 秒 / 1–2 秒两个片段子节点并各带视频感受；音频 / 文档模板已移除', () => {
  const demoDir = path.join(import.meta.dirname || path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..', 'public', 'demo');
  assert.equal(findTemplate('audio-note'), null, '音频模板应已移除');
  assert.equal(findTemplate('doc-reading'), null, '文档精读模板应已移除');
  assert.deepEqual(Object.keys(TEMPLATE_DEMOS), ['video'], '示例资源只保留视频');
  const tpl = findTemplate('video-note');
  assert.ok(tpl, '缺少视频学习模板');
  assert.equal(templateDemoKeys(tpl).join(','), 'video', '视频模板应声明示例视频');
  // 不传 assets 时不产生无 url 的无效 media 项（纯结构也能用）
  const plain = buildTemplateData(tpl);
  const hasMedia = (n) => Boolean(n.media) || (n.children || []).some(hasMedia);
  assert.equal(hasMedia(plain.nodeData), false, '未提供示例资源时不应带 media');
  // 示例文件真实存在且非空
  const spec = TEMPLATE_DEMOS.video;
  assert.ok(spec && spec.file && spec.mime && spec.kind, '示例视频声明不完整');
  const full = path.join(demoDir, spec.file);
  assert.ok(fs.existsSync(full) && fs.statSync(full).size > 100, '示例视频文件不存在或为空：' + full);
  const assets = { [spec.file]: { url: '/assets/' + 'a'.repeat(16) + '.mp4', name: spec.name } };
  const data = buildTemplateData(tpl, { assets });
  const medias = [];
  const walk = (n) => { if (Array.isArray(n.media)) medias.push(...n.media); for (const c of n.children || []) walk(c); };
  walk(data.nodeData);
  // 父节点 1 个原视频 + 2 个片段子节点各 1 个（共用同一 url，带各自 clip 区间）
  assert.equal(medias.length, 3, '应为 1 个原视频 + 2 个片段附件：' + JSON.stringify(medias));
  assert.ok(medias.every((m) => m.kind === 'video' && m.url === assets[spec.file].url && m.name), 'media 项缺少 kind/url/name：' + JSON.stringify(medias));
  assert.equal(medias[0].clip, undefined, '原视频节点不应带 clip');
  assert.deepEqual(medias.slice(1).map((m) => m.clip), [{ start: 0, end: 1 }, { start: 1, end: 2 }], '两个片段子节点应分别切 0–1 秒 / 1–2 秒');
  // 根节点的第一个子节点（视频素材）下有两个片段子节点，每个片段下都写了视频感受
  const root = data.nodeData;
  const videoNode = (root.children || []).find((c) => (c.media || []).some((m) => m.kind === 'video' && !m.clip));
  assert.ok(videoNode && videoNode.topic.includes('示例视频'), '缺少视频素材根节点：' + JSON.stringify(root.children?.map((c) => c.topic)));
  const clips = (videoNode.children || []).filter((c) => (c.media || []).some((m) => m.clip));
  assert.equal(clips.length, 2, '视频素材下应有 2 个片段子节点');
  assert.ok(/0:00–0:01/.test(clips[0].topic) && /0:01–0:02/.test(clips[1].topic), '片段子节点标题应标明区间：' + clips.map((c) => c.topic).join(' / '));
  for (const c of clips) {
    assert.ok((c.children || []).some((k) => /视频感受/.test(k.topic)), '片段「' + c.topic + '」下应写视频感受：' + JSON.stringify(c.children?.map((k) => k.topic)));
  }
});
