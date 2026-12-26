import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Vault } from '../server/vault.js';
import { createHttpServer } from '../server/http.js';

const jsonHeaders = { 'Content-Type': 'application/json' };

function tmpVault() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'weave-vbookmarks-'));
  const vaultDir = path.join(dir, 'vault');
  const vault = new Vault(vaultDir);
  return { dir, vaultDir, vault, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

test('视频书签存储：media[].videoBookmarks 随图谱保存 / 读取，非法条目被清洗，不丢其它附件字段', () => {
  const { vault, cleanup } = tmpVault();
  try {
    const map = vault.create({ title: '书签测试', folder: '' });
    const data = {
      nodeData: {
        id: 'r', topic: '根',
        media: [{
          kind: 'video', url: '/assets/demo.mp4', name: 'demo.mp4', width: 420, height: 236,
          clip: { start: 0.5, end: 1.8 },
          videoBookmarks: [
            { id: 'b1', label: ' 关键起跳 ', at: '1:05', end: 70.555 },
            { id: 'b1', label: '', at: 12 }, // 重复 id 自动换新 + 默认名
            { label: '坏位置', at: 'abc' }, // 丢弃
            { label: '终点等于起点', at: 50, end: 50 }, // 只留时间点
            { label: '负位置', at: -5 }, // 夹到 0
            { label: '坏终点', at: 20, end: 'xx' }, // 只留时间点
            null, 'x',
          ],
        }],
      },
    };
    vault.save(map.id, { title: '书签测试', data, links: {} });
    const rec = vault.get(map.id);
    const m = rec.data.nodeData.media[0];
    assert.equal(m.width, 420);
    assert.equal(m.height, 236);
    assert.deepEqual(m.clip, { start: 0.5, end: 1.8 });
    assert.ok(Array.isArray(m.videoBookmarks));
    assert.equal(m.videoBookmarks.length, 5);
    assert.deepEqual(m.videoBookmarks[0], { id: 'b1', label: '关键起跳', at: 65, end: 70.56 });
    assert.equal(m.videoBookmarks[1].label, '书签');
    assert.notEqual(m.videoBookmarks[1].id, 'b1');
    assert.deepEqual(m.videoBookmarks[2], { id: m.videoBookmarks[2].id, label: '终点等于起点', at: 50 });
    assert.equal(m.videoBookmarks[3].at, 0);
    assert.equal('end' in m.videoBookmarks[4], false);

    // 空数组 / 全部非法：media 上不保留 videoBookmarks 字段，且不影响其它字段保存
    vault.save(map.id, {
      title: '书签测试',
      data: { nodeData: { id: 'r', topic: '根', media: [{ kind: 'video', url: '/assets/demo.mp4', videoBookmarks: [] }, { kind: 'video', url: '/assets/demo2.mp4', videoBookmarks: [{ at: 'bad' }] }] } },
      links: {},
    });
    const rec2 = vault.get(map.id);
    assert.equal('videoBookmarks' in rec2.data.nodeData.media[0], false);
    assert.equal('videoBookmarks' in rec2.data.nodeData.media[1], false);
  } finally {
    cleanup();
  }
});

test('视频书签 HTTP：PUT 保存再 GET 读回仍保留（含范围段 end 与默认 id）', async () => {
  const { vault, cleanup } = tmpVault();
  const server = createHttpServer(vault);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const created = await fetch(base + '/api/maps', { method: 'POST', headers: jsonHeaders, body: JSON.stringify({ title: '书签 HTTP', folder: '' }) }).then((r) => r.json());
    const body = {
      title: '书签 HTTP',
      data: {
        nodeData: {
          id: 'r1', topic: '根',
          media: [{
            kind: 'video', url: '/assets/demo.mp4', name: 'demo.mp4',
            videoBookmarks: [
              { id: 'mark-a', label: '时间点 A', at: 8.5 },
              { label: '范围段 B', at: 12, end: 25.25 },
              { id: 'bad id!', label: '非法 id', at: 30 },
            ],
          }],
        },
      },
      links: {},
    };
    const put = await fetch(base + '/api/maps/' + created.id, { method: 'PUT', headers: jsonHeaders, body: JSON.stringify(body) });
    assert.equal(put.status, 200);
    const got = await fetch(base + '/api/maps/' + created.id).then((r) => r.json());
    const marks = got.data.nodeData.media[0].videoBookmarks;
    assert.equal(marks.length, 3);
    assert.deepEqual(marks[0], { id: 'mark-a', label: '时间点 A', at: 8.5 });
    assert.equal(marks[1].label, '范围段 B');
    assert.equal(marks[1].at, 12);
    assert.equal(marks[1].end, 25.25);
    assert.ok(marks[1].id && marks[1].id !== 'bad id!');
    assert.equal(marks[2].label, '非法 id');
    assert.notEqual(marks[2].id, 'bad id!');
  } finally {
    await new Promise((resolve) => server.close(resolve));
    cleanup();
  }
});
