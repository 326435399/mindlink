import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { unzipSync } from 'fflate';
import { Vault, HISTORY_DIR } from '../server/vault.js';

function tempVault(opts) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mindlink-history-'));
  return { dir, vault: new Vault(dir, opts) };
}

function fakeClock(start = 1_800_000_000_000) {
  const c = { t: start };
  c.now = () => c.t;
  c.advance = (ms) => { c.t += ms; };
  return c;
}

const repoOf = (dir) => path.join(dir, HISTORY_DIR);
function git(dir, args, input) {
  return spawnSync('git', ['--git-dir', repoOf(dir), ...args], { encoding: 'utf8', input });
}
function refsOf(dir, mapId) {
  const res = git(dir, ['for-each-ref', '--format=%(refname)%09%(objectname)', `refs/snap/${mapId}/`]);
  if (res.status !== 0) return [];
  return res.stdout.trim().split('\n').filter(Boolean).map((line) => {
    const [ref, sha] = line.split('\t');
    return { ref, sha, snapshot: ref.split('/').pop() };
  }).sort((a, b) => a.snapshot.localeCompare(b.snapshot));
}

/** 把某张图保存成「标题 + 根 + 一个子节点(带备注)」，模拟一次编辑保存 */
function saveVersion(vault, id, title, childTopic, note = '') {
  const cur = vault.get(id);
  vault.save(id, {
    title,
    data: {
      nodeData: {
        id: cur.data.nodeData.id,
        topic: title,
        children: [{ id: 'n1', topic: childTopic, note }],
      },
      direction: 1,
    },
    links: {},
  });
}

/** 直接往 .history.git 里塞一个原始快照（校验 / 过期 / 损坏用例） */
function putRawSnapshot(dir, id, token, contentStr, meta) {
  const body = Buffer.from(contentStr, 'utf8');
  const metaBuf = Buffer.from(JSON.stringify(meta || { id, title: '手工', nodeCount: 1, size: body.length }), 'utf8');
  const sec = Math.floor(Number(token.split('-')[0]) / 1000);
  const stream = Buffer.concat([
    Buffer.from('feature done\n'),
    Buffer.from(`blob\nmark :1\ndata ${body.length}\n`), body, Buffer.from('\n'),
    Buffer.from(`commit refs/snap/${id}/${token}\ncommitter Neuron <neuron@127.0.0.1> ${sec} +0800\ndata ${metaBuf.length}\n`), metaBuf, Buffer.from('\n'),
    Buffer.from(`M 100644 :1 ${id}.mind.json\n\ndone\n`),
  ]);
  const res = spawnSync('git', ['--git-dir', repoOf(dir), 'fast-import', '--quiet'], { input: stream, encoding: 'utf8' });
  assert.equal(res.status, 0, res.stderr);
}

