import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Vault } from '../server/vault.js';
import { createHttpServer } from '../server/http.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('0.12.0 起只保留 Electron 桌面版：网页版启动入口与离线知识点 HTML 导出均已移除', async () => {
  // 网页版一键启动器、离线导出模块与其单测文件都不应再存在
  for (const rel of ['Weave-Web.cmd', 'tools/launch-web.mjs', 'server/offline-export.js', 'test/offline-export.test.js']) {
    assert.equal(fs.existsSync(path.join(ROOT, rel)), false, '应已移除：' + rel);
  }
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.equal(Boolean(pkg.scripts['launch:web']), false, 'package.json 不应再有 launch:web');
  const preload = fs.readFileSync(path.join(ROOT, 'desktop/preload.cjs'), 'utf8');
  assert.equal(/pickSaveHtmlPath/.test(preload), false, 'preload 不应再暴露 HTML 另存对话框');
  const desktopMain = fs.readFileSync(path.join(ROOT, 'desktop/main.cjs'), 'utf8');
  assert.equal(/pick-save-html-path/.test(desktopMain), false, 'main.cjs 不应再有 HTML 导出 IPC');

  // 离线导出接口已删除：GET / POST 都回 404，不会悄悄写出 HTML；Markdown 导出仍保留
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'weave-edition-'));
  const vault = new Vault(dir);
  const server = createHttpServer(vault);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const created = await fetch(base + '/api/maps', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: '移除校验' }),
    }).then((r) => r.json());
    const r1 = await fetch(`${base}/api/export/offline?mapId=${created.id}`);
    assert.equal(r1.status, 404);
    const target = path.join(dir, '不应生成.html');
    const r2 = await fetch(base + '/api/export/offline/to', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mapId: created.id, path: target }),
    });
    assert.equal(r2.status, 404);
    assert.equal(fs.existsSync(target), false, '不应再写出离线 HTML 文件');
    const md = await fetch(`${base}/api/export/markdown?mapId=${created.id}`).then((r) => r.json());
    assert.equal(typeof md.markdown, 'string');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
