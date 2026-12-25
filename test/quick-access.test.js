import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { Vault, QUICK_ACCESS_FILE } from '../server/vault.js';
import { createHttpServer } from '../server/http.js';

const jsonHeaders = { 'Content-Type': 'application/json' };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function quickVault() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'weave-quick-'));
  const vaultDir = path.join(dir, 'vault');
  const vault = new Vault(vaultDir);
  const dirs = [];
  const mkDir = (name) => {
    const p = path.join(dir, name);
    fs.mkdirSync(p, { recursive: true });
    dirs.push(p);
    return p;
  };
  const cleanup = () => fs.rmSync(dir, { recursive: true, force: true });
  return { dir, vaultDir, vault, mkDir, cleanup, dirs };
}

async function startServer(vault) {
  const server = createHttpServer(vault);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const stop = () => new Promise((resolve) => server.close(resolve));
  return { base, server, stop };
}

test('快捷访问存储（vault）：add / rename / move / reorder / remove / clear + 落盘持久化 + 去重与合法性校验', () => {
  const { dir, vault, vaultDir, mkDir, cleanup } = quickVault();
  try {
    const a = mkDir('工程 A');
    const b = mkDir('工程 B');
    const c = mkDir('工程 C');
    assert.deepEqual(vault.listQuickAccess(), []);
    // 添加：名称留空取目录名；URL 编码 / 引号路径也能规范化
    const r1 = vault.quickAccessOp({ action: 'add', path: a, name: 'Unity · 农场' });
    assert.equal(r1.existed, false);
    assert.equal(r1.items.length, 1);
    assert.equal(r1.items[0].name, 'Unity · 农场');
    assert.equal(r1.items[0].path, path.resolve(a));
    assert.match(r1.items[0].id, /^qa_[0-9a-f]{8}$/);
    const r2 = vault.quickAccessOp({ action: 'add', path: `"${b}"` });
    assert.equal(r2.items.length, 2);
    assert.equal(r2.items[1].name, '工程 B', '没填名称时默认取目录名');
    const r3 = vault.quickAccessOp({ action: 'add', path: pathToFileURL(c).href, name: '  C 项目  ' });
    assert.equal(r3.items.length, 3);
    assert.equal(r3.items[2].name, 'C 项目');
    assert.equal(r3.items[2].path, path.resolve(c));

    // 同一路径（含带引号 / 大小写差异）不重复添加：返回 existed true 并保留原名称
    const dup = vault.quickAccessOp({ action: 'add', path: `'${a}'`, name: '新名字不该覆盖' });
    assert.equal(dup.existed, true);
    assert.equal(dup.items.length, 3);
    assert.equal(dup.items.find((x) => x.id === r1.items[0].id).name, 'Unity · 农场');

    // 非法路径 / 空路径 / 相对路径 → 400
    for (const badPath of ['', '   ', 'Unity/相对路径']) {
      assert.throws(() => vault.quickAccessOp({ action: 'add', path: badPath }), (err) => err.status === 400 && /路径/.test(err.message));
    }
    assert.equal(vault.listQuickAccess().length, 3, '非法操作不应改动列表');

    // 改名：空白拒绝（400）；不存在 404；成功保留顺序
    assert.throws(() => vault.quickAccessOp({ action: 'rename', id: r1.items[0].id, name: '   ' }), (err) => err.status === 400 && /名称/.test(err.message));
    assert.throws(() => vault.quickAccessOp({ action: 'rename', id: 'qa_nope', name: 'x' }), (err) => err.status === 404);
    const renamed = vault.quickAccessOp({ action: 'rename', id: r1.items[0].id, name: 'Unity 工程（改名）' });
    assert.equal(renamed.items[0].name, 'Unity 工程（改名）');
    assert.equal(renamed.items[0].path, path.resolve(a));

    // 移动：到末尾 / 越界夹紧 / 不存在 404 / 非数字 400
    const moved = vault.quickAccessOp({ action: 'move', id: r1.items[0].id, toIndex: 99 });
    assert.deepEqual(moved.items.map((x) => x.name), ['工程 B', 'C 项目', 'Unity 工程（改名）']);
    assert.equal(moved.toIndex, 2);
    assert.throws(() => vault.quickAccessOp({ action: 'move', id: 'qa_nope', toIndex: 0 }), (err) => err.status === 404);
    assert.throws(() => vault.quickAccessOp({ action: 'move', id: r1.items[0].id, toIndex: 'abc' }), (err) => err.status === 400);

    // 重排：按给定 ids 顺序；未知 id 忽略、未列出的条目补在末尾
    const ids = [moved.items[1].id, moved.items[0].id];
    const re = vault.quickAccessOp({ action: 'reorder', ids: [...ids, 'qa_unknown'] });
    assert.deepEqual(re.items.map((x) => x.id), [...ids, moved.items[2].id]);
    assert.throws(() => vault.quickAccessOp({ action: 'reorder', ids: 'not-array' }), (err) => err.status === 400);

    // 持久化：文件写到库根 quick-access.json；新 Vault 读回相同顺序 / 名称 / 路径
    const file = path.join(vaultDir, QUICK_ACCESS_FILE);
    assert.equal(fs.existsSync(file), true, '应写出 quick-access.json');
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.equal(raw.length, 3);
    const reloaded = new Vault(vaultDir);
    assert.deepEqual(reloaded.listQuickAccess(), vault.listQuickAccess());

    // 移除 / 404 / 清空
    const removed = vault.quickAccessOp({ action: 'remove', id: ids[0] });
    assert.equal(removed.items.length, 2);
    assert.equal(removed.removed.id, ids[0]);
    assert.throws(() => vault.quickAccessOp({ action: 'remove', id: ids[0] }), (err) => err.status === 404);
    assert.throws(() => vault.quickAccessOp({ action: 'bogus' }), (err) => err.status === 400 && /未知/.test(err.message));
    const cleared = vault.quickAccessOp({ action: 'clear' });
    assert.deepEqual(cleared.items, []);
    assert.deepEqual(new Vault(vaultDir).listQuickAccess(), []);
  } finally {
    cleanup();
  }
});

