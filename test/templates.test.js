import test from 'node:test';
import assert from 'node:assert/strict';
import { PERSONAL_TEMPLATES, buildTemplateData, findTemplate } from '../public/templates.js';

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
