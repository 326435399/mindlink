import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Vault, PLAYBACK_FILE } from '../server/vault.js';
import { createHttpServer } from '../server/http.js';

const jsonHeaders = { 'Content-Type': 'application/json' };

function tmpVault() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'weave-playback-'));
  const vaultDir = path.join(dir, 'vault');
  const vault = new Vault(vaultDir);
  return { dir, vaultDir, vault, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

test('播放进度存储（vault）：记录 / 覆盖 / 参数校验 / 落盘到 .playback.json 并可重启恢复', () => {
  const { vault, vaultDir, cleanup } = tmpVault();
  try {
    assert.deepEqual(vault.getPlayback(), { version: 1, items: {} });
    const r = vault.recordPlayback({ mapId: 'm_abc123', key: 'node1|/assets/a.mp4|', t: 12.345, d: 600 });
    assert.equal(r.ok, true);
    assert.equal(r.t, 12.35);
    const got = vault.getPlayback();
    assert.equal(got.items.m_abc123['node1|/assets/a.mp4|'].t, 12.35);
    assert.equal(got.items.m_abc123['node1|/assets/a.mp4|'].d, 600);

    // 同一 key 覆盖（继续看到新位置）；片段子节点 key 带片段区间，互不覆盖
    vault.recordPlayback({ mapId: 'm_abc123', key: 'node1|/assets/a.mp4|', t: 20, d: 600 });
    vault.recordPlayback({ mapId: 'm_abc123', key: 'node1|/assets/a.mp4|10.00-30.00', t: 15, d: 600 });
    // 位置超过时长：夹到时长；d 缺失按 0 处理
    const clamped = vault.recordPlayback({ mapId: 'm_abc123', key: 'n2|/assets/b.mp4|', t: 9999, d: 30 });
    assert.equal(clamped.t, 30);
    const noDur = vault.recordPlayback({ mapId: 'm_abc123', key: 'n3|/assets/c.mp4|', t: 5 });
    assert.equal(noDur.d, 0);
    // 负数 / 非数字 / 非法 mapId / 空 key / 超长 key → 400
    const bad = [
      { mapId: '', key: 'k', t: 1, d: 2 },
      { mapId: 'm_abc123', key: '', t: 1, d: 2 },
      { mapId: 'm_abc123', key: 'x'.repeat(301), t: 1, d: 2 },
      { mapId: 'm_abc123', key: 'k', t: -1, d: 2 },
      { mapId: 'm_abc123', key: 'k', t: 'NaN', d: 2 },
      { mapId: 'bad id!', key: 'k', t: 1, d: 2 },
    ];
    for (const b of bad) {
      assert.throws(() => vault.recordPlayback(b), (e) => e && e.status === 400, JSON.stringify(b));
    }
    // getPlayback 返回副本：外部修改不影响内部数据
    const copy = vault.getPlayback();
    copy.items.m_abc123['node1|/assets/a.mp4|'].t = 999;
    assert.equal(vault.getPlayback().items.m_abc123['node1|/assets/a.mp4|'].t, 20);

    // 落盘 + 新实例重新读取
    vault.flushPlayback();
    const file = path.join(vaultDir, PLAYBACK_FILE);
    assert.ok(fs.existsSync(file), '应写出 .playback.json');
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.equal(raw.items.m_abc123['node1|/assets/a.mp4|'].t, 20);
    const reloaded = new Vault(vaultDir);
    assert.equal(reloaded.getPlayback().items.m_abc123['node1|/assets/a.mp4|'].t, 20);
    assert.equal(reloaded.getPlayback().items.m_abc123['node1|/assets/a.mp4|10.00-30.00'].t, 15);

    // 坏文件容错：不抛异常，按空进度处理；坏条目被清洗掉
    fs.writeFileSync(file, '{not json', 'utf8');
    assert.deepEqual(new Vault(vaultDir).getPlayback(), { version: 1, items: {} });
    fs.writeFileSync(file, JSON.stringify({ version: 1, items: {
      m_ok: { good: { t: 3, d: 9, at: 1 }, badT: { t: -2, d: 9 }, badNum: { t: 'x', d: 9 } },
      'bad id!': { k: { t: 1, d: 2 } },
    } }), 'utf8');
    const cleaned = new Vault(vaultDir).getPlayback();
    assert.deepEqual(Object.keys(cleaned.items), ['m_ok']);
    assert.deepEqual(Object.keys(cleaned.items.m_ok), ['good']);
  } finally {
    cleanup();
  }
});

test('播放进度 HTTP 接口：POST /api/playback 记录、GET /api/playback 读取、非法参数 400', async () => {
  const { vault, cleanup } = tmpVault();
  const server = createHttpServer(vault, {});
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    let res = await fetch(base + '/api/playback');
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { version: 1, items: {} });

    res = await fetch(base + '/api/playback', {
      method: 'POST', headers: { ...jsonHeaders, 'X-MindLink-Client': 't1' },
      body: JSON.stringify({ mapId: 'm_http01', key: 'r|/assets/v.mp4|', t: 42.5, d: 300 }),
    });
    assert.equal(res.status, 200);
    const r = await res.json();
    assert.equal(r.ok, true);
    assert.equal(r.t, 42.5);

    res = await fetch(base + '/api/playback');
    const all = await res.json();
    assert.equal(all.items.m_http01['r|/assets/v.mp4|'].t, 42.5);
    assert.equal(all.items.m_http01['r|/assets/v.mp4|'].d, 300);

    res = await fetch(base + '/api/playback', { method: 'POST', headers: jsonHeaders, body: JSON.stringify({ mapId: 'm_http01', key: '', t: 1, d: 2 }) });
    assert.equal(res.status, 400);
    res = await fetch(base + '/api/playback', { method: 'POST', headers: jsonHeaders, body: JSON.stringify({ mapId: 'm_http01', key: 'k', t: -5, d: 2 }) });
    assert.equal(res.status, 400);
    res = await fetch(base + '/api/playback', { method: 'PUT' });
    assert.equal(res.status, 405);

    // 写入后落盘
    vault.flushPlayback();
    assert.ok(fs.existsSync(path.join(vault.dir, PLAYBACK_FILE)));
  } finally {
    await new Promise((resolve) => server.close(resolve));
    cleanup();
  }
});
