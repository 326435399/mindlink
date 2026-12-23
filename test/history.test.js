import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { unzipSync } from 'fflate';
import { Vault, HISTORY_DIR } from '../server/vault.js';

function tempVault(opts) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mindlink-history-'));
  return { dir, vault: new Vault(dir, opts) };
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

function snapshotsOf(dir, mapId) {
  const mapDir = path.join(dir, HISTORY_DIR, mapId);
  let names = [];
  try { names = fs.readdirSync(mapDir).filter((n) => n.endsWith('.mind.json')).sort(); } catch { return []; }
  return names.map((name) => ({ name, file: path.join(mapDir, name), json: JSON.parse(fs.readFileSync(path.join(mapDir, name), 'utf8')) }));
}

test('历史版本快照：覆盖写盘前保留旧版本；新文件首次写入不拍快照；.history 不进列表/搜索/导出备份', () => {
  const { dir, vault } = tempVault({ historyMinIntervalMs: 0 });
  const a = vault.create('快照测试');
  assert.equal(snapshotsOf(dir, a.id).length, 0); // 新建时文件不存在，没有旧版本可保

  saveVersion(vault, a.id, '第一版', '历史独有词Z');
  saveVersion(vault, a.id, '第二版', '新词A');
  // 输入参数校验：写入顺序 → 快照应分别是「创建时的初始版」和「第一版」
  const snaps = snapshotsOf(dir, a.id);
  assert.equal(snaps.length, 2);
  assert.equal(snaps[0].json.title, '快照测试');
  assert.equal(snaps[1].json.title, '第一版');
  assert.equal(snaps[1].json.data.nodeData.children[0].topic, '历史独有词Z');
  assert.equal(snaps[1].json.id, a.id); // 快照是完整可解析的 .mind.json
  // 没有残留临时文件
  const mapDir = path.join(dir, HISTORY_DIR, a.id);
  assert.deepEqual(fs.readdirSync(mapDir).filter((n) => n.includes('.tmp-')), []);

  // 当前版本仍是第二版，列表 / 搜索 / 导出备份都只看到当前版本
  const cur = vault.get(a.id);
  assert.equal(cur.title, '第二版');
  assert.equal(cur.data.nodeData.children[0].topic, '新词A');
  assert.equal(vault.list().length, 1);
  assert.equal(vault.search('历史独有词Z').length, 0);
  assert.equal(vault.search('新词A').length, 1);
  const zip = unzipSync(new Uint8Array(vault.exportBuffer()));
  const zipNames = Object.keys(zip);
  assert.ok(zipNames.includes('mindlink-backup.json'));
  assert.equal(zipNames.some((n) => n.includes(HISTORY_DIR)), false);
  assert.equal(zipNames.some((n) => n.includes('.trash')), false);
  assert.equal(new TextDecoder().decode(zip['mindlink-backup.json']).includes('历史独有词Z'), false);

  // 重新加载（重启）也只看库目录里的当前文件，历史目录不干扰
  const again = new Vault(dir);
  assert.equal(again.list().length, 1);
  assert.equal(again.corruptFiles.length, 0);
  assert.equal(again.get(a.id).title, '第二版');
});

test('历史版本快照：默认同一张图 60 秒内最多留 1 份；重启后仍遵守间隔（读 .history 里最新时间戳）', () => {
  const { dir, vault } = tempVault();
  const a = vault.create('间隔测试');
  for (let i = 1; i <= 4; i += 1) saveVersion(vault, a.id, `第${i}版`, `子${i}`);
  const snaps = snapshotsOf(dir, a.id);
  assert.equal(snaps.length, 1);
  assert.equal(snaps[0].json.title, '间隔测试');

  // 模拟重启：新 Vault 没有内存里的 _historyLast，但应读到已有快照的时间戳，不会立刻再拍一份
  const restarted = new Vault(dir);
  saveVersion(restarted, a.id, '重启后保存', '新子');
  assert.equal(snapshotsOf(dir, a.id).length, 1);
  assert.equal(restarted.get(a.id).title, '重启后保存');
});

