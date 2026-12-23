import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Vault } from '../server/vault.js';
import { createHttpServer } from '../server/http.js';

async function startServer() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mindlink-history-http-'));
  const vault = new Vault(dir);
  const server = createHttpServer(vault);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const stop = () => new Promise((resolve) => server.close(resolve));
  return { base, stop, dir };
}

test('HTTP API：历史版本 /api/maps/:id/history 列表与 /history/restore 恢复（含 400 / 404 / 405 语义）', async () => {
  const { base, stop } = await startServer();
  try {
    const created = await fetch(`${base}/api/maps`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: '历史接口测试' }),
    }).then((r) => r.json());
    const map = await fetch(`${base}/api/maps/${created.id}`).then((r) => r.json());
    // 第一次保存：覆盖创建时写下的初始文件 → .history 里留下「创建时的版本」
    const saved = await fetch(`${base}/api/maps/${created.id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: '第二版', data: map.data, links: map.links, bookmarks: [] }),
    }).then((r) => r.json());
    assert.equal(saved.title, '第二版');

    const hist = await fetch(`${base}/api/maps/${created.id}/history`).then((r) => r.json());
    assert.equal(hist.items.length, 1);
    assert.equal(hist.items[0].title, '历史接口测试');
    assert.equal(hist.items[0].nodeCount, 1);

    // 恢复：200，内容回到创建时的版本；恢复前的「第二版」也被存进历史（列表变 2 条、可按新→旧恢复回来）
    const restored = await fetch(`${base}/api/maps/${created.id}/history/restore`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ snapshot: hist.items[0].snapshot }),
    }).then((r) => r.json());
    assert.equal(restored.restoredFrom, hist.items[0].snapshot);
    assert.equal(restored.title, '历史接口测试');
    const hist2 = await fetch(`${base}/api/maps/${created.id}/history`).then((r) => r.json());
    assert.equal(hist2.items.length, 2);
    assert.equal(hist2.items[0].title, '第二版');
    assert.ok(hist2.items[0].snapshot > hist.items[0].snapshot); // 新的排在前面

    // 错误语义：空快照 / 路径穿越 400，不存在 404，未知图 404，错误方法 405
    const post = (id, body) => fetch(`${base}/api/maps/${id}/history/restore`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const r400 = await post(created.id, { snapshot: '../x.mind.json' });
    assert.equal(r400.status, 400);
    const r404 = await post(created.id, { snapshot: '9999999999999-0000.mind.json' });
    assert.equal(r404.status, 404);
    const rMissing = await post('m_nope', { snapshot: hist.items[0].snapshot });
    assert.equal(rMissing.status, 404);
    assert.equal((await fetch(`${base}/api/maps/m_nope/history`)).status, 404);
    assert.equal((await fetch(`${base}/api/maps/${created.id}/history`, { method: 'POST' })).status, 405);
    assert.equal((await fetch(`${base}/api/maps/${created.id}/history/restore`)).status, 405);
  } finally {
    await stop();
  }
});
