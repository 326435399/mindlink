import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Vault } from '../server/vault.js';

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mindlink-md-'));
  const vault = new Vault(dir);
  const a = vault.create('导出地图A');
  vault.save(a.id, {
    title: '导出地图A',
    data: {
      nodeData: {
        id: 'r', topic: '根主题',
        children: [
          { id: 'a1', topic: '子节点A', note: '备注行1\n备注行2', tags: ['重点'], media: [{ kind: 'audio', url: '/assets/x.mp3', name: '录音.mp3' }], children: [{ id: 'a11', topic: '孙节点' }] },
          { id: 'a2', topic: '子节点B' },
        ],
      },
      direction: 1,
    },
    links: {},
  });
  const b = vault.create('文件夹地图B', '学习/Maya');
  vault.save(b.id, { title: '文件夹地图B', data: { nodeData: { id: 'rb', topic: 'B根', children: [{ id: 'b1', topic: 'B子' }] }, direction: 1 }, links: {} });
  return { vault, a, b };
}

test('导出 Markdown：整张图 / 指定节点子树，含标题层级、备注、标签、附件链接与超链接', () => {
  const { vault, a, b } = setup();
  const whole = vault.exportMarkdown(a.id);
  assert.equal(whole.title, '导出地图A');
  assert.equal(whole.nodeCount, 4);
  assert.equal(whole.markdown.includes('# 根主题'), true);
  assert.equal(whole.markdown.includes('## 子节点A'), true);
  assert.equal(whole.markdown.includes('### 孙节点'), true);
  assert.equal(whole.markdown.includes('## 子节点B'), true);
  assert.equal(whole.markdown.includes('> 备注行1\n> 备注行2'), true);
  assert.equal(whole.markdown.includes('标签：#重点'), true);
  assert.equal(whole.markdown.includes('- 附件：[录音.mp3](/assets/x.mp3)'), true);

  // 只导出子树：标题变成该子树根，不含兄弟节点
  const part = vault.exportMarkdown(a.id, 'a1');
  assert.equal(part.title, '子节点A');
  assert.equal(part.nodeCount, 2);
  assert.equal(part.markdown.startsWith('# 子节点A'), true);
  assert.equal(part.markdown.includes('## 孙节点'), true);
  assert.equal(part.markdown.includes('子节点B'), false);
  assert.equal(part.markdown.includes('根主题'), false);

  const other = vault.exportMarkdown(b.id);
  assert.equal(other.markdown.includes('# B根\n\n## B子'), true);
  assert.throws(() => vault.exportMarkdown('m_missing'), (err) => err.status === 404);
  assert.throws(() => vault.exportMarkdown(a.id, 'no_such'), (err) => err.status === 404);
});