test('历史版本快照：每张图只保留最近 N 份（超过清理最旧），按时间顺序保留最新', () => {
  const { dir, vault } = tempVault({ historyMinIntervalMs: 0, historyMaxPerMap: 3 });
  const a = vault.create('t0');
  for (let i = 1; i <= 6; i += 1) saveVersion(vault, a.id, `t${i}`, `c${i}`);
  // 6 次保存产生 6 份快照（w0..w5），按上限保留最近 3 份 = 写 w6 前的 t3 / t4 / t5
  const snaps = snapshotsOf(dir, a.id);
  assert.equal(snaps.length, 3);
  assert.deepEqual(snaps.map((s) => s.json.title), ['t3', 't4', 't5']);
  assert.equal(vault.get(a.id).title, 't6');
});

test('历史版本快照：全库数量上限从最旧的跨图清理', () => {
  const { dir, vault } = tempVault({ historyMinIntervalMs: 0, historyMaxPerMap: 10, historyMaxTotal: 4 });
  const a = vault.create('A')?.id || vault.list()[0].id;
  const b = vault.create('B').id;
  const c = vault.create('C').id;
  for (const id of [a, b, c]) {
    for (let i = 1; i <= 3; i += 1) saveVersion(vault, id, `v${i}`, `c${i}`);
  }
  // 每图 3 份共 9 份 → 全局只留最近 4 份
  const all = [...fs.readdirSync(path.join(dir, HISTORY_DIR))].flatMap((id) => snapshotsOf(dir, id));
  assert.equal(all.length, 4);
  const newest = snapshotsOf(dir, c).at(-1);
  assert.ok(newest, '最近写入的图应保留最新快照');
  // 每张图都仍是最新内容
  assert.equal(vault.get(a).title, 'v3');
  assert.equal(vault.get(c).title, 'v3');
});

test('历史版本快照：全库总字节上限生效，单份就超过预算的图不拍快照', () => {
  const note = 'x'.repeat(800);
  const big = tempVault({ historyMinIntervalMs: 0, historyMaxBytes: 50 });
  const m0 = big.vault.create('超大单份');
  saveVersion(big.vault, m0.id, 'v1', 'c1', note);
  saveVersion(big.vault, m0.id, 'v2', 'c2', note);
  assert.equal(snapshotsOf(big.dir, m0.id).length, 0); // 单份就超过 50 字节预算 → 不占名额
  assert.equal(big.vault.get(m0.id).title, 'v2'); // 不影响正常保存

  const { dir, vault } = tempVault({ historyMinIntervalMs: 0, historyMaxBytes: 3000 });
  const a = vault.create('小');
  for (let i = 1; i <= 5; i += 1) saveVersion(vault, a.id, `v${i}`, `c${i}`, note);
  const snaps = snapshotsOf(dir, a.id);
  const total = snaps.reduce((sum, s) => sum + fs.statSync(s.file).size, 0);
  assert.ok(snaps.length >= 1 && snaps.length < 5, `应清理掉较旧快照，实际保留 ${snaps.length} 份`);
  assert.ok(total <= 3000, `总字节应不超过上限，实际 ${total}`);
  assert.equal(snaps.at(-1).json.title, 'v4'); // 最新一份 = 最后一次写入前的版本
});

test('历史版本快照：.history 不可写（被同名文件占用）时正常保存不受影响、不抛错', () => {
  const { dir, vault } = tempVault({ historyMinIntervalMs: 0 });
  const a = vault.create('快照失败不影响保存');
  const histRoot = path.join(dir, HISTORY_DIR);
  fs.rmSync(histRoot, { recursive: true, force: true });
  fs.writeFileSync(histRoot, 'blocked'); // 让 mkdirSync(.history/<id>) 失败
  const warn = console.warn;
  const warns = [];
  console.warn = (...args) => { warns.push(args.join(' ')); };
  try {
    saveVersion(vault, a.id, '新标题', '新子节点');
  } finally {
    console.warn = warn;
  }
  assert.equal(vault.get(a.id).title, '新标题');
  assert.equal(vault.get(a.id).data.nodeData.children[0].topic, '新子节点');
  assert.equal(new Vault(dir).get(a.id).title, '新标题');
  assert.ok(warns.some((w) => w.includes('历史版本快照失败')));
});