test('快捷访问存储：读盘容错（坏 JSON / 非法路径 / 重复路径 / 缺 id 与名称自动补齐）', () => {
  const { dir, vaultDir, mkDir, cleanup } = quickVault();
  try {
    const a = mkDir('目录 Alpha');
    const b = mkDir('目录 Beta');
    fs.writeFileSync(path.join(vaultDir, QUICK_ACCESS_FILE), JSON.stringify([
      { id: 'qa_keep', path: a, name: '保留名' },
      { id: 'qa_keep', path: b },                 // 重复 id → 重新生成
      { path: `"${a}"`, name: '重复路径应丢弃' },  // 与第一条同路径
      { path: 'Unity/相对路径', name: '非法路径应丢弃' },
      { path: '', name: '空路径' },
      'not-an-object',
      null,
    ]), 'utf8');
    const v = new Vault(vaultDir);
    const items = v.listQuickAccess();
    assert.equal(items.length, 2, '应只保留两条合法且不重复的条目：' + JSON.stringify(items));
    assert.equal(items[0].id, 'qa_keep');
    assert.equal(items[0].name, '保留名');
    assert.equal(items[1].path, path.resolve(b));
    assert.equal(items[1].name, '目录 Beta', '缺名称按目录名补齐');
    assert.ok(items[1].id && items[1].id !== 'qa_keep', '重复 id 应重新生成');

    // 坏 JSON：忽略并保持空列表，不阻塞启动
    fs.writeFileSync(path.join(vaultDir, QUICK_ACCESS_FILE), '{not json', 'utf8');
    assert.deepEqual(new Vault(vaultDir).listQuickAccess(), []);
  } finally {
    cleanup();
  }
});

