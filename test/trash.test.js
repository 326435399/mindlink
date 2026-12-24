import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Vault, TRASH_DIR } from '../server/vault.js';

function tempVault() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mindlink-trash-'));
  return { dir, vault: new Vault(dir) };
}

test('回收站：删除移入 .trash、列表可见、可恢复回库（保留节点 / 链接 / 文件夹），拒绝路径穿越与重复恢复', () => {
  const { dir, vault } = tempVault();
  const a = vault.create('回收站测试', '学习/Unity');
  const map = vault.get(a.id);
  map.data.nodeData.children = [{ id: 'n1', topic: '子节点', note: '备注' }];
  vault.save(a.id, { data: map.data, links: { [map.data.nodeData.id]: [{ to: `${a.id}:n1` }] } });
  const fileName = vault.list().find((m) => m.id === a.id).fileName;

  // 删除后：库目录文件消失，但进了 .trash（不再出现在列表 / 搜索里）
  assert.ok(vault.delete(a.id));
  assert.equal(fs.existsSync(path.join(dir, fileName)), false);
  const trashItems = vault.listTrash();
  assert.equal(trashItems.length, 1);
  assert.equal(trashItems[0].title, '回收站测试');
  assert.equal(trashItems[0].folder, '学习/Unity');
  assert.equal(trashItems[0].nodeCount, 2);
  assert.equal(trashItems[0].fileName, fileName);
  assert.equal(new Vault(dir).list().length, 0);
  assert.equal(new Vault(dir).search('子节点').length, 0);

  // 路径穿越 / 不存在 / 非法条目都被拒绝
  assert.throws(() => vault.restoreTrash('../' + fileName), /无效的回收站条目/);
  assert.throws(() => vault.restoreTrash('..\\x.mind.json'), /无效的回收站条目/);
  assert.throws(() => vault.restoreTrash(''), /无效的回收站条目/);
  assert.throws(() => vault.restoreTrash('9999999999999-不存在.mind.json'), /不存在/);

  // 恢复：内容 / 链接 / 文件夹 / 文件名原样回来，磁盘重新加载也能读到
  const restored = vault.restoreTrash(trashItems[0].entry);
  assert.equal(restored.restored, true);
  assert.equal(restored.map.id, a.id);
  assert.equal(restored.map.folder, '学习/Unity');
  assert.equal(vault.listTrash().length, 0);
  assert.equal(fs.existsSync(path.join(dir, fileName)), true);
  const back = vault.get(a.id);
  assert.equal(back.title, '回收站测试');
  assert.equal(back.data.nodeData.children[0].topic, '子节点');
  assert.equal(back.resolvedLinks[back.data.nodeData.id][0].label, '子节点');
  assert.equal(new Vault(dir).get(a.id).folder, '学习/Unity');

  // 同一条目恢复两次：第二次已不在回收站
  assert.throws(() => vault.restoreTrash(trashItems[0].entry), /不存在/);

  // 库里已有同 ID 时拒绝重复恢复（不覆盖现有数据）
  assert.ok(vault.delete(a.id));
  const entry = vault.listTrash()[0].entry;
  // 回收站条目现在是整个图谱文件夹：把它里面的 .mind.json 复制回库里原位置，模拟同 ID 冲突
  const trashFull = path.join(dir, TRASH_DIR, entry);
  const inner = fs.statSync(trashFull).isDirectory() ? path.join(trashFull, path.basename(fileName)) : trashFull;
  fs.mkdirSync(path.dirname(path.join(dir, fileName)), { recursive: true });
  fs.copyFileSync(inner, path.join(dir, fileName));
  vault.loadAll();
  assert.throws(() => vault.restoreTrash(entry), (err) => err.status === 409);
  assert.equal(vault.get(a.id).title, '回收站测试');
});

test('回收站：损坏条目与缺字段条目跳过且报明确错误；超过上限时清理最旧条目', () => {
  const { dir, vault } = tempVault();
  const trashDir = path.join(dir, TRASH_DIR);
  fs.mkdirSync(trashDir, { recursive: true });
  fs.writeFileSync(path.join(trashDir, '1000000000000-坏文件.mind.json'), '{ 不是 JSON');
  fs.writeFileSync(path.join(trashDir, '1000000000001-缺字段.mind.json'), JSON.stringify({ id: 'x' }));
  assert.deepEqual(vault.listTrash(), []);
  assert.throws(() => vault.restoreTrash('1000000000000-坏文件.mind.json'), /已损坏/);
  assert.throws(() => vault.restoreTrash('1000000000001-缺字段.mind.json'), /不完整/);

  // 塞入 205 条伪造的旧条目，再删除一张真图触发上限清理（上限 200）
  for (let i = 0; i < 205; i++) {
    fs.writeFileSync(path.join(trashDir, `${1100000000000 + i}-批量${i}.mind.json`), '{}');
  }
  const tmp = vault.create('触发清理');
  assert.ok(vault.delete(tmp.id));
  const remain = fs.readdirSync(trashDir).filter((n) => !n.startsWith('.'));
  assert.equal(remain.length, 200);
  assert.equal(fs.existsSync(path.join(trashDir, '1100000000000-批量0.mind.json')), false, '最旧的条目应被清理');
  assert.equal(fs.existsSync(path.join(trashDir, '1100000000204-批量204.mind.json')), true, '最新的条目应保留');
});

test('回收站：移入回收站失败时抛 500、保留库内原文件且不从列表移除（不误报 400）', () => {
  const { dir, vault } = tempVault();
  const a = vault.create('回收站失败测试');
  const fileName = vault.list().find((m) => m.id === a.id).fileName;
  // 让 vault/.trash 变成一个普通文件：mkdirSync / rename 必然失败
  fs.writeFileSync(path.join(dir, TRASH_DIR), 'not a dir');
  assert.throws(
    () => vault.delete(a.id),
    (err) => err.status === 500 && /移入回收站失败/.test(err.message),
    '应抛出带 status=500 的明确错误',
  );
  assert.equal(fs.existsSync(path.join(dir, fileName)), true, '删除失败时库内原文件必须保留');
  assert.equal(vault.list().some((m) => m.id === a.id), true, '删除失败时知识图谱仍留在列表');
  assert.equal(new Vault(dir).list().some((m) => m.id === a.id), true, '重新加载后知识图谱仍在库中');
});

test('回收站：删除不存在的知识图谱返回 false，不产生回收站条目', () => {
  const { vault } = tempVault();
  assert.equal(vault.delete('m_nope'), false);
  assert.deepEqual(vault.listTrash(), []);
});
