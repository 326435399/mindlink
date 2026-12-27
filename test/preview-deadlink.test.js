import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Vault } from '../server/vault.js';

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'weave-preview-'));
  const vault = new Vault(dir);
  const a = vault.create('甲 预览图', '测试/预览');
  vault.save(a.id, {
    title: '甲 预览图',
    data: {
      nodeData: {
        id: 'r', topic: '甲根',
        children: [
          { id: 'a1', topic: '带备注节点', note: '这是备注摘要\n第二行', tags: ['标签甲', { text: '标签乙' }], image: { url: '/assets/x.png', width: 200 }, children: [{ id: 'a1c', topic: '子节点' }] },
          { id: 'a2', topic: '目标二', rich: [{ t: '普通 ' }, { t: '文字链接', l: 'mindlink://__placeholder__' }] },
        ],
      },
      direction: 1,
    },
    links: {},
  });
  const b = vault.create('乙 目标图', '测试/目标');
  vault.save(b.id, {
    title: '乙 目标图',
    data: {
      nodeData: {
        id: 'rb', topic: '乙根',
        children: [
          { id: 'b1', topic: '乙一', note: '乙一备注' },
          { id: 'b2', topic: '乙二（新目标）' },
        ],
      },
      direction: 1,
    },
    links: {},
  });
  return { dir, vault, a, b };
}

test('节点预览：返回标题 / 所在文件 / 备注摘录 / 首图 / 标签 / 子节点数；失效节点返回 exists:false', () => {
  const { vault, a, b } = setup();
  const p = vault.nodePreview(a.id, 'a1');
  assert.equal(p.ok, true);
  assert.equal(p.exists, true);
  assert.equal(p.topic, '带备注节点');
  assert.equal(p.mapTitle, '甲 预览图');
  assert.equal(p.mapFolder, '测试/预览');
  assert.equal(p.note, '这是备注摘要 第二行');
  assert.equal(p.image, '/assets/x.png');
  assert.deepEqual(p.tags, ['标签甲', '标签乙']);
  assert.equal(p.childCount, 1);
  // 长备注截断
  vault.save(a.id, {
    data: {
      nodeData: { id: 'r', topic: '根', children: [{ id: 'long', topic: '长备注', note: '长'.repeat(400) }] },
      direction: 1,
    },
  });
  const lp = vault.nodePreview(a.id, 'long');
  assert.equal(lp.note.length, 221);
  assert.equal(lp.noteTruncated, true);
  // 不存在
  assert.equal(vault.nodePreview(a.id, 'ghost').exists, false);
  assert.equal(vault.nodePreview('nope', 'b1').exists, false);
  // 保存后预览缓存随 updatedAt 失效（节点改名后读到新标题）
  vault.save(a.id, {
    data: {
      nodeData: { id: 'r', topic: '根', children: [{ id: 'long', topic: '改名后的长备注' }] },
      direction: 1,
    },
  });
  assert.equal(vault.nodePreview(a.id, 'long').topic, '改名后的长备注');
  // 有效目标预览
  const pb = vault.nodePreview(b.id, 'b1');
  assert.equal(pb.topic, '乙一');
  assert.equal(pb.mapTitle, '乙 目标图');
});

test('失效链接清单：检出 links 死链与行内 mindlink 死链；正常删除目标图时由删除流程清理（不留死链）', () => {
  const { vault, a, b } = setup();
  // 手动注入历史遗留死链（save 会 prune，所以直接改内存数据 / links 模拟旧库）
  const recA = vault.maps.get(a.id);
  recA.links = { a1: [{ to: `${b.id}:b1` }, { to: `${b.id}:ghost` }, { to: 'missingmap:n1' }] };
  const a2 = recA.data.nodeData.children.find((n) => n.id === 'a2');
  a2.rich = [
    { t: '有效 ' },
    { t: '有效链接', l: `mindlink://${b.id}:b1` },
    { t: '坏链接甲', l: `mindlink://${b.id}:ghost` },
    { t: '坏链接乙', l: 'mindlink://nomap:nx' },
  ];
  const dead = vault.organizeDeadLinks();
  assert.equal(dead.total, 4);
  const links = dead.items.filter((x) => x.kind === 'link');
  const inlines = dead.items.filter((x) => x.kind === 'inline');
  assert.equal(links.length, 2);
  assert.equal(inlines.length, 2);
  assert.ok(links.some((x) => x.href === `${b.id}:ghost` && x.reason === '目标节点不存在' && x.nodeTopic === '带备注节点'));
  assert.ok(links.some((x) => x.href === 'missingmap:n1' && x.reason === '目标知识图谱不存在'));
  assert.ok(inlines.some((x) => x.text === '坏链接甲' && x.nodeId === 'a2'));
  assert.equal(dead.mapCount, 1);

  // 重新加载（模拟旧库启动）后清单仍能看到：直接写盘跳过 prune
  const recCopy = vault.maps.get(a.id);
  vault.write(recCopy);
  const v2 = new Vault(vault.dir);
  // v2 的 loadAll 可能重新从盘读（不经过 save/prune），仍有 4 条死链
  assert.equal(v2.organizeDeadLinks().total, 4);

  // 正常删除目标图 B：delete 会清掉其它图里指向它的 links / 行内链接 → 与 B 相关的死链消失
  vault.delete(b.id);
  const afterDel = vault.organizeDeadLinks();
  assert.equal(afterDel.items.filter((x) => String(x.href).startsWith(b.id)).length, 0);
  assert.ok(afterDel.items.some((x) => x.href === 'missingmap:n1'));
});