test('快捷访问 HTTP 接口：GET / POST 各动作、错误码、文件落盘与 SSE 同步（跳过发起窗口）', async () => {
  const { vault, vaultDir, mkDir, cleanup } = quickVault();
  const a = mkDir('工程 A');
  const b = mkDir('工程 B');
  const { base, stop } = await startServer(vault);
  const controller = new AbortController();
  const events = [];
  let reader = null;
  try {
    // 1) 初始为空
    const empty = await fetch(`${base}/api/quick-access`).then((r) => r.json());
    assert.deepEqual(empty.items, []);
    assert.equal((await fetch(`${base}/api/quick-access`, { method: 'PUT', headers: jsonHeaders, body: '{}' })).status, 405);

    // 2) SSE：winA 监听；winB 发操作 → winA 收到 quick-access-changed
    const res = await fetch(`${base}/api/events?client=winA`, { signal: controller.signal });
    assert.equal(res.status, 200);
    reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = '';
    (async () => {
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          buf += decoder.decode(value, { stream: true });
          let idx;
          while ((idx = buf.indexOf('\n\n')) >= 0) {
            const chunk = buf.slice(0, idx);
            buf = buf.slice(idx + 2);
            if (chunk.startsWith('data: ')) events.push(JSON.parse(chunk.slice(6)));
          }
        }
      } catch { /* aborted */ }
    })();
    const waitEvent = (pred, timeout = 3000) => new Promise((resolve, reject) => {
      const start = Date.now();
      const tick = () => {
        const i = events.findIndex(pred);
        if (i >= 0) return resolve(events.splice(i, 1)[0]);
        if (Date.now() - start > timeout) return reject(new Error('等待 SSE 事件超时：' + JSON.stringify(events)));
        setTimeout(tick, 25);
      };
      tick();
    });
    await sleep(120);

    const post = (body, client = 'winB') => fetch(`${base}/api/quick-access`, {
      method: 'POST',
      headers: { ...jsonHeaders, 'X-MindLink-Client': client },
      body: JSON.stringify(body),
    }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => ({})) }));

    // 3) 添加：返回 items + item；广播给其它窗口
    const evP = waitEvent((e) => e.type === 'quick-access-changed');
    const added = await post({ action: 'add', path: a, name: '工程 A 快捷' });
    assert.equal(added.status, 200);
    assert.equal(added.body.existed, false);
    assert.equal(added.body.items.length, 1);
    const idA = added.body.items[0].id;
    assert.equal((await evP).type, 'quick-access-changed');

    // 发起窗口自己不收自己的广播
    events.length = 0;
    const addedSelf = await post({ action: 'add', path: b }, 'winA');
    assert.equal(addedSelf.status, 200);
    assert.equal(addedSelf.body.items.length, 2);
    assert.equal(addedSelf.body.items[1].name, '工程 B');
    await sleep(180);
    assert.equal(events.some((e) => e.type === 'quick-access-changed'), false, '发起窗口不应收到自己的 quick-access-changed');

    // 重复添加：exists true，不新增
    const dup = await post({ action: 'add', path: a });
    assert.equal(dup.status, 200);
    assert.equal(dup.body.existed, true);
    assert.equal(dup.body.items.length, 2);

    // 4) 改名 / 名称空 400 / 不存在 404
    const ren = await post({ action: 'rename', id: idA, name: '改过的名字' });
    assert.equal(ren.status, 200);
    assert.equal(ren.body.items[0].name, '改过的名字');
    assert.equal((await post({ action: 'rename', id: idA, name: '  ' })).status, 400);
    assert.equal((await post({ action: 'rename', id: 'qa_missing', name: 'x' })).status, 404);

    // 5) 重排 / 移除 / 未知动作 400 / 非法路径 400
    const idB = dup.body.items[1].id;
    const re = await post({ action: 'reorder', ids: [idB, idA] });
    assert.equal(re.status, 200);
    assert.deepEqual(re.body.items.map((x) => x.id), [idB, idA]);
    const mv = await post({ action: 'move', id: idA, toIndex: 0 });
    assert.equal(mv.status, 200);
    assert.deepEqual(mv.body.items.map((x) => x.id), [idA, idB]);
    assert.equal((await post({ action: 'add', path: 'Unity/相对路径' })).status, 400);
    assert.equal((await post({ action: 'unknown' })).status, 400);

    // 6) 落盘文件与 GET 一致
    const onDisk = JSON.parse(fs.readFileSync(path.join(vaultDir, QUICK_ACCESS_FILE), 'utf8'));
    assert.deepEqual(onDisk.map((x) => x.id), [idA, idB]);
    const listed = await fetch(`${base}/api/quick-access`).then((r) => r.json());
    assert.deepEqual(listed.items.map((x) => x.id), [idA, idB]);
    assert.equal(listed.items[0].name, '改过的名字');

    const rm = await post({ action: 'remove', id: idB });
    assert.equal(rm.status, 200);
    assert.equal(rm.body.items.length, 1);
    assert.equal((await post({ action: 'remove', id: idB })).status, 404);
    assert.equal((await fetch(`${base}/api/quick-access`).then((r) => r.json())).items.length, 1);
    assert.deepEqual(new Vault(vaultDir).listQuickAccess().map((x) => x.id), [idA]);
  } finally {
    controller.abort();
    await reader?.cancel().catch(() => {});
    await stop();
    cleanup();
  }
});