test('历史版本（git）：覆盖写盘前把旧版存进 .history.git；不进列表/搜索/导出备份；重新加载不干扰', () => {
  const clock = fakeClock();
  const { dir, vault } = tempVault({ historyMinIntervalMs: 0, historyNow: clock.now });
  const a = vault.create('快照测试');
  assert.equal(vault.listHistory(a.id).length, 0); // 新建时文件不存在，没有旧版本可保
  assert.equal(fs.existsSync(repoOf(dir)), false); // 只读列表不会顺手建仓库

  saveVersion(vault, a.id, '第一版', '历史独有词Z');
  clock.advance(61000);
  saveVersion(vault, a.id, '第二版', '新词A');

  assert.equal(fs.statSync(path.join(repoOf(dir), 'HEAD')).isFile(), true); // 裸 git 仓库已建
  const list = vault.listHistory(a.id);
  assert.deepEqual(list.map((x) => x.title), ['第一版', '快照测试']);
  assert.deepEqual(list.map((x) => x.nodeCount), [2, 1]);
  assert.ok(list.every((x) => x.size > 0 && !Number.isNaN(Date.parse(x.savedAt)) && /^\d+-\d+$/.test(x.snapshot)));
  assert.equal(refsOf(dir, a.id).length, 2);

  // 快照内容确实来自 git 对象库：最早一份 = 创建时的初始版
  const oldest = refsOf(dir, a.id)[0];
  const blob = git(dir, ['cat-file', '-p', `${oldest.ref}:${a.id}.mind.json`]);
  assert.equal(blob.status, 0);
  assert.equal(JSON.parse(blob.stdout).title, '快照测试');
  assert.equal(JSON.parse(blob.stdout).id, a.id);

  // 当前版本仍是第二版，列表 / 搜索 / 导出备份都只看到当前版本；仓库目录不进导出的备份 zip
  const cur = vault.get(a.id);
  assert.equal(cur.title, '第二版');
  assert.equal(cur.data.nodeData.children[0].topic, '新词A');
  assert.equal(vault.list().length, 1);
  assert.equal(vault.search('历史独有词Z').length, 0);
  assert.equal(vault.search('新词A').length, 1);
  const zip = unzipSync(new Uint8Array(vault.exportBuffer()));
  const zipNames = Object.keys(zip);
  assert.ok(zipNames.includes('mindlink-backup.json'));
  assert.equal(zipNames.some((n) => n.includes('.history') || n.includes('.git')), false);
  assert.equal(zipNames.some((n) => n.includes('.trash')), false);
  assert.equal(new TextDecoder().decode(zip['mindlink-backup.json']).includes('历史独有词Z'), false);

  // 重新加载（重启）也只看库目录里的当前文件，历史仓库不干扰
  const again = new Vault(dir);
  assert.equal(again.list().length, 1);
  assert.equal(again.corruptFiles.length, 0);
  assert.equal(again.get(a.id).title, '第二版');
});

test('历史版本（git）：默认同一张图 60 秒内最多留 1 份；重启后仍遵守间隔（读 refs 最新时间戳）', () => {
  const clock = fakeClock();
  const { dir, vault } = tempVault({ historyNow: clock.now });
  const a = vault.create('间隔测试');
  for (let i = 1; i <= 4; i += 1) { clock.advance(5000); saveVersion(vault, a.id, `第${i}版`, `子${i}`); }
  assert.equal(refsOf(dir, a.id).length, 1); // 20 秒内 4 次保存只留 1 份
  assert.equal(vault.listHistory(a.id)[0].title, '间隔测试');

  // 模拟重启：新 Vault 没有内存里的 _historyLast，但应读到 git refs 里最新时间戳，不会立刻再存一份
  clock.advance(10000);
  const restarted = new Vault(dir, { historyNow: clock.now });
  saveVersion(restarted, a.id, '重启后保存', '新子');
  assert.equal(refsOf(dir, a.id).length, 1);

  // 超过 60 秒后再存：新增一份
  clock.advance(60000);
  saveVersion(restarted, a.id, '一分钟后再存', '又一子');
  assert.equal(refsOf(dir, a.id).length, 2);
  assert.equal(restarted.listHistory(a.id)[0].title, '重启后保存');
  assert.equal(restarted.get(a.id).title, '一分钟后再存');
});

test('历史版本（git）：只保留最近 15 天；超期不列出，并删除 git 引用 + gc 真正回收对象', () => {
  const clock = fakeClock();
  const { dir, vault } = tempVault({ historyMinIntervalMs: 0, historyNow: clock.now });
  const a = vault.create('15 天保留测试');
  saveVersion(vault, a.id, '旧版', '旧内容');
  clock.advance(61000);
  saveVersion(vault, a.id, '新版', '新内容');
  const before = refsOf(dir, a.id);
  assert.equal(before.length, 2);
  const oldCommit = before[0].sha;
  const oldRef = before[0].ref;
  assert.equal(git(dir, ['cat-file', '-t', oldCommit]).status, 0);

  // 14 天时仍在保留期内：两条都列出，清理不会删掉它们
  clock.advance(14 * 24 * 60 * 60 * 1000);
  assert.equal(vault.listHistory(a.id).length, 2);
  assert.equal(refsOf(dir, a.id).length, 2);

  // 超过 15 天：不再列出，查看列表即触发清理 → 引用删除并 gc 回收，旧提交对象不可再读
  clock.advance(1.1 * 24 * 60 * 60 * 1000);
  assert.equal(vault.listHistory(a.id).length, 0);
  assert.equal(refsOf(dir, a.id).length, 0);
  assert.equal(git(dir, ['cat-file', '-t', oldCommit]).status !== 0, true);
  assert.equal(fs.existsSync(path.join(repoOf(dir), 'HEAD')), true); // 仓库本身保留，后续保存继续用

  // 之后的新保存仍正常产生快照（保存前留在磁盘上的版本）
  clock.advance(1000);
  saveVersion(vault, a.id, '清理后新保存', '触发清理');
  const fresh = vault.listHistory(a.id);
  assert.equal(fresh.length, 1);
  assert.equal(fresh[0].title, '新版');
});