test('失效链接清理：按条移除 link 与行内链接（只去链接标记，文字保留）', () => {
  const { vault, a, b } = setup();
  const recA = vault.maps.get(a.id);
  recA.links = { a1: [{ to: `${b.id}:ghost` }, { to: `${b.id}:b1` }] };
  const a2 = recA.data.nodeData.children.find((n) => n.id === 'a2');
  a2.rich = [{ t: '坏链接甲', l: `mindlink://${b.id}:ghost` }, { t: '后面的字' }];
  const dead = vault.organizeDeadLinks();
  const res = vault.removeDeadLinks(dead.items.map((x) => ({ mapId: x.mapId, nodeId: x.nodeId, kind: x.kind, href: x.href })));
  assert.equal(res.ok, true);
  assert.equal(res.removed, 2);
  assert.equal(res.changedMaps.length, 1);
  const rec2 = vault.maps.get(a.id);
  assert.deepEqual(rec2.links.a1, [{ to: `${b.id}:b1` }]);
  const a2b = rec2.data.nodeData.children.find((n) => n.id === 'a2');
  assert.equal(a2b.rich[0].l, undefined);
  assert.equal(a2b.rich[0].t, '坏链接甲');
  assert.equal(a2b.rich.map((r) => r.t).join(''), '坏链接甲后面的字');
  assert.equal(vault.organizeDeadLinks().total, 0);
});

test('失效链接重新指向：links 死链改为新目标并建立双向；行内链接文字标记同步改指新目标', () => {
  const { vault, a, b } = setup();
  const recA = vault.maps.get(a.id);
  recA.links = { a2: [{ to: `${b.id}:ghost` }] };
  const a2 = recA.data.nodeData.children.find((n) => n.id === 'a2');
  a2.rich = [{ t: '文字链接', l: `mindlink://${b.id}:ghost` }];
  const dead = vault.organizeDeadLinks();
  assert.equal(dead.total, 2);

  // 重新指向节点链接 → B:b2
  const linkDead = dead.items.find((x) => x.kind === 'link');
  const r1 = vault.retargetDeadLink({ ...linkDead, toMapId: b.id, toNodeId: 'b2' });
  assert.equal(r1.ok, true);
  assert.equal(r1.href, `${b.id}:b2`);
  assert.ok(r1.changedMaps.some((m) => m.id === a.id) && r1.changedMaps.some((m) => m.id === b.id));
  const recA2 = vault.maps.get(a.id);
  assert.deepEqual(recA2.links.a2.map((l) => l.to), [`${b.id}:b2`]);
  assert.ok((vault.maps.get(b.id).links.b2 || []).some((l) => l.to === `${a.id}:a2`), '目标侧应建立反向链接');

  // 重新指向行内链接 → B:b1
  const inlineDead = vault.organizeDeadLinks().items.find((x) => x.kind === 'inline');
  const r2 = vault.retargetDeadLink({ ...inlineDead, toMapId: b.id, toNodeId: 'b1' });
  assert.equal(r2.ok, true);
  const a2b = vault.maps.get(a.id).data.nodeData.children.find((n) => n.id === 'a2');
  const run = a2b.rich.find((r) => r.t === '文字链接');
  assert.equal(run.l, `mindlink://${b.id}:b1`);
  assert.ok((vault.maps.get(b.id).links.b1 || []).some((l) => l.to === `${a.id}:a2`));
  assert.equal(vault.organizeDeadLinks().total, 0);

  // 目标无效 / 指向自己 → 失败且不动原死链
  recA2.links.a1 = [{ to: `${b.id}:ghost` }];
  assert.equal(vault.retargetDeadLink({ mapId: a.id, nodeId: 'a1', kind: 'link', href: `${b.id}:ghost`, toMapId: b.id, toNodeId: 'nope' }).ok, false);
  assert.equal(vault.retargetDeadLink({ mapId: a.id, nodeId: 'a1', kind: 'link', href: `${b.id}:ghost`, toMapId: a.id, toNodeId: 'a1' }).ok, false);
  assert.deepEqual(vault.maps.get(a.id).links.a1, [{ to: `${b.id}:ghost` }]);
});
