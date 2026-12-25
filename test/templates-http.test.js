import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Vault } from '../server/vault.js';
import { createHttpServer } from '../server/http.js';

async function startServer() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mindlink-tpl-http-'));
  const vault = new Vault(dir);
  const server = createHttpServer(vault);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const stop = () => new Promise((resolve) => { server.close(resolve); fs.rmSync(dir, { recursive: true, force: true }); });
  return { base, stop };
}
const post = (base, url, body) => fetch(base + url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

test('HTTP 模板 API：GET 列表 / POST 保存（清洗附件与学习进度）/ GET 单个 / DELETE 删除与 404 / 400', async () => {
  const { base, stop } = await startServer();
  try {
    // 初始为空
    let list = await fetch(base + '/api/templates').then((r) => r.json());
    assert.deepEqual(list.templates, []);

    // 保存：空名 / 非法数据 400
    let bad = await post(base, '/api/templates', { name: '   ', data: { nodeData: { topic: 'x' } } });
    assert.equal(bad.status, 400);
    bad = await post(base, '/api/templates', { name: '无数据' });
    assert.equal(bad.status, 400);

    // 保存成功：自动清洗附件 / 学习进度，保留结构 / 备注 / 标签 / 重要程度 / 图标标签
    const data = {
      nodeData: {
        id: 'r', topic: '接口模板根', children: [
          {
            id: 'a', topic: '分支一', note: '模板备注', priority: 4, iconTags: ['hot', 'warn'], study: { at: Date.now(), stage: 0 },
            image: { url: '/assets/x.png' }, media: [{ kind: 'video', url: '/assets/v.mp4' }],
            children: [{ id: 'a1', topic: '子节点' }],
          },
          { id: 'b', topic: '分支二', tags: ['标签甲'] },
        ],
      },
    };
    const res = await post(base, '/api/templates', { name: '  接口 模板  名  ', desc: '说明文字', data });
    assert.equal(res.status, 201);
    const created = await res.json();
    assert.equal(created.ok, true);
    const id = created.template.id;
    assert.match(id, /^tpl-/);
    assert.equal(created.template.name, '接口 模板 名');
    assert.equal(created.template.nodeCount, 4);

    // 列表只给元信息，不带整棵树
    list = await fetch(base + '/api/templates').then((r) => r.json());
    assert.equal(list.templates.length, 1);
    assert.equal(list.templates[0].id, id);
    assert.equal(list.templates[0].data, undefined);

    // 单个模板：去掉图片 / 附件 / 学习进度
    const one = await fetch(base + '/api/templates/' + encodeURIComponent(id)).then((r) => r.json());
    assert.equal(one.ok, true);
    const tpl = one.template;
    assert.equal(tpl.data.nodeData.topic, '接口模板根');
    const a = tpl.data.nodeData.children.find((n) => n.id === 'a');
    assert.equal(a.note, '模板备注');
    assert.equal(a.priority, 4);
    assert.deepEqual(a.iconTags, ['hot', 'warn']);
    assert.equal(a.image, undefined);
    assert.equal(a.media, undefined);
    assert.equal(a.study, undefined);
    assert.ok(tpl.data.nodeData.children.find((n) => n.id === 'a').children.length === 1);

    // 不存在的模板 404
    assert.equal((await fetch(base + '/api/templates/nope')).status, 404);

    // 删除 → 再读 404 / 再删 404 / 列表为空
    assert.equal((await fetch(base + '/api/templates/' + encodeURIComponent(id), { method: 'DELETE' })).status, 200);
    assert.equal((await fetch(base + '/api/templates/' + encodeURIComponent(id))).status, 404);
    assert.equal((await fetch(base + '/api/templates/' + encodeURIComponent(id), { method: 'DELETE' })).status, 404);
    list = await fetch(base + '/api/templates').then((r) => r.json());
    assert.deepEqual(list.templates, []);

    // 自定义模板不影响知识图谱列表 / 搜索
    const maps = await fetch(base + '/api/maps').then((r) => r.json());
    assert.equal((maps.maps || []).length, 0);
  } finally {
    await stop();
  }
});