test('历史版本（git）：.history.git 不可用（路径被同名文件占用）时正常保存不受影响、只警告一次', () => {
  const clock = fakeClock();
  const { dir, vault } = tempVault({ historyMinIntervalMs: 0, historyNow: clock.now });
  const a = vault.create('快照失败不影响保存');
  fs.writeFileSync(repoOf(dir), 'blocked'); // 让 git init 失败
  const warn = console.warn;
  const warns = [];
  console.warn = (...args) => { warns.push(args.join(' ')); };
  try {
    saveVersion(vault, a.id, '新标题', '新子节点');
    saveVersion(vault, a.id, '再改一次', '再改子节点');
  } finally {
    console.warn = warn;
  }
  assert.equal(vault.get(a.id).title, '再改一次');
  assert.equal(vault.get(a.id).data.nodeData.children[0].topic, '再改子节点');
  assert.equal(new Vault(dir).get(a.id).title, '再改一次');
  assert.equal(warns.filter((w) => w.includes('历史版本不可用')).length, 1);
  assert.equal(vault.listHistory(a.id).length, 0);
});

test('历史版本恢复（git）：列表按新→旧；恢复到旧版本后内容/搜索/重载回来，恢复前版本也被保留可再退回去', () => {
  const clock = fakeClock();
  const { dir, vault } = tempVault({ historyMinIntervalMs: 0, historyNow: clock.now });
  const a = vault.create('t0');
  saveVersion(vault, a.id, '第一版', '洞A');
  clock.advance(1000);
  saveVersion(vault, a.id, '第二版', '洞B');
  const list = vault.listHistory(a.id);
  assert.equal(list.length, 2);
  assert.deepEqual(list.map((x) => x.title), ['第一版', 't0']);
  assert.deepEqual(list.map((x) => x.nodeCount), [2, 1]);

  const old = list.find((x) => x.title === '第一版');
  clock.advance(1000);
  const restored = vault.restoreHistory(a.id, old.snapshot);
  assert.equal(restored.restoredFrom, old.snapshot);
  assert.equal(restored.title, '第一版');
  assert.equal(restored.data.nodeData.children[0].topic, '洞A');
  assert.equal(vault.get(a.id).data.nodeData.children[0].topic, '洞A');
  assert.equal(vault.search('洞A').length, 1);
  assert.equal(vault.search('洞B').length, 0);
  assert.equal(new Vault(dir).get(a.id).title, '第一版');

  // 恢复前先把「第二版」强制存进历史（不受最小间隔限制），所以能再退回去
  const after = vault.listHistory(a.id);
  assert.equal(after.length, 3);
  assert.equal(after[0].title, '第二版');
  clock.advance(1000);
  const back = vault.restoreHistory(a.id, after[0].snapshot);
  assert.equal(back.title, '第二版');
  assert.equal(vault.get(a.id).data.nodeData.children[0].topic, '洞B');
  assert.equal(vault.listHistory(a.id).length, 4);
  assert.equal(vault.get(a.id).title, '第二版');
});

