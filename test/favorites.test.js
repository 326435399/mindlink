import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Vault } from '../server/vault.js';

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'weave-fav-'));
  const vault = new Vault(dir);
  const a = vault.create('收藏甲', '测试/收藏');
  vault.save(a.id, {
    title: '收藏甲',
    data: { nodeData: { id: 'ra', topic: '甲根', children: [{ id: 'a1', topic: '甲一' }, { id: 'a2', topic: '甲二' }] }, direction: 1 },
    links: {},
  });
  const b = vault.create('收藏乙', '');
  vault.save(b.id, {
    title: '收藏乙',
    data: { nodeData: { id: 'rb', topic: '乙根', children: [{ id: 'b1', topic: '乙一' }] }, direction: 1 },
    links: {},
  });
  return { dir, vault, a, b };
}

test('全局收藏：新增放最前 / 同节点去重 / 默认名称取节点标题 / 存 favorites.json 重新加载保留', () => {
  const { dir, vault, a, b } = setup();
  const r1 = vault.favoritesOp({ action: 'add', mapId: a.id, nodeId: 'a1' });
  assert.equal(r1.existed, false);
  assert.equal(r1.item.name, '甲一');
  assert.equal(r1.item.mapId, a.id);
  assert.equal(r1.item.mapTitle, '收藏甲');
  const r2 = vault.favoritesOp({ action: 'add', mapId: b.id, nodeId: 'b1', name: '常看的乙一' });
  assert.equal(r2.items.length, 2);
  assert.equal(r2.items[0].nodeId, 'b1');
  assert.equal(r2.items[0].name, '常看的乙一');
  assert.equal(r2.items[1].nodeId, 'a1');
  // 同一节点重复收藏不新增
  const r3 = vault.favoritesOp({ action: 'add', mapId: a.id, nodeId: 'a1' });
  assert.equal(r3.existed, true);
  assert.equal(r3.items.length, 2);
  // 名称过长截断
  const r4 = vault.favoritesOp({ action: 'add', mapId: a.id, nodeId: 'a2', name: '  x  '.repeat(100) });
  assert.ok(r4.item.name.length <= 60);
  assert.ok(!/^ /.test(r4.item.name));
  // 文件落盘 + 重新加载保留
  assert.ok(fs.existsSync(path.join(dir, 'favorites.json')));
  const reloaded = new Vault(dir);
  assert.equal(reloaded.listFavorites().length, 3);
  assert.equal(reloaded.listFavorites()[0].nodeId, 'a2');
  // 名称只有空白时回退为节点标题
  reloaded.favoritesOp({ action: 'clear' });
  const r5 = reloaded.favoritesOp({ action: 'add', mapId: b.id, nodeId: 'b1', name: '   ' });
  assert.equal(r5.item.name, '乙一');
});

test('全局收藏：重命名 / 移除 / 排序 / 清空 / 非法操作安全报错', () => {
  const { vault, a, b } = setup();
  const { items } = vault.favoritesOp({ action: 'add', mapId: a.id, nodeId: 'a1' });
  const { items: items2 } = vault.favoritesOp({ action: 'add', mapId: b.id, nodeId: 'b1' });
  const idA = items[0].id;
  const idB = items2[0].id;
  // 重命名
  const renamed = vault.favoritesOp({ action: 'rename', id: idA, name: '改名甲' });
  assert.equal(renamed.items.find((x) => x.id === idA).name, '改名甲');
  // 排序
  const reordered = vault.favoritesOp({ action: 'reorder', ids: [idA, idB] });
  assert.deepEqual(reordered.items.map((x) => x.id), [idA, idB]);
  // 移除
  const removed = vault.favoritesOp({ action: 'remove', id: idB });
  assert.deepEqual(removed.items.map((x) => x.id), [idA]);
  // 清空
  const cleared = vault.favoritesOp({ action: 'clear' });
  assert.deepEqual(cleared.items, []);
  // 非法操作 / 不存在的条目 / 缺少必填项
  assert.throws(() => vault.favoritesOp({ action: 'nope' }), /未知的全局收藏操作/);
  assert.throws(() => vault.favoritesOp({ action: 'rename', id: 'missing', name: 'x' }), /不存在/);
  assert.throws(() => vault.favoritesOp({ action: 'rename', id: idA, name: '   ' }), /不存在|不能为空/);
  assert.throws(() => vault.favoritesOp({ action: 'add', mapId: a.id, nodeId: '' }), /缺少图谱或节点/);
  assert.throws(() => vault.favoritesOp({ action: 'add', mapId: 'no-such-map', nodeId: 'x' }), /不存在/);
  // 目标节点或所在图已被删除
  vault.delete(a.id);
  assert.throws(() => vault.favoritesOp({ action: 'add', mapId: a.id, nodeId: 'a1' }), /不存在/);
});