test('历史版本恢复（git）：参数 / 过期 / 损坏 / 不存在 / ID 不匹配 / 缺字段都给明确错误', () => {
  const clock = fakeClock();
  const { dir, vault } = tempVault({ historyMinIntervalMs: 0, historyNow: clock.now });
  const a = vault.create('校验');
  saveVersion(vault, a.id, '第一版', '洞A');
  clock.advance(1000);
  saveVersion(vault, a.id, '第二版', '洞B');
  const snap = vault.listHistory(a.id)[0].snapshot;
  const expectStatus = (fn, status, re) => {
    assert.throws(fn, (err) => err.status === status && (!re || re.test(err.message)));
  };
  expectStatus(() => vault.restoreHistory('m_missing', snap), 404, /知识图谱不存在/);
  expectStatus(() => vault.restoreHistory(a.id, ''), 400, /无效的历史版本/);
  expectStatus(() => vault.restoreHistory(a.id, `../${a.id}/${snap}`), 400, /无效的历史版本/);
  expectStatus(() => vault.restoreHistory(a.id, '9999999999999-0000'), 404, /不存在/);

  const cur = vault.get(a.id);
  const good = JSON.stringify({ id: a.id, title: '手工', data: cur.data, links: {}, bookmarks: [] });
  const late = clock.t;
  const expiredTs = clock.t - 16 * 24 * 60 * 60 * 1000;
  const badMeta = { id: 5 }; // 列表元数据无效：不出现在列表里
  // 已过期但在 git 里仍残留的 ref：不列出，恢复返回 404
  putRawSnapshot(dir, a.id, `${expiredTs}-0001`, good);
  expectStatus(() => vault.restoreHistory(a.id, `${expiredTs}-0001`), 404, /不存在/);
  // 损坏 JSON：400
  putRawSnapshot(dir, a.id, `${late}-0002`, '{broken', badMeta);
  expectStatus(() => vault.restoreHistory(a.id, `${late}-0002`), 400, /损坏/);
  // 缺 data.nodeData：400
  putRawSnapshot(dir, a.id, `${late}-0003`, JSON.stringify({ id: a.id, title: '缺内容' }), badMeta);
  expectStatus(() => vault.restoreHistory(a.id, `${late}-0003`), 400, /不完整/);
  // 别的图的内容：400（不把其它内容套进来）
  putRawSnapshot(dir, a.id, `${late}-0004`, JSON.stringify({ id: 'm_other', title: '别的图', data: cur.data }), badMeta);
  expectStatus(() => vault.restoreHistory(a.id, `${late}-0004`), 400, /不匹配/);
  // 列表元数据缺字段 / 别的图：不列出
  putRawSnapshot(dir, a.id, `${late}-0005`, good, { id: a.id, title: '缺字段' });
  putRawSnapshot(dir, a.id, `${late}-0006`, good, { id: 'm_other', title: '别的图', nodeCount: 1, size: 10 });
  // 这些损坏 / 不匹配 / 过期 / 坏元数据的条目都不会出现在列表里
  assert.equal(vault.listHistory(a.id).length, 2);
  assert.equal(vault.get(a.id).title, '第二版');
});

test('历史版本恢复（git）：当前版本没能存进历史时 500 拒绝恢复，当前内容 / 磁盘 / refs 数量不变', () => {
  const clock = fakeClock();
  const { dir, vault } = tempVault({ historyMinIntervalMs: 0, historyNow: clock.now });
  const a = vault.create('拒恢复');
  saveVersion(vault, a.id, '第一版', '洞A');
  clock.advance(1000);
  saveVersion(vault, a.id, '第二版', '洞B');
  const snap = vault.listHistory(a.id)[0].snapshot;
  const before = fs.readFileSync(path.join(dir, vault.get(a.id).fileName), 'utf8');
  const snapCount = refsOf(dir, a.id).length;
  vault._snapshotHistory = () => false; // 模拟恢复前强制保留当前版本失败
  assert.throws(() => vault.restoreHistory(a.id, snap), (err) => err.status === 500 && /未执行恢复/.test(err.message));
  assert.equal(vault.get(a.id).title, '第二版');
  assert.equal(fs.readFileSync(path.join(dir, vault.get(a.id).fileName), 'utf8'), before);
  assert.equal(refsOf(dir, a.id).length, snapCount);
});
